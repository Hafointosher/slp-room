import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { SLP_PROVIDER_IDS } from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  applyConfigActivation,
  planConfigActivation,
  validateActivationPatch,
} from "../../server/activation/config-activation.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { buildSlpProviderCatalog } from "../../server/provider/catalog.ts";

const homeRoot = "C:\\Users\\Test User\\.paseo-slp\\provider-homes";

function currentConfig(): {
  version: number;
  unrelatedSentinel: { keep: string };
  providers: Record<string, unknown>;
} {
  return {
    version: 1,
    unrelatedSentinel: { keep: "exactly" },
    providers: {
      "user-custom": {
        extends: "claude",
        label: "User Custom",
        env: { ANTHROPIC_API_KEY: "sentinel-not-copied" },
      },
      codex: { enabled: false, userKey: "preserve" },
      claude: { enabled: false },
    },
  };
}

test("planner adds twenty role providers without touching unrelated config or base providers by default", () => {
  const plan = planConfigActivation(currentConfig(), {
    homeRoot,
    platform: "win32",
  });

  assert.equal(plan.canApply, true);
  assert.deepEqual(plan.targetProviderIds, SLP_PROVIDER_IDS);
  assert.equal(plan.changedProviderIds.length, 20);
  assert.equal(plan.summary.added, 20);
  assert.equal(plan.summary.updated, 0);
  assert.equal(plan.summary.unchanged, 0);
  assert.equal(plan.summary.conflicts, 0);
  assert.equal(Object.keys(plan.patch.providers ?? {}).length, 20);
  assert.equal(plan.patch.providers?.["user-custom"], undefined);
  assert.equal(plan.patch.providers?.codex, undefined);
  assert.equal(plan.patch.providers?.claude, undefined);
  assert.equal(Object.hasOwn(plan.patch, "unrelatedSentinel"), false);

  for (const providerId of SLP_PROVIDER_IDS) {
    assert.equal(plan.diff.find((entry) => entry.providerId === providerId)?.type, "added");
  }
  assert.deepEqual(
    plan.diff.map((entry) => entry.providerId),
    SLP_PROVIDER_IDS,
  );
});

test("base Codex and Claude are enabled only when explicit consent is true", () => {
  const withoutConsent = planConfigActivation(currentConfig(), {
    homeRoot,
    platform: "win32",
    enableBaseCodexClaude: false,
  });
  assert.equal(withoutConsent.patch.providers?.codex, undefined);
  assert.equal(withoutConsent.patch.providers?.claude, undefined);

  const withConsent = planConfigActivation(currentConfig(), {
    homeRoot,
    platform: "win32",
    enableBaseCodexClaude: true,
  });
  assert.deepEqual(withConsent.patch.providers?.codex, { enabled: true });
  assert.deepEqual(withConsent.patch.providers?.claude, { enabled: true });
  assert.deepEqual(withConsent.baseProviderChanges, ["claude", "codex"]);
  assert.equal(withConsent.changedProviderIds.length, 22);
});

test("planner forwards selected family model defaults into generated provider entries", () => {
  const plan = planConfigActivation(currentConfig(), {
    homeRoot,
    platform: "win32",
    familyModelDefaults: {
      devin: { modelId: "swe-2-1-high", thinkingOptionId: "max" },
    },
  });
  const devin = plan.patch.providers?.["slp-devin-supervisor"] as {
    additionalModels?: Array<{ id: string; thinkingOptions?: Array<{ id: string }> }>;
  };
  assert.equal(devin.additionalModels?.[0]?.id, "swe-2-1-high");
  assert.equal(devin.additionalModels?.[0]?.thinkingOptions?.[0]?.id, "max");
});

