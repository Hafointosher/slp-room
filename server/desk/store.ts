import { randomUUID } from "node:crypto";
import { copyFile, mkdir, open as openFile, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { AssignmentSchema, AssignmentCreateInputSchema, AssignmentUpdateInputSchema, CandidateSchema, CandidateRegisterInputSchema, CapabilityGapInputSchema, CapabilityGapSchema, DESK_EVENT_SCHEMA_VERSION, DeskActorSchema, DeskEventSchema, DeskSnapshotSchema, HandoffInputSchema, HandoffSchema, IncidentRecordInputSchema, IncidentSchema, IncidentTransitionInputSchema, IntegrationAttemptInputSchema, IntegrationAttemptSchema, IntegrationAttestationInputSchema, IntegrationAttestationSchema, MergeQueueItemSchema, ReviewSchema, ReviewSubmitInputSchema, CandidateVerdictSchema, VerdictRecordInputSchema, IntegrationEnqueueInputSchema, HumanNeededDeclarationSchema, HumanNeededDeclareInputSchema, DependencyDeclarationSchema, DependencyDeclareInputSchema } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { Assignment, AssignmentCreateInput, AssignmentStatus, AssignmentUpdateInput, Candidate, CandidateInvalidation, CandidateRegisterInput, CapabilityGap, CapabilityGapInput, CandidateVerdict, DeskActor, DeskEvent, DeskSnapshot, Handoff, HandoffInput, Incident, IncidentRecordInput, IncidentTransitionInput, IntegrationAttempt, IntegrationAttemptInput, IntegrationAttestation, IntegrationAttestationInput, IntegrationEnqueueInput, MergeQueueItem, MergeQueueStatus, Review, ReviewSubmitInput, VerdictRecordInput, HumanNeededDeclaration, HumanNeededDeclareInput, DependencyDeclaration, DependencyDeclareInput } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { assertCanDeclare, assertCanEnqueueIntegration, assertCanMutateAssignment, assertCanRecordVerdict, assertCanRegisterCandidate, assertCanSubmitHandoff, assertCanSubmitReview } from "./authority.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { canonicalSha256, stableStringify, stripUndefinedObjectProperties } from "./canonical.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "./errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { applyDeskEvent, createEmptySnapshot } from "./reducer.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { canonicalizePath } from "../util/paths.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { acquireDeskWriteLock, type DeskWriteLock } from "./lock.ts";

type EventType = DeskEvent["type"];
type EventFor<TType extends EventType> = Extract<DeskEvent, { type: TType }>;
type EventPayload<TType extends EventType> = EventFor<TType>["payload"];

export interface DeskStoreOptions {
  deskDir?: string;
  repoRoot?: string;
  clock?: () => string;
  idFactory?: (kind: string) => string;
}

export interface DeskStorePaths {
  deskDir: string;
  eventsPath: string;
  ledgerPath: string;
  quarantineDir: string;
  gitignorePath: string;
}

export interface DeskRecoveryAction {
  kind: "ledger_rebuilt" | "ledger_quarantined";
  path: string;
  backupPath?: string;
}

export interface ParsedEventLog {
  events: DeskEvent[];
  snapshot: DeskSnapshot;
}

export interface EventLogFailure {
  line: number;
  reason: string;
  details?: unknown;
}

export type LedgerLoadResult =
  | { status: "missing" }
  | { status: "valid"; snapshot: DeskSnapshot }
  | { status: "corrupt"; reason: string; details?: unknown };

const OPENING = Symbol("desk-store-opening");
const activeStores = new Map<string, DeskStore | typeof OPENING>();

const ASSIGNMENT_TRANSITIONS: Record<AssignmentStatus, AssignmentStatus[]> = {
  open: ["in_progress", "blocked", "cancelled"],
  in_progress: ["blocked", "handoff_ready", "in_review", "cancelled"],
  blocked: ["in_progress", "cancelled"],
  handoff_ready: ["in_review", "in_progress", "cancelled"],
  in_review: ["in_progress", "accepted", "cancelled"],
  accepted: ["integrated", "cancelled"],
  integrated: [],
  cancelled: [],
};

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function schemaIssues(error: z.ZodError): Array<{ path: PropertyKey[]; code: string; message: string }> {
  return error.issues.map((issue) => ({ path: issue.path, code: issue.code, message: issue.message }));
}

function parseSchema<T>(schema: z.ZodType<T>, value: unknown, subject: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, `${subject} failed schema validation`, {
      issues: schemaIssues(parsed.error),
    });
  }
  return stripUndefinedObjectProperties(parsed.data);
}

function parseActor(actor: DeskActor): DeskActor {
  return parseSchema(DeskActorSchema, actor, "desk actor");
}

