/// <reference lib="dom" />
// Mock of @getpaseo/plugin/client for the browser harness.
// Implements the activation contract server-side so the real
// ActivationScreen component can be tested end-to-end in a browser.

type Toggles = { writeRoutingConfig: boolean; createHomes: boolean; enableProviders: boolean };

const ROLES = ["supervisor", "lead", "peer", "watcher"] as const;
const FAMILIES = ["codex", "claude", "devin", "grok"] as const;
const ALL_PROVIDER_IDS = FAMILIES.flatMap((family) => ROLES.map((role) => `slp-${family}-${role}`));

interface HarnessState {
  presentProviders: Set<string>;
  homesCreated: boolean;
  driftOnce: boolean;
}

const state: HarnessState = {
  presentProviders: new Set(),
  homesCreated: false,
  driftOnce: new URLSearchParams(location.search).get("drift") === "1",
};

function logCall(method: string, payload: unknown, response: unknown) {
  const entry = { method, payload, response, at: Date.now() };
  (window as unknown as { __rpcLog: unknown[] }).__rpcLog?.push(entry);
  const log = document.getElementById("rpc-log");
  if (log) {
    const div = document.createElement("div");
    div.className = "rpc-entry";
    div.setAttribute("data-method", method);
    div.textContent = `${method} ${JSON.stringify(payload)} => ${JSON.stringify(response).slice(0, 600)}`;
    log.appendChild(div);
  }
}

function fakeHash(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  return (hex + hex + hex + hex).slice(0, 64);
}

function mutationKey(toggles: Toggles): string {
  const missing = ALL_PROVIDER_IDS.filter((id) => !state.presentProviders.has(id)).sort();
  return JSON.stringify({
    toggles,
    missing: toggles.writeRoutingConfig ? missing : [],
    homes: toggles.createHomes && !state.homesCreated ? missing.map((id) => `home:${id}`).sort() : [],
  });
}

function planHashFor(toggles: Toggles): string {
  return fakeHash(mutationKey(toggles));
}

function buildPlan(toggles: Toggles) {
  const diff = ALL_PROVIDER_IDS.map((id) => ({
    providerId: id,
    type: state.presentProviders.has(id) ? "unchanged" : "add",
    detail: state.presentProviders.has(id) ? "Provider đã khớp desired plugin-owned config." : "Provider sẽ được thêm vào Paseo config.",
  }));
  const added = diff.filter((d) => d.type === "add").length;
  const unchanged = diff.length - added;
  return {
    targetProviderIds: [...ALL_PROVIDER_IDS],
    changedProviderIds: diff.filter((d) => d.type !== "unchanged").map((d) => d.providerId),
    baseProviderChanges: [],
    patch: { providers: {} },
    diff,
    conflicts: [],
    summary: { added, updated: 0, unchanged, conflicts: 0 },
    canApply: true,
    resetProviderIds: [],
    activationScope: "paseo-config-provider-overrides",
    providerHomeRoot: "C:\\harness\\provider-homes",
    providerHomes: ALL_PROVIDER_IDS.map((id) => `C:\\harness\\provider-homes\\${id}`),
    credentialsCopied: false,
    consentToggles: { ...toggles },
    planHash: planHashFor(toggles),
    warnings: [],
  };
}

function mutationOutcome(stage: string) {
  return {
    stage,
    homesCreated: stage === "completed" && state.homesCreated,
    configPatched: stage === "completed",
  };
}

function refusalResult(code: string, message: string) {
  return {
    applied: false,
    noop: false,
    changedProviderIds: [],
    errors: [message],
    refusalCode: code,
    plan: {
      targetProviderIds: [],
      changedProviderIds: [],
      baseProviderChanges: [],
      patch: { providers: {} },
      diff: [],
      conflicts: [],
      summary: { added: 0, updated: 0, unchanged: 0, conflicts: 0 },
      canApply: false,
    },
    rollback: { attempted: false, completed: false, steps: [] },
    activationScope: "paseo-config-provider-overrides",
    homesCreated: false,
    providerHomes: [],
    credentialsCopied: false,
    mutationOutcome: { stage: "consent-refused", homesCreated: false, configPatched: false },
  };
}

