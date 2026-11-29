/**
 * Room-mediated dispatch wrapper (WS4-02 narrowed-A core). Honesty
 * invariants encoded from the platform spike evidence:
 *
 * - send() resolution is ADMISSION only, never delivery or pickup. The
 *   low-level queued receipt is released before dispatch completes.
 * - Exact positive pickup evidence is the recipient timeline tool_call
 *   whose callId is exactly paseo-agent-message:<messageId>. Absence is
 *   ambiguous - still queued, delayed, or lost - and is never proof of
 *   loss. Escalation language says unknown / not-yet-observed.
 * - Queue semantics are explicit and queue requires an agent source, so
 *   sender and recipient seats resolve to live platform agent ids from
 *   durable room state inside the wrapper - never caller-supplied.
 * - The queue is not introspectable through any public interface; this
 *   module never claims queue truth the platform does not expose.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { writeFileAtomic } from "../util/atomic-write.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { RoomState } from "../room/types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { canonicalizePath } from "../util/paths.ts";

export const DISPATCH_PICKUP_PREFIX = "paseo-agent-message:";
export const DISPATCH_ESCALATE_AFTER_MS = 10 * 60 * 1000;
export const DISPATCH_EXPIRE_AFTER_MS = 60 * 60 * 1000;
export const DISPATCH_SCAN_LIMIT = 50;
export const MAX_EXPECTATIONS = 128;
export const MAX_EVIDENCE_NOTES = 8;
export const MAX_EVIDENCE_NOTE_CHARS = 240;
export const MAX_DISPATCH_TEXT_CHARS = 4096;
export const MAX_DISPATCH_METADATA_KEYS = 8;

export type DispatchExpectationState = "admitted" | "picked-up" | "completed" | "escalated" | "expired-unknown";

export interface DispatchExpectation {
  readonly id: string;
  readonly messageId: string;
  readonly workspaceId: string;
  readonly senderSeat: string;
  readonly senderAgentId: string;
  readonly recipientSeat: string;
  readonly recipientAgentId: string;
  readonly admittedAt: string;
  state: DispatchExpectationState;
  stateAt: string;
  pickupRef: string | null;
  escalatedAt: string | null;
  completionNotifiedAt: string | null;
  evidence: string[];
  readonly metadata?: Record<string, string>;
}

interface ExpectationFileState {
  readonly version: 1;
  readonly expectations: DispatchExpectation[];
}

export type ExpectationReadResult =
  | { readonly kind: "absent" }
  | { readonly kind: "ok"; readonly expectations: readonly DispatchExpectation[] }
  | { readonly kind: "unavailable"; readonly error: string };

function isBoundedString(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxChars;
}

function validateExpectation(value: unknown): DispatchExpectation | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  for (const key of ["id", "messageId", "workspaceId", "senderSeat", "senderAgentId", "recipientSeat", "recipientAgentId", "admittedAt", "state", "stateAt"] as const) {
    if (!isBoundedString(record[key], 256)) return null;
  }
  const state = record.state as string;
  if (!["admitted", "picked-up", "completed", "escalated", "expired-unknown"].includes(state)) return null;
  if (!Array.isArray(record.evidence) || record.evidence.length > MAX_EVIDENCE_NOTES) return null;
  if (!record.evidence.every((note) => isBoundedString(note, MAX_EVIDENCE_NOTE_CHARS))) return null;
  let metadata: Record<string, string> | undefined;
  if (record.metadata !== undefined) {
    if (typeof record.metadata !== "object" || record.metadata === null) return null;
    const entries = Object.entries(record.metadata as Record<string, unknown>);
    if (entries.length > MAX_DISPATCH_METADATA_KEYS) return null;
    metadata = {};
    for (const [key, value] of entries) {
      if (!isBoundedString(key, 64) || !isBoundedString(value, 256)) return null;
      metadata[key] = value as string;
    }
  }
  for (const nullable of ["pickupRef", "escalatedAt", "completionNotifiedAt"] as const) {
    const field = record[nullable];
    if (field !== null && !isBoundedString(field, 256)) return null;
  }
  return {
    id: record.id as string,
    messageId: record.messageId as string,
    workspaceId: record.workspaceId as string,
    senderSeat: record.senderSeat as string,
    senderAgentId: record.senderAgentId as string,
    recipientSeat: record.recipientSeat as string,
    recipientAgentId: record.recipientAgentId as string,
    admittedAt: record.admittedAt as string,
    state: state as DispatchExpectationState,
    stateAt: record.stateAt as string,
    pickupRef: (record.pickupRef as string | null) ?? null,
    escalatedAt: (record.escalatedAt as string | null) ?? null,
    completionNotifiedAt: (record.completionNotifiedAt as string | null) ?? null,
    evidence: [...(record.evidence as string[])],
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function validateExpectationFile(value: unknown): ExpectationFileState | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (!Array.isArray(record.expectations) || record.expectations.length > MAX_EXPECTATIONS) return null;
  const expectations: DispatchExpectation[] = [];
  for (const entry of record.expectations) {
    const validated = validateExpectation(entry);
    if (validated === null) return null;
    expectations.push(validated);
  }
  return { version: 1, expectations };
}

export class DispatchError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const TERMINAL_STATES = new Set<DispatchExpectationState>(["completed", "escalated", "expired-unknown"]);

/**
 * Durable file-backed expectation store. One JSON document per workspace,
 * atomic writes, fully validated reads. Corrupt content reads as explicit
 * unavailable - never an invented empty state, because an invented empty
 * would silently orphan every in-flight expectation. Mutations serialize
 * through a tail promise so concurrent pump/tool writers never interleave
 * partial states. Bounded: terminal expectations are evicted oldest-first
 * beyond capacity, and a file of entirely non-terminal expectations at
 * capacity refuses admission with a typed error rather than dropping live
 * tracking silently.
 */
