/**
 * Plugin attention bridge: wires the pure RoomAttentionService into the
 * live plugin server. Hook doorbells land in per-workspace services keyed
 * by canonical cwd; a caller-driven pump resolves seat agent ids from
 * durable room state (never trusting liveness guesses), ticks the
 * collector/router and flushes the outbox through a Paseo-backed sender.
 * Watcher turn completions are read back from the agent timeline and
 * ingested at the validation boundary - malformed output never routes.
 * Control-plane roles (watcher, supervisor) never generate doorbells:
 * the watcher observing itself would be an infinite loop, and the
 * watcher's coverage contract is Leads and Peers only.
 */
import { access, appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { canonicalizePath } from "../util/paths.ts";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DoorbellInput } from "../attention/doorbell.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { evaluateHeartbeat } from "../attention/heartbeat.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  RoomAttentionService,
  advanceSweepContinuity,
  buildReconcileDigest,
  validateSweepContinuityState,
  type ContinuityEcho,
  type DeliveryJournalEntry,
  type ReconcileDigest,
  type SendErrorEntry,
  type SweepContinuityState,
  type SweepInputs,
} from "../room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { liveSeatAgentId } from "../room/orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { RoomState } from "../room/types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { writeFileAtomic } from "../util/atomic-write.ts";

export interface BridgeAgentLike {
  readonly id: string;
  readonly cwd: string;
  readonly workspaceId: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface BridgeTimelineEntry {
  readonly item?: { readonly type?: unknown; readonly text?: unknown; readonly turnId?: unknown };
  readonly turnId?: unknown;
}

export interface BridgePaseoLike {
  readonly agents: {
    ref(id: string): {
      send(text: string): Promise<unknown>;
      timeline: {
        refetch(options: { direction: "tail"; limit: number; wholeTurns: boolean }): Promise<{ entries: readonly BridgeTimelineEntry[] }>;
      };
    };
  };
}

export interface BridgeRoomRuntimeLike {
  findRoomForWorkspace(cwd: string, workspaceId: string, paseo: unknown): Promise<RoomState | null>;
}

export interface PluginAttentionBridgeOptions {
  readonly deskRuntime: DeskRuntime;
  readonly roomRuntime: BridgeRoomRuntimeLike;
  readonly clock?: () => number;
  readonly autoStart?: boolean;
  readonly pumpIntervalMs?: number;
  readonly setTimeoutFn?: (callback: () => void, ms: number) => unknown;
  readonly clearTimeoutFn?: (handle: unknown) => void;
}

export type AttentionWatcherState =
  | { readonly status: "active"; readonly mode: "watcher-verified"; readonly agentId: string }
  | { readonly status: "degraded"; readonly mode: "direct-unverified"; readonly reason: string }
  | { readonly status: "capability_gap"; readonly mode: "direct-unverified"; readonly missingPrimitive: string };

export interface AttentionBridgeSnapshot {
  readonly ok: true;
  readonly workspaceId: string | null;
  readonly watcher: AttentionWatcherState;
  readonly pending: {
    readonly keys: number;
    readonly doorbells: number;
    readonly reportItems: number;
    readonly outboundSends: number;
  };
  readonly deliveries: readonly DeliveryJournalEntry[];
  readonly sendErrors: readonly SendErrorEntry[];
  readonly suppressedControlPlaneDoorbells: number;
  readonly unroutableDoorbells: number;
  readonly journal: readonly { kind: string; at: number; summary: string }[];
}

interface BridgeRoomEntry {
  readonly cwd: string;
  readonly service: RoomAttentionService;
  readonly seatCache: { watcher: string | null; supervisor: string | null };
  workspaceId: string | null;
  roomSeen: boolean;
  unroutableDoorbells: number;
  continuityWriteError: string | null;
  // Heartbeat fallback signals, ms epoch on the bridge clock. Activity is
  // stamped by non-heartbeat doorbells only; the heartbeat reference is
  // stamped when the fallback fires. Both start null (bootstrap).
  lastActivityAt: number | null;
  lastHeartbeatAt: number | null;
}

const CONTROL_PLANE_ROLES = new Set(["watcher", "supervisor"]);
const NO_ROOM_GAP = "No SLP room exists for this workspace; attention has nowhere to route";
const WATCHER_SEAT_ABSENT = "watcher seat is absent or not live; doorbells forward directly to the supervisor marked unverified";

function runtimeKey(cwd: string): string {
  const canonical = canonicalizePath(cwd);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

class FileHumanInbox {
  private readonly filePath: string;
  private tail: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async post(text: string): Promise<void> {
    const write = this.tail.then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const line = `${JSON.stringify({ at: new Date().toISOString(), text })}\n`;
      await appendFile(this.filePath, line, "utf8");
    });
    this.tail = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }
}

