/**
 * Room attention service: composes the pure attention primitives
 * (DoorbellCollector, AttentionRouter) with an injected PromptSender
 * and human inbox. Hook paths call enqueueDoorbell/tick, which are
 * synchronous and never touch the network - every send is staged in an
 * outbox and only the caller-driven flush() performs I/O, capturing
 * failures into a bounded error journal instead of throwing. When the
 * WS5-01b (spec item d/5): the periodic LLM watcher is retired. Doorbell
 * batches are drained as pure activity evidence and never delivered -
 * R7 rejected per-doorbell Supervisor wakes, and the direct fallback
 * existed only to compensate for an offline watcher. Surviving message
 * paths are exactly mechanical escalations, heartbeats and completion
 * continuations.
 */
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DoorbellCollector, type CoalescedDoorbellBatch, type DoorbellInput } from "../attention/collector.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { Clock } from "../attention/types.ts";
/** Narrow sender interface the plugin wiring implements over Paseo. */
export interface PromptSenderOptions {
  readonly activeTurnBehavior?: "queue";
}
export interface PromptSender {
  sendPrompt(agentId: string, text: string, options?: PromptSenderOptions): Promise<void>;
}

/** Human inbox surface for urgent attention. */
export interface HumanInbox {
  post(text: string): Promise<void>;
}

export type ResolveAgentId = (role: "watcher" | "supervisor") => string | null;

export interface SendErrorEntry {
  readonly at: number;
  readonly target: string;
  readonly error: string;
}

// WS5-01b: watcher-era kinds (watcher-sweep, direct-doorbells, report-batch)
// are retired with the routing boundary. urgent-attention survives:
// mechanical escalations ride it with an internal correlation tag, keeping
// the RPC-published journal union satisfied.
export type DeliveryKind = "urgent-attention";

export interface DeliveryJournalEntry {
  readonly at: number;
  readonly kind: DeliveryKind;
  readonly role: "watcher" | "supervisor" | "human-inbox";
  readonly agentId: string | null;
  readonly outcome: "sent" | "dropped";
  readonly error: string | null;
}

export interface FlushResult {
  readonly sent: number;
  readonly failed: number;
  // Per-entry outcomes for correlation-tagged sends (WS5-01a escalation
  // resolution): sent or dropped this flush. Entries re-queued for retry
  // produce no outcome - they are still honestly in flight.
  readonly outcomes: readonly { readonly tag: string | undefined; readonly outcome: "sent" | "dropped" }[];
}

export interface TickResult {
  readonly drainedBatches: number;
}

const MAX_SEND_ATTEMPTS = 5;
const ERROR_JOURNAL_CAPACITY = 200;
const OUTBOX_CAPACITY = 256;

interface OutboxEntry {
  readonly target: "agent" | "inbox";
  // Mutable: entries staged before seat resolution re-resolve at send
  // time, otherwise a retry could never succeed and the cap would be noise.
  agentId: string | null;
  readonly role: "watcher" | "supervisor" | "human-inbox";
  readonly kind: DeliveryKind;
  readonly text: string;
  attempts: number;
  // Internal correlation tag, never published: lets the flush report
  // escalation outcomes without extending the RPC-published kind union.
  readonly tag?: string;
}

export interface ReconcileDigestIncident {
  readonly id: string;
  readonly state: string;
  readonly severity: string;
  readonly fingerprint: string;
}

export interface ReconcileDigestGap {
  readonly id: string;
  readonly status: string;
  readonly capability: string;
}

export interface ReconcileDigestAssignment {
  readonly id: string;
  readonly status: string;
  readonly ownerAgentId: string;
  readonly updatedAt: string;
}

export interface ReconcileDigestMergeItem {
  readonly id: string;
  readonly status: string;
  readonly candidateId: string;
  readonly enqueuedAt: string;
  readonly updatedAt: string;
}

export interface ReconcileDigestPermissionCount {
  readonly seat: string;
  readonly agentId: string;
  // Null is the honest unavailable marker: a failed or missing probe is
  // never rewritten to zero, because zero is a genuine observation.
  readonly count: number | null;
  // WS5-01a (spec item a/2, R5): ISO timestamp of the oldest pending
  // permission wait so a 5-minute-plus wait is mechanically visible.
  // Null means no timing evidence - either no wait is open or the probe
  // could not date it; null is never a claim that the wait is fresh.
  readonly oldestSince: string | null;
}

export interface ReconcileDigestExpectationCounts {
  readonly admitted: number | null;
  readonly escalated: number | null;
  readonly pickedUp: number | null;
}

export interface ReconcileDigest {
  readonly status: "ok" | "absent" | "unavailable";
  readonly incidents: readonly ReconcileDigestIncident[];
  readonly capabilityGaps: readonly ReconcileDigestGap[];
  readonly assignments: readonly ReconcileDigestAssignment[];
  readonly mergeQueue: readonly ReconcileDigestMergeItem[];
  readonly pendingPermissions: readonly ReconcileDigestPermissionCount[];
  readonly dispatchExpectations: ReconcileDigestExpectationCounts;
  readonly notes: readonly string[];
}

export interface ReconcileIncidentSource {
  readonly id: string;
  readonly state: string;
  readonly severity: string;
  readonly fingerprint: string;
}

export interface ReconcileGapSource {
  readonly id: string;
  readonly status: string;
  readonly capability: string;
}

export interface ReconcileAssignmentSource {
  readonly id: string;
  readonly status: string;
  readonly ownerAgentId: string;
  readonly updatedAt: string;
}

export interface ReconcileMergeItemSource {
  readonly id: string;
  readonly status: string;
  readonly candidateId: string;
  readonly enqueuedAt: string;
  readonly updatedAt: string;
}