export class DispatchExpectationStore {
  private readonly filePath: string;
  private readonly clock: () => number;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: { readonly filePath: string; readonly clock?: () => number }) {
    this.filePath = options.filePath;
    this.clock = options.clock ?? Date.now;
  }

  async read(): Promise<ExpectationReadResult> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
      return { kind: "unavailable", error: error instanceof Error ? error.message : String(error) };
    }
    try {
      const validated = validateExpectationFile(JSON.parse(text));
      if (validated === null) return { kind: "unavailable", error: "expectation file failed shape validation" };
      return { kind: "ok", expectations: validated.expectations };
    } catch (error) {
      return { kind: "unavailable", error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async writeState(expectations: readonly DispatchExpectation[]): Promise<void> {
    const state: ExpectationFileState = { version: 1, expectations: [...expectations] };
    await writeFileAtomic(this.filePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  /**
   * Serialized mutation: read fresh, apply, write atomic. A corrupt file
   * refuses the mutation with a typed error - overwriting corrupt state
   * with an invented-empty base would silently orphan every in-flight
   * expectation, which the honesty invariants forbid. Absent is a
   * legitimate empty start: no file means no expectations exist yet.
   */
  async mutate<T>(run: (expectations: DispatchExpectation[]) => { expectations: DispatchExpectation[]; result: T }): Promise<T> {
    const operation = this.tail.then(async () => {
      const current = await this.read();
      if (current.kind === "unavailable") {
        throw new DispatchError(
          "SLP_DISPATCH_EXPECTATION_STORE_UNAVAILABLE",
          `expectation file is corrupt or unreadable - refusing mutation rather than overwriting in-flight tracking with an invented empty state: ${current.error}`,
        );
      }
      const existing = current.kind === "ok" ? [...current.expectations] : [];
      const { expectations, result } = run(existing);
      await this.writeState(expectations);
      return result;
    });
    this.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  /**
   * Record one admitted expectation. Terminal entries evict oldest-first
   * beyond capacity; a capacity file of non-terminal entries refuses with
   * a typed error - live tracking is never silently dropped.
   */
  async admit(expectation: DispatchExpectation): Promise<void> {
    await this.mutate((existing) => {
      const next = [...existing, expectation];
      if (next.length <= MAX_EXPECTATIONS) {
        return { expectations: next, result: undefined };
      }
      const evictionIndex = next.findIndex((entry) => TERMINAL_STATES.has(entry.state));
      if (evictionIndex === -1) {
        throw new DispatchError(
          "SLP_DISPATCH_EXPECTATION_CAPACITY",
          `expectation file is at capacity ${MAX_EXPECTATIONS} with no terminal entries to evict; refusing rather than dropping live tracking`,
        );
      }
      next.splice(evictionIndex, 1);
      return { expectations: next, result: undefined };
    });
  }

  /** Transition one expectation by id, appending bounded evidence. */
  async transition(
    id: string,
    state: DispatchExpectationState,
    note: string,
    extras: Partial<Pick<DispatchExpectation, "pickupRef" | "escalatedAt" | "completionNotifiedAt">> = {},
  ): Promise<DispatchExpectation | null> {
    return await this.mutate((expectations) => {
      const index = expectations.findIndex((entry) => entry.id === id);
      if (index === -1) return { expectations, result: null };
      const current = expectations[index]!;
      const evidence = [...current.evidence, note.slice(0, MAX_EVIDENCE_NOTE_CHARS)];
      while (evidence.length > MAX_EVIDENCE_NOTES) evidence.shift();
      const updated: DispatchExpectation = {
        ...current,
        state,
        stateAt: new Date(this.clock()).toISOString(),
        evidence,
        ...extras,
      };
      const next = [...expectations];
      next[index] = updated;
      return { expectations: next, result: updated };
    });
  }
}

/**
 * Resolve one seat reference (seat key or seatId) to its live platform
 * agent id through durable room state. Returns null when the seat is
 * unknown, carries no agent id, or is not recorded live - callers must
 * never fall back to caller-supplied identity.
 */
export function resolveLiveSeatAgent(room: RoomState, seatRef: string): { readonly seatId: string; readonly agentId: string } | null {
  for (const [key, seat] of Object.entries(room.seats)) {
    if (key !== seatRef && seat?.seatId !== seatRef) continue;
    const agentId = typeof seat?.agentId === "string" ? seat.agentId : null;
    if (agentId === null || agentId.length === 0) return null;
    if (seat?.status !== "live") return null;
    return { seatId: typeof seat.seatId === "string" ? seat.seatId : key, agentId };
  }
  return null;
}

export interface TimelineScanEntry {
  readonly item?: {
    readonly type?: unknown;
    readonly callId?: unknown;
    readonly name?: unknown;
  };
  readonly turnId?: unknown;
}

export type PickupScanResult =
  | { readonly found: true; readonly ref: string }
  | { readonly found: false };

/**
 * Scan recipient timeline entries for exact positive pickup evidence: a
 * tool_call whose callId is exactly paseo-agent-message:<messageId>.
 * Presence is exact; absence proves nothing. No timeline text is read or
 * retained - the evidence ref is the callId identity plus the turn id.
 */
export function scanTimelineForPickup(entries: readonly TimelineScanEntry[], messageId: string): PickupScanResult {
  const expected = `${DISPATCH_PICKUP_PREFIX}${messageId}`;
  for (const entry of entries) {
    const item = entry.item;
    if (item?.type !== "tool_call") continue;
    if (item.callId !== expected) continue;
    const turnId = typeof entry.turnId === "string" && entry.turnId.length > 0 ? entry.turnId : null;
    return { found: true, ref: turnId === null ? expected : `${expected};turn:${turnId}` };
  }
  return { found: false };
}

export type RecipientClassification = "busy" | "idle" | "other";

/**
 * Classify the recipient for honest escalation language. activeTurn or
 * running status means busy - the queue wait may be legitimate. Idle
 * without an active turn means the admission is aging with no observed
 * work. Everything else (error, closed, initializing, unavailable) is
 * other and named exactly. Classification is supporting context, never
 * queue truth.
 */
export function classifyRecipient(snapshot: { readonly status?: unknown; readonly activeTurn?: unknown } | null): { readonly classification: RecipientClassification; readonly statusLabel: string } {
  if (snapshot === null || typeof snapshot.status !== "string") {
    return { classification: "other", statusLabel: "unavailable" };
  }
  const hasActiveTurn = snapshot.activeTurn !== null && typeof snapshot.activeTurn === "object";
  if (snapshot.status === "running" || hasActiveTurn) {
    return { classification: "busy", statusLabel: snapshot.status };
  }
  if (snapshot.status === "idle") {
    return { classification: "idle", statusLabel: "idle" };
  }
  return { classification: "other", statusLabel: snapshot.status };
}

/**
 * Honest escalation detail text. Never claims loss, drop, or queue truth;
 * busy and idle-aging are distinguished exactly; absence of evidence is
 * stated as not-yet-observed.
 */
export function buildEscalationDetail(expectation: DispatchExpectation, classification: RecipientClassification, statusLabel: string, ageMs: number): string {
  const base = `dispatch ${expectation.id} to ${expectation.recipientSeat}: no pickup evidence after ${Math.round(ageMs / 1000)}s of admission (messageId ${expectation.messageId})`;
  const language =
    classification === "busy"
      ? "recipient is busy - the queue wait may be legitimate; pickup not yet observed"
      : classification === "idle"
        ? "recipient is idle and the admission is aging; pickup not observed - status unknown, this is never proof of loss"
        : `recipient status is ${statusLabel}; pickup not observed - status unknown, never proof of loss`;
  return `${base}; ${language}`.slice(0, 240);
}

export interface DispatchPaseoLike {
  readonly agents: {
    ref(id: string): {
      send(text: string, options?: { readonly sourceAgentId?: string; readonly messageId?: string; readonly activeTurnBehavior?: "queue" }): Promise<unknown>;
    };
  };
}

export interface AdmitDispatchOptions {
  readonly room: RoomState;
  readonly senderSeatRef: string;
  readonly recipientSeatRef: string;
  readonly text: string;
  readonly workspaceId: string;
  readonly paseo: DispatchPaseoLike;
  readonly store: DispatchExpectationStore;
  readonly metadata?: Record<string, string>;
  readonly clock?: () => number;
  readonly uuidFactory?: () => string;
}

export interface AdmitDispatchResult {
  readonly expectationId: string;
  readonly messageId: string;
  readonly recipientSeat: string;
  readonly recipientAgentId: string;
}

/**
 * Admit one room-mediated dispatch: resolve both seats to live platform
 * agent ids from durable room state (typed refusal before any send when
 * unresolvable or non-live), generate the messageId inside the wrapper,
 * send exactly once with sourceAgentId and explicit queue semantics, then
 * record the durable expectation. Send resolution is admission only. If
 * the expectation record fails after a successful send, the typed error
 * carries the messageId actionably - an untracked in-flight message is
 * never silent.
 */
export async function admitDispatch(options: AdmitDispatchOptions): Promise<AdmitDispatchResult> {
  const clock = options.clock ?? Date.now;
  const uuid = options.uuidFactory ?? randomUUID;
  const sender = resolveLiveSeatAgent(options.room, options.senderSeatRef);
  if (sender === null) {
    throw new DispatchError(
      "SLP_DISPATCH_SENDER_SEAT_UNAVAILABLE",
      `sender seat ${options.senderSeatRef} does not resolve to a live platform agent in durable room state; no send attempted`,
    );
  }
  const recipient = resolveLiveSeatAgent(options.room, options.recipientSeatRef);
  if (recipient === null) {
    throw new DispatchError(
      "SLP_DISPATCH_RECIPIENT_SEAT_UNAVAILABLE",
      `recipient seat ${options.recipientSeatRef} does not resolve to a live platform agent in durable room state; no send attempted`,
    );
  }
  const messageId = uuid();
  const expectationId = `exp-${uuid()}`;
  try {
    await options.paseo.agents.ref(recipient.agentId).send(options.text, {
      sourceAgentId: sender.agentId,
      messageId,
      activeTurnBehavior: "queue",
    });
  } catch (error) {
    throw new DispatchError(
      "SLP_DISPATCH_ADMISSION_FAILED",
      `admission failed - the send rejected before queue admission: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const admittedAt = new Date(clock()).toISOString();
  const expectation: DispatchExpectation = {
    id: expectationId,
    messageId,
    workspaceId: options.workspaceId,
    senderSeat: sender.seatId,
    senderAgentId: sender.agentId,
    recipientSeat: recipient.seatId,
    recipientAgentId: recipient.agentId,
    admittedAt,
    state: "admitted",
    stateAt: admittedAt,
    pickupRef: null,
    escalatedAt: null,
    completionNotifiedAt: null,
    evidence: [`admitted to ${recipient.seatId} at ${admittedAt}; admission is not pickup`.slice(0, MAX_EVIDENCE_NOTE_CHARS)],
    ...(options.metadata !== undefined ? { metadata: { ...options.metadata } } : {}),
  };
  try {
    await options.store.admit(expectation);
  } catch (error) {
    throw new DispatchError(
      "SLP_DISPATCH_EXPECTATION_RECORD_FAILED",
      `send admitted but the expectation record failed - untracked in-flight message messageId ${messageId} to recipient ${recipient.agentId}: record the expectation manually or escalate; cause: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { expectationId, messageId, recipientSeat: recipient.seatId, recipientAgentId: recipient.agentId };
}

/**
 * Shared store registry: one DispatchExpectationStore per file path per
 * process. The tool surface and the attention bridge both mutate
 * expectations; separate instances serialize only internally and could
 * interleave read-modify-write cycles across instances, losing updates.
 * Keyed by exact file path - tests use unique temp paths so no cross-test
 * state leaks through the registry.
 */
const storeRegistry = new Map<string, DispatchExpectationStore>();

export function expectationStoreFor(filePath: string): DispatchExpectationStore {
  const existing = storeRegistry.get(filePath);
  if (existing !== undefined) return existing;
  const created = new DispatchExpectationStore({ filePath });
  storeRegistry.set(filePath, created);
  return created;
}

/**
 * The single canonical expectation-file derivation every consumer must
 * use. The cwd is canonicalized FIRST because raw and canonical forms of
 * the same workspace genuinely differ on Windows (8.3 aliasing, junctions)
 * - the tool surface and the attention bridge would otherwise write and
 * scan two different files, and expectations admitted through the tool
 * would be invisible to the pump. Canonicalization is idempotent, so
 * callers may pass either form.
 */
export function dispatchExpectationsFilePath(deskRuntime: { deskDirFor(workspaceCwd: string): string }, cwd: string): string {
  return join(deskRuntime.deskDirFor(canonicalizePath(cwd)), "dispatch-expectations.json");
}

export function dispatchExpectationStoreFor(deskRuntime: { deskDirFor(workspaceCwd: string): string }, cwd: string): DispatchExpectationStore {
  return expectationStoreFor(dispatchExpectationsFilePath(deskRuntime, cwd));
}

export type ScanDecision =
  | { readonly kind: "none" }
  | { readonly kind: "pickup"; readonly ref: string }
  | { readonly kind: "escalate"; readonly detail: string }
  | { readonly kind: "expire" };

/**
 * The scan state machine, pure. Positive pickup evidence always wins over
 * aging - absence never proves loss, but presence proves pickup exactly.
 * Expiry is terminal-unknown regardless of prior escalation; escalation
 * fires exactly once because it only applies to the admitted state. Busy
 * and idle-aging classifications produce different honest language; both
 * escalate - the distinction shapes the message, never the threshold.
 */
export function decideScanAction(options: {
  readonly expectation: DispatchExpectation;
  readonly pickup: PickupScanResult;
  readonly classification: RecipientClassification;
  readonly statusLabel: string;
  readonly nowMs: number;
}): ScanDecision {
  const { expectation } = options;
  if (expectation.state !== "admitted" && expectation.state !== "escalated") return { kind: "none" };
  if (options.pickup.found) return { kind: "pickup", ref: options.pickup.ref };
  const ageMs = options.nowMs - Date.parse(expectation.admittedAt);
  if (ageMs >= DISPATCH_EXPIRE_AFTER_MS) return { kind: "expire" };
  if (expectation.state === "admitted" && ageMs >= DISPATCH_ESCALATE_AFTER_MS) {
    return { kind: "escalate", detail: buildEscalationDetail(expectation, options.classification, options.statusLabel, ageMs) };
  }
  return { kind: "none" };
}

export interface CompletionObservation {
  readonly agentId: string;
  readonly turnId: string | null;
  readonly at: number;
}

/**
 * Pure completion matcher. Exact correlation: when the pickup evidence
 * carries the recipient turn id, only the completion of that exact turn
 * counts - an unrelated turn of the same agent never completes the
 * expectation. Degraded fallback when the timeline evidence lacked a turn
 * id: the first completion observed at or after the pickup transition.
 * Never matches never-picked-up expectations, never matches an already
 * notified expectation - the durable completionNotifiedAt is the dedup
 * and restart-survival anchor.
 */
export function completionMatches(expectation: DispatchExpectation, observation: CompletionObservation): boolean {
  if (expectation.state !== "picked-up") return false;
  if (expectation.completionNotifiedAt !== null) return false;
  if (observation.agentId !== expectation.recipientAgentId) return false;
  const marker = ";turn:";
  const turnId = expectation.pickupRef !== null && expectation.pickupRef.includes(marker)
    ? expectation.pickupRef.slice(expectation.pickupRef.indexOf(marker) + marker.length)
    : null;
  if (turnId !== null) {
    return observation.turnId === turnId;
  }
  return observation.at >= Date.parse(expectation.stateAt);
}

/**
 * Completion notification text. Honest attribution: this is a room
 * control-plane observation notice, not a recipient-authored reply.
 */
export function buildCompletionText(expectation: DispatchExpectation): string {
  return `room completion notice: dispatch ${expectation.id} (messageId ${expectation.messageId}) - the recipient turn that picked up this dispatch has been observed complete through the hook/pump plane. This is a room control-plane observation notice, not a recipient-authored reply; verify substantive results before acting on them.`;
}

/**
 * Expiry transition detail. Terminal unknown: the escalation window is
 * exhausted with no pickup evidence ever observed. Still never proof of
 * loss - the platform queue is not introspectable.
 */
export function buildExpiryDetail(expectation: DispatchExpectation): string {
  return `dispatch ${expectation.id} to ${expectation.recipientSeat}: escalation window exhausted, no pickup evidence ever observed - state expired-unknown (messageId ${expectation.messageId}); never proof of loss, the queue is not introspectable`.slice(0, 240);
}
