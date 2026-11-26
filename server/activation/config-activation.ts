import { createHash } from "node:crypto";

import { ProviderOverrideSchema } from "@getpaseo/protocol/provider-config";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { SLP_PROVIDER_IDS, parseSlpProviderId } from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  buildSlpProviderCatalog,
  type SlpFamilyModelDefault,
  type SlpProviderProfile,
} from "../provider/catalog.ts";

type UnknownRecord = Record<string, unknown>;

export interface ActivationOptions {
  homeRoot: string;
  platform?: NodeJS.Platform;
  enableBaseCodexClaude?: boolean;
  familyModelDefaults?: Partial<Record<"codex" | "claude" | "devin" | "grok", SlpFamilyModelDefault>> | undefined;
}

export interface ActivationDiffEntry {
  providerId: string;
  type: "added" | "updated" | "unchanged" | "conflict" | "base-enabled";
}

export interface ActivationConflict {
  providerId: string;
  reason: string;
}

export interface ActivationPlan {
  targetProviderIds: readonly string[];
  changedProviderIds: string[];
  baseProviderChanges: string[];
  patch: { providers: Record<string, unknown> };
  diff: ActivationDiffEntry[];
  conflicts: ActivationConflict[];
  summary: {
    added: number;
    updated: number;
    unchanged: number;
    conflicts: number;
  };
  canApply: boolean;
}

export interface PatchValidationResult {
  ok: boolean;
  errors: string[];
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqualJson(item, right[index]));
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined).sort();
    const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined).sort();
    if (!deepEqualJson(leftKeys, rightKeys)) return false;
    return leftKeys.every((key) => deepEqualJson(left[key], right[key]));
  }
  return false;
}

function managedByPlugin(entry: unknown): boolean {
  return isRecord(entry) && typeof entry.description === "string" && entry.description.includes("Managed by slp-room");
}

function providerEntries(config: unknown): UnknownRecord {
  if (!isRecord(config) || !isRecord(config.providers)) return {};
  return config.providers;
}

export function planConfigActivation(currentConfig: unknown, options: ActivationOptions): ActivationPlan {
  const catalog = buildSlpProviderCatalog({
    homeRoot: options.homeRoot,
    platform: options.platform ?? process.platform,
    familyModelDefaults: options.familyModelDefaults,
  }) as Record<string, SlpProviderProfile>;
  const currentProviders = providerEntries(currentConfig);
  const patchProviders: Record<string, unknown> = {};
  const diff: ActivationDiffEntry[] = [];
  const conflicts: ActivationConflict[] = [];
  const changedProviderIds: string[] = [];
  let added = 0;
  let updated = 0;
  let unchanged = 0;

  for (const providerId of SLP_PROVIDER_IDS) {
    const desired = catalog[providerId]!;
    const existing = currentProviders[providerId];
    if (existing !== undefined && !managedByPlugin(existing)) {
      conflicts.push({
        providerId,
        reason: `${providerId} already exists without the slp-room ownership marker and will not be overwritten.`,
      });
      diff.push({ providerId, type: "conflict" });
      continue;
    }
    if (existing === undefined) {
      patchProviders[providerId] = desired;
      changedProviderIds.push(providerId);
      diff.push({ providerId, type: "added" });
      added += 1;
    } else if (!deepEqualJson(existing, desired)) {
      patchProviders[providerId] = desired;
      changedProviderIds.push(providerId);
      diff.push({ providerId, type: "updated" });
      updated += 1;
    } else {
      diff.push({ providerId, type: "unchanged" });
      unchanged += 1;
    }
  }

  const baseProviderChanges: string[] = [];
  if (options.enableBaseCodexClaude === true) {
    for (const providerId of ["claude", "codex"] as const) {
      const existing = currentProviders[providerId];
      if (!isRecord(existing) || existing.enabled !== true) {
        patchProviders[providerId] = { enabled: true };
        baseProviderChanges.push(providerId);
        changedProviderIds.push(providerId);
        diff.push({ providerId, type: "base-enabled" });
      }
    }
  }

  return {
    targetProviderIds: [...SLP_PROVIDER_IDS],
    changedProviderIds,
    baseProviderChanges,
    patch: { providers: patchProviders },
    diff,
    conflicts,
    summary: { added, updated, unchanged, conflicts: conflicts.length },
    canApply: conflicts.length === 0,
  };
}

function validateJsonValue(value: unknown, path: string, errors: string[]): void {
  if (value === undefined) {
    errors.push(`${path} must not be undefined`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateJsonValue(item, `${path}[${index}]`, errors));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      validateJsonValue(item, `${path}.${key}`, errors);
    }
  }
}

function hasExactKeys(value: unknown, keys: readonly string[]): boolean {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  return deepEqualJson(actual, [...keys].sort());
}