export interface ReconcilePermissionSource {
  readonly seat: string;
  readonly agentId: string;
  readonly count: number | null;
  readonly oldestSince?: string | null;
}

interface ReconcilePermissionInput {
  readonly pendingPermissions?: readonly ReconcilePermissionSource[];
  readonly permissionNotes?: readonly string[];
}

// WS4-02b: open dispatch expectations surface as per-state-class scalar
// counts, mirroring the permission-count pattern exactly. The probe is
// independent of desk state, so the input rides all three digest kinds;
// null is the honest unavailable marker and is never rewritten to zero.
export interface ReconcileExpectationSource {
  readonly admitted: number;
  readonly escalated: number;
  readonly pickedUp: number;
}

interface ReconcileExpectationInput {
  readonly expectationCounts?: ReconcileExpectationSource | null;
  readonly expectationNotes?: readonly string[];
}

export type ReconcileDigestInput =
  | ({ readonly kind: "snapshot"; readonly incidents: readonly ReconcileIncidentSource[]; readonly capabilityGaps: readonly ReconcileGapSource[]; readonly assignments?: readonly ReconcileAssignmentSource[]; readonly mergeQueue?: readonly ReconcileMergeItemSource[] } & ReconcilePermissionInput & ReconcileExpectationInput)
  | ({ readonly kind: "absent" } & ReconcilePermissionInput & ReconcileExpectationInput)
  | ({ readonly kind: "unavailable"; readonly error: string } & ReconcilePermissionInput & ReconcileExpectationInput);

const RECONCILE_INCIDENTS_MAX = 32;
const RECONCILE_GAPS_MAX = 32;
const RECONCILE_ASSIGNMENTS_MAX = 32;
const RECONCILE_MERGE_QUEUE_MAX = 32;
const RECONCILE_PERMISSIONS_MAX = 64;
const RECONCILE_NOTE_MAX_CHARS = 256;
const CONTINUITY_NOTE_MAX_CHARS = 256;

function clampNote(text: string): string {
  return text.length > RECONCILE_NOTE_MAX_CHARS ? text.slice(0, RECONCILE_NOTE_MAX_CHARS) : text;
}