/**
 * Unwrap one envelope layer off a refresh result, mirroring the
 * agentRefetchResult semantics: some surfaces return the bare agent,
 * some an envelope keyed agent. Reimplemented locally because the
 * production helper lives in room-runtime, which consumes this bridge -
 * importing it back would close a module cycle.
 */
function unwrapRefreshedAgent(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const inner = record.agent;
  if (typeof inner === "object" && inner !== null) return inner as Record<string, unknown>;
  return record;
}

function journalSummary(entry: { kind: string }): string {
  switch (entry.kind) {
    case "log-attention":
      return "watcher log-class attention recorded";
    case "validation-diagnostic":
      return "watcher output failed validation";
    case "duplicate-suppressed":
      return "duplicate attention fingerprint suppressed";
    default:
      return entry.kind;
  }
}

export class PluginAttentionBridge {
  private readonly deskRuntime: DeskRuntime;
  private readonly roomRuntime: BridgeRoomRuntimeLike;
  private readonly clock: () => number;
  private readonly pumpIntervalMs: number;
  private readonly setTimeoutFn: (callback: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly rooms = new Map<string, BridgeRoomEntry>();
  private paseo: BridgePaseoLike | null = null;
  private suppressedControlPlane = 0;
  private pumpTail: Promise<void> = Promise.resolve();
  private timer: unknown | null = null;
  private closed = false;

  constructor(options: PluginAttentionBridgeOptions) {
    this.deskRuntime = options.deskRuntime;
    this.roomRuntime = options.roomRuntime;
    this.clock = options.clock ?? Date.now;
    this.pumpIntervalMs = options.pumpIntervalMs ?? 2_000;
    this.setTimeoutFn = options.setTimeoutFn ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]));
    if (options.autoStart !== false) this.schedule();
  }

  /** Hooks call this with the context paseo so the pump can deliver. */
  bindPaseo(paseo: BridgePaseoLike): void {
    this.paseo = paseo;
  }

  /**
   * Hook hot path: synchronous, never touches the network. Doorbells
   * from control-plane seats are suppressed by contract - the watcher
   * covers Leads and Peers, and watcher self-observation would loop.
   */
  enqueueDoorbell(input: DoorbellInput, agent: BridgeAgentLike): void {
    if (this.closed) return;
    const role = agent.metadata["slp/role"];
    if (typeof role === "string" && CONTROL_PLANE_ROLES.has(role)) {
      this.suppressedControlPlane += 1;
      return;
    }
    const entry = this.entryFor(agent.cwd, agent.workspaceId);
    // Non-heartbeat doorbells are the room's activity signal for the
    // heartbeat fallback; heartbeat doorbells never count as activity,
    // otherwise the fallback would feed itself and idle rooms would
    // never slow to the idle cadence.
    if (input.event !== "heartbeat") {
      entry.lastActivityAt = this.clock();
    }
    entry.service.enqueueDoorbell(input);
  }

  /**
   * Watcher turn completion: read the assistant output back from the
   * agent timeline and ingest it at the validation boundary. Only the
   * last assistant message of the tail is treated as the sweep answer;
   * malformed text becomes typed diagnostics and never routes.
   */
  async handleWatcherTurnAfter(
    agent: BridgeAgentLike,
    outcome: { readonly kind: string },
    paseo: BridgePaseoLike,
  ): Promise<void> {
    if (this.closed) return;
    this.bindPaseo(paseo);
    if (agent.metadata["slp/role"] !== "watcher") return;
    if (outcome.kind !== "completed") return;
    const entry = this.entryFor(agent.cwd, agent.workspaceId);
    let text: string | null = null;
    try {
      const page = await paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 5, wholeTurns: true });
      for (const timelineEntry of [...page.entries].reverse()) {
        const item = timelineEntry.item;
        if (item?.type === "assistant_message" && typeof item.text === "string" && item.text.trim().length > 0) {
          text = item.text;
          break;
        }
      }
    } catch {
      return;
    }
    if (text === null) return;
    const ingested = entry.service.ingestWatcherText(text);
    await entry.service.flush();
    if (ingested.ok && ingested.output !== null) {
      await this.advanceContinuityState(entry, ingested.output);
    }
  }

  private continuityPathFor(cwd: string): string {
    return path.join(this.deskRuntime.deskDirFor(cwd), "attention-sweep-state.json");
  }

  private isoNow(): string {
    return new Date(this.clock()).toISOString();
  }

  /**
   * Read the durable continuity state for one workspace. Missing file is
   * an honest absent (first sweep ever); corrupt or partial content is
   * unavailable, never a false memory. Never throws.
   */
  private async readContinuityState(cwd: string): Promise<{ state: SweepContinuityState | null; readError: string | null }> {
    let text: string;
    try {
      text = await readFile(this.continuityPathFor(cwd), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: null, readError: null };
      return { state: null, readError: error instanceof Error ? error.message : String(error) };
    }
    try {
      const validated = validateSweepContinuityState(JSON.parse(text));
      if (validated === null) return { state: null, readError: "continuity state file failed shape validation" };
      return { state: validated, readError: null };
    } catch (error) {
      return { state: null, readError: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Advance the durable continuity state after a validated watcher output.
   * The prior state is re-read fresh so sequence increments are correct even
   * when tick-time reads happened earlier. Malformed output and truncated
   * coverage never reach this path's write - the file simply stays unchanged,
   * which is the safe direction: the next sweep re-echoes the older state.
   * Write failures are captured on the entry and surface in the next sweep
   * echo notes; they never throw into the hook path.
   */
  private async advanceContinuityState(entry: BridgeRoomEntry, output: import("../attention/watcher-output.ts").WatcherOutput): Promise<void> {
    const { state: prior } = await this.readContinuityState(entry.cwd);
    const next = advanceSweepContinuity(prior, output, this.isoNow());
    if (next === null) return;
    try {
      await writeFileAtomic(this.continuityPathFor(entry.cwd), `${JSON.stringify(next, null, 2)}\n`);
      entry.continuityWriteError = null;
    } catch (error) {
      entry.continuityWriteError = error instanceof Error ? error.message : String(error);
    }
  }

  /**
   * Probe each room seat's pending-permission count through the live
   * agent refresh surface. Scalar counts only - permission text and
   * payloads never enter the digest. Every failure mode (missing API,
   * null refetch, malformed shape, thrown probe) yields an explicit
   * null count plus a note; null is never rewritten to zero because
   * zero is a genuine observation. Never throws.
   */
  private async probePermissionCounts(
    room: RoomState,
    paseo: BridgePaseoLike,
  ): Promise<{ entries: { seat: string; agentId: string; count: number | null }[]; notes: string[] }> {
    const entries: { seat: string; agentId: string; count: number | null }[] = [];
    const notes: string[] = [];
    let apiMissingNoted = false;
    const seats = Object.entries(room.seats).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [seatKey, seat] of seats) {
      const agentId = typeof seat?.agentId === "string" ? seat.agentId : null;
      if (agentId === null || agentId.length === 0) {
        notes.push(`permission probe skipped for seat ${seatKey}: no agent id in durable room state`.slice(0, 256));
        continue;
      }
      let count: number | null = null;
      try {
        const ref = paseo.agents.ref(agentId) as { refresh?: () => Promise<unknown> };
        if (typeof ref.refresh !== "function") {
          if (!apiMissingNoted) {
            notes.push("permission probe unavailable: the agent refresh API is missing on this surface; counts are unknown, never zero");
            apiMissingNoted = true;
          }
        } else {
          const refreshed = await ref.refresh();
          if (refreshed === null) {
            notes.push(`permission probe for seat ${seatKey} returned null: the agent is not refetchable; count unknown`.slice(0, 256));
          } else {
            const agent = unwrapRefreshedAgent(refreshed);
            const pending = agent?.pendingPermissions;
            if (Array.isArray(pending)) {
              count = pending.length;
            } else {
              notes.push(`permission probe for seat ${seatKey} returned a malformed shape: pendingPermissions is not an array; count unknown`.slice(0, 256));
            }
          }
        }
      } catch (error) {
        notes.push(`permission probe for seat ${seatKey} failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 256));
      }
      entries.push({ seat: seatKey, agentId, count });
    }
    return { entries, notes };
  }

  /**
   * Gather the durable inputs for one sweep: the continuity echo from the
   * state file and the reconcile digest from desk-durable open items. The
   * desk read mirrors the DeskRuntime.status guard - events/ledger existence
   * is checked before opening because DeskStore.open writes on open, and the
   * read path must never create desk state. Never throws: every failure
   * becomes explicit unavailable content instead.
   */
  private async gatherSweepInputs(entry: BridgeRoomEntry, room: RoomState, paseo: BridgePaseoLike): Promise<SweepInputs> {
    const { state, readError } = await this.readContinuityState(entry.cwd);
    const notes: string[] = [];
    let continuity: ContinuityEcho;
    if (readError !== null) {
      continuity = { status: "unavailable", prior: null, notes: [readError] };
    } else if (state === null) {
      continuity = { status: "absent", prior: null, notes };
    } else {
      continuity = { status: "ok", prior: state, notes };
    }
    if (entry.continuityWriteError !== null) {
      notes.push(`continuity write previously failed: ${entry.continuityWriteError}`.slice(0, 256));
    }

    const permissions = await this.probePermissionCounts(room, paseo);

    const deskDir = this.deskRuntime.deskDirFor(entry.cwd);
    let persistentDeskExists = false;
    try {
      await access(path.join(deskDir, "events.jsonl"));
      persistentDeskExists = true;
    } catch {
      try {
        await access(path.join(deskDir, "ledger.json"));
        persistentDeskExists = true;
      } catch {
        persistentDeskExists = false;
      }
    }
    let reconcile: ReconcileDigest;
    if (!persistentDeskExists) {
      reconcile = buildReconcileDigest({ kind: "absent", pendingPermissions: permissions.entries, permissionNotes: permissions.notes });
    } else {
      try {
        const store = await this.deskRuntime.open(entry.cwd);
        const snapshot = await store.getSnapshot();
        reconcile = buildReconcileDigest({
          kind: "snapshot",
          incidents: Object.values(snapshot.incidents),
          capabilityGaps: Object.values(snapshot.capabilityGaps),
          assignments: Object.values(snapshot.assignments).map((assignment) => ({
            id: assignment.id,
            status: assignment.status,
            ownerAgentId: assignment.owner?.agentId ?? "",
            updatedAt: assignment.updatedAt,
          })),
          mergeQueue: Object.values(snapshot.mergeQueue).map((item) => ({
            id: item.id,
            status: item.status,
            candidateId: item.candidateId,
            enqueuedAt: item.enqueuedAt,
            updatedAt: item.updatedAt,
          })),
          pendingPermissions: permissions.entries,
          permissionNotes: permissions.notes,
        });
      } catch (error) {
        reconcile = buildReconcileDigest({ kind: "unavailable", error: error instanceof Error ? error.message : String(error), pendingPermissions: permissions.entries, permissionNotes: permissions.notes });
      }
    }
    return { continuity, reconcile };
  }

  /**
   * Refresh one workspace's seat cache from durable room state. Creates
   * the service entry when missing so a snapshot is meaningful even
   * before the first doorbell.
   */
  async refresh(cwd: string, workspaceId: string | null, paseo: BridgePaseoLike): Promise<void> {
    const entry = this.entryFor(cwd, workspaceId);
    await this.refreshEntry(entry, paseo);
  }

  private async refreshEntry(entry: BridgeRoomEntry, paseo: BridgePaseoLike): Promise<RoomState | null> {
    if (entry.workspaceId === null) return null;
    let room: RoomState | null = null;
    try {
      room = await this.roomRuntime.findRoomForWorkspace(entry.cwd, entry.workspaceId, paseo);
    } catch {
      room = null;
    }
    if (room !== null) {
      entry.roomSeen = true;
      entry.seatCache.watcher = liveSeatAgentId(room, "watcher");
      entry.seatCache.supervisor = liveSeatAgentId(room, "supervisor");
    }
    return room;
  }

  /**
   * Caller-driven pump: refresh seats, tick, flush. Rooms that no
   * longer resolve drain their pending doorbells into the unroutable
   * counter - with no supervisor even the unverified fallback has
   * nowhere to go, and pending forever would be unbounded noise.
   */
  async pump(paseo: BridgePaseoLike): Promise<void> {
    if (this.closed) return;
    this.bindPaseo(paseo);
    const run = this.pumpTail.then(() => this.pumpInner(paseo));
    this.pumpTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Heartbeat fallback evaluation inside the existing pump - no new
   * timers. The primitive is pure; the bridge owns the two mutable
   * signals. A room is active when non-heartbeat activity has been seen
   * since the most recent heartbeat fired (or ever, before the first
   * one): continuous work never fires because the activity reference
   * keeps the measurement fresh, and once work stops the active cadence
   * produces exactly one fast fallback sweep before the room settles
   * into the idle cadence. Firing stamps the heartbeat reference and
   * enqueues a heartbeat doorbell whose detail carries the decision
   * reason verbatim, so the watcher can tell a fallback sweep from
   * event-driven ones.
   */
  private evaluateHeartbeatForEntry(entry: BridgeRoomEntry): void {
    if (entry.workspaceId === null) return;
    const now = this.clock();
    const active = entry.lastActivityAt !== null && (entry.lastHeartbeatAt === null || entry.lastActivityAt > entry.lastHeartbeatAt);
    const decision = evaluateHeartbeat({
      now,
      active,
      lastActivityAt: entry.lastActivityAt,
      lastHeartbeatAt: entry.lastHeartbeatAt,
    });
    if (!decision.due) return;
    entry.lastHeartbeatAt = now;
    entry.service.enqueueDoorbell({
      event: "heartbeat",
      workspaceId: entry.workspaceId,
      detail: decision.reason,
    });
  }

  private async pumpInner(paseo: BridgePaseoLike): Promise<void> {
    for (const entry of this.rooms.values()) {
      const room = await this.refreshEntry(entry, paseo);
      if (room === null) {
        entry.unroutableDoorbells += entry.service.dropPendingDoorbells();
        continue;
      }
      this.evaluateHeartbeatForEntry(entry);
      const inputs = await this.gatherSweepInputs(entry, room, paseo);
      entry.service.tick(undefined, inputs);
      await entry.service.flush();
    }
  }

  snapshot(cwd: string, workspaceId: string | null): AttentionBridgeSnapshot {
    const key = runtimeKey(cwd);
    const entry = this.rooms.get(key);
    if (entry === undefined) {
      return {
        ok: true,
        workspaceId,
        watcher: { status: "capability_gap", mode: "direct-unverified", missingPrimitive: NO_ROOM_GAP },
        pending: { keys: 0, doorbells: 0, reportItems: 0, outboundSends: 0 },
        deliveries: [],
        sendErrors: [],
        suppressedControlPlaneDoorbells: this.suppressedControlPlane,
        unroutableDoorbells: 0,
        journal: [],
      };
    }
    const watcher: AttentionWatcherState = !entry.roomSeen
      ? { status: "capability_gap", mode: "direct-unverified", missingPrimitive: NO_ROOM_GAP }
      : entry.seatCache.watcher !== null
        ? { status: "active", mode: "watcher-verified", agentId: entry.seatCache.watcher }
        : { status: "degraded", mode: "direct-unverified", reason: WATCHER_SEAT_ABSENT };
    return {
      ok: true,
      workspaceId: entry.workspaceId ?? workspaceId,
      watcher,
      pending: {
        keys: entry.service.pendingKeyCount(),
        doorbells: entry.service.pendingDoorbellCount(),
        reportItems: entry.service.pendingReportCount(),
        outboundSends: entry.service.pendingSendCount(),
      },
      deliveries: entry.service.deliveryJournal(),
      sendErrors: entry.service.sendErrors(),
      suppressedControlPlaneDoorbells: this.suppressedControlPlane,
      unroutableDoorbells: entry.unroutableDoorbells,
      journal: entry.service.journal().map((journalEntry) => ({
        kind: journalEntry.kind,
        at: journalEntry.at,
        summary: journalSummary(journalEntry),
      })),
    };
  }

  private entryFor(cwd: string, workspaceId: string | null): BridgeRoomEntry {
    const key = runtimeKey(cwd);
    const existing = this.rooms.get(key);
    if (existing !== undefined) {
      if (existing.workspaceId === null && workspaceId !== null) existing.workspaceId = workspaceId;
      return existing;
    }
    const seatCache: BridgeRoomEntry["seatCache"] = { watcher: null, supervisor: null };
    const sender = {
      sendPrompt: async (agentId: string, text: string): Promise<void> => {
        if (this.paseo === null) throw new Error("paseo sender is not bound yet");
        await this.paseo.agents.ref(agentId).send(text);
      },
    };
    const inbox = new FileHumanInbox(path.join(this.deskRuntime.deskDirFor(cwd), "attention-inbox.jsonl"));
    const service = new RoomAttentionService({
      clock: this.clock,
      sender,
      inbox,
      resolveAgentId: (role) => (role === "watcher" ? seatCache.watcher : seatCache.supervisor),
    });
    const canonicalCwd = canonicalizePath(cwd);
    const entry: BridgeRoomEntry = { cwd: canonicalCwd, service, seatCache, workspaceId, roomSeen: false, unroutableDoorbells: 0, continuityWriteError: null, lastActivityAt: null, lastHeartbeatAt: null };
    this.rooms.set(key, entry);
    return entry;
  }

  private schedule(): void {
    if (this.closed || this.timer !== null) return;
    const handle = this.setTimeoutFn(() => {
      this.timer = null;
      if (this.closed) return;
      try {
        if (this.paseo !== null) {
          void this.pump(this.paseo).catch(() => undefined);
        }
      } finally {
        this.schedule();
      }
    }, this.pumpIntervalMs);
    this.timer = handle;
    const unref = (handle as { unref?: () => unknown }).unref;
    if (typeof unref === "function") unref.call(handle);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    await this.pumpTail.catch(() => undefined);
    this.rooms.clear();
  }
}