const PROVIDER_OVERRIDE_KEYS = new Set([
  "extends",
  "label",
  "description",
  "command",
  "env",
  "options",
  "params",
  "models",
  "additionalModels",
  "disallowedTools",
  "paseoTools",
  "enabled",
  "order",
]);

function validateProviderOverride(value: UnknownRecord, providerId: string, errors: string[]): void {
  for (const key of Object.keys(value)) {
    if (!PROVIDER_OVERRIDE_KEYS.has(key)) {
      errors.push(`providers.${providerId}.${key} is not a Paseo provider override key`);
    }
  }
  const parsed = ProviderOverrideSchema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const suffix = issue.path.length > 0 ? `.${issue.path.join(".")}` : "";
      errors.push(`providers.${providerId}${suffix}: ${issue.message}`);
    }
  }

  const parsedId = parseSlpProviderId(providerId);
  if (!parsedId) return;
  const expectedExtends =
    parsedId.family === "codex" || parsedId.family === "claude" ? parsedId.family : "acp";
  if (value.extends !== expectedExtends) {
    errors.push(`providers.${providerId}.extends must be ${expectedExtends}`);
  }
  if (typeof value.label !== "string" || value.label.trim().length === 0) {
    errors.push(`providers.${providerId}.label must be a non-empty string`);
  }
  if (value.enabled !== true) {
    errors.push(`providers.${providerId}.enabled must be true`);
  }
  if (!isRecord(value.paseoTools) || value.paseoTools.enabled !== true) {
    errors.push(`providers.${providerId}.paseoTools.enabled must be true`);
  }

  const command = value.command;
  if (parsedId.family === "devin" && !deepEqualJson(command, ["devin", "acp"])) {
    errors.push(`providers.${providerId}.command must be ["devin", "acp"]`);
  }
  if (parsedId.family === "grok" && !deepEqualJson(command, ["grok", "agent", "stdio"])) {
    errors.push(`providers.${providerId}.command must be ["grok", "agent", "stdio"]`);
  }
  if ((parsedId.family === "codex" || parsedId.family === "claude") && command !== undefined) {
    errors.push(`providers.${providerId}.command must be omitted for a native family extension`);
  }
  if (!isRecord(value.env)) {
    errors.push(`providers.${providerId}.env must contain the isolated home overlay`);
  } else if (parsedId.family === "devin") {
    if (value.env.DEVIN_SESSIONS_DIR !== undefined || value.env.APPDATA !== undefined) {
      errors.push(`providers.${providerId}.env must not redirect devin session storage (breaks resume: the CLI resolves its store inconsistently)`);
    }
  } else {
    const expectedEnvKey =
      parsedId.family === "codex"
        ? "CODEX_HOME"
        : parsedId.family === "claude"
          ? "CLAUDE_CONFIG_DIR"
          : "GROK_HOME";
    if (typeof value.env[expectedEnvKey] !== "string" || value.env[expectedEnvKey].length === 0) {
      errors.push(`providers.${providerId}.env.${expectedEnvKey} must be a non-empty string`);
    }
  }
}

export function validateActivationPatch(patch: unknown): PatchValidationResult {
  const errors: string[] = [];
  if (!isRecord(patch)) {
    return { ok: false, errors: ["activation patch must be an object"] };
  }
  const keys = Object.keys(patch);
  for (const key of keys) {
    if (key !== "providers") errors.push(`unexpected activation patch key: ${key}`);
  }
  if (!isRecord(patch.providers)) {
    errors.push("activation patch providers must be an object");
  } else {
    for (const [providerId, value] of Object.entries(patch.providers)) {
      if (parseSlpProviderId(providerId)) {
        if (!isRecord(value)) {
          errors.push(`providers.${providerId} must be a provider object`);
          continue;
        }
        validateProviderOverride(value, providerId, errors);
      } else if (providerId === "codex" || providerId === "claude") {
        if (!hasExactKeys(value, ["enabled"]) || (value as UnknownRecord).enabled !== true) {
          errors.push(`providers.${providerId} may only be enabled explicitly with { enabled: true }`);
          continue;
        }
      } else {
        errors.push(`providers.${providerId} is outside plugin-owned slp-* activation scope`);
        continue;
      }
      validateJsonValue(value, `providers.${providerId}`, errors);
    }
  }
  return { ok: errors.length === 0, errors };
}

export interface NarrowConfigApi {
  config: {
    get(requestId?: string): Promise<{ requestId: string; config: unknown }>;
    patch(
      config: unknown,
      requestId?: string,
    ): Promise<{ requestId: string; config: unknown }>;
  };
}

export interface ActivationApplyResult {
  applied: boolean;
  noop: boolean;
  changedProviderIds: string[];
  errors: string[];
  plan: ActivationPlan;
  rollback: {
    strategy: "preflight-validation-and-idempotent-patch";
    notes: string[];
  };
}