function compareById(a: { readonly id: string }, b: { readonly id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Bounded digest of durable open desk items for the reconcile duty.
 * Only open and acknowledged items are durable work signals; resolved
 * and noise states are excluded. Overflow is never silently dropped -
 * it surfaces as an explicit truncation note so the watcher can carry
 * it into unknowns.
 */
function compareBySeat(a: { readonly seat: string }, b: { readonly seat: string }): number {
  return a.seat < b.seat ? -1 : a.seat > b.seat ? 1 : 0;
}

// Terminal desk states carry no remaining work signal: they are excluded
// from the reconcile digest rather than noise-flooding the watcher.
const TERMINAL_ASSIGNMENT_STATUSES = new Set(["integrated", "cancelled"]);
const TERMINAL_MERGE_STATUSES = new Set(["completed", "cancelled"]);

function permissionSlice(input: ReconcileDigestInput, notes: string[]): readonly ReconcileDigestPermissionCount[] {
  const source = input.pendingPermissions ?? [];
  const sorted = source
    .map((entry) => ({ seat: entry.seat, agentId: entry.agentId, count: entry.count, oldestSince: typeof entry.oldestSince === "string" ? entry.oldestSince : null }))
    .sort(compareBySeat);
  if (sorted.length > RECONCILE_PERMISSIONS_MAX) {
    notes.push(`reconcile digest truncated: ${sorted.length - RECONCILE_PERMISSIONS_MAX} more permission counts omitted`);
  }
  const nullCount = sorted.filter((entry) => entry.count === null).length;
  if (nullCount > 0) {
    notes.push(`permission counts unavailable for ${nullCount} seat(s); null is explicit unavailability, never an invented zero`);
  }
  for (const note of input.permissionNotes ?? []) {
    notes.push(clampNote(note));
  }
  return sorted.slice(0, RECONCILE_PERMISSIONS_MAX);
}

// Scalar counts need no truncation bound: the three state classes are a
// fixed closed shape, so the counts are bounded by construction. Every
// non-truthful input degrades to explicit nulls with an explanatory note -
// zero is a genuine observation and is never invented. Terminal states
// (completed, expired-unknown) carry no open-work signal and are excluded
// by the probe, not here.
function expectationSlice(input: ReconcileDigestInput, notes: string[]): ReconcileDigestExpectationCounts {
  for (const note of input.expectationNotes ?? []) {
    notes.push(clampNote(note));
  }
  const counts = input.expectationCounts;
  if (counts === undefined) {
    notes.push(clampNote("dispatch expectation counts were not probed for this digest; null is explicit unavailability, never an invented zero"));
    return { admitted: null, escalated: null, pickedUp: null };
  }
  if (counts === null) {
    if ((input.expectationNotes ?? []).length === 0) {
      notes.push(clampNote("dispatch expectation counts are unavailable; null is explicit unavailability, never an invented zero"));
    }
    return { admitted: null, escalated: null, pickedUp: null };
  }
  return { admitted: counts.admitted, escalated: counts.escalated, pickedUp: counts.pickedUp };
}

export function buildReconcileDigest(input: ReconcileDigestInput): ReconcileDigest {
  if (input.kind === "absent") {
    const notes = ["no persistent desk exists for this workspace"];
    const pendingPermissions = permissionSlice(input, notes);
    const dispatchExpectations = expectationSlice(input, notes);
    return { status: "absent", incidents: [], capabilityGaps: [], assignments: [], mergeQueue: [], pendingPermissions, dispatchExpectations, notes };
  }
  if (input.kind === "unavailable") {
    const notes = [clampNote(input.error)];
    const pendingPermissions = permissionSlice(input, notes);
    const dispatchExpectations = expectationSlice(input, notes);
    return { status: "unavailable", incidents: [], capabilityGaps: [], assignments: [], mergeQueue: [], pendingPermissions, dispatchExpectations, notes };
  }
  const notes: string[] = [];
  const openIncidents = input.incidents
    .filter((incident) => incident.state === "open" || incident.state === "acknowledged")
    .map((incident) => ({ id: incident.id, state: incident.state, severity: incident.severity, fingerprint: incident.fingerprint }))
    .sort(compareById);
  if (openIncidents.length > RECONCILE_INCIDENTS_MAX) {
    notes.push(`reconcile digest truncated: ${openIncidents.length - RECONCILE_INCIDENTS_MAX} more open incidents omitted`);
  }
  const openGaps = input.capabilityGaps
    .filter((gap) => gap.status === "open" || gap.status === "acknowledged")
    .map((gap) => ({ id: gap.id, status: gap.status, capability: gap.capability }))
    .sort(compareById);
  if (openGaps.length > RECONCILE_GAPS_MAX) {
    notes.push(`reconcile digest truncated: ${openGaps.length - RECONCILE_GAPS_MAX} more open capability gaps omitted`);
  }
  const liveAssignments = (input.assignments ?? [])
    .filter((assignment) => !TERMINAL_ASSIGNMENT_STATUSES.has(assignment.status))
    .map((assignment) => ({ id: assignment.id, status: assignment.status, ownerAgentId: assignment.ownerAgentId, updatedAt: assignment.updatedAt }))
    .sort(compareById);
  if (liveAssignments.length > RECONCILE_ASSIGNMENTS_MAX) {
    notes.push(`reconcile digest truncated: ${liveAssignments.length - RECONCILE_ASSIGNMENTS_MAX} more non-terminal assignments omitted`);
  }
  const incompleteMergeItems = (input.mergeQueue ?? [])
    .filter((item) => !TERMINAL_MERGE_STATUSES.has(item.status))
    .map((item) => ({ id: item.id, status: item.status, candidateId: item.candidateId, enqueuedAt: item.enqueuedAt, updatedAt: item.updatedAt }))
    .sort(compareById);
  if (incompleteMergeItems.length > RECONCILE_MERGE_QUEUE_MAX) {
    notes.push(`reconcile digest truncated: ${incompleteMergeItems.length - RECONCILE_MERGE_QUEUE_MAX} more incomplete merge-queue entries omitted`);
  }
  const pendingPermissions = permissionSlice(input, notes);
  const dispatchExpectations = expectationSlice(input, notes);
  return {
    status: "ok",
    incidents: openIncidents.slice(0, RECONCILE_INCIDENTS_MAX),
    capabilityGaps: openGaps.slice(0, RECONCILE_GAPS_MAX),
    assignments: liveAssignments.slice(0, RECONCILE_ASSIGNMENTS_MAX),
    mergeQueue: incompleteMergeItems.slice(0, RECONCILE_MERGE_QUEUE_MAX),
    pendingPermissions,
    dispatchExpectations,
    notes,
  };
}

// ---------------------------------------------------------------------------
// WS5-01a: mechanical escalation machinery (spec item a). Detection is pure
// and deterministic; the bridge owns all file IO and the pump orchestration.
// Every threshold is an explicit named constant, never a magic number.
// ---------------------------------------------------------------------------

/** Spec item a/2: a permission wait older than this escalates mechanically. */
export const PERMISSION_WAIT_ESCALATE_MS = 5 * 60_000;
/** Spec item a/3: no activity for this long while work is open and no Human decision pending escalates (the 15h-stall shape). */
export const ROOM_IDLE_STALL_MS = 30 * 60_000;
/** Spec item a/4: a non-terminal assignment/merge item untouched this long is stuck. */
export const STUCK_ITEM_AGE_MS = 2 * 3_600_000;
/** Spec item b: one escalation per anomaly inside this window; repeats update the record in place. */
export const ESCALATION_REPEAT_MS = 3_600_000;
/** Bounded desk-event scan per pump; the cursor advances only over processed events. */
export const ESCALATION_EVENT_SCAN_MAX = 256;
/** Bounded ledger: terminal-evict-first when full, matching the dispatch store family. */
export const ESCALATION_LEDGER_CAPACITY = 128;

export type EscalationKind =
  | "reopen-handoff"
  | "blocked-handoff"
  | "dependency-handoff"
  | "permission-aged"
  | "room-idle-stall"
  | "stuck-assignment"
  | "stuck-merge-item"
  | "expectation-escalated"
  | "human-needed-declared"
  | "dependency-declared"
  | "heartbeat-anomaly";

/** A1-phase-2b: one heartbeat's projected visibility state, enumerated from the
 * platform schedule store at pump time. maxRuns/expiresAt are null when the
 * heartbeat is unbounded in that dimension - the exact anomaly the visibility
 * machinery exists to detect. FIX-heartbeat-projection (v2): the projection
 * carries only what the platform listing surface truthfully exposes - status
 * and lastRunAt are the verbatim run evidence; run counts are unmeasurable
 * from that surface and arming identity does not exist in it (both platform
 * capability gaps, never fabricated as constant noise). */
export interface HeartbeatProjection {
  readonly name: string;
  readonly targetRole: string;
  readonly cadence: string;
  readonly maxRuns: number | null;
  readonly expiresAt: string | null;
  readonly status: string;
  readonly lastRunAt: string | null;
}

/** Durable projection ledger: the room's visibility surface over armed
 * heartbeats. Rewritten wholesale each successful enumeration - it is a
 * projection of platform truth, never an accumulator. Version 2 (FIX-heartbeat
 * -projection): enumeratedAt is last-SUCCESSFUL-enumeration time and refreshes
 * on a bounded cadence even when content is unchanged, so staleness beyond the
 * window is positive evidence of enumeration failure; lastEnumerationError
 * carries the most recent failure bounded, converting silent failure into
 * visible failure without breaking the never-break-the-pump discipline. */
export interface HeartbeatProjectionLedger {
  readonly version: 2;
  readonly enumeratedAt: number;
  readonly heartbeats: readonly HeartbeatProjection[];
  readonly lastEnumerationError: { readonly at: number; readonly message: string } | null;
}

export function emptyHeartbeatProjectionLedger(): HeartbeatProjectionLedger {
  return { version: 2, enumeratedAt: 0, heartbeats: [], lastEnumerationError: null };
}

export const HEARTBEAT_PROJECTION_CAPACITY = 64;
/** A1 doctrine: at most one continuation heartbeat per seat - density beyond
 * one means either a delete obligation was dropped or accumulation is live. */
export const HEARTBEAT_PER_SEAT_MAX = 1;

/** Strict shape validation mirroring the escalation-ledger family: corrupt
 * never reads as empty, capacity overflow refuses the whole ledger. v1 files
 * reject outright - their fields cannot upgrade honestly (no status/lastRunAt
 * source exists in v1 data) and the wholesale rewrite on the next successful
 * enumeration makes reset-and-rewrite the honest transition. */
export function validateHeartbeatProjectionLedger(value: unknown): HeartbeatProjectionLedger | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 2) return null;
  if (!isFiniteNumber(record.enumeratedAt) || record.enumeratedAt < 0) return null;
  if (!Array.isArray(record.heartbeats) || record.heartbeats.length > HEARTBEAT_PROJECTION_CAPACITY) return null;
  if (record.lastEnumerationError !== null) {
    if (typeof record.lastEnumerationError !== "object" || record.lastEnumerationError === null) return null;
    const err = record.lastEnumerationError as Record<string, unknown>;
    if (!isFiniteNumber(err.at) || err.at < 0) return null;
    if (typeof err.message !== "string" || err.message.length === 0 || err.message.length > 240) return null;
  }
  const heartbeats: HeartbeatProjection[] = [];
  for (const raw of record.heartbeats) {
    if (typeof raw !== "object" || raw === null) return null;
    const h = raw as Record<string, unknown>;
    if (typeof h.name !== "string" || h.name.length === 0 || h.name.length > 240) return null;
    if (typeof h.targetRole !== "string" || h.targetRole.length > 80) return null;
    if (typeof h.cadence !== "string" || h.cadence.length > 80) return null;
    if (h.maxRuns !== null && !isFiniteNumber(h.maxRuns)) return null;
    if (h.expiresAt !== null && typeof h.expiresAt !== "string") return null;
    if (typeof h.status !== "string" || h.status.length === 0 || h.status.length > 80) return null;
    if (h.lastRunAt !== null && typeof h.lastRunAt !== "string") return null;
    heartbeats.push({
      name: h.name,
      targetRole: h.targetRole,
      cadence: h.cadence,
      maxRuns: h.maxRuns as number | null,
      expiresAt: h.expiresAt as string | null,
      status: h.status,
      lastRunAt: h.lastRunAt as string | null,
    });
  }
  const err = record.lastEnumerationError as { at: number; message: string } | null;
  return {
    version: 2,
    enumeratedAt: record.enumeratedAt,
    heartbeats,
    lastEnumerationError: err === null ? null : { at: err.at, message: err.message },
  };
}