test("planning is deterministic and omits unchanged plugin-owned provider entries", () => {
  const first = planConfigActivation(currentConfig(), { homeRoot, platform: "win32" });
  const alreadyActivated = {
    ...currentConfig(),
    providers: {
      ...currentConfig().providers,
      ...first.patch.providers,
    },
  };
  const second = planConfigActivation(alreadyActivated, { homeRoot, platform: "win32" });

  assert.deepEqual(second.patch, { providers: {} });
  assert.equal(second.summary.unchanged, 20);
  assert.equal(second.changedProviderIds.length, 0);
  assert.deepEqual(second, planConfigActivation(alreadyActivated, { homeRoot, platform: "win32" }));
});

test("an unowned slp provider collision is a conflict and never becomes a partial patch", () => {
  const current = currentConfig();
  current.providers["slp-codex-peer"] = {
    extends: "codex",
    label: "User collision",
  };
  const plan = planConfigActivation(current, { homeRoot, platform: "win32" });

  assert.equal(plan.canApply, false);
  assert.equal(plan.summary.conflicts, 1);
  assert.equal(plan.conflicts[0]?.providerId, "slp-codex-peer");
  assert.equal(plan.patch.providers?.["slp-codex-peer"], undefined);
  assert.equal(Object.keys(plan.patch.providers ?? {}).length, 19);
});

test("patch validator accepts only bounded provider activation shape and rejects foreign mutation", () => {
  const plan = planConfigActivation(currentConfig(), {
    homeRoot,
    platform: "win32",
    enableBaseCodexClaude: true,
  });
  assert.deepEqual(validateActivationPatch(plan.patch), { ok: true, errors: [] });

  const foreign = structuredClone(plan.patch) as Record<string, unknown>;
  (foreign.providers as Record<string, unknown>)["user-custom"] = { enabled: false };
  const validation = validateActivationPatch(foreign);
  assert.equal(validation.ok, false);
  assert.match(validation.errors.join("\n"), /user-custom/);

  const destructive = structuredClone(plan.patch) as Record<string, unknown>;
  destructive.removeProviders = ["user-custom"];
  assert.equal(validateActivationPatch(destructive).ok, false);

  const malformed = structuredClone(plan.patch) as Record<string, unknown>;
  (malformed.providers as Record<string, unknown>)["slp-codex-peer"] = null;
  assert.equal(validateActivationPatch(malformed).ok, false);

  const wrongTypes = structuredClone(plan.patch) as Record<string, unknown>;
  (wrongTypes.providers as Record<string, unknown>)["slp-codex-peer"] = {
    extends: "codex",
    label: "SLP Codex Peer",
    enabled: "yes",
  };
  const wrongTypeValidation = validateActivationPatch(wrongTypes);
  assert.equal(wrongTypeValidation.ok, false);
  assert.match(wrongTypeValidation.errors.join("\n"), /enabled/);

  const missingLabel = structuredClone(plan.patch) as Record<string, unknown>;
  delete ((missingLabel.providers as Record<string, any>)["slp-codex-peer"] as Record<string, unknown>).label;
  const missingLabelValidation = validateActivationPatch(missingLabel);
  assert.equal(missingLabelValidation.ok, false);
  assert.match(missingLabelValidation.errors.join("\n"), /label/);

  const wrongAcpCommand = structuredClone(plan.patch) as Record<string, unknown>;
  ((wrongAcpCommand.providers as Record<string, any>)["slp-devin-peer"] as Record<string, unknown>).command = ["not-devin"];
  const wrongAcpCommandValidation = validateActivationPatch(wrongAcpCommand);
  assert.equal(wrongAcpCommandValidation.ok, false);
  assert.match(wrongAcpCommandValidation.errors.join("\n"), /slp-devin-peer/);
});

