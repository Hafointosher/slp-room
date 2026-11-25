import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import type { GateCommand, GateEvidence, GateOutcome, GateRunInput } from "./gate-runner.ts";
import { normalizeGateCommand } from "./gate-runner.ts";
import type {
  IntegrationMergeRequest,
  IntegrationMergeResult,
  IntegrationMergeRunner,
} from "./integration-git-runner.ts";

export type MergeQueueItemStatus =
  | "queued"
  | "gate_running"
  | "merge_running"
  | "merged"
  | "gate_red"
  | "gate_error"
  | "gate_timeout"
  | "merge_conflict"
  | "merge_failed"
  | "cancelled"
  | "interrupted";

export type QueueAuthorityKind = "lead" | "human";

export interface QueueAdmission {
  kind: QueueAuthorityKind;
  actorId: string;
  verdictId: string;
  admittedAt?: string | undefined;
}

export interface CancellationAuthority {
  kind: QueueAuthorityKind;
  actorId: string;
  reason?: string | undefined;
}

export interface CancellationRecord {
  authority: { kind: QueueAuthorityKind; actorId: string };
  reason?: string | undefined;
  at: string;
}

export interface InterruptionRecord {
  at: string;
  reason: string;
  previousStatus: string;
}

export interface IntegrationIncident {
  id: string;
  kind: "merge_conflict" | "merge_failed" | "integration_interrupted";
  itemId: string;
  repoId: string;
  lane: string;
  at: string;
  message: string;
}

export interface IntegrationMergeRecord {
  outcome: IntegrationMergeResult["outcome"];
  startedAt: string;
  completedAt: string;
  durationMs: number;
  sourceBranch: string;
  targetBranch: string;
  beforeRevision?: string | undefined;
  afterRevision?: string | undefined;
  conflicts?: string[] | undefined;
  message?: string | undefined;
  localOnly: true;
}

export interface MergeQueueItem {
  schemaVersion: 1;
  id: string;
  repoId: string;
  lane: string;
  candidateId: string;
  candidateRevision: string;
  sourceBranch: string;
  targetBranch: string;
  integrationCwd: string;
  gate: {
    command: GateCommand;
    timeoutMs: number;
    cwd?: string | undefined;
  };
  admission: QueueAdmission;
  mergeMessage: string;
  sequence: number;
  status: MergeQueueItemStatus;
  enqueuedAt: string;
  updatedAt: string;
  gateEvidence?: GateEvidence | undefined;
  mergeRecord?: IntegrationMergeRecord | undefined;
  cancellation?: CancellationRecord | undefined;
  interruption?: InterruptionRecord | undefined;
  incidents?: IntegrationIncident[] | undefined;
  history?: Array<{ at: string; from: string; to: string; reason?: string | undefined }> | undefined;
}

export interface EnqueueMergeRequest {
  id?: string | undefined;
  repoId: string;
  lane: string;
  candidateId: string;
  candidateRevision: string;
  sourceBranch: string;
  targetBranch: string;
  integrationCwd: string;
  gate: {
    command: GateCommand;
    timeoutMs: number;
    cwd?: string | undefined;
  };
  admission: QueueAdmission;
  mergeMessage?: string | undefined;
}

export interface MergeQueueState {
  schemaVersion: 1;
  nextSequence: number;
  items: MergeQueueItem[];
}

export interface MergeQueueStore {
  load(): Promise<MergeQueueState>;
  save(state: MergeQueueState): Promise<void>;
}

export class MergeQueueError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "MergeQueueError";
    this.code = code;
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function emptyState(): MergeQueueState {
  return { schemaVersion: 1, nextSequence: 0, items: [] };
}

/** In-memory store for hermetic tests and embedding harnesses. */
export class MemoryMergeQueueStore implements MergeQueueStore {
  private state: MergeQueueState;

  constructor(initial?: MergeQueueState | undefined) {
    this.state = initial ? clone(initial) : emptyState();
  }

  async load(): Promise<MergeQueueState> {
    return clone(this.state);
  }