export interface EscalationRecord {
  readonly key: string;
  readonly kind: EscalationKind;
  readonly detail: string;
  readonly firstDetectedAt: number;
  readonly lastDetectedAt: number;
  // Null means never notified. Notification state is honest: pending means
  // staged but delivery unresolved; it never claims queue state the platform
  // does not expose.
  readonly notifiedAt: number | null;
  readonly notifyState: "unnotified" | "pending" | "delivered";
  readonly notificationCount: number;
  readonly open: boolean;
  // FIX-escalation-closure: structured linkage for lifecycle closure. Present
  // on records created after the closure machinery; absent on pre-closure
  // records, which resolve linkage from the deterministic detail text instead.
  readonly assignmentId?: string;
  readonly eventSeq?: number;
}

export interface EscalationLedger {
  readonly version: 1;
  readonly lastEventSeq: number;
  readonly records: readonly EscalationRecord[];
}

export function emptyEscalationLedger(): EscalationLedger {
  return { version: 1, lastEventSeq: 0, records: [] };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Strict shape validation for the durable ledger; corrupt never reads as empty. */
export function validateEscalationLedger(value: unknown): EscalationLedger | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (!isFiniteNumber(record.lastEventSeq) || record.lastEventSeq < 0) return null;
  if (!Array.isArray(record.records) || record.records.length > ESCALATION_LEDGER_CAPACITY) return null;
  const kinds = new Set(["reopen-handoff", "blocked-handoff", "dependency-handoff", "permission-aged", "room-idle-stall", "stuck-assignment", "stuck-merge-item", "expectation-escalated", "human-needed-declared", "dependency-declared", "heartbeat-anomaly"]);
  const records: EscalationRecord[] = [];
  for (const raw of record.records) {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.key !== "string" || r.key.length === 0 || r.key.length > 240) return null;
    if (typeof r.kind !== "string" || !kinds.has(r.kind)) return null;
    if (typeof r.detail !== "string" || r.detail.length > 240) return null;
    if (!isFiniteNumber(r.firstDetectedAt) || !isFiniteNumber(r.lastDetectedAt)) return null;
    if (r.notifiedAt !== null && !isFiniteNumber(r.notifiedAt)) return null;
    if (r.notifyState !== "unnotified" && r.notifyState !== "pending" && r.notifyState !== "delivered") return null;
    if (!isFiniteNumber(r.notificationCount) || r.notificationCount < 0) return null;
    if (typeof r.open !== "boolean") return null;
    if (r.assignmentId !== undefined && typeof r.assignmentId !== "string") return null;
    if (r.eventSeq !== undefined && !isFiniteNumber(r.eventSeq)) return null;
    records.push({
      key: r.key,
      kind: r.kind as EscalationKind,
      detail: r.detail,
      firstDetectedAt: r.firstDetectedAt,
      lastDetectedAt: r.lastDetectedAt,
      notifiedAt: r.notifiedAt as number | null,
      notifyState: r.notifyState,
      notificationCount: r.notificationCount,
      open: r.open,
      ...(r.assignmentId !== undefined ? { assignmentId: r.assignmentId as string } : {}),
      ...(r.eventSeq !== undefined ? { eventSeq: r.eventSeq as number } : {}),
    });
  }
  return { version: 1, lastEventSeq: record.lastEventSeq, records };
}

