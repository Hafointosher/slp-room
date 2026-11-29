import type { RpcOutput } from "@getpaseo/plugin";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { slpStatusRpc } from "../shared/rpc.ts";

export interface Normalized<T> {
  value: T;
  issues: string[];
  recognized: boolean;
}

export type SupportStatus = "supported" | "unsupported" | "unknown" | "capability_gap";
export type ProviderCapabilityKey =
  | "roleInstructions"
  | "pluginTools"
  | "isolatedHome"
  | "delegationDisable"
  | "modesThinking";

export const PROVIDER_CAPABILITY_KEYS: readonly ProviderCapabilityKey[] = [
  "roleInstructions",
  "pluginTools",
  "isolatedHome",
  "delegationDisable",
  "modesThinking",
];

export const CORE_PROVIDER_FAMILIES = ["codex", "claude", "devin", "grok"] as const;

export interface EvidenceRefView {
  kind: string;
  ref: string;
  label: string | null;
  sha256: string | null;
}

export interface CapabilityGapView {
  id: string;
  family: string;
  capability: string;
  missingPrimitive: string;
  neededBy: string;
  ownerAction: string;
  status: "open" | "acknowledged" | "resolved" | "unknown";
  evidenceRefs: EvidenceRefView[];
  firstSeenAt: string | null;
  lastSeenAt: string | null;
}

export interface ProviderCapabilityRow {
  family: string;
  displayName: string;
  binaryVersion: string | null;
  providerType: string | null;
  providerId: string | null;
  capabilities: Record<ProviderCapabilityKey, SupportStatus>;
  evidenceRefs: EvidenceRefView[];
  notes: string[];
  gaps: CapabilityGapView[];
  missingProbe: boolean;
}

export interface ActivationView {
  state: "enabled" | "disabled" | "partial" | "unknown";
  enabled: boolean | null;
  summary: string | null;
  detail: string | null;
  updatedAt: string | null;
}

export interface DeskHealthView {
  state: "healthy" | "degraded" | "corrupt" | "unavailable" | "unknown";
  schemaVersion: number | null;
  lastSequence: number | null;
  eventLogHeadHash: string | null;
  counts: { key: string; count: number }[];
  issues: string[];
  message: string | null;
}

export interface AttentionItemView {
  id: string;
  title: string;
  summary: string;
  severity: "urgent" | "warning" | "info" | "unknown";
  state: string;
  trigger: string | null;
  actor: string | null;
  validation: "validated" | "unverified" | "unknown";
  quote: string | null;
  sourceRefs: EvidenceRefView[];
  createdAt: string | null;
  updatedAt: string | null;
}

export interface GateEvidenceView {
  status: string | null;
  outcome: string | null;
  exitCode: number | null;
  durationMs: number | null;
  evidenceRefs: EvidenceRefView[];
  error: string | null;
}

export interface MergeQueueItemView {
  id: string;
  lane: string;
  position: number | null;
  status: string;
  assignmentId: string | null;
  candidateId: string | null;
  candidateRevision: string | null;
  enqueuedBy: string | null;
  enqueuedAt: string | null;
  updatedAt: string | null;
  gate: GateEvidenceView;
  error: string | null;
}

export interface AcceptanceItemView {
  id: string;
  title: string;
  assignmentStatus: string;
  owner: string | null;
  scopeSummary: string | null;
  revision: number | null;
  candidateRevision: number | null;
  candidateStatus: string | null;
  candidateRef: string | null;
  verdictDecision: "accept" | "reject" | null;
  reviewVerdict: string | null;
  blockers: string[];
  evidenceRefs: EvidenceRefView[];
  updatedAt: string | null;
}

export interface SlpStatusView {
  workspaceId: string | null;
  workspacePath: string | null;
  activation: ActivationView;
  providers: ProviderCapabilityRow[];
  desk: DeskHealthView;
  attention: AttentionItemView[];
  mergeQueue: MergeQueueItemView[];
  capabilityGaps: CapabilityGapView[];
  /** UX-17 A4: true when operations truth is unavailable — the gaps array is then unknowable, never a genuine zero-recorded, and the rendering surface must say so instead of the empty-state copy. */
  capabilityGapsUnavailable: boolean;
  acceptance: AcceptanceItemView[];
  evidenceRefs: EvidenceRefView[];
  generatedAt: string | null;
  /** UX-10: whether a room was requested for this workspace per the wire truth; null when the wire does not say. Never defaults to false — absence of evidence is not evidence of absence. */
  roomRequested: boolean | null;
}

export interface ActivationPlanStepView {
  id: string;
  title: string;
  detail: string;
  status: string;
  requiresConsent: boolean;
  risk: string | null;
  commandPreview: string | null;
}

export interface ActivationConsentTogglesView {
  writeRoutingConfig: boolean;
  createHomes: boolean;
  enableProviders: boolean;
}

export interface ActivationPlanView {
  workspaceId: string | null;
  state: string;
  summary: string | null;
  canApply: boolean | null;
  steps: ActivationPlanStepView[];
  providers: ProviderCapabilityRow[];
  capabilityGaps: CapabilityGapView[];
  warnings: string[];
  planHash: string | null;
  consentToggles: ActivationConsentTogglesView | null;
}

export interface ActivationResultView {
  state: "success" | "partial" | "failed" | "unknown";
  summary: string;
  messages: string[];
  refusalCode: string | null;
}

interface CollectionEntry {
  key: string | null;
  value: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalarText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? redactText(trimmed) : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function booleanValue(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "yes", "enabled", "1"].includes(normalized)) return true;
    if (["false", "no", "disabled", "0"].includes(normalized)) return false;
  }
  return null;
}

function firstPresent(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function textFrom(record: Record<string, unknown>, keys: readonly string[]): string | null {
  return scalarText(firstPresent(record, keys));
}

function numberFrom(record: Record<string, unknown>, keys: readonly string[]): number | null {
  return numberValue(firstPresent(record, keys));
}

function booleanFrom(record: Record<string, unknown>, keys: readonly string[]): boolean | null {
  return booleanValue(firstPresent(record, keys));
}

function timeText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = value > 1_000_000_000_000 ? value : value > 1_000_000_000 ? value * 1000 : null;
    if (milliseconds === null) return String(value);
    return new Date(milliseconds).toISOString();
  }
  return scalarText(value);
}

function timeFrom(record: Record<string, unknown>, keys: readonly string[]): string | null {
  return timeText(firstPresent(record, keys));
}

function unwrapCollection(input: unknown, nestedKeys: readonly string[]): unknown {
  if (!isRecord(input)) return input;
  for (const key of nestedKeys) {
    const nested = input[key];
    if (Array.isArray(nested) || isRecord(nested)) return nested;
  }
  return input;
}

function collectionEntries(input: unknown, nestedKeys: readonly string[]): CollectionEntry[] {
  const value = unwrapCollection(input, nestedKeys);
  if (Array.isArray(value)) {
    return value.map((item) => ({ key: null, value: item }));
  }
  if (!isRecord(value)) return [];
  const entries: CollectionEntry[] = [];
  for (const [key, item] of Object.entries(value)) {
    if (isRecord(item)) entries.push({ key, value: item });
    else if (Array.isArray(item)) {
      for (const [index, nested] of item.entries()) {
        if (isRecord(nested)) entries.push({ key: `${key}[${index}]`, value: nested });
      }
    }
  }
  return entries;
}

function collectionLike(input: unknown, nestedKeys: readonly string[]): boolean {
  const value = unwrapCollection(input, nestedKeys);
  if (Array.isArray(value)) return true;
  if (!isRecord(value)) return false;
  return Object.values(value).some((item) => isRecord(item));
}