  async save(state: MergeQueueState): Promise<void> {
    this.state = clone(state);
  }
}

/** JSON file store using same-directory temporary writes plus rename for replacement. */
export class FileMergeQueueStore implements MergeQueueStore {
  private readonly filePath: string;
  private tempCounter = 0;

  constructor(filePath: string) {
    if (typeof filePath !== "string" || filePath.trim().length === 0) {
      throw new MergeQueueError("INVALID_STORE", "merge queue store path is required");
    }
    this.filePath = path.resolve(filePath);
  }

  async load(): Promise<MergeQueueState> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw error;
    }
    try {
      return JSON.parse(text) as MergeQueueState;
    } catch (error) {
      throw new MergeQueueError(
        "CORRUPT_STORE",
        `merge queue store at ${this.filePath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async save(state: MergeQueueState): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    this.tempCounter += 1;
    const temporary = `${this.filePath}.${process.pid}.${this.tempCounter}.tmp`;
    try {
      const handle = await open(temporary, "w");
      try {
        await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, this.filePath);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function terminal(status: MergeQueueItemStatus): boolean {
  return !["queued", "gate_running", "merge_running"].includes(status);
}

function laneKey(repoId: string, lane: string): string {
  return JSON.stringify([repoId, lane]);
}

function nowIso(): string {
  return new Date().toISOString();
}

function appendHistory(item: MergeQueueItem, from: string, to: string, reason?: string | undefined): void {
  item.history ??= [];
  const entry: { at: string; from: string; to: string; reason?: string | undefined } = {
    at: nowIso(),
    from,
    to,
  };
  if (reason !== undefined) entry.reason = reason;
  item.history.push(entry);
}

function transition(item: MergeQueueItem, to: MergeQueueItemStatus, reason?: string | undefined): void {
  if (item.status === to) {
    item.updatedAt = nowIso();
    return;
  }
  const from = item.status;
  item.status = to;
  item.updatedAt = nowIso();
  appendHistory(item, from, to, reason);
}

function addIncident(item: MergeQueueItem, kind: IntegrationIncident["kind"], message: string): IntegrationIncident {
  item.incidents ??= [];
  const incident: IntegrationIncident = {
    id: `${item.id}:${kind}:${item.incidents.length + 1}`,
    kind,
    itemId: item.id,
    repoId: item.repoId,
    lane: item.lane,
    at: nowIso(),
    message,
  };
  item.incidents.push(incident);
  return incident;
}

function authorityIsValid(value: unknown): value is { kind: QueueAuthorityKind; actorId: string } {
  if (!value || typeof value !== "object") return false;
  const authority = value as { kind?: unknown; actorId?: unknown };
  return (authority.kind === "lead" || authority.kind === "human") && nonEmpty(authority.actorId);
}

function validateAdmission(admission: QueueAdmission): void {
  if (!authorityIsValid(admission)) {
    throw new MergeQueueError(
      "INVALID_ADMISSION",
      "queue admission must carry Lead or Human authority with a non-empty actor id",
    );
  }
  if (!nonEmpty((admission as { verdictId?: unknown }).verdictId)) {
    throw new MergeQueueError("INVALID_ADMISSION", "queue admission must name the pre-existing decision evidence id");
  }
}

function validateCancellationAuthority(authority: CancellationAuthority): void {
  if (!authorityIsValid(authority)) {
    throw new MergeQueueError(
      "UNAUTHORIZED_CANCELLATION",
      "merge queue cancellation requires Lead or Human authority",
    );
  }
}

function validateEnqueue(request: EnqueueMergeRequest): void {
  for (const [name, value] of [
    ["repoId", request.repoId],
    ["lane", request.lane],
    ["candidateId", request.candidateId],
    ["candidateRevision", request.candidateRevision],
    ["sourceBranch", request.sourceBranch],
    ["targetBranch", request.targetBranch],
    ["integrationCwd", request.integrationCwd],
  ] as const) {
    if (!nonEmpty(value)) throw new MergeQueueError("INVALID_ENQUEUE", `${name} must be a non-empty string`);
  }
  if (request.id !== undefined && !nonEmpty(request.id)) {
    throw new MergeQueueError("INVALID_ENQUEUE", "item id must be non-empty when supplied");
  }
  if (!request.gate || typeof request.gate !== "object") {
    throw new MergeQueueError("INVALID_ENQUEUE", "gate declaration is required");
  }
  if (!Number.isFinite(request.gate.timeoutMs) || request.gate.timeoutMs <= 0) {
    throw new MergeQueueError("INVALID_ENQUEUE", "gate timeoutMs must be positive");
  }
  normalizeGateCommand(request.gate.command);
  validateAdmission(request.admission);
}

function validateStoredState(state: MergeQueueState): void {
  if (!state || typeof state !== "object") throw new MergeQueueError("CORRUPT_STORE", "merge queue state is not an object");
  if (state.schemaVersion !== 1) throw new MergeQueueError("CORRUPT_STORE", "merge queue schemaVersion must be 1");
  if (!Number.isInteger(state.nextSequence) || state.nextSequence < 0) {
    throw new MergeQueueError("CORRUPT_STORE", "merge queue nextSequence must be a non-negative integer");
  }
  if (!Array.isArray(state.items)) throw new MergeQueueError("CORRUPT_STORE", "merge queue items must be an array");
  const ids = new Set<string>();
  for (const item of state.items) {
    if (!item || typeof item !== "object") throw new MergeQueueError("CORRUPT_STORE", "merge queue item is not an object");
    for (const [field, value] of [
      ["id", item.id],
      ["repoId", item.repoId],
      ["lane", item.lane],
      ["candidateId", item.candidateId],
      ["candidateRevision", item.candidateRevision],
      ["sourceBranch", item.sourceBranch],
      ["targetBranch", item.targetBranch],
      ["integrationCwd", item.integrationCwd],
      ["status", item.status],
    ] as const) {
      if (!nonEmpty(value)) throw new MergeQueueError("CORRUPT_STORE", `merge queue item ${field} is missing`);
    }
    if (ids.has(item.id)) throw new MergeQueueError("CORRUPT_STORE", `duplicate merge queue item id ${item.id}`);
    ids.add(item.id);
    if (!Number.isInteger(item.sequence) || item.sequence < 0) {
      throw new MergeQueueError("CORRUPT_STORE", `merge queue item ${item.id} has an invalid sequence`);
    }
    if (!item.gate || typeof item.gate !== "object" || !Number.isFinite(item.gate.timeoutMs)) {
      throw new MergeQueueError("CORRUPT_STORE", `merge queue item ${item.id} has no valid gate declaration`);
    }
    if (!authorityIsValid(item.admission)) {
      throw new MergeQueueError("CORRUPT_STORE", `merge queue item ${item.id} has invalid admission authority`);
    }
  }
}

function recoverInterrupted(state: MergeQueueState): MergeQueueState {
  const statuses = new Set<string>([
    "queued",
    "gate_running",
    "merge_running",
    "merged",
    "gate_red",
    "gate_error",
    "gate_timeout",
    "merge_conflict",
    "merge_failed",
    "cancelled",
    "interrupted",
  ]);
  const recovered = clone(state);
  const at = nowIso();
  for (const item of recovered.items) {
    const previousStatus = String(item.status);
    const unknown = !statuses.has(previousStatus);
    const running = previousStatus === "gate_running" || previousStatus === "merge_running";
    if (!unknown && !running) continue;
    item.status = "interrupted";
    item.updatedAt = at;
    item.interruption = {
      at,
      previousStatus,
      reason: unknown
        ? "merge queue recovered an unknown item state; it was interrupted fail-closed"
        : "merge queue restarted while the item was running; completion is unknown",
    };
    appendHistory(item, previousStatus, "interrupted", "crash recovery");
    addIncident(item, "integration_interrupted", item.interruption.reason);
  }
  const highestSequence = recovered.items.reduce((highest, item) => Math.max(highest, item.sequence + 1), 0);
  recovered.nextSequence = Math.max(recovered.nextSequence, highestSequence);
  return recovered;
}

function gateFailureStatus(outcome: GateOutcome): MergeQueueItemStatus {
  if (outcome === "red") return "gate_red";
  if (outcome === "timeout") return "gate_timeout";
  return "gate_error";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface GateRunnerLike {
  run(input: GateRunInput): Promise<GateEvidence>;
}

export interface IntegrationIncidentSink {
  emit(incident: IntegrationIncident): void | Promise<void>;
}

export interface MergeQueueOptions {
  store: MergeQueueStore;
  gateRunner: GateRunnerLike;
  mergeRunner: IntegrationMergeRunner;
  incidentSink?: IntegrationIncidentSink | undefined;
  autoStart?: boolean | undefined;
}

/** Deterministic FIFO merge queue, serialized independently for each repository lane. */
export class MergeQueue {
  private readonly store: MergeQueueStore;
  private readonly gateRunner: GateRunnerLike;
  private readonly mergeRunner: IntegrationMergeRunner;
  private readonly incidentSink: IntegrationIncidentSink | undefined;
  private readonly items = new Map<string, MergeQueueItem>();
  private nextSequence = 0;
  private started = false;
  private transactionTail: Promise<void> = Promise.resolve();
  private readonly lanePumps = new Map<string, Promise<void>>();
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(options: MergeQueueOptions, state: MergeQueueState) {
    this.store = options.store;
    this.gateRunner = options.gateRunner;
    this.mergeRunner = options.mergeRunner;
    this.incidentSink = options.incidentSink;
    this.nextSequence = state.nextSequence;
    for (const item of state.items) this.items.set(item.id, clone(item));
  }

  static async open(options: MergeQueueOptions): Promise<MergeQueue> {
    const loaded = await options.store.load();
    validateStoredState(loaded);
    const recovered = recoverInterrupted(loaded);
    if (JSON.stringify(recovered) !== JSON.stringify(loaded)) await options.store.save(recovered);
    const queue = new MergeQueue(options, recovered);
    if (options.autoStart !== false) queue.start();
    return queue;
  }

  start(): void {
    this.started = true;
    const lanes = new Set<string>();
    for (const item of this.items.values()) {
      if (item.status === "queued") lanes.add(laneKey(item.repoId, item.lane));
    }
    for (const lane of lanes) this.pumpLane(lane);
  }

  async enqueue(request: EnqueueMergeRequest): Promise<MergeQueueItem> {
    validateEnqueue(request);
    const item = await this.transact(() => {
      const id = request.id ?? `mq-${randomUUID()}`;
      if (this.items.has(id)) throw new MergeQueueError("DUPLICATE_ITEM", `merge queue item ${id} already exists`);
      const at = nowIso();
      const sequence = this.nextSequence;
      this.nextSequence += 1;
      const gate: MergeQueueItem["gate"] = {
        command: clone(request.gate.command),
        timeoutMs: request.gate.timeoutMs,
      };
      if (request.gate.cwd !== undefined) gate.cwd = request.gate.cwd;
      const created: MergeQueueItem = {
        schemaVersion: 1,
        id,
        repoId: request.repoId,
        lane: request.lane,
        candidateId: request.candidateId,
        candidateRevision: request.candidateRevision,
        sourceBranch: request.sourceBranch,
        targetBranch: request.targetBranch,
        integrationCwd: request.integrationCwd,
        gate,
        admission: clone(request.admission),
        mergeMessage: request.mergeMessage ?? `Merge ${request.candidateId}`,
        sequence,
        status: "queued",
        enqueuedAt: at,
        updatedAt: at,
        incidents: [],
      };
      appendHistory(created, "created", "queued");
      this.items.set(id, created);
      return clone(created);
    });
    this.pumpLane(laneKey(item.repoId, item.lane));
    return item;
  }

  async cancel(itemId: string, authority: CancellationAuthority): Promise<MergeQueueItem> {
    validateCancellationAuthority(authority);
    const item = await this.transact(() => {
      const existing = this.items.get(itemId);
      if (!existing) throw new MergeQueueError("ITEM_NOT_FOUND", `merge queue item ${itemId} does not exist`);
      if (terminal(existing.status) || existing.cancellation) return clone(existing);
      const cancellation: CancellationRecord = {
        authority: { kind: authority.kind, actorId: authority.actorId },
        at: nowIso(),
      };
      if (authority.reason !== undefined) cancellation.reason = authority.reason;
      existing.cancellation = cancellation;
      if (existing.status === "queued") transition(existing, "cancelled", authority.reason);
      else existing.updatedAt = nowIso();
      return clone(existing);
    });
    this.activeControllers.get(itemId)?.abort();
    return item;
  }

  getItem(itemId: string): MergeQueueItem | undefined {
    const item = this.items.get(itemId);
    return item ? clone(item) : undefined;
  }

  listItems(filter: { repoId?: string | undefined; lane?: string | undefined } = {}): MergeQueueItem[] {
    return [...this.items.values()]
      .filter((item) => filter.repoId === undefined || item.repoId === filter.repoId)
      .filter((item) => filter.lane === undefined || item.lane === filter.lane)
      .sort((left, right) => left.sequence - right.sequence)
      .map((item) => clone(item));
  }

  async whenIdle(): Promise<void> {
    for (;;) {
      await this.transactionTail;
      const pumps = [...this.lanePumps.values()];
      if (pumps.length === 0) return;
      await Promise.allSettled(pumps);
    }
  }

  private pumpLane(lane: string): void {
    if (!this.started || this.lanePumps.has(lane)) return;
    const pump = (async (): Promise<void> => {
      try {
        for (;;) {
          const next = [...this.items.values()]
            .filter((item) => item.status === "queued" && laneKey(item.repoId, item.lane) === lane)
            .sort((left, right) => left.sequence - right.sequence)[0];
          if (!next) return;
          await this.processItem(next.id);
        }
      } finally {
        this.lanePumps.delete(lane);
      }
    })();
    this.lanePumps.set(lane, pump);
    void pump.catch(() => undefined);
  }

  private async processItem(itemId: string): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(itemId, controller);
    let stage: "gate" | "merge" = "gate";
    try {
      const began = await this.transact(() => {
        const item = this.items.get(itemId);
        if (!item || item.status !== "queued" || item.cancellation) return false;
        transition(item, "gate_running");
        return true;
      });
      if (!began) return;

      const queued = this.items.get(itemId);
      if (!queued) return;
      const gateEvidence = await this.gateRunner.run({
        itemId,
        artifactPrefix: itemId,
        command: clone(queued.gate.command),
        cwd: queued.gate.cwd ?? queued.integrationCwd,
        timeoutMs: queued.gate.timeoutMs,
        signal: controller.signal,
      });

      const afterGate = await this.transact(() => {
        const item = this.items.get(itemId);
        if (!item || item.status !== "gate_running") return "stopped" as const;
        item.gateEvidence = clone(gateEvidence);
        if (item.cancellation) {
          transition(item, "cancelled", item.cancellation.reason);
          return "cancelled" as const;
        }
        if (gateEvidence.outcome !== "green") {
          transition(item, gateFailureStatus(gateEvidence.outcome), `gate outcome was ${gateEvidence.outcome}`);
          return "done" as const;
        }
        transition(item, "merge_running", "gate evidence is green");
        return "merge" as const;
      });
      if (afterGate !== "merge") return;

      stage = "merge";
      const current = this.items.get(itemId);
      if (!current) return;
      const startedAt = new Date();
      const started = performance.now();
      const mergeResult = await this.mergeRunner.merge({
        itemId,
        cwd: current.integrationCwd,
        targetBranch: current.targetBranch,
        sourceBranch: current.sourceBranch,
        mergeMessage: current.mergeMessage,
        signal: controller.signal,
      });
      const completedAt = new Date();
      const record = this.mergeRecord(current, mergeResult, startedAt, completedAt, performance.now() - started);

      let incidentToEmit: IntegrationIncident | undefined;
      await this.transact(() => {
        const item = this.items.get(itemId);
        if (!item || item.status !== "merge_running") return;
        item.mergeRecord = record;
        if (item.cancellation) {
          item.interruption = {
            at: nowIso(),
            previousStatus: "merge_running",
            reason: "cancelled while the local merge was running; repository completion state is unknown",
          };
          transition(item, "interrupted", item.interruption.reason);
          incidentToEmit = addIncident(item, "integration_interrupted", item.interruption.reason);
          return;
        }
        if (mergeResult.outcome === "merged") {
          transition(item, "merged", "local integration merge completed");
          return;
        }
        if (mergeResult.outcome === "conflict") {
          transition(item, "merge_conflict", mergeResult.message);
          incidentToEmit = addIncident(item, "merge_conflict", mergeResult.message);
          return;
        }
        if (mergeResult.outcome === "failed") {
          transition(item, "merge_failed", mergeResult.message);
          incidentToEmit = addIncident(item, "merge_failed", mergeResult.message);
          return;
        }
        item.interruption = {
          at: nowIso(),
          previousStatus: "merge_running",
          reason: "local merge was cancelled before completion could be proven",
        };
        transition(item, "interrupted", item.interruption.reason);
        incidentToEmit = addIncident(item, "integration_interrupted", item.interruption.reason);
      });
      if (incidentToEmit) await this.emitIncident(incidentToEmit);
    } catch (error) {
      await this.recordProcessingError(itemId, stage, error).catch(() => undefined);
    } finally {
      this.activeControllers.delete(itemId);
    }
  }

  private mergeRecord(
    item: MergeQueueItem,
    result: IntegrationMergeResult,
    startedAt: Date,
    completedAt: Date,
    durationMs: number,
  ): IntegrationMergeRecord {
    const record: IntegrationMergeRecord = {
      outcome: result.outcome,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: Math.max(0, Math.round(durationMs)),
      sourceBranch: item.sourceBranch,
      targetBranch: item.targetBranch,
      localOnly: true,
    };
    if ("beforeRevision" in result) record.beforeRevision = result.beforeRevision;
    if ("afterRevision" in result) record.afterRevision = result.afterRevision;
    if ("conflicts" in result) record.conflicts = [...result.conflicts];
    if ("message" in result) record.message = result.message;
    return record;
  }

  private async emitIncident(incident: IntegrationIncident): Promise<void> {
    if (!this.incidentSink) return;
    try {
      await this.incidentSink.emit(clone(incident));
    } catch {
      // The durable incident remains on the queue item; sink delivery is best-effort at this core boundary.
    }
  }

  private async recordProcessingError(itemId: string, stage: "gate" | "merge", error: unknown): Promise<void> {
    const message = errorText(error);
    let incidentToEmit: IntegrationIncident | undefined;
    await this.transact(() => {
      const item = this.items.get(itemId);
      if (!item || terminal(item.status)) return;
      if (stage === "gate" && item.status === "gate_running") {
        transition(item, "gate_error", message);
        return;
      }
      if (stage === "merge" && item.status === "merge_running") {
        transition(item, "merge_failed", message);
        incidentToEmit = addIncident(item, "merge_failed", message);
      }
    });
    if (incidentToEmit) await this.emitIncident(incidentToEmit);
  }

  private async transact<T>(mutate: () => T): Promise<T> {
    const run = this.transactionTail.then(() => this.commit(mutate));
    this.transactionTail = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  private async commit<T>(mutate: () => T): Promise<T> {
    const before = this.captureState();
    try {
      const value = mutate();
      await this.store.save(this.captureState());
      return value;
    } catch (error) {
      this.restoreState(before);
      throw error;
    }
  }

  private captureState(): MergeQueueState {
    return {
      schemaVersion: 1,
      nextSequence: this.nextSequence,
      items: [...this.items.values()].map((item) => clone(item)),
    };
  }

  private restoreState(state: MergeQueueState): void {
    this.items.clear();
    for (const item of state.items) this.items.set(item.id, clone(item));
    this.nextSequence = state.nextSequence;
  }
}