function rollbackReport() {
  return {
    strategy: "preflight-validation-and-idempotent-patch" as const,
    notes: [
      "No provider files or credentials are written by the applier.",
      "Foreign provider entries are never included in the patch; collisions refuse before patch is called.",
      "Recovery is an idempotent reapply of the same validated patch or operator removal of exact plugin-owned slp-* entries through Paseo config tooling.",
    ],
  };
}

function hasRemovedKeys(existing: unknown, desired: unknown): boolean {
  if (!isRecord(existing) || !isRecord(desired)) return false;
  for (const key of Object.keys(existing)) {
    if (!(key in desired)) return true;
    if (hasRemovedKeys(existing[key], desired[key])) return true;
  }
  return false;
}

export interface ActivationConsentToggles {
  writeRoutingConfig: boolean;
  createHomes: boolean;
  enableProviders: boolean;
}

export interface ActivationMutationSet {
  config: { patch: unknown; resetProviderIds: string[] } | null;
  homes: string[] | null;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item));
  }
  if (isRecord(value)) {
    const sorted: UnknownRecord = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

export function computeResetProviderIds(
  currentConfig: unknown,
  plan: ActivationPlan,
  options: ActivationOptions,
): string[] {
  if (plan.changedProviderIds.length === 0) return [];
  const existingProviders = providerEntries(currentConfig);
  const catalog = buildSlpProviderCatalog({
    homeRoot: options.homeRoot,
    platform: options.platform ?? process.platform,
    familyModelDefaults: options.familyModelDefaults,
  });
  return plan.changedProviderIds.filter((providerId) => {
    const existing = existingProviders[providerId];
    return existing !== undefined && hasRemovedKeys(existing, catalog[providerId]);
  });
}

export function canonicalMutationSet(input: {
  plan: ActivationPlan;
  resetProviderIds: string[];
  providerHomes: string[];
  toggles: ActivationConsentToggles;
}): ActivationMutationSet {
  return {
    config: input.toggles.writeRoutingConfig
      ? { patch: input.plan.patch, resetProviderIds: [...input.resetProviderIds].sort() }
      : null,
    homes: input.toggles.createHomes ? [...input.providerHomes].sort() : null,
  };
}

export function hashMutationSet(mutationSet: ActivationMutationSet): string {
  return createHash("sha256").update(canonicalJson(mutationSet), "utf8").digest("hex");
}

export interface PreparedActivation {
  ok: boolean;
  noop: boolean;
  errors: string[];
  plan: ActivationPlan;
  resetProviderIds: string[];
  rollback: {
    strategy: "preflight-validation-and-idempotent-patch";
    notes: string[];
  };
}

export async function prepareConfigActivation(
  api: NarrowConfigApi,
  options: ActivationOptions,
): Promise<PreparedActivation> {
  const current = await api.config.get();
  const plan = planConfigActivation(current.config, options);
  if (!plan.canApply) {
    return {
      ok: false,
      noop: false,
      errors: plan.conflicts.map((conflict) => conflict.reason),
      plan,
      resetProviderIds: [],
      rollback: rollbackReport(),
    };
  }
  const validation = validateActivationPatch(plan.patch);
  if (!validation.ok) {
    return {
      ok: false,
      noop: false,
      errors: validation.errors,
      plan,
      resetProviderIds: [],
      rollback: rollbackReport(),
    };
  }
  if (plan.changedProviderIds.length === 0) {
    return {
      ok: true,
      noop: true,
      errors: [],
      plan,
      resetProviderIds: [],
      rollback: rollbackReport(),
    };
  }
  const resetProviderIds = computeResetProviderIds(current.config, plan, options);
  return {
    ok: true,
    noop: false,
    errors: [],
    plan,
    resetProviderIds,
    rollback: rollbackReport(),
  };
}

export async function commitConfigActivation(api: NarrowConfigApi, prepared: PreparedActivation): Promise<void> {
  if (!prepared.ok || prepared.noop) return;
  if (prepared.resetProviderIds.length > 0) {
    // The daemon config patch deep-merges records and cannot drop keys, so a shape
    // that omits stale keys (e.g. the devin storage redirection env) only takes
    // effect after the old entry is removed; the same patch then re-adds it whole.
    await api.config.patch({ removeProviders: prepared.resetProviderIds });
  }
  await api.config.patch(prepared.plan.patch);
}

export async function applyConfigActivation(
  api: NarrowConfigApi,
  options: ActivationOptions,
): Promise<ActivationApplyResult> {
  const prepared = await prepareConfigActivation(api, options);
  if (!prepared.ok || prepared.noop) {
    return {
      applied: false,
      noop: prepared.noop,
      changedProviderIds: [],
      errors: prepared.errors,
      plan: prepared.plan,
      rollback: prepared.rollback,
    };
  }
  await commitConfigActivation(api, prepared);
  return {
    applied: true,
    noop: false,
    changedProviderIds: [...prepared.plan.changedProviderIds],
    errors: [],
    plan: prepared.plan,
    rollback: prepared.rollback,
  };
}