export interface EscalationDetection {
  readonly key: string;
  readonly kind: EscalationKind;
  readonly detail: string;
  // FIX-escalation-closure: handoff detections carry their linkage so records
  // are born with structured closure evidence instead of detail-text parsing.
  readonly assignmentId?: string;
  readonly eventSeq?: number;
}

/**
 * FIX-escalation-closure: current-state evidence the pump assembles for
 * lifecycle closure. assignmentStatuses is the desk ledger's full id/status
 * set (terminal included); handoffResponses is every handoff event scanned
 * this pump regardless of type - a ready handoff is the response evidence a
 * reopen or blockage was answered with.
 */
export interface EscalationResolutionEvidence {
  readonly assignmentStatuses: readonly { readonly id: string; readonly status: string }[];
  readonly handoffResponses: readonly { readonly assignmentId: string; readonly seq: number }[];
}

const CLOSABLE_HANDOFF_KINDS = new Set<EscalationKind>(["reopen-handoff", "blocked-handoff", "dependency-handoff"]);

/**
 * Pre-closure records carry their linkage only in the deterministic detail
 * text (`<kind>: handoff <id> on assignment <assignmentId> (desk event seq
 * <n>)`). The format is machine-generated and pinned by the detection
 * construction; parse failure means no linkage, never a guess.
 */
function linkageFromDetail(detail: string): { assignmentId: string | null; eventSeq: number | null } {
  const match = / on assignment (\S+) \(desk event seq (\d+)\)/.exec(detail);
  if (match === null) return { assignmentId: null, eventSeq: null };
  return { assignmentId: match[1] ?? null, eventSeq: Number(match[2]) };
}

export interface EscalationDetectionInput {
  readonly now: number;
  readonly reconcile: ReconcileDigest;
  readonly lastActivityAt: number | null;
  readonly escalatedExpectations: readonly { readonly id: string; readonly detail: string }[];
  readonly newHandoffEvents: readonly { readonly seq: number; readonly handoffType: string; readonly handoffId: string; readonly assignmentId: string }[];
  readonly newDeclarationEvents: readonly { readonly seq: number; readonly declarationType: string; readonly declarationId: string; readonly declaredBy: string; readonly summary: string }[];
  readonly humanDecisionPending: boolean;
  // A1-phase-2b: heartbeat visibility projection enumerated this pump. Empty
  // means either zero heartbeats armed or enumeration unavailable - detection
  // never treats absence of enumeration as evidence of absence; the fail-safe
  // is the bridge's enumeration-error handling, not the detector.
  readonly heartbeats: readonly HeartbeatProjection[];
}

function clampDetail(text: string): string {
  return text.length > 240 ? text.slice(0, 240) : text;
}

function isoAgeMs(iso: string, now: number): number | null {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return now - parsed;
}

/**
 * Pure anomaly detection over durable desk state - zero LLM involvement.
 * Every rule reads evidence already flowing in the pump: the reconcile
 * digest, desk events since the cursor, activity timestamps, and the
 * dispatch expectation store. Absence of evidence is never an anomaly.
 */
