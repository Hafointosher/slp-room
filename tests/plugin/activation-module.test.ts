import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createConfigActivationModule } from "../../server/plugin/activation-module.ts";

function fakeConfigApi(initialProviders: Record<string, unknown> = {}) {
  const current = { version: 1, providers: initialProviders };
  const patchCalls: unknown[] = [];
  return {
    patchCalls,
    paseo: {
      config: {
        async get() {
          return { requestId: "get", config: current };
        },
        async patch(patch: unknown) {
          patchCalls.push(structuredClone(patch));
          return { requestId: "patch", config: current };
        },
      },
    },
  };
}

test("config activation module plans only bounded provider overrides without credential copying or home creation", async () => {
  const { paseo } = fakeConfigApi({ "user-custom": { extends: "claude", env: { TOKEN: "sentinel" } } });
  const activation = createConfigActivationModule();

  const plan = await activation.plan({ paseo });

  assert.equal(plan.activationScope, "paseo-config-provider-overrides");
  assert.equal(plan.credentialsCopied, false);
  assert.equal(plan.homesCreated, undefined, "plan no longer pretends homes were created");
  const patch = plan.patch as { providers: Record<string, unknown> };
  assert.equal(Object.keys(patch.providers).length, 20);
  assert.equal(patch.providers["user-custom"], undefined);
  assert.equal(patch.providers.codex, undefined);
  assert.equal(patch.providers.claude, undefined);
});

test("config activation apply uses the narrow host config patch and copy-auth is refused before mutation", async () => {
  const { paseo, patchCalls } = fakeConfigApi();
  const activation = createConfigActivationModule();

  const withoutConsent = await activation.apply({ paseo });
  assert.equal(withoutConsent.applied, false);
  assert.equal(withoutConsent.refusalCode, "consent-required");
  assert.equal(patchCalls.length, 0, "apply without reviewed consent never mutates");

  const plan = await activation.plan({ paseo, consent: { writeRoutingConfig: true, createHomes: false, enableProviders: false } });
  const applied = await activation.apply({
    paseo,
    consent: { writeRoutingConfig: true, createHomes: false, enableProviders: false, reviewedPlanHash: plan.planHash },
  });
  assert.equal(applied.applied, true);
  assert.equal(patchCalls.length, 1);
  assert.equal(applied.credentialsCopied, false);

  const beforeCopyAuth = patchCalls.length;
  await assert.rejects(
    async () => await activation.apply({ paseo, consent: { copyAuth: true } }),
    /never copies credential material/,
  );
  assert.equal(patchCalls.length, beforeCopyAuth);
});

test("apply with provider conflicts refuses before creating any provider home", async (t) => {
  const { mkdtemp, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const homeRoot = await mkdtemp(join(tmpdir(), "slp-activation-homes-"));
  t.after(async () => {
    await rm(homeRoot, { recursive: true, force: true });
  });
  const foreign = { "slp-codex-supervisor": { extends: "codex", description: "operator-owned entry" } };
  const { paseo, patchCalls } = fakeConfigApi(foreign);
  const activation = createConfigActivationModule({ homeRoot });

  const result = await activation.apply({ paseo, consent: { createHomes: true } });

  assert.equal(result.applied, false);
  assert.equal(patchCalls.length, 0, "no config patch may happen when conflicts exist");
  const outcome = result.mutationOutcome as { stage: string; homesCreated: boolean; configPatched: boolean };
  assert.equal(outcome.stage, "conflict-refused");
  assert.equal(outcome.homesCreated, false);
  assert.equal(outcome.configPatched, false);
  const entries = await readdir(homeRoot).catch(() => [] as string[]);
  assert.deepEqual(entries, [], "conflict refusal must not leave provider homes behind");
});

test("copy-auth refusal happens before any home creation", async (t) => {
  const { mkdtemp, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const homeRoot = await mkdtemp(join(tmpdir(), "slp-activation-homes-"));
  t.after(async () => {
    await rm(homeRoot, { recursive: true, force: true });
  });
  const { paseo } = fakeConfigApi();
  const activation = createConfigActivationModule({ homeRoot });

  await assert.rejects(
    async () => await activation.apply({ paseo, consent: { copyAuth: true, createHomes: true } }),
    /never copies credential material/,
  );
  const entries = await readdir(homeRoot).catch(() => [] as string[]);
  assert.deepEqual(entries, [], "copy-auth refusal must not leave provider homes behind");
});

test("config patch failure after home creation reports the failed stage and preserves retryable state", async (t) => {
  const { mkdtemp, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const homeRoot = await mkdtemp(join(tmpdir(), "slp-activation-homes-"));
  t.after(async () => {
    await rm(homeRoot, { recursive: true, force: true });
  });
  const current = { version: 1, providers: {} as Record<string, unknown> };
  let patchAttempts = 0;
  const paseo = {
    config: {
      async get() {
        return { requestId: "get", config: current };
      },
      async patch(patch: unknown) {
        patchAttempts += 1;
        if (patchAttempts === 1) throw new Error("daemon write failed");
        if (typeof patch === "object" && patch !== null && "providers" in patch) {
          Object.assign(current.providers, (patch as { providers: Record<string, unknown> }).providers);
        }
        return { requestId: "patch", config: current };
      },
    },
  };
  const activation = createConfigActivationModule({ homeRoot });

  const consentToggles = { writeRoutingConfig: true, createHomes: true, enableProviders: false };
  const firstPlan = await activation.plan({ paseo, consent: consentToggles });
  const first = await activation.apply({ paseo, consent: { ...consentToggles, reviewedPlanHash: firstPlan.planHash } });
  assert.equal(first.applied, false);
  const firstOutcome = first.mutationOutcome as { stage: string; homesCreated: boolean; configPatched: boolean };
  assert.equal(firstOutcome.stage, "config-patch-failed");
  assert.equal(firstOutcome.homesCreated, true, "homes are honestly reported as created");
  assert.equal(firstOutcome.configPatched, false);
  const families = await readdir(homeRoot);
  assert.deepEqual(families.sort(), ["claude", "codex", "devin", "grok"], "inert homes remain after a patch failure");

  const retryPlan = await activation.plan({ paseo, consent: consentToggles });
  const retry = await activation.apply({ paseo, consent: { ...consentToggles, reviewedPlanHash: retryPlan.planHash } });
  assert.equal(retry.applied, true, "retry after a partial failure converges");
  const retryOutcome = retry.mutationOutcome as { stage: string };
  assert.equal(retryOutcome.stage, "completed");
});

test("apply with createHomes consent creates real provider home directories", async (t) => {
  const { mkdtemp, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const homeRoot = await mkdtemp(join(tmpdir(), "slp-activation-homes-"));
  t.after(async () => {
    await rm(homeRoot, { recursive: true, force: true });
  });
  const { paseo } = fakeConfigApi();
  const activation = createConfigActivationModule({ homeRoot });

  const consentToggles = { writeRoutingConfig: true, createHomes: true, enableProviders: false };
  const plan = await activation.plan({ paseo, consent: consentToggles });
  const result = await activation.apply({ paseo, consent: { ...consentToggles, reviewedPlanHash: plan.planHash } });

  assert.equal(result.applied, true);
  const outcome = result.mutationOutcome as { stage: string; homesCreated: boolean; configPatched: boolean };
  assert.equal(outcome.stage, "completed");
  assert.equal(outcome.homesCreated, true);
  assert.equal(outcome.configPatched, true);
  const codexHomes = await readdir(join(homeRoot, "codex"));
  assert.deepEqual(codexHomes.sort(), ["lead", "peer", "reviewer", "supervisor", "watcher"]);
});