function storeKeyFor(deskDir: string): string {
  const canonical = canonicalizePath(deskDir);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function pathsFor(deskDir: string): DeskStorePaths {
  const resolved = resolve(deskDir);
  return {
    deskDir: resolved,
    eventsPath: join(resolved, "events.jsonl"),
    ledgerPath: join(resolved, "ledger.json"),
    quarantineDir: join(resolved, "quarantine"),
    gitignorePath: join(resolved, ".gitignore"),
  };
}

async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function writeFileAtomic(path: string, text: string): Promise<void> {
  const tempPath = join(dirname(path), `${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof openFile>> | null = null;
  try {
    handle = await openFile(tempPath, "w");
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tempPath, path);
  } catch (error) {
    if (handle !== null) {
      await handle.close().catch(() => undefined);
    }
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

// FIX-06 (KI-18) — incremental tail validation primitive. Reads ONLY a trailing
// window of the event log (never a full re-parse per mutation) and extracts the
// final committed event's sequence + hash. Correctness property: the final line
// is always captured complete — if it exceeds the window, the window expands
// (x4) up to whole-file size, so the parse is correct for any event size.
// Exported for direct unit pinning; internal to the desk module otherwise.
export type EventLogTailTip =
  | { status: "empty" }
  | { status: "ok"; seq: number; hash: string }
  | { status: "unparseable"; reason: string };

const TAIL_READ_INITIAL_WINDOW_BYTES = 16 * 1024;

export async function readEventLogTailTip(eventsPath: string): Promise<EventLogTailTip> {
  let size: number;
  try {
    size = (await stat(eventsPath)).size;
  } catch (error) {
    if (typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "empty" };
    }
    throw error;
  }
  if (size === 0) {
    return { status: "empty" };
  }

  let window = Math.min(size, TAIL_READ_INITIAL_WINDOW_BYTES);
  for (;;) {
    const handle = await openFile(eventsPath, "r");
    let text: string;
    try {
      const buffer = Buffer.alloc(window);
      await handle.read(buffer, 0, window, size - window);
      text = buffer.toString("utf8");
    } finally {
      await handle.close();
    }

    // A healthy log ends with exactly one trailing newline; anything after the
    // final newline marks a torn tail (crash-mid-write shape) — unparseable for
    // tip-agreement purposes, and the reopen path classifies it properly.
    const lastNewline = text.lastIndexOf("\n");
    if (lastNewline === -1) {
      // No newline inside the window: the final line itself is longer than the
      // window — expand, unless the whole file already is one line.
      if (window < size) {
        window = Math.min(size, window * 4);
        continue;
      }
    } else {
      const trailing = text.slice(lastNewline + 1);
      if (trailing.length > 0) {
        return { status: "unparseable", reason: "torn tail — content after the final newline" };
      }
      const lineStart = text.lastIndexOf("\n", lastNewline - 1) + 1;
      if (lineStart > 0 || window === size) {
        const line = text.slice(lineStart, lastNewline);
        try {
          const parsed = JSON.parse(line) as { seq?: unknown; hash?: unknown };
          if (typeof parsed.seq === "number" && typeof parsed.hash === "string") {
            return { status: "ok", seq: parsed.seq, hash: parsed.hash };
          }
          return { status: "unparseable", reason: "final line lacks numeric seq or string hash" };
        } catch {
          return { status: "unparseable", reason: "final line is not valid JSON" };
        }
      }
      // The final line's start lies beyond the window — expand and retry.
      window = Math.min(size, window * 4);
      continue;
    }
    // Whole file is a single line.
    try {
      const parsed = JSON.parse(text) as { seq?: unknown; hash?: unknown };
      if (typeof parsed.seq === "number" && typeof parsed.hash === "string") {
        return { status: "ok", seq: parsed.seq, hash: parsed.hash };
      }
      return { status: "unparseable", reason: "single-line file lacks numeric seq or string hash" };
    } catch {
      return { status: "unparseable", reason: "single-line file is not valid JSON" };
    }
  }
}

async function appendBytesDurable(path: string, bytes: Buffer): Promise<void> {
  let handle: Awaited<ReturnType<typeof openFile>> | null = null;
  try {
    handle = await openFile(path, "a");
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
      if (bytesWritten <= 0) {
        throw new Error("event log write made no progress");
      }
      offset += bytesWritten;
    }
    await handle.sync();
  } finally {
    if (handle !== null) {
      await handle.close();
    }
  }
}

function unsafeTimestampPart(value: string): string {
  return value.replace(/[^0-9A-Za-z_-]/g, "-");
}

export async function quarantineFile(path: string, quarantineDir: string, clock: () => string): Promise<string> {
  await mkdir(quarantineDir, { recursive: true });
  const backupPath = join(
    quarantineDir,
    `${basename(path)}.${unsafeTimestampPart(clock())}.${randomUUID()}.corrupt`,
  );
  await copyFile(path, backupPath);
  return backupPath;
}

function unsignedEvent(event: DeskEvent): Record<string, unknown> {
  return {
    schemaVersion: event.schemaVersion,
    seq: event.seq,
    at: event.at,
    actor: event.actor,
    type: event.type,
    payload: event.payload,
    prevHash: event.prevHash,
  };
}

function eventHash(event: DeskEvent): string {
  return canonicalSha256(unsignedEvent(event));
}

function expectedEventId(seq: number, hash: string): string {
  return `evt-${seq}-${hash.slice(0, 16)}`;
}

export function parseEventLog(text: string): { parsed?: ParsedEventLog; failure?: EventLogFailure } {
  if (text.length > 0 && !text.endsWith("\n")) {
    return {
      failure: {
        line: text.split("\n").length,
        reason: "event log does not end with a newline; treating the tail as truncated",
      },
    };
  }

  const lines = text.length === 0 ? [] : text.slice(0, -1).split("\n");
  const events: DeskEvent[] = [];
  const snapshot = createEmptySnapshot();
  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    if (line.trim().length === 0) {
      return { failure: { line: lineNumber, reason: "event log contains a blank line" } };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      return {
        failure: {
          line: lineNumber,
          reason: "event line is not valid JSON",
          details: { message: error instanceof Error ? error.message : String(error) },
        },
      };
    }
    const parsedEvent = DeskEventSchema.safeParse(raw);
    if (!parsedEvent.success) {
      return {
        failure: {
          line: lineNumber,
          reason: "event line failed schema validation",
          details: { issues: schemaIssues(parsedEvent.error) },
        },
      };
    }
    const event = parsedEvent.data;
    if (event.seq !== index + 1) {
      return {
        failure: {
          line: lineNumber,
          reason: "event sequence is not contiguous",
          details: { expected: index + 1, actual: event.seq },
        },
      };
    }
    const previousHash = index === 0 ? null : events[index - 1]?.hash ?? null;
    if (event.prevHash !== previousHash) {
      return { failure: { line: lineNumber, reason: "event previous-hash link is broken" } };
    }
    const actualHash = eventHash(event);
    if (actualHash !== event.hash) {
      return {
        failure: {
          line: lineNumber,
          reason: "event hash mismatch",
          details: { expected: actualHash, actual: event.hash },
        },
      };
    }
    if (event.id !== expectedEventId(event.seq, event.hash)) {
      return { failure: { line: lineNumber, reason: "event id does not match its content hash" } };
    }
    try {
      applyDeskEvent(snapshot, event);
    } catch (error) {
      return {
        failure: {
          line: lineNumber,
          reason: "event cannot be replayed into the desk snapshot",
          details: {
            message: error instanceof Error ? error.message : String(error),
            code: error instanceof DeskError ? error.code : undefined,
          },
        },
      };
    }
    events.push(event);
  }
  return { parsed: { events, snapshot } };
}

export async function loadLedger(path: string): Promise<LedgerLoadResult> {
  const text = await readTextIfExists(path);
  if (text === null) {
    return { status: "missing" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      status: "corrupt",
      reason: "ledger is not valid JSON",
      details: { message: error instanceof Error ? error.message : String(error) },
    };
  }
  const parsed = DeskSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: "corrupt",
      reason: "ledger failed snapshot schema validation",
      details: { issues: schemaIssues(parsed.error) },
    };
  }
  return { status: "valid", snapshot: parsed.data };
}

export function hashAtSequence(events: DeskEvent[], sequence: number): string | null {
  if (sequence === 0) {
    return null;
  }
  return events[sequence - 1]?.hash ?? null;
}

function assertValidActorCanRecordIntegrationAttempt(actor: DeskActor): void {
  if (actor.role !== "system" && actor.role !== "lead") {
    throw new DeskError(
      DeskErrorCodes.AUTHORITY_SYSTEM_REQUIRED,
      "only the plugin system or Lead may record an integration attempt",
      { actorId: actor.id, role: actor.role },
    );
  }
}

function queueStatusForAttempt(status: IntegrationAttempt["status"]): MergeQueueStatus {
  if (status === "running") {
    return "running";
  }
  if (status === "succeeded") {
    return "completed";
  }
  if (status === "interrupted" || status === "conflicted") {
    return "interrupted";
  }
  return "failed";
}

function assertAssignmentTransition(from: AssignmentStatus, to: AssignmentStatus): void {
  if (from === to) {
    return;
  }
  if (!ASSIGNMENT_TRANSITIONS[from].includes(to)) {
    throw new DeskError(DeskErrorCodes.INVALID_STATE_TRANSITION, "assignment status transition is not allowed", {
      from,
      to,
    });
  }
}

function compareStringsDeterministic(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function downstreamAssignments(snapshot: DeskSnapshot, rootAssignmentId: string): string[] {
  const reverse = new Map<string, string[]>();
  for (const assignment of Object.values(snapshot.assignments)) {
    for (const dependency of assignment.dependencies) {
      const dependents = reverse.get(dependency) ?? [];
      dependents.push(assignment.id);
      reverse.set(dependency, dependents);
    }
  }
  const visited = new Set<string>();
  const queue = [...(reverse.get(rootAssignmentId) ?? [])].sort();
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || visited.has(current)) {
      continue;
    }
    visited.add(current);
    queue.push(...[...(reverse.get(current) ?? [])].sort());
  }
  return [...visited].sort();
}

export class DeskStore {
  readonly paths: DeskStorePaths;
  readonly recoveryActions: DeskRecoveryAction[];

  private snapshot: DeskSnapshot;
  private readonly clock: () => string;
  private readonly idFactory: (kind: string) => string;
  private readonly key: string;
  private readonly writeLock: DeskWriteLock | undefined;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private closePromise: Promise<void> | null = null;

  private constructor(
    paths: DeskStorePaths,
    snapshot: DeskSnapshot,
    clock: () => string,
    idFactory: (kind: string) => string,
    key: string,
    recoveryActions: DeskRecoveryAction[],
    writeLock?: DeskWriteLock,
  ) {
    this.paths = paths;
    this.snapshot = snapshot;
    this.clock = clock;
    this.idFactory = idFactory;
    this.key = key;
    this.recoveryActions = recoveryActions;
    this.writeLock = writeLock;
  }

  static async open(options: DeskStoreOptions): Promise<DeskStore> {
    if (options.deskDir === undefined && options.repoRoot === undefined) {
      throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "DeskStore.open requires deskDir or repoRoot");
    }
    const paths = pathsFor(options.deskDir ?? join(options.repoRoot as string, ".paseo-slp", "desk"));
    const key = storeKeyFor(paths.deskDir);
    if (activeStores.has(key)) {
      throw new DeskError(DeskErrorCodes.STORE_ALREADY_OPEN, "a desk store for this path is already open in this process", {
        reason: "already_open_in_process",
        deskDir: paths.deskDir,
      });
    }
    activeStores.set(key, OPENING);
    try {
      const store = await DeskStore.openUncached(paths, key, options);
      activeStores.set(key, store);
      return store;
    } catch (error) {
      activeStores.delete(key);
      throw error;
    }
  }

  private static async openUncached(
    paths: DeskStorePaths,
    key: string,
    options: DeskStoreOptions,
  ): Promise<DeskStore> {
    const clock = options.clock ?? (() => new Date().toISOString());
    const idFactory = options.idFactory ?? ((kind: string) => `${kind}-${randomUUID()}`);
    const recoveryActions: DeskRecoveryAction[] = [];
    await mkdir(paths.deskDir, { recursive: true });
    // Cross-process exclusion (KI-16f): exactly one OS process may hold the desk
    // open for write. Acquisition happens before any further mutation and is
    // released on every failure path below; pure read paths never reach here.
    const writeLock = await acquireDeskWriteLock(paths.deskDir);
    try {
      return await DeskStore.openUncachedWithLock(paths, key, options, clock, idFactory, recoveryActions, writeLock);
    } catch (error) {
      await writeLock.release().catch(() => undefined);
      throw error;
    }
  }

  private static async openUncachedWithLock(
    paths: DeskStorePaths,
    key: string,
    options: DeskStoreOptions,
    clock: () => string,
    idFactory: (kind: string) => string,
    recoveryActions: DeskRecoveryAction[],
    writeLock: DeskWriteLock,
  ): Promise<DeskStore> {
    for (const artifactDir of ["assignments", "candidates", "reviews", "handoffs", "incidents", "integrations"]) {
      await mkdir(join(paths.deskDir, artifactDir), { recursive: true });
    }
    if ((await readTextIfExists(paths.gitignorePath)) === null) {
      await writeFileAtomic(paths.gitignorePath, "*\n");
    }

    const eventsText = await readTextIfExists(paths.eventsPath);
    const ledger = await loadLedger(paths.ledgerPath);
    if (eventsText !== null) {
      const parsedLog = parseEventLog(eventsText);
      if (parsedLog.failure !== undefined || parsedLog.parsed === undefined) {
        const backupPath = await quarantineFile(paths.eventsPath, paths.quarantineDir, clock);
        throw new DeskError(DeskErrorCodes.CORRUPT_EVENT_LOG, "event log is corrupt; refusing to open or reset it", {
          ...parsedLog.failure,
          backupPath,
        });
      }

      const { events, snapshot } = parsedLog.parsed;
      if (ledger.status === "valid") {
        const ledgerHead = ledger.snapshot.eventLogHeadHash;
        const expectedHead = hashAtSequence(events, ledger.snapshot.lastSequence);
        const ledgerAhead = ledger.snapshot.lastSequence > events.length;
        if (ledgerAhead || ledgerHead !== expectedHead) {
          const eventBackupPath = await quarantineFile(paths.eventsPath, paths.quarantineDir, clock);
          const ledgerBackupPath = await quarantineFile(paths.ledgerPath, paths.quarantineDir, clock);
          throw new DeskError(
            DeskErrorCodes.CORRUPT_EVENT_LOG,
            "ledger proves the event log is truncated or diverged; refusing to open",
            {
              reason: "ledger_event_head_mismatch",
              ledgerLastSequence: ledger.snapshot.lastSequence,
              eventLogLength: events.length,
              eventBackupPath,
              ledgerBackupPath,
            },
          );
        }
      }

      const rebuiltSnapshot = snapshot;
      if (ledger.status === "corrupt") {
        const backupPath = await quarantineFile(paths.ledgerPath, paths.quarantineDir, clock);
        recoveryActions.push({ kind: "ledger_quarantined", path: paths.ledgerPath, backupPath });
      }
      const ledgerIsCurrent =
        ledger.status === "valid" && stableStringify(ledger.snapshot) === stableStringify(rebuiltSnapshot);
      const ledgerAtEventTip =
        ledger.status === "valid" &&
        ledger.snapshot.lastSequence === events.length &&
        ledger.snapshot.eventLogHeadHash === hashAtSequence(events, events.length);
      if (ledgerAtEventTip && !ledgerIsCurrent) {
        const backupPath = await quarantineFile(paths.ledgerPath, paths.quarantineDir, clock);
        recoveryActions.push({ kind: "ledger_quarantined", path: paths.ledgerPath, backupPath });
      }
      if (!ledgerIsCurrent) {
        try {
          await writeFileAtomic(paths.ledgerPath, `${stableStringify(rebuiltSnapshot)}\n`);
        } catch (error) {
          throw new DeskError(DeskErrorCodes.LEDGER_WRITE_FAILED, "failed to rebuild materialized desk ledger", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
        recoveryActions.push({ kind: "ledger_rebuilt", path: paths.ledgerPath });
      }
      return new DeskStore(paths, rebuiltSnapshot, clock, idFactory, key, recoveryActions, writeLock);
    }

    if (ledger.status === "valid" && ledger.snapshot.lastSequence > 0) {
      const ledgerBackupPath = await quarantineFile(paths.ledgerPath, paths.quarantineDir, clock);
      throw new DeskError(
        DeskErrorCodes.CORRUPT_EVENT_LOG,
        "events.jsonl is missing while the ledger contains committed events; refusing to reset",
        { reason: "missing_event_log", ledgerLastSequence: ledger.snapshot.lastSequence, ledgerBackupPath },
      );
    }

    const empty = createEmptySnapshot();
    if (ledger.status === "corrupt") {
      const backupPath = await quarantineFile(paths.ledgerPath, paths.quarantineDir, clock);
      recoveryActions.push({ kind: "ledger_quarantined", path: paths.ledgerPath, backupPath });
    }
    const emptyLedgerIsCurrent = ledger.status === "valid" && stableStringify(ledger.snapshot) === stableStringify(empty);
    if (ledger.status === "valid" && !emptyLedgerIsCurrent) {
      const backupPath = await quarantineFile(paths.ledgerPath, paths.quarantineDir, clock);
      recoveryActions.push({ kind: "ledger_quarantined", path: paths.ledgerPath, backupPath });
    }
    if (!emptyLedgerIsCurrent) {
      try {
        await writeFileAtomic(paths.ledgerPath, `${stableStringify(empty)}\n`);
      } catch (error) {
        throw new DeskError(DeskErrorCodes.LEDGER_WRITE_FAILED, "failed to initialize materialized desk ledger", {
          message: error instanceof Error ? error.message : String(error),
        });
      }
      recoveryActions.push({ kind: "ledger_rebuilt", path: paths.ledgerPath });
    }
    return new DeskStore(paths, empty, clock, idFactory, key, recoveryActions, writeLock);
  }

  async close(): Promise<void> {
    if (this.closePromise !== null) {
      return this.closePromise;
    }
    const closing = this.tail.then(async () => {
      this.closed = true;
      if (activeStores.get(this.key) === this) {
        activeStores.delete(this.key);
      }
      if (this.writeLock !== undefined) {
        await this.writeLock.release().catch(() => undefined);
      }
    });
    this.tail = closing.then(
      () => undefined,
      () => undefined,
    );
    this.closePromise = closing;
    return closing;
  }

  private enqueue<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.closed) {
        throw new DeskError(DeskErrorCodes.STORE_CLOSED, "desk store is closed");
      }
      return operation();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async getSnapshot(): Promise<DeskSnapshot> {
    return this.enqueue(() => structuredClone(this.snapshot));
  }

  private createEvent<TType extends EventType>(
    actor: DeskActor,
    type: TType,
    payload: EventPayload<TType>,
    at: string,
  ): EventFor<TType> {
    const seq = this.snapshot.lastSequence + 1;
    const unsigned = {
      schemaVersion: DESK_EVENT_SCHEMA_VERSION,
      seq,
      at,
      actor,
      type,
      payload,
      prevHash: this.snapshot.eventLogHeadHash,
    };
    const hash = canonicalSha256(unsigned);
    const event = {
      ...unsigned,
      id: expectedEventId(seq, hash),
      hash,
    };
    return parseSchema(DeskEventSchema, event, "desk event") as EventFor<TType>;
  }

  private async mutate<TType extends EventType, TResult>(
    actorInput: DeskActor,
    type: TType,
    build: (at: string) => { payload: EventPayload<TType>; result: TResult },
  ): Promise<TResult> {
    return this.enqueue(async () => {
      // FIX-06 (KI-18) — tail revalidation under the held write lock, before any
      // sequence computation or append. The lock serializes cross-process access
      // for the store's lifetime, but a store can outlive its own correctness:
      // stale-lock recovery can hand the desk to a fresh writer while this
      // instance still breathes, and operator surgery legitimately rewrites the
      // log externally (incident-e7cebd36 forked production exactly this way).
      // The in-memory tip must agree EXACTLY with the on-disk tail — sequence
      // and hash — or this writer is stale and appending would fork the chain.
      //
      // RECOVERY SEMANTICS (decision site, deliberately not self-healing): a
      // stale store must close and re-open, replaying the true chain. Silent
      // self-healing — adopting the foreign tail into memory and continuing —
      // is explicitly rejected: the in-memory snapshot may embed assumptions the
      // foreign tail invalidates, so healing silently would convert one honesty
      // violation (a forked chain) into a worse one (state that never happened
      // presented as committed truth). Honest refusal with typed error; the
      // caller's recovery is close + re-open, never surgery — the log is
      // HEALTHY in this failure class, categorically distinct from corruption.
      const tip = await readEventLogTailTip(this.paths.eventsPath);
      const memoryTip = { seq: this.snapshot.lastSequence, hash: this.snapshot.eventLogHeadHash };
      const agrees =
        tip.status === "empty"
          ? this.snapshot.lastSequence === 0
          : tip.status === "ok" && tip.seq === memoryTip.seq && tip.hash === memoryTip.hash;
      if (!agrees) {
        throw new DeskError(
          DeskErrorCodes.STALE_STORE_STATE,
          "in-memory desk tip does not match the on-disk event log tail — this store is stale; close and re-open it, do not retry the mutation against this instance",
          {
            inMemoryTip: memoryTip,
            onDiskTip: tip,
            recovery: "close and re-open the store; the event log is healthy — never run repair surgery for this failure class",
          },
        );
      }

      const actor = parseActor(actorInput);
      const at = this.clock();
      const built = build(at);
      const event = this.createEvent(actor, type, built.payload, at);
      const nextSnapshot = structuredClone(this.snapshot) as DeskSnapshot;
      applyDeskEvent(nextSnapshot, event);
      const snapshotParse = DeskSnapshotSchema.safeParse(nextSnapshot);
      if (!snapshotParse.success) {
        throw new DeskError(DeskErrorCodes.INVALID_EVENT, "mutation would produce an invalid desk snapshot", {
          issues: schemaIssues(snapshotParse.error),
        });
      }

      const line = `${stableStringify(event)}\n`;
      try {
        await appendBytesDurable(this.paths.eventsPath, Buffer.from(line, "utf8"));
      } catch (error) {
        throw new DeskError(DeskErrorCodes.EVENT_WRITE_FAILED, "failed to append the desk event durably", {
          message: error instanceof Error ? error.message : String(error),
        });
      }

      this.snapshot = nextSnapshot;
      try {
        await writeFileAtomic(this.paths.ledgerPath, `${stableStringify(nextSnapshot)}\n`);
      } catch (error) {
        throw new DeskError(
          DeskErrorCodes.LEDGER_WRITE_FAILED,
          "event committed, but the materialized ledger write failed; restart will rebuild it",
          { message: error instanceof Error ? error.message : String(error) },
        );
      }
      return structuredClone(built.result) as TResult;
    });
  }

  private requireAssignment(assignmentId: string): Assignment {
    const assignment = this.snapshot.assignments[assignmentId];
    if (assignment === undefined) {
      throw new DeskError(DeskErrorCodes.ASSIGNMENT_NOT_FOUND, "assignment does not exist", { assignmentId });
    }
    return assignment;
  }

  private requireCandidate(candidateId: string): Candidate {
    const candidate = this.snapshot.candidates[candidateId];
    if (candidate === undefined) {
      throw new DeskError(DeskErrorCodes.CANDIDATE_NOT_FOUND, "candidate does not exist", { candidateId });
    }
    return candidate;
  }

  private requireExactActiveCandidate(candidateId: string, candidateRevision: number): Candidate {
    const candidate = this.requireCandidate(candidateId);
    if (candidate.revision !== candidateRevision) {
      throw new DeskError(DeskErrorCodes.CANDIDATE_REVISION_MISMATCH, "candidate revision does not match exactly", {
        candidateId,
        expectedRevision: candidate.revision,
        suppliedRevision: candidateRevision,
      });
    }
    const assignment = this.requireAssignment(candidate.assignmentId);
    if (candidate.status !== "active" || candidate.assignmentRevision !== assignment.revision) {
      throw new DeskError(DeskErrorCodes.CANDIDATE_STALE, "candidate is stale or no longer active", {
        candidateId,
        status: candidate.status,
        candidateAssignmentRevision: candidate.assignmentRevision,
        assignmentRevision: assignment.revision,
      });
    }
    return candidate;
  }

  private invalidationsForAssignments(assignmentIds: string[], reasonFor: (assignmentId: string) => string, at: string) {
    const affected = new Set(assignmentIds);
    return Object.values(this.snapshot.candidates)
      .filter((candidate) => candidate.status === "active" && affected.has(candidate.assignmentId))
      .sort((left, right) => compareStringsDeterministic(left.id, right.id))
      .map((candidate) => ({
        candidateId: candidate.id,
        reason: reasonFor(candidate.assignmentId),
        invalidatedAt: at,
      }));
  }

  async createAssignment(actor: DeskActor, input: AssignmentCreateInput): Promise<Assignment> {
    const parsedInput = parseSchema(AssignmentCreateInputSchema, input, "assignment create input");
    assertCanMutateAssignment(actor);
    return this.mutate(actor, "assignment_created", (at) => {
      for (const dependency of parsedInput.dependencies) {
        if (this.snapshot.assignments[dependency] === undefined) {
          throw new DeskError(DeskErrorCodes.DEPENDENCY_NOT_FOUND, "assignment dependency does not exist", {
            dependency,
          });
        }
      }
      const assignment = parseSchema(
        AssignmentSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("assignment"),
          ...parsedInput,
          status: "open",
          revision: 1,
          candidateRev: null,
          createdBy: actor.id,
          createdAt: at,
          updatedAt: at,
        },
        "assignment",
      );
      return { payload: { assignment }, result: assignment };
    });
  }

  async updateAssignment(actor: DeskActor, assignmentId: string, input: AssignmentUpdateInput): Promise<Assignment> {
    const parsedInput = parseSchema(AssignmentUpdateInputSchema, input, "assignment update input");
    assertCanMutateAssignment(actor);
    return this.mutate(actor, "assignment_updated", (at) => {
      const existing = this.requireAssignment(assignmentId);
      const materialBefore = {
        title: existing.title,
        goal: existing.goal,
        acceptance: existing.acceptance,
        scope: existing.scope,
        owner: existing.owner,
        dependencies: existing.dependencies,
      };
      const next: Assignment = structuredClone(existing);
      if (parsedInput.title !== undefined) next.title = parsedInput.title;
      if (parsedInput.goal !== undefined) next.goal = parsedInput.goal;
      if (parsedInput.acceptance !== undefined) next.acceptance = parsedInput.acceptance;
      if (parsedInput.scope !== undefined) next.scope = parsedInput.scope;
      if (parsedInput.owner !== undefined) next.owner = parsedInput.owner;
      if (parsedInput.dependencies !== undefined) next.dependencies = parsedInput.dependencies;
      if (parsedInput.status !== undefined) {
        assertAssignmentTransition(existing.status, parsedInput.status);
        next.status = parsedInput.status;
      }
      const materialAfter = {
        title: next.title,
        goal: next.goal,
        acceptance: next.acceptance,
        scope: next.scope,
        owner: next.owner,
        dependencies: next.dependencies,
      };
      const materialChanged = stableStringify(materialBefore) !== stableStringify(materialAfter);
      if (materialChanged) {
        next.revision = existing.revision + 1;
      }
      next.updatedAt = at;
      const assignment = parseSchema(AssignmentSchema, next, "assignment");
      for (const dependency of assignment.dependencies) {
        if (this.snapshot.assignments[dependency] === undefined) {
          throw new DeskError(DeskErrorCodes.DEPENDENCY_NOT_FOUND, "assignment dependency does not exist", {
            dependency,
          });
        }
      }
      const invalidatedCandidates: CandidateInvalidation[] = materialChanged
        ? this.invalidationsForAssignments([assignment.id], () => "assignment_revision_changed", at)
        : [];
      return { payload: { assignment, invalidatedCandidates }, result: assignment };
    });
  }

  async submitHandoff(actor: DeskActor, input: HandoffInput): Promise<Handoff> {
    const parsedInput = parseSchema(HandoffInputSchema, input, "handoff input");
    return this.mutate(actor, "handoff_submitted", (at) => {
      const assignment = this.requireAssignment(parsedInput.assignmentId);
      assertCanSubmitHandoff(actor, assignment);
      if (parsedInput.dependencyAssignmentId !== null) {
        this.requireAssignment(parsedInput.dependencyAssignmentId);
      }
      const handoff = parseSchema(
        HandoffSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("handoff"),
          ...parsedInput,
          createdBy: actor.id,
          createdAt: at,
        },
        "handoff",
      );
      const assignmentStatus: AssignmentStatus =
        handoff.type === "ready" ? "handoff_ready" : handoff.type === "reopen" ? "in_progress" : "blocked";
      const invalidatedCandidates: CandidateInvalidation[] =
        handoff.type === "reopen" || handoff.type === "dependency"
          ? this.invalidationsForAssignments(
              [assignment.id, ...downstreamAssignments(this.snapshot, assignment.id)],
              (affectedAssignmentId) =>
                affectedAssignmentId === assignment.id ? "assignment_reopened" : `dependency_reopened:${assignment.id}`,
              at,
            )
          : [];
      return { payload: { handoff, assignmentStatus, invalidatedCandidates }, result: handoff };
    });
  }

  async registerCandidate(actor: DeskActor, input: CandidateRegisterInput): Promise<Candidate> {
    const parsedInput = parseSchema(CandidateRegisterInputSchema, input, "candidate registration input");
    return this.mutate(actor, "candidate_registered", (at) => {
      const assignment = this.requireAssignment(parsedInput.assignmentId);
      assertCanRegisterCandidate(actor, assignment);
      if (assignment.status === "cancelled" || assignment.status === "integrated") {
        throw new DeskError(DeskErrorCodes.INVALID_STATE_TRANSITION, "cannot register a candidate for a terminal assignment", {
          assignmentId: assignment.id,
          status: assignment.status,
        });
      }
      const revision =
        Object.values(this.snapshot.candidates)
          .filter((candidate) => candidate.assignmentId === assignment.id)
          .reduce((maximum, candidate) => Math.max(maximum, candidate.revision), 0) + 1;
      const supersededCandidateIds = Object.values(this.snapshot.candidates)
        .filter((candidate) => candidate.assignmentId === assignment.id && candidate.status === "active")
        .sort((left, right) => compareStringsDeterministic(left.id, right.id))
        .map((candidate) => candidate.id);
      const candidate = parseSchema(
        CandidateSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("candidate"),
          assignmentId: assignment.id,
          revision,
          assignmentRevision: assignment.revision,
          worktree: parsedInput.worktree,
          ...(parsedInput.commitSha !== undefined ? { commitSha: parsedInput.commitSha } : {}),
          ...(parsedInput.snapshotSha !== undefined ? { snapshotSha: parsedInput.snapshotSha } : {}),
          evidenceRefs: parsedInput.evidenceRefs,
          createdBy: actor.id,
          status: "active",
          createdAt: at,
          invalidatedAt: null,
          invalidationReason: null,
        },
        "candidate",
      );
      return { payload: { candidate, supersededCandidateIds }, result: candidate };
    });
  }

  async submitReview(actor: DeskActor, input: ReviewSubmitInput): Promise<Review> {
    const parsedInput = parseSchema(ReviewSubmitInputSchema, input, "review input");
    return this.mutate(actor, "review_submitted", (at) => {
      const candidate = this.requireCandidate(parsedInput.candidateId);
      assertCanSubmitReview(actor, candidate);
      this.requireExactActiveCandidate(candidate.id, candidate.revision);
      const reviewId = this.idFactory("review");
      const review = parseSchema(
        ReviewSchema,
        {
          schemaVersion: 1,
          id: reviewId,
          candidateId: candidate.id,
          candidateRevision: candidate.revision,
          reviewer: { agentId: actor.id, role: actor.role === "reviewer" ? "reviewer" : "peer" },
          verdict: parsedInput.verdict,
          findings: parsedInput.findings.map((finding, index) => ({
            id: `${reviewId}-finding-${index + 1}`,
            candidateId: candidate.id,
            severity: finding.severity,
            summary: finding.summary,
            evidenceRefs: finding.evidenceRefs,
            status: "open",
          })),
          summary: parsedInput.summary,
          createdAt: at,
        },
        "review",
      );
      return { payload: { review }, result: review };
    });
  }

  async recordVerdict(actor: DeskActor, input: VerdictRecordInput): Promise<CandidateVerdict> {
    const parsedInput = parseSchema(VerdictRecordInputSchema, input, "verdict input");
    assertCanRecordVerdict(actor);
    return this.mutate(actor, "verdict_recorded", (at) => {
      const candidate = this.requireExactActiveCandidate(parsedInput.candidateId, parsedInput.candidateRevision);
      if (Object.values(this.snapshot.verdicts).some((verdict) => verdict.candidateId === candidate.id)) {
        throw new DeskError(DeskErrorCodes.INVALID_STATE_TRANSITION, "candidate already has a verdict", {
          candidateId: candidate.id,
        });
      }
      const verdict = parseSchema(
        CandidateVerdictSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("verdict"),
          candidateId: candidate.id,
          candidateRevision: candidate.revision,
          decision: parsedInput.decision,
          inspectionEvidenceRefs: parsedInput.inspectionEvidenceRefs,
          unresolvedUncertainty: parsedInput.unresolvedUncertainty,
          summary: parsedInput.summary,
          createdBy: actor.id,
          createdAt: at,
        },
        "candidate verdict",
      );
      return { payload: { verdict }, result: verdict };
    });
  }

  async enqueueIntegration(actor: DeskActor, input: IntegrationEnqueueInput): Promise<MergeQueueItem> {
    const parsedInput = parseSchema(IntegrationEnqueueInputSchema, input, "integration enqueue input");
    assertCanEnqueueIntegration(actor);
    return this.mutate(actor, "integration_enqueued", (at) => {
      const candidate = this.requireCandidate(parsedInput.candidateId);
      if (candidate.status !== "accepted") {
        throw new DeskError(DeskErrorCodes.CANDIDATE_NOT_ACCEPTED, "only an accepted candidate can enter integration", {
          candidateId: candidate.id,
          status: candidate.status,
        });
      }
      const assignment = this.requireAssignment(candidate.assignmentId);
      if (assignment.status !== "accepted") {
        throw new DeskError(DeskErrorCodes.INVALID_STATE_TRANSITION, "candidate assignment is not accepted", {
          assignmentId: assignment.id,
          status: assignment.status,
        });
      }
      if (
        Object.values(this.snapshot.mergeQueue).some(
          (item) => item.candidateId === candidate.id && (item.status === "queued" || item.status === "running"),
        )
      ) {
        throw new DeskError(DeskErrorCodes.INTEGRATION_ALREADY_QUEUED, "candidate already has an active queue item", {
          candidateId: candidate.id,
        });
      }
      const position = Object.values(this.snapshot.mergeQueue)
        .filter((item) => item.lane === parsedInput.lane)
        .reduce((maximum, item) => Math.max(maximum, item.position), 0) + 1;
      const item = parseSchema(
        MergeQueueItemSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("merge-queue-item"),
          assignmentId: assignment.id,
          candidateId: candidate.id,
          candidateRevision: candidate.revision,
          lane: parsedInput.lane,
          position,
          status: "queued",
          enqueuedBy: actor.id,
          enqueuedAt: at,
          updatedAt: at,
          attemptIds: [],
        },
        "merge queue item",
      );
      return { payload: { item }, result: item };
    });
  }

  async recordIntegrationAttempt(actorInput: DeskActor, input: IntegrationAttemptInput): Promise<IntegrationAttempt> {
    const actor = parseActor(actorInput);
    const parsedInput = parseSchema(IntegrationAttemptInputSchema, input, "integration attempt input");
    assertValidActorCanRecordIntegrationAttempt(actor);
    // Idempotency pre-check (FIX-04, KI-12): the committed-or-error ambiguity of a
    // distributed write cannot be eliminated — an error return never proves the
    // event was not committed — so retries must CONVERGE instead. Same key plus
    // same payload content returns the existing record without a new event; same
    // key with different content is a conflicting-use error. Keys are scoped per
    // queue item. Absent key means no dedup, by documentation. The reducer's
    // key-uniqueness invariant is the replay-surviving backstop.
    if (parsedInput.idempotencyKey !== undefined) {
      const existingItem = this.snapshot.mergeQueue[parsedInput.queueItemId];
      if (existingItem !== undefined) {
        for (const existingId of existingItem.attemptIds) {
          const existing = this.snapshot.integrationAttempts[existingId];
          if (existing !== undefined && existing.idempotencyKey === parsedInput.idempotencyKey) {
            const sameContent =
              existing.status === parsedInput.status &&
              existing.error === parsedInput.error &&
              (existing.commitSha ?? null) === (parsedInput.commitSha ?? null);
            if (sameContent) {
              return structuredClone(existing);
            }
            throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "idempotency key already used with different content", {
              queueItemId: parsedInput.queueItemId,
              idempotencyKey: parsedInput.idempotencyKey,
            });
          }
        }
      }
    }
    return this.mutate(actor, "integration_attempt_recorded", (at) => {
      const item = this.snapshot.mergeQueue[parsedInput.queueItemId];
      if (item === undefined) {
        throw new DeskError(DeskErrorCodes.QUEUE_ITEM_NOT_FOUND, "merge queue item does not exist", {
          queueItemId: parsedInput.queueItemId,
        });
      }
      // Terminal guard at the write path (the reducer invariant is the replay
      // backstop): completed and cancelled items accept no further attempts, so
      // queue status can never regress. failed and interrupted stay retryable —
      // re-attempt is exactly what attemptNumber progression is for.
      if (item.status === "completed" || item.status === "cancelled") {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "a terminal merge queue item accepts no further attempts", {
          queueItemId: item.id,
          status: item.status,
        });
      }
      // Committed-or-error linearization (FIX-04): a terminal outcome is exactly
      // committed-with-sha or error-with-reason — no ambiguous middle state.
      // succeeded requires the real integration commit; error outcomes require
      // the reason. running is an in-flight marker, not an outcome, and carries
      // neither. Legacy zero-sha records in history predate this contract and
      // are exactly what the backfill machinery reconstructs truthfully.
      if (parsedInput.status === "succeeded" && typeof parsedInput.commitSha !== "string") {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "a succeeded attempt must carry the integration commitSha — success without the commit is ambiguous middle state", {
          queueItemId: item.id,
        });
      }
      if (
        (parsedInput.status === "failed" || parsedInput.status === "interrupted" || parsedInput.status === "conflicted") &&
        parsedInput.error === null
      ) {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "an error-outcome attempt must carry the error reason", {
          queueItemId: item.id,
          status: parsedInput.status,
        });
      }
      const startedAt = parsedInput.startedAt ?? at;
      const finishedAt = parsedInput.status === "running" ? null : parsedInput.finishedAt ?? at;
      // CW-01: future-dating is synthetic truth. An explicit operator timestamp
      // that postdates the actual recording instant claims the desk witnessed a
      // future it cannot have witnessed — refused structurally, before append,
      // inside the mutation boundary where the store clock is authoritative.
      // Equality is valid (the recording instant is witnessed); past timestamps
      // stay valid, which is exactly what reconstructed-historical backfill
      // carries. Comparisons parse to epoch milliseconds so ISO precision
      // variance cannot smuggle ordering inversions past string comparison.
      if (parsedInput.startedAt !== undefined && Date.parse(parsedInput.startedAt) > Date.parse(at)) {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "explicit startedAt postdates the desk recording timestamp — future-dated attempts are synthetic history", {
          queueItemId: item.id,
          startedAt: parsedInput.startedAt,
          recordingAt: at,
        });
      }
      if (parsedInput.finishedAt !== undefined && Date.parse(parsedInput.finishedAt) > Date.parse(at)) {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "explicit finishedAt postdates the desk recording timestamp — future-dated attempts are synthetic history", {
          queueItemId: item.id,
          finishedAt: parsedInput.finishedAt,
          recordingAt: at,
        });
      }
      if (finishedAt !== null && finishedAt < startedAt) {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "finishedAt precedes startedAt", { queueItemId: item.id });
      }
      const attempt = parseSchema(
        IntegrationAttemptSchema,
        stripUndefinedObjectProperties({
          schemaVersion: 1,
          id: this.idFactory("integration-attempt"),
          queueItemId: item.id,
          candidateId: item.candidateId,
          lane: item.lane,
          attemptNumber: item.attemptIds.length + 1,
          status: parsedInput.status,
          gateEvidenceRefs: parsedInput.gateEvidenceRefs,
          startedAt,
          finishedAt,
          error: parsedInput.error,
          commitSha: parsedInput.commitSha ?? null,
          idempotencyKey: parsedInput.idempotencyKey,
          provenance: parsedInput.provenance,
        }),
        "integration attempt",
      );
      return {
        payload: { attempt, queueItemStatus: queueStatusForAttempt(attempt.status) },
        result: attempt,
      };
    });
  }

  async transitionIncident(actorInput: DeskActor, input: IncidentTransitionInput): Promise<Incident> {
    const actor = parseActor(actorInput);
    if (actor.role !== "lead" && actor.role !== "system") {
      throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "incident lifecycle transitions require Lead or system authority", {
        actor: actor.id,
      });
    }
    const parsedInput = parseSchema(IncidentTransitionInputSchema, input, "incident transition input");
    return this.mutate(actor, "incident_transitioned", (at) => {
      const incident = this.snapshot.incidents[parsedInput.incidentId];
      if (incident === undefined) {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "incident does not exist", { incidentId: parsedInput.incidentId });
      }
      const forward =
        (incident.state === "open" && (parsedInput.to === "acknowledged" || parsedInput.to === "resolved" || parsedInput.to === "noise")) ||
        (incident.state === "acknowledged" && (parsedInput.to === "resolved" || parsedInput.to === "noise"));
      if (!forward) {
        throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "incident transition is not a valid lifecycle step; resolved and noise are terminal", {
          incidentId: incident.id,
          from: incident.state,
          to: parsedInput.to,
        });
      }
      return {
        payload: {
          incidentId: incident.id,
          from: incident.state,
          to: parsedInput.to,
          reason: parsedInput.reason,
          evidenceRefs: parsedInput.evidenceRefs,
          transitionedAt: at,
        },
        result: { ...structuredClone(incident), state: parsedInput.to, updatedAt: at },
      };
    });
  }

  // Truthful explicit-operator backfill (FIX-04, KI-12): reconstruction tooling
  // records what verifiably happened BEFORE the machinery existed — never
  // automatic, never silent, always schema-distinguishable as
  // reconstructed-historical, always evidence-backed. Queue items are never
  // fabricated for the pre-machinery era: an attestation without queueItemId is
  // the honest shape for integrations that happened before the queue existed.
  async attestIntegration(actorInput: DeskActor, input: IntegrationAttestationInput): Promise<IntegrationAttestation> {
    const actor = parseActor(actorInput);
    if (actor.role !== "lead" && actor.role !== "system") {
      throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "integration attestation requires Lead or system authority", {
        actor: actor.id,
      });
    }
    const parsedInput = parseSchema(IntegrationAttestationInputSchema, input, "integration attestation input");
    // Write-path validation ahead of the mutation (the reducer invariants are the
    // replay backstop): evidence is mandatory — reconstruction without evidence
    // is synthetic history — and reconstruction is unique per assignment/queue
    // item, never an overwrite.
    if (parsedInput.evidenceRefs.length === 0) {
      throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "integration attestation requires operator evidence — reconstruction without evidence is synthetic history", {
        assignmentId: parsedInput.assignmentId,
      });
    }
    const duplicate = Object.values(this.snapshot.integrationAttestations).find(
      (existing) => existing.assignmentId === parsedInput.assignmentId || (parsedInput.queueItemId !== null && existing.queueItemId === parsedInput.queueItemId),
    );
    if (duplicate !== undefined) {
      // FIX-08 (KI-19): content-addressed convergence for operator retry
      // safety, mirroring the idempotency-key machinery semantics — an exact-
      // content retry converges to the existing attestation without mutating
      // (response loss after a successful write must be retryable); conflicting
      // content remains a typed refusal, never an overwrite. Attestations are
      // immutable, so content comparison is total and order-independent.
      const sameContent =
        duplicate.queueItemId === parsedInput.queueItemId &&
        duplicate.candidateId === parsedInput.candidateId &&
        duplicate.candidateRevision === parsedInput.candidateRevision &&
        duplicate.lane === parsedInput.lane &&
        duplicate.commitSha === parsedInput.commitSha &&
        duplicate.integratedAt === parsedInput.integratedAt &&
        duplicate.note === parsedInput.note &&
        JSON.stringify(duplicate.evidenceRefs) === JSON.stringify(parsedInput.evidenceRefs);
      if (sameContent) {
        return duplicate;
      }
      throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "integration already attested for this assignment or queue item", {
        assignmentId: parsedInput.assignmentId,
        attestationId: duplicate.id,
      });
    }
    return this.mutate(actor, "integration_attested", (at) => {
      const attestation = parseSchema(
        IntegrationAttestationSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("integration-attestation"),
          queueItemId: parsedInput.queueItemId,
          assignmentId: parsedInput.assignmentId,
          candidateId: parsedInput.candidateId,
          candidateRevision: parsedInput.candidateRevision,
          lane: parsedInput.lane,
          commitSha: parsedInput.commitSha,
          integratedAt: parsedInput.integratedAt,
          provenance: "reconstructed-historical",
          evidenceRefs: parsedInput.evidenceRefs,
          note: parsedInput.note,
          createdBy: actor.id,
          createdAt: at,
        },
        "integration attestation",
      );
      return { payload: { attestation }, result: attestation };
    });
  }

  async recordIncident(actor: DeskActor, input: IncidentRecordInput): Promise<Incident> {
    parseActor(actor);
    const parsedInput = parseSchema(IncidentRecordInputSchema, input, "incident input");
    return this.mutate(actor, "incident_recorded", (at) => {
      const incident = parseSchema(
        IncidentSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("incident"),
          ...parsedInput,
          state: "open",
          createdBy: actor.id,
          createdAt: at,
          updatedAt: at,
        },
        "incident",
      );
      return { payload: { incident }, result: incident };
    });
  }

  async recordCapabilityGap(actor: DeskActor, input: CapabilityGapInput): Promise<CapabilityGap> {
    parseActor(actor);
    const parsedInput = parseSchema(CapabilityGapInputSchema, input, "capability gap input");
    return this.mutate(actor, "capability_gap_recorded", (at) => {
      const capabilityGap = parseSchema(
        CapabilityGapSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("capability-gap"),
          ...parsedInput,
          status: "open",
          firstSeenAt: at,
          lastSeenAt: at,
        },
        "capability gap",
      );
      return { payload: { capabilityGap }, result: capabilityGap };
    });
  }

  // WS5-01b (spec item 3/e): structured declaration mutations. Lead/Peer
  // judgment outputs travel as hash-chained desk truth. Typed refusal for
  // every other role; strict input validation, no extra keys.
  async declareHumanNeeded(actor: DeskActor, input: HumanNeededDeclareInput): Promise<HumanNeededDeclaration> {
    const parsedInput = parseSchema(HumanNeededDeclareInputSchema, input, "human-needed declaration input");
    return this.mutate(actor, "human_needed_declared", (at) => {
      assertCanDeclare(actor);
      const declaration = parseSchema(
        HumanNeededDeclarationSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("human-needed"),
          ...parsedInput,
          declaredBy: actor.id,
          createdAt: at,
        },
        "human-needed declaration",
      );
      return { payload: { declaration }, result: declaration };
    });
  }

  async declareDependency(actor: DeskActor, input: DependencyDeclareInput): Promise<DependencyDeclaration> {
    const parsedInput = parseSchema(DependencyDeclareInputSchema, input, "dependency declaration input");
    return this.mutate(actor, "dependency_declared", (at) => {
      assertCanDeclare(actor);
      if (parsedInput.dependencyAssignmentId !== null) {
        this.requireAssignment(parsedInput.dependencyAssignmentId);
      }
      const declaration = parseSchema(
        DependencyDeclarationSchema,
        {
          schemaVersion: 1,
          id: this.idFactory("dependency-declaration"),
          ...parsedInput,
          declaredBy: actor.id,
          createdAt: at,
        },
        "dependency declaration",
      );
      return { payload: { declaration }, result: declaration };
    });
  }

  async invalidateCandidate(actor: DeskActor, candidateId: string, reason: string): Promise<Candidate> {
    parseActor(actor);
    if (actor.role !== "lead" && actor.role !== "system") {
      throw new DeskError(DeskErrorCodes.AUTHORITY_LEAD_REQUIRED, "only Lead or system may invalidate a candidate", {
        actorId: actor.id,
        role: actor.role,
      });
    }
    return this.mutate(actor, "candidate_invalidated", (at) => {
      const candidate = this.requireCandidate(candidateId);
      if (candidate.status !== "active") {
        throw new DeskError(DeskErrorCodes.INVALID_STATE_TRANSITION, "only an active candidate can be invalidated", {
          candidateId,
          status: candidate.status,
        });
      }
      const payload = {
        candidateId: candidate.id,
        assignmentId: candidate.assignmentId,
        reason,
        invalidatedAt: at,
      };
      const result = parseSchema(
        CandidateSchema,
        {
          ...candidate,
          status: "stale",
          invalidatedAt: at,
          invalidationReason: reason,
        },
        "invalidated candidate",
      );
      return { payload, result };
    });
  }
}