export function detectEscalations(input: EscalationDetectionInput): readonly EscalationDetection[] {
  const detections: EscalationDetection[] = [];
  for (const event of input.newHandoffEvents) {
    const kind: EscalationKind | null =
      event.handoffType === "reopen" ? "reopen-handoff"
        : event.handoffType === "blocked" ? "blocked-handoff"
          : event.handoffType === "dependency" ? "dependency-handoff"
            : null;
    if (kind === null) continue;
    detections.push({
      key: `handoff:${event.handoffId}`,
      kind,
      detail: clampDetail(`${kind}: handoff ${event.handoffId} on assignment ${event.assignmentId} (desk event seq ${event.seq})`),
      assignmentId: event.assignmentId,
      eventSeq: event.seq,
    });
  }
  // WS5-01b: declared judgments are point-in-time anomalies routed
  // mechanically - the declaration summary is the judgment content itself,
  // carried verbatim (bounded), never restated by any LLM.
  for (const event of input.newDeclarationEvents) {
    const kind: EscalationKind = event.declarationType === "human-needed" ? "human-needed-declared" : "dependency-declared";
    detections.push({
      key: `${event.declarationType}:${event.declarationId}`,
      kind,
      detail: clampDetail(`${kind}: declared by ${event.declaredBy} (desk event seq ${event.seq}): ${event.summary.slice(0, 140)}`),
    });
  }
  for (const permission of input.reconcile.pendingPermissions) {
    if (typeof permission.count !== "number" || permission.count <= 0) continue;
    if (permission.oldestSince === null) continue;
    const ageMs = isoAgeMs(permission.oldestSince, input.now);
    if (ageMs === null || ageMs < PERMISSION_WAIT_ESCALATE_MS) continue;
    detections.push({
      key: `permission-aged:${permission.seat}`,
      kind: "permission-aged",
      detail: clampDetail(`permission-aged: seat ${permission.seat} has waited on permission since ${permission.oldestSince} (over ${PERMISSION_WAIT_ESCALATE_MS / 60_000} minutes)`),
    });
  }
  for (const assignment of input.reconcile.assignments) {
    const ageMs = isoAgeMs(assignment.updatedAt, input.now);
    if (ageMs === null || ageMs < STUCK_ITEM_AGE_MS) continue;
    detections.push({
      key: `stuck-assignment:${assignment.id}`,
      kind: "stuck-assignment",
      detail: clampDetail(`stuck-assignment: ${assignment.id} status ${assignment.status} untouched since ${assignment.updatedAt}`),
    });
  }
  for (const item of input.reconcile.mergeQueue) {
    const ageMs = isoAgeMs(item.updatedAt, input.now);
    if (ageMs === null || ageMs < STUCK_ITEM_AGE_MS) continue;
    detections.push({
      key: `stuck-merge-item:${item.id}`,
      kind: "stuck-merge-item",
      detail: clampDetail(`stuck-merge-item: ${item.id} status ${item.status} untouched since ${item.updatedAt}`),
    });
  }
  for (const expectation of input.escalatedExpectations) {
    // WS5-01b: the scan's classification detail rides verbatim - the honest
    // unknown-language (idle-aging vs busy, never-proof-of-loss) is durable
    // desk truth from the transition, never restated inference.
    const suffix = expectation.detail.length > 0 ? expectation.detail : "pickup not yet observed; absence of timeline evidence is never proof of loss";
    detections.push({
      key: `expectation-escalated:${expectation.id}`,
      kind: "expectation-escalated",
      detail: clampDetail(`expectation-escalated: dispatch expectation ${expectation.id} is escalated - ${suffix}`),
    });
  }
  // A1-phase-2b: heartbeat accumulation detection. Condition-kind by design -
  // the anomaly is a state of the world (an unbounded or over-dense heartbeat
  // EXISTS), so it closes by absence for free when the heartbeat is bounded,
  // deleted, or expires. Two mechanical rules, zero inference: unboundedness
  // (missing maxRuns or expiresAt - the doctrinally mandatory bounding) and
  // per-seat over-density (beyond HEARTBEAT_PER_SEAT_MAX continuation
  // heartbeats targeting one role).
  for (const heartbeat of input.heartbeats) {
    const missing: string[] = [];
    if (heartbeat.maxRuns === null) missing.push("maxRuns");
    if (heartbeat.expiresAt === null) missing.push("expiresAt");
    if (missing.length > 0) {
      detections.push({
        key: `heartbeat-anomaly:unbounded:${heartbeat.name}`,
        kind: "heartbeat-anomaly",
        detail: clampDetail(`heartbeat-anomaly: heartbeat ${heartbeat.name} targeting ${heartbeat.targetRole} is unbounded - missing ${missing.join(" and ")} (doctrine mandates both)`),
      });
    }
  }
  const heartbeatsByRole = new Map<string, number>();
  for (const heartbeat of input.heartbeats) {
    heartbeatsByRole.set(heartbeat.targetRole, (heartbeatsByRole.get(heartbeat.targetRole) ?? 0) + 1);
  }
  for (const [role, count] of heartbeatsByRole) {
    if (count <= HEARTBEAT_PER_SEAT_MAX) continue;
    detections.push({
      key: `heartbeat-anomaly:density:${role}`,
      kind: "heartbeat-anomaly",
      detail: clampDetail(`heartbeat-anomaly: ${count} heartbeats target ${role} - over the doctrinal maximum of ${HEARTBEAT_PER_SEAT_MAX}; accumulation or a dropped delete obligation`),
    });
  }
  // Room-idle stall: fires only while work is open, no activity has been
  // seen for the threshold, and no Human decision is already pending.
  const workOpen = input.reconcile.assignments.length > 0 || input.reconcile.mergeQueue.length > 0 || input.escalatedExpectations.length > 0;
  const idleMs = input.lastActivityAt === null ? null : input.now - input.lastActivityAt;
  if (workOpen && idleMs !== null && idleMs >= ROOM_IDLE_STALL_MS && !input.humanDecisionPending) {
    detections.push({
      key: "room-idle-stall",
      kind: "room-idle-stall",
      detail: clampDetail(`room-idle-stall: no room activity for ${Math.floor(idleMs / 60_000)} minutes while work is open and no Human decision is pending`),
    });
  }
  return detections;
}

/**
 * Upsert detections into the ledger: repeat detection updates the existing
 * record in place (coalesce - never a re-notification by itself), condition
 * records close when their condition no longer detects, handoff event records
 * close when their lifecycle resolution evidence holds, declaration records
 * never close (no measurable complement exists). Returns a new ledger object;
 * never mutates the input.
 */