test("applier uses the narrow config interface, validates first, and reports exact changed provider ids", async () => {
  const current = currentConfig();
  const patchCalls: unknown[] = [];
  const api = {
    config: {
      async get() {
        return { requestId: "get-1", config: current };
      },
      async patch(patch: unknown) {
        patchCalls.push(patch);
        return { requestId: "patch-1", config: current };
      },
    },
  };

  const result = await applyConfigActivation(api, {
    homeRoot,
    platform: "win32",
    enableBaseCodexClaude: true,
  });

  assert.equal(patchCalls.length, 1);
  assert.deepEqual(patchCalls[0], result.plan.patch);
  assert.equal(result.applied, true);
  assert.deepEqual(result.changedProviderIds, result.plan.changedProviderIds);
  assert.equal(result.changedProviderIds.length, 22);
  assert.deepEqual(result.plan.baseProviderChanges, ["claude", "codex"]);
});

test("applier refuses conflicts before calling patch", async () => {
  const current = currentConfig();
  current.providers["slp-grok-lead"] = { label: "human-owned collision" };
  let patched = false;
  const api = {
    config: {
      async get() {
        return { requestId: "get-1", config: current };
      },
      async patch() {
        patched = true;
        return { requestId: "patch-1", config: current };
      },
    },
  };

  const result = await applyConfigActivation(api, { homeRoot, platform: "win32" });
  assert.equal(patched, false);
  assert.equal(result.applied, false);
  assert.equal(result.plan.canApply, false);
  assert.match(result.errors.join("\n"), /slp-grok-lead/);
});

test("unchanged activation is a no-op and does not write", async () => {
  const current = currentConfig();
  const first = planConfigActivation(current, { homeRoot, platform: "win32" });
  current.providers = { ...current.providers, ...first.patch.providers };
  let patched = false;
  const api = {
    config: {
      async get() {
        return { requestId: "get-1", config: current };
      },
      async patch() {
        patched = true;
        return { requestId: "patch-1", config: current };
      },
    },
  };

  const result = await applyConfigActivation(api, { homeRoot, platform: "win32" });
  assert.equal(patched, false);
  assert.equal(result.applied, false);
  assert.equal(result.noop, true);
  assert.deepEqual(result.changedProviderIds, []);
});

test("applier removes providers whose existing shape carries keys the desired shape omits, before re-adding them", async () => {
  const current = currentConfig();
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  for (const providerId of SLP_PROVIDER_IDS) {
    current.providers[providerId] = structuredClone(catalog[providerId]) as unknown as Record<string, unknown>;
  }
  for (const devinId of SLP_PROVIDER_IDS.filter((id) => id.includes("devin"))) {
    (current.providers[devinId] as Record<string, unknown>).env = {
      APPDATA: "C:\stale\appdata",
      DEVIN_SESSIONS_DIR: "C:\stale\sessions",
    };
  }
  const patchCalls: unknown[] = [];
  const api = {
    config: {
      async get() {
        return { requestId: "get-1", config: current };
      },
      async patch(patch: unknown) {
        patchCalls.push(patch);
        return { requestId: "patch-1", config: current };
      },
    },
  };

  const result = await applyConfigActivation(api, { homeRoot, platform: "win32" });

  assert.equal(result.applied, true);
  assert.equal(patchCalls.length, 2);
  assert.deepEqual(patchCalls[0], {
    removeProviders: ["slp-devin-supervisor", "slp-devin-lead", "slp-devin-peer", "slp-devin-watcher", "slp-devin-reviewer"],
  });
  assert.deepEqual(patchCalls[1], result.plan.patch);
});

test("applier does not remove providers when the existing shape only differs by changed values", async () => {
  const current = currentConfig();
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  for (const providerId of SLP_PROVIDER_IDS) {
    current.providers[providerId] = structuredClone(catalog[providerId]) as unknown as Record<string, unknown>;
  }
  (current.providers["slp-devin-peer"] as Record<string, unknown>).label = "stale label";
  const patchCalls: unknown[] = [];
  const api = {
    config: {
      async get() {
        return { requestId: "get-1", config: current };
      },
      async patch(patch: unknown) {
        patchCalls.push(patch);
        return { requestId: "patch-1", config: current };
      },
    },
  };

  await applyConfigActivation(api, { homeRoot, platform: "win32" });

  assert.equal(patchCalls.length, 1);
});