function applyMutation(input: { consent?: Partial<Toggles> & { reviewedPlanHash?: string } }) {
  const consent = input.consent ?? {};
  const toggles: Toggles = {
    writeRoutingConfig: consent.writeRoutingConfig === true,
    createHomes: consent.createHomes === true,
    enableProviders: consent.enableProviders === true,
  };
  if (typeof consent.reviewedPlanHash !== "string" || consent.reviewedPlanHash.length === 0) {
    return refusalResult("consent-required", "Apply yêu cầu reviewedPlanHash của plan đã review.");
  }
  if (!toggles.writeRoutingConfig && !toggles.createHomes) {
    return refusalResult("no-mutation-consented", "Không có mutation nào được consent.");
  }
  const expected = planHashFor(toggles);
  const drift = state.driftOnce || consent.reviewedPlanHash !== expected;
  if (drift) {
    state.driftOnce = false;
    return refusalResult("plan-drift", "Config hoặc toggles đã đổi sau khi review; tải lại plan.");
  }
  if (toggles.writeRoutingConfig) {
    for (const id of ALL_PROVIDER_IDS) state.presentProviders.add(id);
  }
  if (toggles.createHomes) {
    state.homesCreated = true;
  }
  return {
    applied: true,
    noop: false,
    changedProviderIds: toggles.writeRoutingConfig ? [...ALL_PROVIDER_IDS] : [],
    errors: [],
    refusalCode: null,
    plan: {
      targetProviderIds: [...ALL_PROVIDER_IDS],
      changedProviderIds: [...ALL_PROVIDER_IDS],
      baseProviderChanges: [],
      patch: { providers: {} },
      diff: [],
      conflicts: [],
      summary: { added: 16, updated: 0, unchanged: 0, conflicts: 0 },
      canApply: true,
    },
    rollback: { attempted: false, completed: false, steps: [] },
    activationScope: "paseo-config-provider-overrides",
    homesCreated: toggles.createHomes,
    providerHomes: toggles.createHomes ? ALL_PROVIDER_IDS.map((id) => `C:\\harness\\provider-homes\\${id}`) : [],
    credentialsCopied: false,
    planHash: expected,
    mutationOutcome: mutationOutcome("completed"),
  };
}

const rpcCache = new Map<string, (input: Record<string, unknown>) => Promise<unknown>>();

export function useRpc(rpcDef: { name?: string }) {
  const key = rpcDef?.name ?? "unknown";
  const cached = rpcCache.get(key);
  if (cached) return cached;
  const fn = async (input: Record<string, unknown>) => {
    const method = rpcDef?.name ?? "unknown";
    let envelope: unknown;
    if (method === "slp_activation_plan") {
      const consent = (input.consent ?? {}) as Partial<Toggles>;
      const toggles: Toggles = {
        writeRoutingConfig: consent.writeRoutingConfig !== false,
        createHomes: consent.createHomes === true,
        enableProviders: consent.enableProviders === true,
      };
      envelope = { status: "ok", plan: buildPlan(toggles) };
    } else if (method === "slp_activation_apply") {
      envelope = { status: "ok", result: applyMutation(input as never) };
    } else {
      envelope = { status: "capability_gap", message: `mock không implement ${method}` };
    }
    logCall(method, input, envelope);
    return envelope;
  };
  rpcCache.set(key, fn);
  return fn;
}

export function useWorkspace(_id: string, selector?: (current: { name: string; directory: string }) => unknown) {
  const ws = { name: "harness-workspace", directory: "C:\\harness\\workspace" };
  return selector ? selector(ws) : ws;
}

export type PluginScreenProps = Record<string, unknown>;
export type PluginHostProps = { theme: unknown };