export function upsertEscalationDetections(ledger: EscalationLedger, detections: readonly EscalationDetection[], now: number, resolution?: EscalationResolutionEvidence): EscalationLedger {
  const detectedKeys = new Set(detections.map((d) => d.key));
  const records: EscalationRecord[] = [];
  for (const record of ledger.records) {
    const detection = detections.find((d) => d.key === record.key);
    if (detection !== undefined) {
      records.push({ ...record, lastDetectedAt: now, open: true });
      continue;
    }
    // FIX-escalation-closure: handoff anomalies close by lifecycle, not by
    // absence. The resolution condition is the complement of the creation
    // condition: the handoff demanded a response, and the record resolves
    // when the response is observable - either the assignment reached a
    // terminal status (the work completed its lifecycle, verdict recorded)
    // or a newer handoff event on the same assignment was scanned (the
    // reopen/blockage was answered with new work or a new state). Declared
    // judgments (human-needed/dependency) never close: no resolution
    // mechanism exists for declarations in the desk, so their complement is
    // unmeasurable - they are genuinely-pending until answered by design.
    if (record.kind === "reopen-handoff" || record.kind === "blocked-handoff" || record.kind === "dependency-handoff" || record.kind === "human-needed-declared" || record.kind === "dependency-declared") {
      if (record.open && resolution !== undefined && CLOSABLE_HANDOFF_KINDS.has(record.kind)) {
        const parsed = record.assignmentId !== undefined ? { assignmentId: record.assignmentId, eventSeq: record.eventSeq ?? null } : linkageFromDetail(record.detail);
        if (parsed.assignmentId !== null) {
          const terminal = resolution.assignmentStatuses.some((a) => a.id === parsed.assignmentId && TERMINAL_ASSIGNMENT_STATUSES.has(a.status));
          const responded = parsed.eventSeq !== null && resolution.handoffResponses.some((r) => r.assignmentId === parsed.assignmentId && r.seq > (parsed.eventSeq as number));
          if (terminal || responded) {
            records.push({ ...record, open: false });
            continue;
          }
        }
      }
      records.push(record);
      continue;
    }
    if (record.open && !detectedKeys.has(record.key)) {
      records.push({ ...record, open: false });
      continue;
    }
    records.push(record);
  }
  for (const detection of detections) {
    if (ledger.records.some((r) => r.key === detection.key)) continue;
    records.push({
      key: detection.key,
      kind: detection.kind,
      detail: detection.detail,
      firstDetectedAt: now,
      lastDetectedAt: now,
      notifiedAt: null,
      notifyState: "unnotified",
      notificationCount: 0,
      open: true,
      ...(detection.assignmentId !== undefined ? { assignmentId: detection.assignmentId } : {}),
      ...(detection.eventSeq !== undefined ? { eventSeq: detection.eventSeq } : {}),
    });
  }
  // Bounded: evict closed records oldest-first when over capacity; open
  // anomalies are never silently dropped.
  const bounded = [...records];
  while (bounded.length > ESCALATION_LEDGER_CAPACITY) {
    const closedIndex = bounded.findIndex((r) => !r.open);
    if (closedIndex === -1) break;
    bounded.splice(closedIndex, 1);
  }
  return { version: 1, lastEventSeq: ledger.lastEventSeq, records: bounded };
}

/**
 * Select records due for notification now: open, not currently in flight
 * (the single-in-flight gate is room-level: if any record is pending,
 * nothing new stages), and either never notified or outside the repeat
 * window. Empty when the gate is closed.
 */
export function selectEscalationsForNotification(ledger: EscalationLedger, now: number): readonly EscalationRecord[] {
  const gateClosed = ledger.records.some((r) => r.notifyState === "pending");
  if (gateClosed) return [];
  return ledger.records.filter((record) => {
    if (!record.open) return false;
    if (record.notifyState === "pending") return false;
    if (record.notifiedAt === null) return true;
    return now - record.notifiedAt >= ESCALATION_REPEAT_MS;
  });
}

/** ASCII escalation message; language never claims loss, only observation. */
export function formatEscalationMessage(records: readonly EscalationRecord[]): string {
  const lines = [
    "MECHANICAL ESCALATION - no LLM judgment involved",
    "The pump detected the following anomalies from durable desk state. These are observations, not verdicts; absence of evidence is never proof of loss.",
    "",
  ];
  for (const record of records) {
    lines.push(`- [${record.kind}] ${record.detail}`);
  }
  lines.push("");
  lines.push("Verify the substantive state through the desk before acting; this notice is a control-plane observation.");
  return lines.join("\n");
}

export class RoomAttentionService {
  private readonly clock: Clock;
  private readonly sender: PromptSender;
  private readonly inbox: HumanInbox;
  private readonly resolveAgentId: ResolveAgentId;
  private readonly collector: DoorbellCollector;
  private readonly outbox: OutboxEntry[] = [];
  private readonly errors: SendErrorEntry[] = [];
  private readonly deliveries: DeliveryJournalEntry[] = [];
  private flushTail: Promise<void> = Promise.resolve();

  constructor(options: {
    clock: Clock;
    sender: PromptSender;
    inbox: HumanInbox;
    resolveAgentId: ResolveAgentId;
    debounceMs?: number;
    maxDelayMs?: number;
  }) {
    if (typeof options?.clock !== "function") {
      throw new TypeError("RoomAttentionService requires an injected clock");
    }
    this.clock = options.clock;
    this.sender = options.sender;
    this.inbox = options.inbox;
    this.resolveAgentId = options.resolveAgentId;
    this.collector = new DoorbellCollector({
      clock: this.clock,
      ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
      ...(options.maxDelayMs !== undefined ? { maxDelayMs: options.maxDelayMs } : {}),
    });
  }

  /**
   * Hook hot path: normalize and coalesce one doorbell. Synchronous,
   * allocation-bounded, never touches the network.
   */
  enqueueDoorbell(input: DoorbellInput): void {
    this.collector.enqueue(input);
  }

  /**
   * Caller-driven pump: drain due doorbell batches as activity evidence.
   * Synchronous; the plugin runtime decides when to call it.
   */
  tick(now?: number): TickResult {
    // WS5-01b: drained batches are consumed as pure activity evidence and
    // never delivered anywhere. Their informational content is exhausted at
    // enqueue time (the activity timestamp); the underlying platform events
    // remain visible in agent timelines. Nothing is hidden: no delivery was
    // ever promised in the retired design - R7 rejected per-doorbell wakes.
    const at = now ?? this.clock();
    const batches = this.collector.drain(at);
    return { drainedBatches: batches.length };
  }