function normalizeStringList(input: unknown): string[] {
  const values = Array.isArray(input) ? input : input === undefined || input === null ? [] : [input];
  const output: string[] = [];
  for (const value of values) {
    if (isRecord(value)) {
      const text = textFrom(value, ["message", "summary", "detail", "warning", "error", "text", "reason"]);
      if (text) output.push(text);
      continue;
    }
    const text = scalarText(value);
    if (text) output.push(text);
  }
  return uniqueStrings(output);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function normalizeEvidenceRef(value: unknown, key: string | null, index: number): EvidenceRefView | null {
  if (typeof value === "string") {
    const ref = scalarText(value);
    return ref ? { kind: "other", ref, label: null, sha256: null } : null;
  }
  if (!isRecord(value)) return null;
  const ref = textFrom(value, ["ref", "path", "url", "id", "value", "artifact"]);
  if (!ref) return null;
  return {
    kind: textFrom(value, ["kind", "type"]) ?? "other",
    ref,
    label: textFrom(value, ["label", "title", "name"]) ?? key ?? `evidence-${index + 1}`,
    sha256: textFrom(value, ["sha256", "hash", "digest"]),
  };
}

export function normalizeEvidenceRefs(input: unknown): EvidenceRefView[] {
  if (input === undefined || input === null) return [];
  const entries = isRecord(input) && textFrom(input, ["ref", "path", "url", "id", "value", "artifact"])
    ? [{ key: null, value: input }]
    : collectionEntries(input, ["items", "refs", "evidenceRefs", "evidence"]);
  const output: EvidenceRefView[] = [];
  for (const [index, entry] of entries.entries()) {
    const normalized = normalizeEvidenceRef(entry.value, entry.key, index);
    if (normalized) output.push(normalized);
  }
  return dedupeEvidence(output);
}

function dedupeEvidence(refs: readonly EvidenceRefView[]): EvidenceRefView[] {
  const seen = new Set<string>();
  const output: EvidenceRefView[] = [];
  for (const ref of refs) {
    const key = `${ref.kind}\n${ref.ref}\n${ref.sha256 ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(ref);
  }
  return output;
}

function normalizeGapStatus(value: unknown): CapabilityGapView["status"] {
  const normalized = scalarText(value)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  if (normalized === "open") return "open";
  if (normalized === "acknowledged" || normalized === "acked") return "acknowledged";
  if (normalized === "resolved" || normalized === "closed") return "resolved";
  return "unknown";
}

function normalizeCapabilityGap(entry: CollectionEntry, index: number): CapabilityGapView | null {
  if (!isRecord(entry.value)) return null;
  const record = entry.value;
  const capability =
    textFrom(record, ["capability", "name", "title"]) ??
    textFrom(record, ["missingPrimitive", "missing primitive"]) ??
    `capability-${index + 1}`;
  return {
    id: textFrom(record, ["id", "gapId"]) ?? entry.key ?? `gap-${index + 1}`,
    family: normalizeFamilyName(textFrom(record, ["family", "provider", "providerFamily"]) ?? entry.key ?? "host"),
    capability,
    missingPrimitive: textFrom(record, ["missingPrimitive", "missing primitive", "missing"]) ?? capability,
    neededBy: textFrom(record, ["neededBy", "needed by", "requiredBy", "requirement"]) ?? "SLP room",
    ownerAction: textFrom(record, ["ownerAction", "owner action", "remediation", "action"]) ??
      "Cần probe hoặc quyết định của Human trước khi vận hành.",
    status: normalizeGapStatus(firstPresent(record, ["status", "state"])),
    evidenceRefs: normalizeEvidenceRefs(firstPresent(record, ["evidenceRefs", "evidence", "refs"])),
    firstSeenAt: timeFrom(record, ["firstSeenAt", "createdAt", "first_seen_at"]),
    lastSeenAt: timeFrom(record, ["lastSeenAt", "updatedAt", "last_seen_at"]),
  };
}

export function normalizeCapabilityGaps(input: unknown): Normalized<CapabilityGapView[]> {
  const nestedKeys = ["items", "gaps", "capabilityGaps", "capabilityGap"];
  const unwrapped = unwrapCollection(input, nestedKeys);
  const singleGap =
    isRecord(unwrapped) &&
    (firstPresent(unwrapped, ["capability", "missingPrimitive", "missing primitive"]) !== undefined ||
      scalarText(unwrapped.code) === "CAPABILITY_GAP");
  const entries = singleGap ? [{ key: null, value: unwrapped }] : collectionEntries(input, nestedKeys);
  const gaps: CapabilityGapView[] = [];
  const issues: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const gap = normalizeCapabilityGap(entry, index);
    if (gap) gaps.push(gap);
    else issues.push(`Một capability gap tại vị trí ${index + 1} không đúng dạng object.`);
  }
  gaps.sort((left, right) =>
    `${left.family}:${left.capability}`.localeCompare(`${right.family}:${right.capability}`),
  );
  return { value: gaps, issues, recognized: singleGap || collectionLike(input, nestedKeys) };
}

function normalizeFamilyName(value: string): string {
  const normalized = value.trim().toLowerCase();
  for (const family of CORE_PROVIDER_FAMILIES) {
    if (normalized.includes(family)) return family;
  }
  if (normalized.includes("host")) return "host";
  return normalized || "unknown";
}

function normalizeSupportStatus(value: unknown): SupportStatus | null {
  const normalized = scalarText(value)
    ?.toLowerCase()
    .replaceAll("-", "_")
    .replaceAll(" ", "_");
  if (!normalized) return null;
  if (["supported", "yes", "available", "pass", "passed", "enabled", "working", "proven"].includes(normalized)) {
    return "supported";
  }
  if (["unsupported", "no", "unavailable", "missing", "fail", "failed", "impossible"].includes(normalized)) {
    return "unsupported";
  }
  if (["capability_gap", "capabilitygap", "gap", "blocked"].includes(normalized)) return "capability_gap";
  return "unknown";
}

const CAPABILITY_ALIASES: Record<ProviderCapabilityKey, readonly string[]> = {
  roleInstructions: ["roleInstructions", "roleInstructionDelivery", "instructions", "systemPrompt", "promptInjection"],
  pluginTools: ["pluginTools", "tools", "agentTools", "mcpTools"],
  isolatedHome: ["isolatedHome", "homeIsolation", "providerHome", "home"],
  delegationDisable: ["delegationDisable", "nativeDelegationDisable", "delegation", "subagentDisable"],
  modesThinking: ["modesThinking", "modes", "thinking", "modelControls"],
};

function defaultCapabilities(): Record<ProviderCapabilityKey, SupportStatus> {
  return {
    roleInstructions: "unknown",
    pluginTools: "unknown",
    isolatedHome: "unknown",
    delegationDisable: "unknown",
    modesThinking: "unknown",
  };
}

function providerDisplayName(family: string): string {
  if (family === "codex") return "Codex";
  if (family === "claude") return "Claude";
  if (family === "devin") return "Devin";
  if (family === "grok") return "Grok";
  if (family === "host") return "Host";
  return family;
}

function mergeEvidence(left: readonly EvidenceRefView[], right: readonly EvidenceRefView[]): EvidenceRefView[] {
  return dedupeEvidence([...left, ...right]);
}

function normalizeProviderRow(
  entry: CollectionEntry,
  index: number,
  gaps: readonly CapabilityGapView[],
): ProviderCapabilityRow | null {
  if (!isRecord(entry.value)) return null;
  const record = entry.value;
  const family = normalizeFamilyName(
    textFrom(record, ["family", "provider", "providerFamily", "name"]) ?? entry.key ?? `provider-${index + 1}`,
  );
  const capabilitySource = isRecord(firstPresent(record, ["capabilities", "capability", "support", "matrix"]))
    ? (firstPresent(record, ["capabilities", "capability", "support", "matrix"]) as Record<string, unknown>)
    : record;
  const capabilities = defaultCapabilities();
  for (const key of PROVIDER_CAPABILITY_KEYS) {
    const aliases = CAPABILITY_ALIASES[key];
    capabilities[key] = normalizeSupportStatus(firstPresent(capabilitySource, aliases)) ?? "unknown";
  }
  const evidenceRefs = normalizeEvidenceRefs(firstPresent(record, ["evidenceRefs", "evidence", "probeEvidence", "refs"]));
  const notes = uniqueStrings([
    ...normalizeStringList(firstPresent(record, ["notes", "warnings", "limitations", "unknowns"])),
    ...(textFrom(record, ["note", "limitation", "warning"]) ? [textFrom(record, ["note", "limitation", "warning"]) as string] : []),
  ]);
  return {
    family,
    displayName: providerDisplayName(family),
    binaryVersion: textFrom(record, ["binaryVersion", "version", "cliVersion"]),
    providerType: textFrom(record, ["providerType", "paseoProviderType", "type", "kind"]),
    providerId: textFrom(record, ["providerId", "paseoProviderId", "id"]),
    capabilities,
    evidenceRefs,
    notes,
    gaps: gaps.filter((gap) => gap.family === family),
    missingProbe: false,
  };
}

function mergeProviderRows(left: ProviderCapabilityRow, right: ProviderCapabilityRow): ProviderCapabilityRow {
  const capabilities = defaultCapabilities();
  for (const key of PROVIDER_CAPABILITY_KEYS) {
    capabilities[key] = left.capabilities[key] !== "unknown" ? left.capabilities[key] : right.capabilities[key];
  }
  return {
    ...left,
    binaryVersion: left.binaryVersion ?? right.binaryVersion,
    providerType: left.providerType ?? right.providerType,
    providerId: left.providerId ?? right.providerId,
    capabilities,
    evidenceRefs: mergeEvidence(left.evidenceRefs, right.evidenceRefs),
    notes: uniqueStrings([...left.notes, ...right.notes]),
    gaps: dedupeGaps([...left.gaps, ...right.gaps]),
  };
}

function dedupeGaps(gaps: readonly CapabilityGapView[]): CapabilityGapView[] {
  const seen = new Set<string>();
  return gaps.filter((gap) => {
    if (seen.has(gap.id)) return false;
    seen.add(gap.id);
    return true;
  });
}

function missingProviderRow(family: string): ProviderCapabilityRow {
  return {
    family,
    displayName: providerDisplayName(family),
    binaryVersion: null,
    providerType: null,
    providerId: null,
    capabilities: defaultCapabilities(),
    evidenceRefs: [],
    notes: ["Chưa có dữ liệu probe cho provider này."],
    gaps: [],
    missingProbe: true,
  };
}

export function normalizeProviderMatrix(
  input: unknown,
  gapsInput: unknown,
): Normalized<ProviderCapabilityRow[]> {
  const nestedKeys = ["rows", "items", "providers", "matrix", "capabilities"];
  const entries = collectionEntries(input, nestedKeys);
  const gapsResult = normalizeCapabilityGaps(gapsInput);
  const byFamily = new Map<string, ProviderCapabilityRow>();
  const issues = [...gapsResult.issues];
  for (const [index, entry] of entries.entries()) {
    const row = normalizeProviderRow(entry, index, gapsResult.value);
    if (!row) {
      issues.push(`Một provider row tại vị trí ${index + 1} không đúng dạng object.`);
      continue;
    }
    const existing = byFamily.get(row.family);
    byFamily.set(row.family, existing ? mergeProviderRows(existing, row) : row);
  }
  const rows: ProviderCapabilityRow[] = [];
  for (const family of CORE_PROVIDER_FAMILIES) {
    const row = byFamily.get(family) ?? missingProviderRow(family);
    if (row.missingProbe) row.gaps = gapsResult.value.filter((gap) => gap.family === family);
    rows.push(row);
    byFamily.delete(family);
  }
  const extras = [...byFamily.values()].sort((left, right) => left.family.localeCompare(right.family));
  return {
    value: [...rows, ...extras],
    issues,
    recognized: collectionLike(input, nestedKeys),
  };
}

function normalizeActivationState(value: unknown, enabled: boolean | null): ActivationView["state"] {
  const normalized = scalarText(value)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  if (normalized === "enabled" || normalized === "active" || normalized === "ready") return "enabled";
  if (normalized === "disabled" || normalized === "inactive" || normalized === "off") return "disabled";
  if (normalized === "partial" || normalized === "partially_enabled" || normalized === "degraded") return "partial";
  if (enabled === true) return "enabled";
  if (enabled === false) return "disabled";
  return "unknown";
}

function normalizeDeskState(value: unknown): DeskHealthView["state"] | null {
  const normalized = scalarText(value)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  if (normalized === "healthy" || normalized === "ok" || normalized === "ready") return "healthy";
  if (normalized === "degraded" || normalized === "warning") return "degraded";
  if (normalized === "corrupt" || normalized === "corrupted" || normalized === "invalid") return "corrupt";
  if (normalized === "unavailable" || normalized === "missing" || normalized === "disabled") return "unavailable";
  return null;
}

const DESK_COUNT_KEYS = [
  "assignments",
  "candidates",
  "reviews",
  "verdicts",
  "handoffs",
  "incidents",
  "integrationAttempts",
  "mergeQueue",
  "capabilityGaps",
] as const;

function collectionCount(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (!isRecord(value)) return null;
  const entries = Object.values(value).filter((item) => isRecord(item));
  return entries.length > 0 || Object.keys(value).length === 0 ? entries.length : null;
}

function normalizeDeskHealth(input: unknown, snapshot: unknown): Normalized<DeskHealthView> {
  const record = isRecord(input) ? input : null;
  const snapshotRecord = isRecord(snapshot) ? snapshot : null;
  const countsRecord = record && isRecord(record.counts) ? record.counts : null;
  const counts: { key: string; count: number }[] = [];
  for (const key of DESK_COUNT_KEYS) {
    const direct = countsRecord ? numberValue(countsRecord[key]) : null;
    const count = direct ?? collectionCount(snapshotRecord?.[key] ?? record?.[key]);
    if (count !== null) counts.push({ key, count });
  }
  const errorValue = record ? firstPresent(record, ["error"]) : undefined;
  const issues = uniqueStrings([
    ...normalizeStringList(errorValue),
    ...normalizeStringList(record ? firstPresent(record, ["issues", "errors", "warnings"]) : undefined),
    ...normalizeStringList(snapshotRecord ? firstPresent(snapshotRecord, ["issues", "errors", "warnings"]) : undefined),
  ]);
  const explicit = record
    ? normalizeDeskState(firstPresent(record, ["state", "status", "health"]))
    : null;
  const deskExists = record ? booleanFrom(record, ["deskExists", "exists"]) : null;
  const open = record ? booleanFrom(record, ["open"]) : null;
  const inferred = !record
    ? null
    : errorValue !== undefined
      ? "corrupt"
      : deskExists === false
        ? "unavailable"
        : open === false
          ? "degraded"
          : issues.length > 0
            ? "degraded"
            : "healthy";
  const recognized = record !== null || snapshotRecord !== null;
  return {
    value: {
      state: explicit ?? inferred ?? (!recognized ? "unknown" : "healthy"),
      schemaVersion:
        (record ? numberFrom(record, ["schemaVersion", "version"]) : null) ??
        (snapshotRecord ? numberFrom(snapshotRecord, ["schemaVersion", "version"]) : null),
      lastSequence:
        (record ? numberFrom(record, ["lastSequence", "sequence", "lastSeq"]) : null) ??
        (snapshotRecord ? numberFrom(snapshotRecord, ["lastSequence", "sequence", "lastSeq"]) : null),
      eventLogHeadHash:
        (record ? textFrom(record, ["eventLogHeadHash", "headHash", "logHeadHash"]) : null) ??
        (snapshotRecord ? textFrom(snapshotRecord, ["eventLogHeadHash", "headHash", "logHeadHash"]) : null),
      counts,
      issues,
      message: record ? textFrom(record, ["message", "summary", "detail"]) : null,
    },
    issues: [],
    recognized,
  };
}

function normalizeAttentionSeverity(value: unknown): AttentionItemView["severity"] {
  const normalized = scalarText(value)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  if (["urgent", "critical", "destructive", "danger"].includes(normalized ?? "")) return "urgent";
  if (["warning", "report", "permission", "blocked", "human_needed"].includes(normalized ?? "")) return "warning";
  if (["info", "log", "acceptance", "noise"].includes(normalized ?? "")) return "info";
  return "unknown";
}

function normalizeValidation(value: unknown): AttentionItemView["validation"] {
  const normalized = scalarText(value)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  if (["validated", "verified", "watcher_validated", "watcher_verified"].includes(normalized ?? "")) return "validated";
  if (["unverified", "direct", "direct_unverified", "unvalidated", "partial"].includes(normalized ?? "")) return "unverified";
  return "unknown";
}

function firstLine(text: string, maxLength: number): string {
  const line = text.split(/\r?\n/, 1)[0] ?? text;
  return line.length <= maxLength ? line : `${line.slice(0, maxLength - 1)}…`;
}

function normalizeAttentionItem(entry: CollectionEntry, index: number): AttentionItemView | null {
  if (!isRecord(entry.value)) return null;
  const envelope = entry.value;
  const nestedItem = isRecord(envelope.item) ? envelope.item : null;
  const record: Record<string, unknown> = nestedItem
    ? {
        ...nestedItem,
        id: firstPresent(envelope, ["id", "fingerprint"]) ?? firstPresent(nestedItem, ["id", "fingerprint"]),
        validation: firstPresent(envelope, ["mode", "validation", "verification"]),
        evidenceRefs: firstPresent(envelope, ["evidenceRefs", "refs"]) ?? firstPresent(nestedItem, ["evidenceRefs", "refs"]),
        quote: firstPresent(envelope, ["quote", "quotes"]) ?? firstPresent(nestedItem, ["quote"]),
        createdAt: firstPresent(envelope, ["at", "createdAt", "flushedAt"]) ?? firstPresent(nestedItem, ["createdAt", "at"]),
      }
    : envelope;
  const doorbell = isRecord(record.doorbell) ? record.doorbell : null;
  const details = normalizeStringList(firstPresent(record, ["details"]));
  const events = doorbell && isRecord(doorbell.events)
    ? Object.entries(doorbell.events)
        .map(([event, count]) => `${event}${numberValue(count) && numberValue(count)!== 1 ? ` ×${numberValue(count)}` : ""}`)
        .join(", ")
    : null;
  const explicitValidation = firstPresent(record, ["validation", "validationState", "verification", "coverage", "mode"]);
  const verified = booleanFrom(record, ["verified"]);
  const validation = verified === false
    ? "unverified"
    : verified === true
      ? "validated"
      : normalizeValidation(explicitValidation);
  const directUnverified = scalarText(record.kind) === "direct-doorbell" || scalarText(record.mode) === "direct-unverified";
  const severity = normalizeAttentionSeverity(firstPresent(record, ["severity", "class", "classification", "level"]));
  const summary =
    textFrom(record, ["summary", "message", "detail", "description", "title"]) ??
    textFrom(record, ["quote", "evidenceQuote", "excerpt"]) ??
    (details.length > 0 ? details.join("\n") : null) ??
    (events ? `Doorbell trực tiếp: ${events}` : null) ??
    "Attention item không có summary.";
  const quoteValue = firstPresent(record, ["quote", "evidenceQuote", "excerpt"]);
  const quote = scalarText(quoteValue) ??
    (Array.isArray(quoteValue)
      ? quoteValue
          .map((item) => (isRecord(item) ? textFrom(item, ["text", "quote"]) : scalarText(item)))
          .filter((item): item is string => item !== null)
          .join("\n")
      : null) ??
    (details.length > 0 ? details.join("\n") : null);
  const trigger = directUnverified
    ? events ?? textFrom(record, ["trigger", "type", "kind"])
    : textFrom(record, ["trigger", "type", "kind"]) ?? events;
  return {
    id: textFrom(record, ["id", "incidentId", "fingerprint"]) ?? entry.key ?? `attention-${index + 1}`,
    title: textFrom(record, ["title", "trigger", "type"]) ?? (trigger ? firstLine(trigger, 96) : firstLine(summary, 96)),
    summary,
    severity: severity === "unknown" && directUnverified ? "warning" : severity,
    state: textFrom(record, ["state", "status", "mode"]) ?? "open",
    trigger,
    actor: textFrom(record, ["actor", "agent", "agentId", "createdBy"]) ??
      (doorbell ? textFrom(doorbell, ["agentId", "agent"]) : null),
    validation,
    quote,
    sourceRefs: normalizeEvidenceRefs(firstPresent(record, ["sourceRefs", "evidenceRefs", "refs", "sources"])),
    createdAt: timeFrom(record, ["createdAt", "at", "timestamp", "flushedAt"]),
    updatedAt: timeFrom(record, ["updatedAt", "lastSeenAt"]),
  };
}

function attentionRank(item: AttentionItemView): number {
  if (item.severity === "urgent") return 0;
  if (item.severity === "warning") return 1;
  if (item.severity === "info") return 2;
  return 3;
}

function attentionCollectionEntries(input: unknown): { entries: CollectionEntry[]; recognized: boolean } {
  if (isRecord(input)) {
    const keys = ["items", "attention", "incidents", "directDispatches", "reportBatches", "entries"];
    const present = keys.some((key) => input[key] !== undefined && input[key] !== null);
    if (present) {
      const entries: CollectionEntry[] = [];
      for (const key of keys) {
        if (key !== "reportBatches") {
          entries.push(...collectionEntries(input[key], ["items", "entries", "attention"]));
          continue;
        }
        for (const batchEntry of collectionEntries(input[key], ["items", "entries"])) {
          if (!isRecord(batchEntry.value) || batchEntry.value.items === undefined) {
            entries.push(batchEntry);
            continue;
          }
          for (const itemEntry of collectionEntries(batchEntry.value.items, ["items", "entries"])) {
            entries.push({
              key: itemEntry.key,
              value: isRecord(itemEntry.value)
                ? {
                    ...itemEntry.value,
                    evidenceRefs: firstPresent(itemEntry.value, ["evidenceRefs", "refs"]) ?? batchEntry.value.evidenceRefs,
                    quote: firstPresent(itemEntry.value, ["quote", "quotes"]) ?? batchEntry.value.quotes,
                    createdAt: firstPresent(itemEntry.value, ["createdAt", "at"]) ?? batchEntry.value.flushedAt,
                    validation: firstPresent(itemEntry.value, ["validation", "mode"]) ?? batchEntry.value.mode,
                  }
                : itemEntry.value,
            });
          }
        }
      }
      return { entries, recognized: true };
    }
  }
  const nestedKeys = ["items", "attention", "incidents", "entries"];
  return { entries: collectionEntries(input, nestedKeys), recognized: collectionLike(input, nestedKeys) };
}

export function normalizeAttentionList(input: unknown): Normalized<AttentionItemView[]> {
  const { entries, recognized } = attentionCollectionEntries(input);
  const items: AttentionItemView[] = [];
  const issues: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const item = normalizeAttentionItem(entry, index);
    if (item) items.push(item);
    else issues.push(`Một attention item tại vị trí ${index + 1} không đúng dạng object.`);
  }
  items.sort((left, right) => {
    const rank = attentionRank(left) - attentionRank(right);
    if (rank !== 0) return rank;
    return (right.createdAt ?? "").localeCompare(left.createdAt ?? "");
  });
  return { value: items, issues, recognized };
}

function gateOutputEvidenceRefs(source: Record<string, unknown> | null): EvidenceRefView[] {
  if (!source) return [];
  const refs: EvidenceRefView[] = [];
  for (const stream of ["stdout", "stderr"] as const) {
    const output = source[stream];
    if (!isRecord(output)) continue;
    const ref = textFrom(output, ["artifactRef"]);
    if (!ref) continue;
    refs.push({
      kind: "gate-output",
      ref,
      label: stream,
      sha256: textFrom(output, ["sha256"]),
    });
  }
  return refs;
}

function normalizeGate(record: Record<string, unknown>, attempts: readonly Record<string, unknown>[]): GateEvidenceView {
  const explicitGateValue = firstPresent(record, ["gateEvidence", "gateResult", "latestGate"]);
  const explicitGate = isRecord(explicitGateValue) ? explicitGateValue : null;
  const legacyGate = isRecord(record.gate) ? record.gate : null;
  const legacyGateIsEvidence = legacyGate !== null &&
    ["outcome", "result", "verdict", "stdout", "stderr", "evidenceRefs", "exitCode"].some((key) => legacyGate[key] !== undefined);
  const itemId = textFrom(record, ["id", "queueItemId"]);
  const matchingAttempt = itemId
    ? attempts.find((attempt) => textFrom(attempt, ["queueItemId", "itemId"]) === itemId)
    : undefined;
  const source = explicitGate ?? matchingAttempt ?? (legacyGateIsEvidence ? legacyGate : null);
  return {
    status: source ? textFrom(source, ["status", "state"]) : null,
    outcome: source ? textFrom(source, ["outcome", "result", "verdict"]) : null,
    exitCode: source ? numberFrom(source, ["exitCode", "exit_code", "code"]) : null,
    durationMs: source ? numberFrom(source, ["durationMs", "duration_ms", "elapsedMs"]) : null,
    evidenceRefs: dedupeEvidence([
      ...normalizeEvidenceRefs(
        firstPresent(record, ["gateEvidenceRefs", "evidenceRefs"]) ??
          (source ? firstPresent(source, ["gateEvidenceRefs", "evidenceRefs", "evidence"]) : undefined),
      ),
      ...gateOutputEvidenceRefs(source),
    ]),
    error: source ? textFrom(source, ["error", "failure", "message"]) : null,
  };
}

function normalizeMergeItem(
  entry: CollectionEntry,
  index: number,
  attempts: readonly Record<string, unknown>[],
): MergeQueueItemView | null {
  if (!isRecord(entry.value)) return null;
  const record = entry.value;
  return {
    id: textFrom(record, ["id", "queueItemId"]) ?? entry.key ?? `queue-${index + 1}`,
    lane: textFrom(record, ["lane", "branch", "targetLane"]) ?? "unknown",
    position: numberFrom(record, ["position", "index", "sequence"]),
    status: textFrom(record, ["status", "state"]) ?? "unknown",
    assignmentId: textFrom(record, ["assignmentId", "assignment"]),
    candidateId: textFrom(record, ["candidateId", "candidate"]),
    candidateRevision: textFrom(record, ["candidateRevision", "revision"]),
    enqueuedBy: textFrom(record, ["enqueuedBy", "createdBy", "actor"]) ??
      (isRecord(record.admission) ? textFrom(record.admission, ["actorId", "actor"]) : null),
    enqueuedAt: timeFrom(record, ["enqueuedAt", "createdAt"]),
    updatedAt: timeFrom(record, ["updatedAt", "finishedAt"]),
    gate: normalizeGate(record, attempts),
    error: textFrom(record, ["error", "failure"]) ??
      (isRecord(record.mergeRecord) ? textFrom(record.mergeRecord, ["message"]) : null) ??
      (isRecord(record.interruption) ? textFrom(record.interruption, ["reason"]) : null),
  };
}

function mergeSortValue(item: MergeQueueItemView): number {
  return item.position ?? Number.MAX_SAFE_INTEGER;
}

export function normalizeMergeQueueStatus(input: unknown, attemptsInput?: unknown): Normalized<MergeQueueItemView[]> {
  const nestedKeys = ["items", "queue", "mergeQueue", "lanes"];
  const record = isRecord(input) ? input : null;
  const attemptsRaw = attemptsInput ?? (record ? firstPresent(record, ["attempts", "integrationAttempts"]) : undefined);
  const attempts = collectionEntries(attemptsRaw, ["items", "attempts", "integrationAttempts"])
    .map((entry) => entry.value)
    .filter(isRecord);
  const hasAdapterShape = record !== null &&
    (record.integrationStore !== undefined || record.deskItems !== undefined || record.workspace !== undefined);
  const entries = hasAdapterShape
    ? [
        ...collectionEntries(isRecord(record.integrationStore) ? record.integrationStore.items : undefined, ["items"]),
        ...collectionEntries(record.deskItems, ["items", "entries"]),
        ...collectionEntries(firstPresent(record, ["items", "queue", "mergeQueue"]), nestedKeys),
      ]
    : collectionEntries(input, nestedKeys);
  const items: MergeQueueItemView[] = [];
  const seenIds = new Set<string>();
  const issues: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const item = normalizeMergeItem(entry, index, attempts);
    if (item) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        items.push(item);
      }
    } else issues.push(`Một merge queue item tại vị trí ${index + 1} không đúng dạng object.`);
  }
  if (hasAdapterShape && isRecord(record.integrationStore) && record.integrationStore.error) {
    issues.push(...normalizeStringList(record.integrationStore.error));
  }
  items.sort((left, right) => {
    const lane = left.lane.localeCompare(right.lane);
    if (lane !== 0) return lane;
    return mergeSortValue(left) - mergeSortValue(right);
  });
  return { value: items, issues: uniqueStrings(issues), recognized: hasAdapterShape || collectionLike(input, nestedKeys) };
}

interface CandidateFact {
  id: string;
  assignmentId: string | null;
  revision: number | null;
  status: string | null;
  ref: string | null;
  evidenceRefs: EvidenceRefView[];
  createdAt: string | null;
}

interface ReviewFact {
  candidateId: string | null;
  verdict: string | null;
  createdAt: string | null;
  evidenceRefs: EvidenceRefView[];
}

interface VerdictFact {
  candidateId: string | null;
  decision: "accept" | "reject" | null;
  createdAt: string | null;
  evidenceRefs: EvidenceRefView[];
}

function candidateFacts(input: unknown): CandidateFact[] {
  return collectionEntries(input, ["items", "candidates"])
    .map((entry) => ({ entry, record: entry.value }))
    .filter((item): item is { entry: CollectionEntry; record: Record<string, unknown> } => isRecord(item.record))
    .map(({ entry, record }, index) => ({
      id: textFrom(record, ["id", "candidateId"]) ?? entry.key ?? `candidate-${index + 1}`,
      assignmentId: textFrom(record, ["assignmentId", "assignment"]),
      revision: numberFrom(record, ["revision", "candidateRevision"]),
      status: textFrom(record, ["status", "state"]),
      ref: textFrom(record, ["commitSha", "snapshotSha", "ref", "revisionRef"]),
      evidenceRefs: normalizeEvidenceRefs(firstPresent(record, ["evidenceRefs", "evidence"])),
      createdAt: timeFrom(record, ["createdAt", "at"]),
    }));
}

function reviewFacts(input: unknown): ReviewFact[] {
  return collectionEntries(input, ["items", "reviews"])
    .map((entry) => entry.value)
    .filter(isRecord)
    .map((record) => ({
      candidateId: textFrom(record, ["candidateId", "candidate"]),
      verdict: textFrom(record, ["verdict", "decision"]),
      createdAt: timeFrom(record, ["createdAt", "at"]),
      evidenceRefs: normalizeEvidenceRefs(firstPresent(record, ["evidenceRefs", "evidence"])),
    }));
}

function verdictFacts(input: unknown): VerdictFact[] {
  return collectionEntries(input, ["items", "verdicts"])
    .map((entry) => entry.value)
    .filter(isRecord)
    .map((record) => {
      const decision = textFrom(record, ["decision", "verdict"]);
      return {
        candidateId: textFrom(record, ["candidateId", "candidate"]),
        decision: decision === "accept" || decision === "reject" ? decision : null,
        createdAt: timeFrom(record, ["createdAt", "at"]),
        evidenceRefs: normalizeEvidenceRefs(firstPresent(record, ["inspectionEvidenceRefs", "evidenceRefs", "evidence"])),
      };
    });
}

function latestByCreatedAt<T extends { createdAt: string | null }>(items: readonly T[]): T | null {
  let latest: T | null = null;
  for (const item of items) {
    if (!latest || (item.createdAt ?? "") > (latest.createdAt ?? "")) latest = item;
  }
  return latest;
}

function ownerSummary(value: unknown): string | null {
  if (!isRecord(value)) return scalarText(value);
  const agent = textFrom(value, ["agentId", "id", "agent"]);
  const role = textFrom(value, ["role"]);
  if (agent && role) return `${role}:${agent}`;
  return agent ?? role;
}

function scopeSummary(value: unknown): string | null {
  if (!isRecord(value)) return scalarText(value);
  const paths = firstPresent(value, ["paths", "scopePaths"]);
  if (Array.isArray(paths)) {
    const rendered = paths.map((path) => scalarText(path)).filter((path): path is string => path !== null);
    if (rendered.length > 0) return rendered.slice(0, 4).join(", ") + (rendered.length > 4 ? ` +${rendered.length - 4}` : "");
  }
  return textFrom(value, ["worktree", "summary"]);
}

function blockerSummaries(input: unknown, assignmentId: string): string[] {
  const output: string[] = [];
  for (const entry of collectionEntries(input, ["items", "handoffs"])) {
    if (!isRecord(entry.value)) continue;
    if (textFrom(entry.value, ["assignmentId", "assignment"]) !== assignmentId) continue;
    const type = textFrom(entry.value, ["type", "kind"]);
    if (!type || !["blocked", "reopen", "dependency"].includes(type)) continue;
    output.push(textFrom(entry.value, ["summary", "message", "detail"]) ?? type);
  }
  return uniqueStrings(output);
}

export function normalizeAcceptance(
  assignmentsInput: unknown,
  candidatesInput: unknown,
  reviewsInput: unknown,
  verdictsInput: unknown,
  handoffsInput: unknown,
): Normalized<AcceptanceItemView[]> {
  const nestedKeys = ["items", "assignments"];
  const entries = collectionEntries(assignmentsInput, nestedKeys);
  const candidates = candidateFacts(candidatesInput);
  const reviews = reviewFacts(reviewsInput);
  const verdicts = verdictFacts(verdictsInput);
  const items: AcceptanceItemView[] = [];
  const issues: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry.value)) {
      issues.push(`Một assignment tại vị trí ${index + 1} không đúng dạng object.`);
      continue;
    }
    const record = entry.value;
    const id = textFrom(record, ["id", "assignmentId"]) ?? entry.key ?? `assignment-${index + 1}`;
    const assignmentRevision = numberFrom(record, ["revision"]);
    const declaredCandidateRevision = numberFrom(record, ["candidateRev", "candidateRevision"]);
    const matchingCandidates = candidates.filter((candidate) => candidate.assignmentId === id);
    const pinnedCandidate =
      matchingCandidates.find((candidate) =>
        declaredCandidateRevision !== null && candidate.revision === declaredCandidateRevision,
      ) ?? null;
    const candidate = pinnedCandidate ?? latestByCreatedAt(matchingCandidates);
    const review = candidate
      ? latestByCreatedAt(reviews.filter((item) => item.candidateId === candidate.id))
      : null;
    const verdict = candidate
      ? latestByCreatedAt(verdicts.filter((item) => item.candidateId === candidate.id))
      : null;
    items.push({
      id,
      title: textFrom(record, ["title", "summary", "goal"]) ?? id,
      assignmentStatus: textFrom(record, ["status", "state"]) ?? "unknown",
      owner: ownerSummary(firstPresent(record, ["owner", "assignee"])),
      scopeSummary: scopeSummary(firstPresent(record, ["scope"])),
      revision: assignmentRevision,
      candidateRevision: declaredCandidateRevision ?? candidate?.revision ?? null,
      candidateStatus: candidate?.status ?? null,
      candidateRef: candidate?.ref ?? null,
      verdictDecision: verdict?.decision ?? null,
      reviewVerdict: review?.verdict ?? null,
      blockers: blockerSummaries(handoffsInput, id),
      evidenceRefs: dedupeEvidence([
        ...(candidate?.evidenceRefs ?? []),
        ...(review?.evidenceRefs ?? []),
        ...(verdict?.evidenceRefs ?? []),
      ]),
      updatedAt: timeFrom(record, ["updatedAt", "createdAt"]),
    });
  }
  items.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  return { value: items, issues, recognized: collectionLike(assignmentsInput, nestedKeys) };
}

function collectEvidence(input: {
  providers: readonly ProviderCapabilityRow[];
  attention: readonly AttentionItemView[];
  mergeQueue: readonly MergeQueueItemView[];
  capabilityGaps: readonly CapabilityGapView[];
  acceptance: readonly AcceptanceItemView[];
  explicit: readonly EvidenceRefView[];
}): EvidenceRefView[] {
  return dedupeEvidence([
    ...input.explicit,
    ...input.providers.flatMap((row) => row.evidenceRefs),
    ...input.attention.flatMap((item) => item.sourceRefs),
    ...input.mergeQueue.flatMap((item) => item.gate.evidenceRefs),
    ...input.capabilityGaps.flatMap((gap) => gap.evidenceRefs),
    ...input.acceptance.flatMap((item) => item.evidenceRefs),
  ]);
}

function emptyActivation(): ActivationView {
  return { state: "unknown", enabled: null, summary: null, detail: null, updatedAt: null };
}

function emptyDesk(): DeskHealthView {
  return {
    state: "unknown",
    schemaVersion: null,
    lastSequence: null,
    eventLogHeadHash: null,
    counts: [],
    issues: [],
    message: null,
  };
}

export function createEmptySlpStatus(): SlpStatusView {
  return {
    workspaceId: null,
    workspacePath: null,
    activation: emptyActivation(),
    providers: CORE_PROVIDER_FAMILIES.map((family) => missingProviderRow(family)),
    desk: emptyDesk(),
    attention: [],
    mergeQueue: [],
    capabilityGaps: [],
    capabilityGapsUnavailable: false,
    acceptance: [],
    evidenceRefs: [],
    generatedAt: null,
    roomRequested: null,
  };
}

/**
 * UX-17 A3: the selected workspace record is exactly the wire's
 * selectedWorkspace — or nothing. The pre-UX-17 fallback matched (with the
 * wrong nesting) or outright returned the first registry entry, so a
 * resolution failure rendered ANOTHER workspace's truth under this
 * workspace's name. Borrowed truth is worse than unknown: elimination, not
 * correction — there is no legitimate fallback because the modern wire
 * carries the selection explicitly.
 */
function selectWorkspaceRecord(root: Record<string, unknown>): Record<string, unknown> | null {
  const selected = root.selectedWorkspace;
  if (isRecord(selected)) return selected;
  return null;
}

function hasDeskStatusShape(record: Record<string, unknown>): boolean {
  return ["deskExists", "protocolExists", "counts", "lastSequence", "workspaceCwd"].some((key) => record[key] !== undefined);
}

export function normalizeSlpStatus(payload: unknown): Normalized<SlpStatusView> {
  const issues: string[] = [];
  if (!isRecord(payload)) {
    return {
      value: {
        workspaceId: null,
        workspacePath: null,
        activation: emptyActivation(),
        providers: CORE_PROVIDER_FAMILIES.map((family) => missingProviderRow(family)),
        desk: emptyDesk(),
        attention: [],
        mergeQueue: [],
        capabilityGaps: [],
        capabilityGapsUnavailable: false,
        acceptance: [],
        evidenceRefs: [],
        generatedAt: null,
        roomRequested: null,
      },
      issues: ["RPC slp_status không trả về object; client không thể diễn giải trạng thái."],
      recognized: false,
    };
  }

  const root = payload;
  const workspaceRecord = selectWorkspaceRecord(root);
  const workspaceSnapshot = workspaceRecord && isRecord(workspaceRecord.snapshot) ? workspaceRecord.snapshot : null;
  const snapshot = firstPresent(root, ["snapshot", "deskSnapshot", "ledger"]) ?? workspaceSnapshot;
  const workspaceDesk = workspaceRecord
    ? firstPresent(workspaceRecord, ["deskHealth", "desk", "health"]) ??
      (hasDeskStatusShape(workspaceRecord) ? workspaceRecord : undefined)
    : undefined;
  const deskInput = firstPresent(root, ["deskHealth", "desk", "health"]) ?? workspaceDesk ?? snapshot;
  const activationInput = firstPresent(root, ["activation", "activationStatus", "room"]);
  const activationRecord = isRecord(activationInput) ? activationInput : null;
  const enabled = booleanFrom(root, ["enabled", "active"]) ??
    (workspaceRecord ? booleanFrom(workspaceRecord, ["enabled", "active"]) : null) ??
    (activationRecord ? booleanFrom(activationRecord, ["enabled", "active"]) : null);
  // UX-17 A4: the modern wire transports desk capability gaps inside the
  // per-workspace operations truth section. The lookup prefers it there;
  // legacy root/snapshot shapes stay readable.
  const operationsRecord = workspaceRecord && isRecord(workspaceRecord.operations) ? workspaceRecord.operations : null;
  const gapsInput = firstPresent(root, ["capabilityGaps", "gaps"]) ??
    (operationsRecord ? firstPresent(operationsRecord, ["capabilityGaps"]) : undefined) ??
    (workspaceRecord ? firstPresent(workspaceRecord, ["capabilityGaps", "gaps"]) : undefined) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["capabilityGaps", "gaps"]) : undefined);
  const gaps = normalizeCapabilityGaps(gapsInput);
  const providersInput = firstPresent(root, ["providers", "providerMatrix", "providerCapabilities", "capabilityMatrix"]) ??
    (workspaceRecord ? firstPresent(workspaceRecord, ["providers", "providerMatrix", "providerCapabilities", "capabilityMatrix"]) : undefined);
  const providers = normalizeProviderMatrix(providersInput, gapsInput);
  const desk = normalizeDeskHealth(deskInput, snapshot);
  const attentionInput = firstPresent(root, ["attention", "attentionItems", "incidents", "directDispatches"]) ??
    (workspaceRecord ? firstPresent(workspaceRecord, ["attention", "attentionItems", "incidents", "directDispatches"]) : undefined) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["incidents"]) : undefined);
  const attention = normalizeAttentionList(attentionInput);
  const mergeInput = firstPresent(root, ["mergeQueue", "integrationQueue", "queue"]) ??
    (workspaceRecord ? firstPresent(workspaceRecord, ["mergeQueue", "integrationQueue", "queue"]) : undefined) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["mergeQueue"]) : undefined);
  const attemptsInput = firstPresent(root, ["integrationAttempts", "attempts"]) ??
    (workspaceRecord ? firstPresent(workspaceRecord, ["integrationAttempts", "attempts"]) : undefined) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["integrationAttempts"]) : undefined);
  const mergeQueue = normalizeMergeQueueStatus(mergeInput, attemptsInput);
  const assignmentsInput = firstPresent(root, ["assignments", "assignmentList"]) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["assignments"]) : undefined);
  const candidatesInput = firstPresent(root, ["candidates"]) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["candidates"]) : undefined);
  const reviewsInput = firstPresent(root, ["reviews"]) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["reviews"]) : undefined);
  const verdictsInput = firstPresent(root, ["verdicts"]) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["verdicts"]) : undefined);
  const handoffsInput = firstPresent(root, ["handoffs"]) ??
    (isRecord(snapshot) ? firstPresent(snapshot, ["handoffs"]) : undefined);
  const acceptance = normalizeAcceptance(assignmentsInput, candidatesInput, reviewsInput, verdictsInput, handoffsInput);
  const explicitEvidence = normalizeEvidenceRefs(firstPresent(root, ["evidence", "evidenceRefs", "probeEvidence"]));
  const activation: ActivationView = {
    state: normalizeActivationState(
      firstPresent(root, ["activationState", "state", "status"]) ??
        (activationRecord ? firstPresent(activationRecord, ["state", "status"]) : undefined),
      enabled,
    ),
    enabled,
    summary: textFrom(root, ["activationSummary", "summary"]) ??
      (activationRecord ? textFrom(activationRecord, ["summary", "message"]) : null),
    detail: activationRecord ? textFrom(activationRecord, ["detail", "description", "reason", "message"]) : null,
    updatedAt: timeFrom(root, ["updatedAt", "generatedAt"]) ??
      (activationRecord ? timeFrom(activationRecord, ["updatedAt", "at"]) : null),
  };

  issues.push(...providers.issues, ...desk.issues, ...attention.issues, ...mergeQueue.issues, ...acceptance.issues, ...gaps.issues);
  // UX-17 A3: a typed resolution failure surfaces as an honest note with the
  // failure detail — the operator sees why the selection is unknown, and no
  // borrowed row ever fills the silence.
  if (isRecord(root.selectionError)) {
    const detail = textFrom(root.selectionError, ["message"]) ?? "resolution failed";
    issues.push(`Không resolve được workspace đã chọn: ${detail}`);
  }
  // UX-17 A4: unavailable operations means gap truth is unknowable — the
  // empty state never carries a false zero-recorded claim alone.
  if (operationsRecord !== null && operationsRecord.status === "unavailable") {
    issues.push("Capability gaps không đọc được — desk operations unavailable; trạng thái trống không phải bằng chứng zero-recorded.");
  }
  const recognized = [
    activationInput,
    providersInput,
    deskInput,
    attentionInput,
    mergeInput,
    gapsInput,
    assignmentsInput,
    workspaceRecord,
  ].some((value) => value !== undefined && value !== null);
  if (!recognized) {
    issues.push("RPC slp_status trả object nhưng không có trường trạng thái nào client nhận diện được.");
  }
  const workspaceIdentity = workspaceRecord && isRecord(workspaceRecord.workspace) ? workspaceRecord.workspace : null;
  const status: SlpStatusView = {
    workspaceId: textFrom(root, ["workspaceId", "workspace"]) ??
      (workspaceRecord ? textFrom(workspaceRecord, ["workspaceId", "id", "workspaceKey", "key"]) : null) ??
      (workspaceIdentity ? textFrom(workspaceIdentity, ["workspaceId", "id", "workspaceKey", "key"]) : null),
    workspacePath: textFrom(root, ["workspacePath", "cwd", "directory", "repoPath"]) ??
      (workspaceRecord ? textFrom(workspaceRecord, ["workspacePath", "workspaceCwd", "cwd", "directory", "repoPath"]) : null) ??
      (workspaceIdentity ? textFrom(workspaceIdentity, ["cwd", "workspaceCwd", "path", "directory"]) : null),
    activation,
    providers: providers.value,
    desk: desk.value,
    attention: attention.value,
    mergeQueue: mergeQueue.value,
    capabilityGaps: gaps.value,
    capabilityGapsUnavailable: operationsRecord !== null && operationsRecord.status === "unavailable",
    acceptance: acceptance.value,
    evidenceRefs: [],
    generatedAt: timeFrom(root, ["generatedAt", "probedAt", "updatedAt"]),
    roomRequested: (() => {
      const roomSummary = workspaceRecord && isRecord(workspaceRecord.room) ? workspaceRecord.room : null;
      return roomSummary ? booleanFrom(roomSummary, ["requested"]) ?? null : null;
    })(),
  };
  status.evidenceRefs = collectEvidence({
    providers: status.providers,
    attention: status.attention,
    mergeQueue: status.mergeQueue,
    capabilityGaps: status.capabilityGaps,
    acceptance: status.acceptance,
    explicit: explicitEvidence,
  });
  return { value: status, issues: uniqueStrings(issues), recognized };
}

export function mergeRoomData(
  status: Normalized<SlpStatusView>,
  attention: Normalized<AttentionItemView[]>,
  mergeQueue: Normalized<MergeQueueItemView[]>,
): Normalized<SlpStatusView> {
  const merged: SlpStatusView = {
    ...status.value,
    attention: attention.recognized ? attention.value : status.value.attention,
    mergeQueue: mergeQueue.recognized ? mergeQueue.value : status.value.mergeQueue,
    evidenceRefs: [],
  };
  merged.evidenceRefs = collectEvidence({
    providers: merged.providers,
    attention: merged.attention,
    mergeQueue: merged.mergeQueue,
    capabilityGaps: merged.capabilityGaps,
    acceptance: merged.acceptance,
    explicit: status.value.evidenceRefs,
  });
  return {
    value: merged,
    issues: uniqueStrings([...status.issues, ...attention.issues, ...mergeQueue.issues]),
    recognized: status.recognized || attention.recognized || mergeQueue.recognized,
  };
}

export type SlpOverviewStatus = RpcOutput<typeof slpStatusRpc>;
export type SlpOverviewRegistryEntry = SlpOverviewStatus["workspaces"][number];

export interface OverviewRowView {
  workspaceId: string;
  inRegistry: boolean;
  enabled: boolean;
  summary: SlpOverviewRegistryEntry | null;
}

export interface OverviewView {
  rows: OverviewRowView[];
  enabledCount: number;
  orphanCount: number;
  activationEnabled: boolean;
  selectedWorkspaceId: string | null;
}

// Exact semantic definition, pinned by tests:
// - The SLP registry (`status.workspaces`) is the authoritative enablement truth. A host
//   workspace row is enabled exactly when a registry entry exists for its id AND that
//   entry carries enabled true. Host workspaces absent from the registry are not enabled.
// - `enabledCount` counts enabled registry entries, including orphan rooms missing from
//   the host session snapshot; the selected workspace is a distinct concept and never
//   contributes to rows or counts.
// - The activation pill (`activationEnabled`) is true exactly when at least one workspace
//   is genuinely enabled (enabledCount > 0). It never maps activation module registration
//   (`activation.available`) — module registration is host capability, not enablement.
/**
 * Lifecycle truth projection (SLP-UX-02 acceptance item 4). Four separate
 * concepts, never conflated: claimed = a candidate is registered; verified =
 * an accepting verdict exists ON THE LATEST candidate (a verdict on a
 * superseded candidate never verifies the current one); accepted = the Human
 * gate passed (candidate status accepted) - technical verification is never
 * human acceptance; integrated = the assignment reached terminal integration.
 * Input shape is the per-workspace operations section of slp_status.
 */
export interface OperationsTruth {
  readonly status: "ok" | "absent" | "unavailable";
  readonly activeAssignment: { readonly id: string; readonly status: string; readonly revision: number } | null;
  readonly latestCandidate: {
    readonly id: string;
    readonly assignmentId: string;
    readonly revision: number;
    readonly status: string;
    readonly createdAt: string;
  } | null;
  readonly latestVerdict: { readonly id: string; readonly candidateId: string; readonly decision: string; readonly createdAt: string } | null;
  readonly mergeQueue: { readonly depth: number; readonly queued: number; readonly running: number };
  readonly notes: readonly string[];
}

export interface LifecycleTruth {
  readonly claimed: { readonly candidateId: string; readonly revision: number; readonly status: string } | null;
  readonly verified: { readonly verdictId: string } | null;
  readonly accepted: boolean;
  readonly integrated: boolean;
}

export function buildLifecycleTruth(operations: OperationsTruth): LifecycleTruth {
  const candidate = operations.latestCandidate;
  const verdict = operations.latestVerdict;
  const verified =
    candidate !== null && verdict !== null && verdict.candidateId === candidate.id && verdict.decision === "accept"
      ? { verdictId: verdict.id }
      : null;
  return {
    claimed: candidate === null ? null : { candidateId: candidate.id, revision: candidate.revision, status: candidate.status },
    verified,
    accepted: candidate?.status === "accepted",
    integrated: operations.activeAssignment?.status === "integrated",
  };
}

/**
 * Per-seat permission truth normalization (SLP-UX-02 acceptance item 3).
 * Seats come from slp_room_status; every seat carries explicit ok/unavailable
 * state so a permission fetch failure is never rendered as "no permissions".
 */
export interface SeatPermissionView {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly title: string | null;
}

export interface SeatPermissionsView {
  readonly role: string;
  readonly seatId: string;
  readonly agentId: string | null;
  readonly state: "ok" | "unavailable";
  readonly pending: readonly SeatPermissionView[];
  readonly error: string | null;
}

export type RoomStatusSeats = readonly SeatPermissionsView[];

export function normalizeRoomStatusSeats(input: unknown): Normalized<RoomStatusSeats> {
  if (!isRecord(input) || !Array.isArray(input.seats)) {
    return { value: [], issues: [], recognized: false };
  }
  const out: SeatPermissionsView[] = [];
  for (const seat of input.seats) {
    if (!isRecord(seat)) continue;
    const permissions = isRecord(seat.permissions) ? seat.permissions : null;
    const pendingRaw = permissions !== null && Array.isArray(permissions.pending) ? permissions.pending : [];
    const pending: SeatPermissionView[] = [];
    for (const entry of pendingRaw) {
      if (!isRecord(entry)) continue;
      pending.push({
        id: typeof entry.id === "string" ? entry.id : "",
        name: typeof entry.name === "string" ? entry.name : "",
        kind: typeof entry.kind === "string" ? entry.kind : "other",
        title: typeof entry.title === "string" ? entry.title : null,
      });
    }
    out.push({
      role: typeof seat.role === "string" ? seat.role : "unknown",
      seatId: typeof seat.seatId === "string" && seat.seatId.length > 0 ? seat.seatId : (typeof seat.role === "string" ? seat.role : "unknown"),
      agentId: typeof seat.agentId === "string" ? seat.agentId : null,
      state: permissions !== null && permissions.state === "ok" ? "ok" : "unavailable",
      pending,
      error: permissions !== null && typeof permissions.error === "string" ? permissions.error : null,
    });
  }
  return { value: out, issues: [], recognized: true };
}

/**
 * UX-10 room lifecycle projection normalization. The wire projection is the
 * server's typed truth surface — this normalizer carries it into the view
 * model without invention: malformed input is unrecognized, never fabricated.
 */
export type RoomPhase = "absent" | "starting" | "running" | "partial-failed" | "failed";

export interface RoomProjectionSeatView {
  readonly seatId: string;
  readonly role: string;
  readonly status: "planned" | "live" | "dead";
  readonly agentId: string | null;
}

export interface RoomIncidentView {
  readonly id: string;
  readonly kind: string;
  readonly seatId: string | null;
  readonly detail: string;
  readonly at: string;
}

export interface RoomProjectionView {
  readonly phase: RoomPhase;
  readonly seats: readonly RoomProjectionSeatView[];
  readonly incidents: readonly RoomIncidentView[];
  readonly lastError: string | null;
  readonly livenessBasis: "last-known-write";
}

const ROOM_PHASES: readonly RoomPhase[] = ["absent", "starting", "running", "partial-failed", "failed"];

function roomPhaseFrom(value: unknown): RoomPhase | null {
  return typeof value === "string" && (ROOM_PHASES as readonly string[]).includes(value) ? (value as RoomPhase) : null;
}

export function normalizeRoomProjection(input: unknown): Normalized<RoomProjectionView> {
  const fallback: RoomProjectionView = { phase: "absent", seats: [], incidents: [], lastError: null, livenessBasis: "last-known-write" };
  if (!isRecord(input) || !isRecord(input.projection)) {
    return { value: fallback, issues: [], recognized: false };
  }
  const projection = input.projection;
  const phase = roomPhaseFrom(projection.phase);
  if (phase === null) {
    return { value: fallback, issues: [], recognized: false };
  }
  const seats: RoomProjectionSeatView[] = [];
  if (Array.isArray(projection.seats)) {
    for (const value of projection.seats) {
      if (!isRecord(value)) continue;
      seats.push({
        seatId: typeof value.seatId === "string" ? value.seatId : "unknown",
        role: typeof value.role === "string" ? value.role : "unknown",
        status: value.status === "live" || value.status === "dead" ? value.status : "planned",
        agentId: typeof value.agentId === "string" ? value.agentId : null,
      });
    }
  }
  const incidents: RoomIncidentView[] = [];
  if (Array.isArray(projection.incidents)) {
    for (const value of projection.incidents) {
      if (!isRecord(value)) continue;
      incidents.push({
        id: typeof value.id === "string" ? value.id : "unknown",
        kind: typeof value.kind === "string" ? value.kind : "unknown",
        seatId: typeof value.seatId === "string" ? value.seatId : null,
        detail: typeof value.detail === "string" ? value.detail : "",
        at: typeof value.at === "string" ? value.at : "",
      });
    }
  }
  return {
    value: {
      phase,
      seats,
      incidents,
      lastError: typeof projection.lastError === "string" ? projection.lastError : null,
      // UX-17 A2: the wire literal is the only honest basis the architecture
      // can produce; anything missing or foreign degrades to the same
      // conservative unvalidated reading — never invented confidence.
      livenessBasis: "last-known-write",
    },
    issues: [],
    recognized: true,
  };
}

/**
 * UX-10 badge truth. Existence and health are separate truths: a degraded room
 * exists; an absent room on a desk-only workspace is honest absence, never
 * breakage. null means unknown — the server could not evidence the room either
 * way, and unknown is never rendered as false absence or false presence.
 */
export interface WorkspaceRoomTruth {
  readonly enabled: boolean;
  readonly requested: boolean;
  readonly phase: RoomPhase | null;
  readonly roomExists: boolean | null;
}

export function workspaceRoomTruth(summary: unknown): WorkspaceRoomTruth {
  const record = isRecord(summary) ? summary : {};
  const enabled = record.enabled === true;
  const room = isRecord(record.room) ? record.room : null;
  const requested = room !== null && room.requested === true;
  const phase = room !== null ? roomPhaseFrom(room.phase) : null;
  return {
    enabled,
    requested,
    phase,
    roomExists: phase === null ? null : phase !== "absent",
  };
}

export function countExistingRooms(entries: readonly unknown[]): number {
  let count = 0;
  for (const entry of entries) {
    const truth = workspaceRoomTruth(entry);
    if (truth.enabled && truth.roomExists === true) count += 1;
  }
  return count;
}

/**
 * UX-10 render truth: every banner state maps to projection truth, never
 * decoration. Labels follow the UI convention — Vietnamese operator text,
 * English technical terms.
 */
export function roomPhaseLabel(phase: RoomPhase): string {
  switch (phase) {
    case "absent":
      return "Chưa có phòng";
    case "starting":
      return "Đang khởi động";
    case "running":
      return "Đang chạy";
    case "partial-failed":
      return "Lỗi một phần";
    case "failed":
      return "Phòng hỏng";
  }
}

export function roomPhaseTone(phase: RoomPhase): "success" | "warning" | "danger" | "muted" {
  switch (phase) {
    case "running":
      // UX-17 A2: running is last-known-write, never validated — confident
      // green was the lie. Muted is the honest no-claim tone.
      return "muted";
    case "starting":
      return "muted";
    case "partial-failed":
      return "warning";
    case "failed":
      return "danger";
    case "absent":
      return "muted";
  }
}

/**
 * Retry/verify is genuinely reachable whenever a room start can mean
 * something. UX-17 A2 evolution: startRoom re-validates every recorded-live
 * seat through the liveness path (orchestrator ensureCoreSeat evidence), so
 * the affordance is meaningful in exactly the states where agents may have
 * died out-of-band — running most of all, since out-of-band death never
 * updates the store. Hiding it there was the recovery trap.
 */
export function roomRetryReachable(phase: RoomPhase, requested: boolean): boolean {
  if (phase === "absent") return requested;
  return true;
}

/**
 * UX-11 recovery truth, extending roomRetryReachable honestly rather than
 * duplicating it: the phase-level gate answers whether start can mean
 * anything at all, and this seat-level refinement answers whether it would
 * genuinely RECOVER something. Restart re-launches planned seats
 * (never-launched or launch-failed); dead seats do not resurrect through it —
 * replacement is their only genuine path. Rendering the start affordance for
 * a dead-only degraded room would be decorative wiring (KI-16k).
 */
export function roomStartAffordanceUseful(projection: RoomProjectionView, requested: boolean): boolean {
  if (!roomRetryReachable(projection.phase, requested)) return false;
  if (projection.phase === "absent") return true;
  // UX-17 A2 evolution: restart means two genuine things — re-launching
  // planned seats AND re-validating recorded-live ones. Either makes the
  // affordance useful. Only an all-dead room recovers nothing through it
  // (replaceSeat is the genuine path there) — decorative wiring stays forbidden.
  return projection.seats.some((seat) => seat.status === "planned" || seat.status === "live");
}

/**
 * UX-17 A2 render truth: the unvalidated-liveness qualifier. Recorded-live
 * seats on the last-known-write basis are never evidence of current life —
 * the honest note says so and names the verification path. null when there
 * is no liveness claim to qualify (no live seats, or a validated basis —
 * which the architecture cannot produce today but must honor if it ever can).
 */
export function roomLivenessTruthNote(projection: RoomProjectionView): string | null {
  if (projection.livenessBasis !== "last-known-write") return null;
  if (!projection.seats.some((seat) => seat.status === "live")) return null;
  return "Liveness theo ghi nhận cuối — chưa xác minh. Khởi động lại phòng để xác minh seat còn sống.";
}

/** Per-seat replace reachability: dead seats only. Live seats are refused by the orchestrator regardless; planned seats need no replacement since restart launches them. */
export function seatReplaceUseful(seat: { status: string }): boolean {
  return seat.status === "dead";
}

export function buildOverviewModel(
  hostWorkspaceIds: readonly string[],
  status: SlpOverviewStatus | null,
): OverviewView {
  const registry = status?.workspaces ?? [];
  const byId = new Map<string, SlpOverviewRegistryEntry>();
  for (const entry of registry) {
    const id = entry.workspace.workspaceId;
    if (id !== null && !byId.has(id)) byId.set(id, entry);
  }
  const rows = hostWorkspaceIds.map((workspaceId) => {
    const summary = byId.get(workspaceId) ?? null;
    return {
      workspaceId,
      inRegistry: summary !== null,
      enabled: summary?.enabled === true,
      summary,
    };
  });
  const hostIds = new Set(hostWorkspaceIds);
  const enabledCount = registry.filter((entry) => entry.enabled).length;
  const orphanCount = registry.filter(
    (entry) => entry.workspace.workspaceId === null || !hostIds.has(entry.workspace.workspaceId),
  ).length;
  return {
    rows,
    enabledCount,
    orphanCount,
    activationEnabled: enabledCount > 0,
    selectedWorkspaceId: status?.selectedWorkspace?.workspace.workspaceId ?? null,
  };
}

function normalizePlanStep(entry: CollectionEntry, index: number): ActivationPlanStepView | null {
  if (!isRecord(entry.value)) return null;
  const record = entry.value;
  return {
    id: textFrom(record, ["id", "key"]) ?? entry.key ?? `step-${index + 1}`,
    title: textFrom(record, ["title", "label", "action", "id"]) ?? `Bước ${index + 1}`,
    detail: textFrom(record, ["detail", "description", "summary", "effect"]) ?? "Không có mô tả.",
    status: textFrom(record, ["status", "state"]) ?? "pending",
    requiresConsent: booleanFrom(record, ["requiresConsent", "consentRequired"]) ?? false,
    risk: textFrom(record, ["risk", "warning"]),
    commandPreview: textFrom(record, ["commandPreview", "command", "shell"]),
  };
}

function activationDiffEntries(input: unknown): CollectionEntry[] {
  return collectionEntries(input, ["items", "diff"])
    .filter((entry): entry is CollectionEntry & { value: Record<string, unknown> } => isRecord(entry.value))
    .map((entry, index) => {
      const record = entry.value;
      const providerId = textFrom(record, ["providerId", "id", "provider"]) ?? entry.key ?? `provider-${index + 1}`;
      const type = textFrom(record, ["type", "status", "action"]) ?? "unknown";
      const conflict = type === "conflict";
      return {
        key: entry.key,
        value: {
          id: `${type}:${providerId}`,
          title: `${providerId}: ${type}`,
          detail: textFrom(record, ["reason", "detail", "summary"]) ??
            (conflict
              ? "Provider hiện có không thuộc plugin ownership marker; activation phải refuse thay vì overwrite."
              : type === "unchanged"
                ? "Provider đã khớp desired plugin-owned config."
                : "Plugin sẽ ghi provider config trong phạm vi slp-* được khai báo."),
          status: conflict ? "blocked" : type,
          requiresConsent: type === "added" || type === "updated" || type === "base-enabled",
          risk: conflict ? textFrom(record, ["reason"]) : null,
        },
      };
    });
}

function activationPlanSummary(value: unknown): string | null {
  if (!isRecord(value)) return scalarText(value);
  const parts = ([
    ["added", "thêm"],
    ["updated", "cập nhật"],
    ["unchanged", "không đổi"],
    ["conflicts", "conflict"],
  ] as const)
    .map(([key, label]) => {
      const count = numberValue(value[key]);
      return count === null ? null : `${count} ${label}`;
    })
    .filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function normalizeActivationPlan(payload: unknown): Normalized<ActivationPlanView> {
  if (!isRecord(payload)) {
    return {
      value: {
        workspaceId: null,
        state: "unknown",
        summary: null,
        canApply: null,
        steps: [],
        providers: CORE_PROVIDER_FAMILIES.map((family) => missingProviderRow(family)),
        capabilityGaps: [],
        warnings: ["RPC slp_activation_plan không trả về object."],
        planHash: null,
        consentToggles: null,
      },
      issues: ["RPC slp_activation_plan không trả về object."],
      recognized: false,
    };
  }
  const planRecord = isRecord(payload.plan) ? payload.plan : null;
  const gapsInput = firstPresent(payload, ["capabilityGaps", "gaps", "capabilityGap"]) ??
    (planRecord ? firstPresent(planRecord, ["capabilityGaps", "gaps", "capabilityGap"]) : undefined);
  const gaps = normalizeCapabilityGaps(gapsInput);
  const providersInput = firstPresent(payload, ["providers", "providerMatrix", "providerCapabilities", "capabilityMatrix"]) ??
    (planRecord ? firstPresent(planRecord, ["providers", "providerMatrix", "providerCapabilities", "capabilityMatrix"]) : undefined);
  const providers = normalizeProviderMatrix(providersInput, gapsInput);
  const explicitEntries = collectionEntries(
    firstPresent(payload, ["steps", "actions", "mutations"]) ??
      (planRecord ? firstPresent(planRecord, ["steps", "actions", "mutations"]) : undefined),
    ["steps", "actions", "mutations", "items"],
  );
  const entries = explicitEntries.length > 0 ? explicitEntries : activationDiffEntries(planRecord?.diff);
  const steps: ActivationPlanStepView[] = [];
  const issues: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const step = normalizePlanStep(entry, index);
    if (step) steps.push(step);
    else issues.push(`Một activation step tại vị trí ${index + 1} không đúng dạng object.`);
  }
  const warnings = uniqueStrings([
    ...normalizeStringList(firstPresent(payload, ["warnings", "risks", "blockingReasons"])),
    ...(planRecord ? normalizeStringList(firstPresent(planRecord, ["warnings", "risks", "blockingReasons", "conflicts"])) : []),
    ...providers.issues,
    ...gaps.issues,
  ]);
  const statusText = textFrom(payload, ["state", "status"]);
  const explicitCanApply = booleanFrom(payload, ["canApply", "applicable", "ready"]) ??
    (planRecord ? booleanFrom(planRecord, ["canApply", "applicable", "ready"]) : null);
  const recognized = entries.length > 0 || providers.recognized || gaps.recognized ||
    firstPresent(payload, ["summary", "state", "status"]) !== undefined;
  if (!recognized) {
    issues.push("RPC slp_activation_plan trả object nhưng không có trường plan nào client nhận diện được.");
  }
  return {
    value: {
      workspaceId: textFrom(payload, ["workspaceId", "workspace"]),
      state: statusText ?? "unknown",
      summary: textFrom(payload, ["summary", "message", "detail"]) ??
        activationPlanSummary(planRecord?.summary) ??
        (statusText === "capability_gap" && gaps.value[0] ? gaps.value[0].ownerAction : null) ??
        (statusText === "error" && isRecord(payload.error) ? textFrom(payload.error, ["message", "code"]) : null),
      canApply: explicitCanApply ?? (statusText === "ok" ? true : statusText === "capability_gap" ? false : null),
      steps,
      providers: providers.value,
      capabilityGaps: gaps.value,
      warnings,
      planHash: planRecord ? textFrom(planRecord, ["planHash"]) : null,
      consentToggles: planRecord && isRecord(planRecord.consentToggles)
        ? {
            writeRoutingConfig: planRecord.consentToggles.writeRoutingConfig === true,
            createHomes: planRecord.consentToggles.createHomes === true,
            enableProviders: planRecord.consentToggles.enableProviders === true,
          }
        : null,
    },
    issues: uniqueStrings(issues),
    recognized,
  };
}

export function normalizeActivationResult(payload: unknown): ActivationResultView {
  if (!isRecord(payload)) {
    return {
      state: "unknown",
      summary: "RPC apply trả dữ liệu không phải object; cần kiểm tra phản hồi server.",
      messages: [],
      refusalCode: null,
    };
  }
  const ok = booleanFrom(payload, ["ok", "success", "applied"]);
  const partial = booleanFrom(payload, ["partial", "partiallyApplied"]);
  const errorValue = firstPresent(payload, ["error", "failure"]);
  const error = scalarText(errorValue) ?? (isRecord(errorValue) ? textFrom(errorValue, ["message", "code"]) : null);
  const statusText = textFrom(payload, ["status", "state"]);
  const capabilityGap = isRecord(payload.capabilityGap) ? payload.capabilityGap : null;
  const resultRecord = isRecord(payload.result) ? payload.result : null;
  const nestedApplied = resultRecord ? booleanFrom(resultRecord, ["applied"]) : null;
  const nestedNoop = resultRecord ? booleanFrom(resultRecord, ["noop"]) : null;
  const nestedErrors = resultRecord ? normalizeStringList(firstPresent(resultRecord, ["errors", "error", "warnings"])) : [];
  const gapMessage = capabilityGap
    ? textFrom(capabilityGap, ["ownerAction", "message", "missingPrimitive", "capability"])
    : null;
  const messages = uniqueStrings([
    ...normalizeStringList(firstPresent(payload, ["messages", "warnings", "errors", "results"])),
    ...nestedErrors,
    ...(error ? [error] : []),
    ...(gapMessage ? [gapMessage] : []),
  ]);
  const workspaceMutationSucceeded = statusText === "enabled" || statusText === "enabled_without_metadata" || statusText === "disabled";
  const nestedApplyFailed = statusText === "ok" && nestedApplied === false && nestedNoop !== true;
  const succeeded = (ok === true || statusText === "ok" || workspaceMutationSucceeded) && !nestedApplyFailed;
  const failed = ok === false || Boolean(error) || statusText === "capability_gap" || statusText === "failed" || statusText === "error" || nestedApplyFailed;
  const summary = textFrom(payload, ["summary", "message"]) ??
    (nestedApplyFailed && nestedErrors.length > 0 ? nestedErrors[0]! : null) ??
    (statusText === "capability_gap" ? gapMessage ?? "Activation bị chặn bởi CAPABILITY_GAP." : null) ??
    (statusText === "enabled" ? "Đã bật SLP cho workspace." : null) ??
    (statusText === "enabled_without_metadata" ? "Đã bật desk nhưng metadata workspace chưa ghi được." : null) ??
    (statusText === "disabled" ? "Đã tắt SLP cho workspace." : null) ??
    (nestedNoop === true ? "Activation đã đúng cấu hình; không có mutation nào cần ghi." : null) ??
    (succeeded ? "Đã áp dụng activation." : error ? "Activation thất bại." : "Đã nhận phản hồi activation nhưng chưa rõ kết quả.");
  const refusalCode = resultRecord && typeof resultRecord.refusalCode === "string" ? resultRecord.refusalCode : null;
  return {
    state: failed ? "failed" : partial === true ? "partial" : succeeded ? "success" : "unknown",
    summary,
    messages,
    refusalCode,
  };
}

export function activationStateLabel(state: ActivationView["state"]): string {
  if (state === "enabled") return "Đang bật";
  if (state === "disabled") return "Chưa bật";
  if (state === "partial") return "Bật một phần";
  return "Chưa rõ";
}

export function supportStatusLabel(status: SupportStatus): string {
  if (status === "supported") return "Hỗ trợ (có evidence)";
  if (status === "unsupported") return "Không hỗ trợ";
  if (status === "capability_gap") return "CAPABILITY_GAP";
  return "Chưa probe";
}

export function providerCapabilityLabel(key: ProviderCapabilityKey): string {
  if (key === "roleInstructions") return "Truyền chỉ thị vai trò";
  if (key === "pluginTools") return "Công cụ plugin";
  if (key === "isolatedHome") return "Home cô lập";
  if (key === "delegationDisable") return "Tắt delegation native";
  return "Modes/thinking";
}

export function deskHealthLabel(state: DeskHealthView["state"]): string {
  if (state === "healthy") return "Ổn định";
  if (state === "degraded") return "Suy giảm";
  if (state === "corrupt") return "Lỗi state";
  if (state === "unavailable") return "Không khả dụng";
  return "Chưa rõ";
}

export function attentionSeverityLabel(severity: AttentionItemView["severity"]): string {
  if (severity === "urgent") return "Khẩn";
  if (severity === "warning") return "Cần chú ý";
  if (severity === "info") return "Thông tin";
  return "Chưa rõ";
}

export function attentionValidationLabel(validation: AttentionItemView["validation"]): string {
  if (validation === "validated") return "Đã validate";
  if (validation === "unverified") return "Chưa validate";
  return "Chưa rõ validate";
}

export function mergeQueueStatusLabel(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === "queued") return "Đang chờ";
  if (normalized === "running") return "Đang chạy";
  if (normalized === "gate_running") return "Gate đang chạy";
  if (normalized === "merge_running") return "Đang merge";
  if (normalized === "completed" || normalized === "succeeded") return "Hoàn tất";
  if (normalized === "merged") return "Đã merge";
  if (normalized === "failed") return "Thất bại";
  if (normalized === "gate_red") return "Gate đỏ";
  if (normalized === "gate_error") return "Gate lỗi";
  if (normalized === "gate_timeout") return "Gate timeout";
  if (normalized === "merge_conflict") return "Merge conflict";
  if (normalized === "merge_failed") return "Merge thất bại";
  if (normalized === "cancelled") return "Đã hủy";
  if (normalized === "interrupted") return "Bị gián đoạn";
  return status;
}

export function assignmentStatusLabel(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === "open") return "Mở";
  if (normalized === "in_progress") return "Đang làm";
  if (normalized === "blocked") return "Bị chặn";
  if (normalized === "handoff_ready") return "Sẵn sàng handoff";
  if (normalized === "in_review") return "Đang review";
  if (normalized === "accepted") return "Đã accept";
  if (normalized === "integrated") return "Đã integrate";
  if (normalized === "cancelled") return "Đã hủy";
  return status;
}

export function verdictLabel(decision: "accept" | "reject" | null): string {
  if (decision === "accept") return "Lead đã accept";
  if (decision === "reject") return "Lead đã reject";
  return "Chưa có Lead verdict";
}

export function capabilityGapStatusLabel(status: CapabilityGapView["status"]): string {
  if (status === "open") return "Đang mở";
  if (status === "acknowledged") return "Đã ghi nhận";
  if (status === "resolved") return "Đã xử lý";
  return "Chưa rõ";
}

export function formatDateTime(value: string | null): string {
  if (!value) return "Chưa có";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return redactText(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortHash(value: string | null, visible = 10): string {
  if (!value) return "Chưa có";
  if (value.length <= visible + 1) return value;
  return `${value.slice(0, visible)}…`;
}

export function truncateLines(value: string, maxLines: number): string {
  const lines = value.split(/\r?\n/);
  if (lines.length <= maxLines) return value;
  return `${lines.slice(0, maxLines).join("\n")}\n…`;
}

export function groupMergeQueueByLane(items: readonly MergeQueueItemView[]): { lane: string; items: MergeQueueItemView[] }[] {
  const lanes = new Map<string, MergeQueueItemView[]>();
  for (const item of items) {
    const laneItems = lanes.get(item.lane) ?? [];
    laneItems.push(item);
    lanes.set(item.lane, laneItems);
  }
  return [...lanes.entries()]
    .map(([lane, laneItems]) => ({ lane, items: laneItems }))
    .sort((left, right) => left.lane.localeCompare(right.lane));
}

const SECRET_VALUE_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-(?:or-v1-)?[A-Za-z0-9_-]{8,}\b/gi,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/gi,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/gi,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/gi,
  /\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[A-Z][A-Z0-9_]{2,}(?:API_KEY|TOKEN|SECRET|PASSWORD)\s*=\s*[^\s;]+/gi,
];

export function redactText(value: string): string {
  let output = value;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    output = output.replace(pattern, "[đã che]");
  }
  return output;
}

function secretKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    normalized.includes("secret") ||
    normalized.includes("token") ||
    normalized.includes("password") ||
    normalized.includes("passwd") ||
    normalized.includes("credential") ||
    normalized.includes("api_key") ||
    normalized.includes("apikey") ||
    normalized.includes("authorization") ||
    normalized.includes("cookie") ||
    normalized.includes("private_key") ||
    /(^|[-_.])auth([-_.]|$)/.test(normalized)
  );
}

export function redactForDisplay(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 6) return "[đã cắt bớt]";
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactForDisplay(item, depth + 1));
  }
  if (!isRecord(value)) return String(value);
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    output[key] = secretKey(key) ? "[đã che]" : redactForDisplay(item, depth + 1);
  }
  return output;
}

export function redactedJson(value: unknown, maxLength = 6000): string {
  let rendered: string;
  try {
    rendered = JSON.stringify(redactForDisplay(value), null, 2) ?? String(value);
  } catch {
    rendered = String(value);
  }
  if (rendered.length <= maxLength) return rendered;
  return `${rendered.slice(0, maxLength)}\n… [đã cắt bớt]`;
}
