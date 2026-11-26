import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createConfigActivationModule } from "../../server/plugin/activation-module.ts";

function mutableConfigApi(initialProviders: Record<string, unknown> = {}) {
  const current = { version: 1, providers: structuredClone(initialProviders) };
  const patchCalls: unknown[] = [];
  return {
    current,
    patchCalls,
    paseo: {
      config: {
        async get() {
          return { requestId: "get", config: current };
        },
        async patch(patch: unknown) {
          patchCalls.push(structuredClone(patch));
          if (typeof patch === "object" && patch !== null && "providers" in patch) {
            Object.assign(current.providers, (patch as { providers: Record<string, unknown> }).providers);
          }
          return { requestId: "patch", config: current };
        },
      },
    },
  };
}

const fullToggles = { writeRoutingConfig: true, createHomes: false, enableProviders: false };

async function planWithConsent(activation: ReturnType<typeof createConfigActivationModule>, paseo: unknown, toggles = fullToggles) {
  const plan = await activation.plan({ paseo, consent: toggles });
  return plan;
}

test("plan returns a deterministic hash that binds the consent toggles", async () => {
  const { paseo } = mutableConfigApi();
  const activation = createConfigActivationModule();

  const first = await planWithConsent(activation, paseo);
  const second = await planWithConsent(activation, paseo);
  assert.equal(typeof first.planHash, "string");
  assert.match(first.planHash as string, /^[0-9a-f]{64}$/);
  assert.equal(first.planHash, second.planHash, "same config and toggles produce the same hash");

  const differentToggles = await planWithConsent(activation, paseo, { ...fullToggles, createHomes: true });
  assert.notEqual(first.planHash, differentToggles.planHash, "toggling home creation changes the hash");

  const withBase = await planWithConsent(activation, paseo, { ...fullToggles, enableProviders: true });
  assert.notEqual(first.planHash, withBase.planHash, "toggling base providers changes the hash");
});

test("apply without a reviewed plan hash is refused before any mutation", async () => {
  const { paseo, patchCalls } = mutableConfigApi();
  const activation = createConfigActivationModule();

  const result = await activation.apply({ paseo, consent: { ...fullToggles } });
  assert.equal(result.applied, false);
  assert.equal(result.refusalCode, "consent-required");
  assert.equal(patchCalls.length, 0);
});

test("apply with the reviewed plan hash executes the consented mutations", async () => {
  const { paseo, patchCalls } = mutableConfigApi();
  const activation = createConfigActivationModule();

  const plan = await planWithConsent(activation, paseo);
  const result = await activation.apply({ paseo, consent: { ...fullToggles, reviewedPlanHash: plan.planHash } });
  assert.equal(result.applied, true);
  assert.equal(patchCalls.length, 1);
  assert.equal(result.refusalCode, null);
});

test("apply with a stale hash after config drift is refused before any mutation", async () => {
  const { paseo, current, patchCalls } = mutableConfigApi();
  const activation = createConfigActivationModule();

  const plan = await planWithConsent(activation, paseo, { ...fullToggles, enableProviders: true });
  current.providers.codex = { enabled: true };

  const result = await activation.apply({ paseo, consent: { ...fullToggles, enableProviders: true, reviewedPlanHash: plan.planHash } });
  assert.equal(result.applied, false);
  assert.equal(result.refusalCode, "plan-drift");
  assert.equal(patchCalls.length, 0, "a drifted plan must not mutate");
});

test("selective consent gates each mutation independently", async (t) => {
  const { mkdtemp, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const homeRoot = await mkdtemp(join(tmpdir(), "slp-consent-homes-"));
  t.after(async () => {
    await rm(homeRoot, { recursive: true, force: true });
  });

  const { paseo, patchCalls } = mutableConfigApi();
  const activation = createConfigActivationModule({ homeRoot });
  const homesOnly = { writeRoutingConfig: false, createHomes: true, enableProviders: false };

  const plan = await activation.plan({ paseo, consent: homesOnly });
  const result = await activation.apply({ paseo, consent: { ...homesOnly, reviewedPlanHash: plan.planHash } });
  assert.equal(result.applied, true);
  assert.equal(patchCalls.length, 0, "writeRoutingConfig=false means no config mutation");
  const families = await readdir(homeRoot);
  assert.deepEqual(families.sort(), ["claude", "codex", "devin", "grok"], "createHomes=true still creates homes");
  const outcome = result.mutationOutcome as { configPatched: boolean; homesCreated: boolean };
  assert.equal(outcome.configPatched, false);
  assert.equal(outcome.homesCreated, true);
});

test("apply with every mutation toggle off is refused as no-mutation-consented", async () => {
  const { paseo, patchCalls } = mutableConfigApi();
  const activation = createConfigActivationModule();

  const none = { writeRoutingConfig: false, createHomes: false, enableProviders: false };
  const plan = await activation.plan({ paseo, consent: none });
  const result = await activation.apply({ paseo, consent: { ...none, reviewedPlanHash: plan.planHash } });
  assert.equal(result.applied, false);
  assert.equal(result.refusalCode, "no-mutation-consented");
  assert.equal(patchCalls.length, 0);
});

test("typed plan output carries the fields the contract requires", async () => {
  const { paseo } = mutableConfigApi();
  const activation = createConfigActivationModule();

  const plan = await planWithConsent(activation, paseo, { writeRoutingConfig: true, createHomes: true, enableProviders: true });
  assert.equal(plan.activationScope, "paseo-config-provider-overrides");
  assert.equal(plan.credentialsCopied, false);
  assert.ok(Array.isArray(plan.resetProviderIds), "resetProviderIds is visible for operator review");
  assert.ok(Array.isArray(plan.providerHomes));
  assert.equal((plan.providerHomes as string[]).length, 16);
  const toggles = plan.consentToggles as Record<string, boolean>;
  assert.deepEqual(toggles, { writeRoutingConfig: true, createHomes: true, enableProviders: true });
});