  /**
   * WS5-01a: stage one mechanical escalation to the Supervisor and the
   * Human inbox. The bridge composes the message from the durable
   * escalation ledger; delivery rides the same outbox with queue semantics
   * and retry, so an interrupted pump cannot silently lose it.
   */
  stageEscalation(text: string): void {
    // Journal kind stays within the RPC-published union; the internal tag
    // carries the escalation correlation for delivery resolution.
    this.stage("agent", "supervisor", "urgent-attention", text, "mechanical-escalation");
    this.stage("inbox", "human-inbox", "urgent-attention", text, "mechanical-escalation");
  }

  /**
   * WS5-01b: heartbeats are a surviving message path - the ratified C'
   * boundary names them alongside mechanical escalations and completion
   * continuations. The pulse is pure mechanical state (cadence class,
   * driver label, primitive reason): zero inference, cadence-bounded,
   * supervisor-only. The human inbox is for anomalies, not routine
   * liveness. Same outbox, queue semantics, retry and drop discipline as
   * every send; the internal tag keeps the journal honest about what
   * kind of message this is.
   */
  stageHeartbeat(text: string): void {
    this.stage("agent", "supervisor", "urgent-attention", text, "heartbeat");
  }

  private stage(target: "agent" | "inbox", role: OutboxEntry["role"], kind: DeliveryKind, text: string, tag?: string): void {
    if (this.outbox.length >= OUTBOX_CAPACITY) {
      this.recordError(role, "outbox capacity exceeded; dropping the oldest staged message");
      this.outbox.shift();
    }
    const agentId = target === "agent" ? this.resolveAgentId(role === "watcher" ? "watcher" : "supervisor") : null;
    this.outbox.push({ target, agentId, role, kind, text, attempts: 0, ...(tag !== undefined ? { tag } : {}) });
  }

  private recordDelivery(entry: OutboxEntry, outcome: "sent" | "dropped", error: string | null): void {
    this.deliveries.push({ at: this.clock(), kind: entry.kind, role: entry.role, agentId: entry.agentId, outcome, error });
    while (this.deliveries.length > 200) {
      this.deliveries.shift();
    }
  }

  /**
   * Perform the staged sends. Failures are captured into the error
   * journal and the entry stays queued for the next flush until the
   * attempt cap, after which it is dropped with a final error entry.
   * Concurrent flushes are serialized so an entry can never be sent
   * twice by overlapping pump invocations.
   */
  async flush(): Promise<FlushResult> {
    const run = this.flushTail.then(() => this.flushInner());
    this.flushTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async flushInner(): Promise<FlushResult> {
    let sent = 0;
    let failed = 0;
    const outcomes: { tag: string | undefined; outcome: "sent" | "dropped" }[] = [];
    // Swap the outbox atomically: entries staged mid-flush stay queued
    // for the next flush instead of being sent twice or wiped.
    const batch = this.outbox.splice(0, this.outbox.length);
    for (const entry of batch) {
      const delivered = await this.attemptSend(entry);
      if (delivered) {
        sent += 1;
        outcomes.push({ tag: entry.tag, outcome: "sent" });
        this.recordDelivery(entry, "sent", null);
        continue;
      }
      failed += 1;
      entry.attempts += 1;
      if (entry.attempts < MAX_SEND_ATTEMPTS) {
        this.outbox.push(entry);
      } else {
        const message = `dropping message after ${entry.attempts} failed send attempts`;
        outcomes.push({ tag: entry.tag, outcome: "dropped" });
        this.recordError(entry.role, message);
        this.recordDelivery(entry, "dropped", message);
      }
    }
    return { sent, failed, outcomes };
  }

  private async attemptSend(entry: OutboxEntry): Promise<boolean> {
    if (entry.target === "inbox") {
      try {
        await this.inbox.post(entry.text);
        return true;
      } catch (error) {
        this.recordError("human-inbox", error instanceof Error ? error.message : String(error));
        return false;
      }
    }
    if (entry.agentId === null) {
      entry.agentId = this.resolveAgentId(entry.role === "watcher" ? "watcher" : "supervisor");
    }
    if (entry.agentId === null) {
      this.recordError(entry.role, `no agent id resolved for ${entry.role}; cannot deliver staged message`);
      return false;
    }
    try {
      // Every send carries explicit queue semantics: escalation and sweep
      // traffic must never steer or interrupt a recipient's in-flight turn
      // (spec item b; the adv-1/adv-2 interrupted-turn defect shape).
      await this.sender.sendPrompt(entry.agentId, entry.text, { activeTurnBehavior: "queue" });
      return true;
    } catch (error) {
      this.recordError(entry.role, error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  private recordError(target: string, error: string): void {
    this.errors.push({ at: this.clock(), target, error });
    while (this.errors.length > ERROR_JOURNAL_CAPACITY) {
      this.errors.shift();
    }
  }

  /** Bounded copy of the send error journal, oldest first. */
  sendErrors(): readonly SendErrorEntry[] {
    return [...this.errors];
  }

  pendingSendCount(): number {
    return this.outbox.length;
  }

  pendingKeyCount(): number {
    return this.collector.pendingKeyCount();
  }

  pendingDoorbellCount(): number {
    return this.collector.pendingDoorbellCount();
  }

  /** Bounded copy of the delivery outcome journal, oldest first. */
  deliveryJournal(): readonly DeliveryJournalEntry[] {
    return [...this.deliveries];
  }

  /**
   * Drain pending doorbells without routing them anywhere. Used when
   * the room itself is gone: there is no watcher to sweep and no
   * supervisor to receive even an unverified fallback, so keeping them
   * pending would be unbounded noise. Returns the number of dropped
   * doorbells so the caller can count them honestly.
   */
  dropPendingDoorbells(now?: number): number {
    const batches = this.collector.drain(now ?? this.clock());
    return batches.reduce((total, batch) => total + batch.count, 0);
  }
}
