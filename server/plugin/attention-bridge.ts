/**
 * Plugin attention bridge: wires the pure RoomAttentionService into the
 * live plugin server. Hook doorbells land in per-workspace services keyed
 * by canonical cwd; a caller-driven pump resolves seat agent ids from
 * durable room state (never trusting liveness guesses), evaluates the
 * heartbeat fallback, scans dispatch expectations, runs the mechanical
 * escalation machinery, ticks the collector and flushes the outbox
 * through a Paseo-backed sender. WS5-01b: the periodic LLM watcher is
 * retired - doorbells are pure activity evidence, never delivered, and
 * watcher turn completions carry no attention content. Control-plane
 * roles (watcher, supervisor) never generate doorbells.
 */
import { access, appendFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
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
  buildReconcileDigest,
  detectEscalations,
  emptyEscalationLedger,
  formatEscalationMessage,
  selectEscalationsForNotification,
  upsertEscalationDetections,
  validateEscalationLedger,
  validateHeartbeatProjectionLedger,
  emptyHeartbeatProjectionLedger,
  ESCALATION_EVENT_SCAN_MAX,
  type DeliveryJournalEntry,
  type EscalationLedger,
  type HeartbeatProjection,
  type HeartbeatProjectionLedger,
  type ReconcileDigest,
  type SendErrorEntry,
} from "../room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { liveSeatAgentId } from "../room/orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { RoomState } from "../room/types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { writeFileAtomic } from "../util/atomic-write.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  buildCompletionText,
  buildExpiryDetail,
  classifyRecipient,
  completionMatches,
  decideScanAction,
  expectationStoreFor,
  scanTimelineForPickup,
  DISPATCH_ESCALATE_AFTER_MS,
  DISPATCH_SCAN_LIMIT,
  type CompletionObservation,
  type PickupScanResult,
} from "./dispatch.ts";

export interface BridgeAgentLike {
  readonly id: string;
  readonly cwd: string;
  readonly workspaceId: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface BridgeTimelineEntry {
  readonly item?: { readonly type?: unknown; readonly text?: unknown; readonly turnId?: unknown; readonly callId?: unknown };
  readonly turnId?: unknown;
}

export interface BridgePaseoLike {
  readonly agents: {
    ref(id: string): {
      send(text: string, options?: { readonly sourceAgentId?: string; readonly activeTurnBehavior?: "queue" }): Promise<unknown>;
      timeline: {
        refetch(options: { direction: "tail"; limit: number; wholeTurns: boolean }): Promise<{ entries: readonly BridgeTimelineEntry[] }>;
      };
    };
  };
}

/** FIX-heartbeat-projection R4: enumeration outcome is a discriminated union -
 * failure carries the bounded error message so the pump can surface it in the
 * projection; silent failure becomes visible failure. */
export type HeartbeatEnumeration =
  | { readonly ok: true; readonly heartbeats: readonly HeartbeatProjection[] }
  | { readonly ok: false; readonly message: string };

/**
 * A1-phase-2b: enumerate the platform schedule store through a plugin-internal
 * loopback host client and project heartbeat visibility for the room's seats.
 * Returns null on ANY failure - the caller falls back to the last-known durable
 * projection, mirroring the urgency-cache discipline: a failed read never
 * rewrites last-known evidence.
 *
 * Loopback trust residual, documented honestly: the plugin process runs
 * daemon-host-local, so the daemon's local-credential file is legitimately
 * readable to it - the same trust position the external test harness uses.
 * Whether plugin-internal loopback clients are a platform-supported pattern is
 * an open capability question registered in the phase-2a design report; the
 * wire capability itself is SDK-evidenced (DaemonClient scheduleList).
 * The connection is purpose-narrow: read-only scheduleList enumeration, never
 * mutation, opened and closed inside one pump cycle.
 */
/**
 * Pure schedule-to-projection mapping, exported for the verbatim platform
 * fixture pins. Returns null when the schedule does not target a room seat -
 * an unresolvable target means not room-visible, never a guess.
 */
export function projectScheduleForVisibility(schedule: Record<string, unknown>, seatAgentIds: ReadonlyMap<string, string>): HeartbeatProjection | null {
  const targetRaw = typeof schedule.target === "string" ? schedule.target : typeof (schedule.target as Record<string, unknown> | undefined)?.agentId === "string" ? String((schedule.target as Record<string, unknown>).agentId) : "";
  const targetId = targetRaw.replace(/^agent:/, "");
  let targetRole: string | null = null;
  for (const [role, agentId] of seatAgentIds) {
    if (agentId.length > 0 && (targetId === agentId || (targetId.length >= 8 && agentId.startsWith(targetId)))) {
      targetRole = role;
      break;
    }
  }
  if (targetRole === null) return null;
  const name = typeof schedule.name === "string" ? schedule.name : typeof schedule.id === "string" ? schedule.id : "unnamed";
  // FIX-heartbeat-projection R1: the platform carries cadence as an object
  // {type, expression} (verbatim production evidence), not a string -
  // render it type:expression; the string forms are tolerated for other
  // surfaces. R2/R3: only platform-truthful fields project - status and
  // lastRunAt are the verbatim run evidence the listing surface exposes;
  // run counts are unmeasurable from it and arming identity absent from
  // it, so neither exists here (never constant noise masquerading as data).
  const cadenceObj = typeof schedule.cadence === "object" && schedule.cadence !== null ? (schedule.cadence as { type?: unknown; expression?: unknown }) : null;
  const cadence =
    typeof schedule.cadence === "string"
      ? schedule.cadence
      : cadenceObj !== null && typeof cadenceObj.expression === "string"
        ? `${typeof cadenceObj.type === "string" ? cadenceObj.type : "cron"}:${cadenceObj.expression}`
        : typeof schedule.cron === "string"
          ? `cron:${schedule.cron}`
          : "unknown";
  return {
    name,
    targetRole,
    cadence,
    maxRuns: typeof schedule.maxRuns === "number" ? schedule.maxRuns : null,
    expiresAt: typeof schedule.expiresAt === "string" ? schedule.expiresAt : null,
    status: typeof schedule.status === "string" && schedule.status.length > 0 ? schedule.status : "unknown",
    lastRunAt: typeof schedule.lastRunAt === "string" ? schedule.lastRunAt : null,
  };
}

type ScheduleListClient = { connect(): Promise<void>; close(): Promise<void>; scheduleList(requestId?: string): Promise<unknown> };

async function enumerateHeartbeatProjection(seatAgentIds: ReadonlyMap<string, string>): Promise<HeartbeatEnumeration> {
  let client: ScheduleListClient | null = null;
  try {
    const home = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo");
    const lock = JSON.parse(await readFile(path.join(home, "paseo.pid"), "utf8")) as { listen?: unknown };
    if (typeof lock.listen !== "string") return { ok: false, message: "paseo.pid missing listen field" };
    const listen = lock.listen.replace(/^tcp:\/\//, "").replace(/^127\.0\.0\.1|^0\.0\.0\.0/, "localhost");
    const credential = (await readFile(path.join(home, "local-credential"), "utf8")).trim();
    const nodeClient = await import("@getpaseo/client/node");
    if (typeof nodeClient.createHostClient !== "function") return { ok: false, message: "createHostClient missing on client module" };
    client = nodeClient.createHostClient(listen, {
      clientId: "slp-room-heartbeat-visibility",
      clientType: "cli",
      appVersion: "slp-room",
      localCredential: async () => credential,
      connectTimeoutMs: 5000,
      reconnect: { enabled: false },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    }) as unknown as ScheduleListClient;
    await client!.connect();
    const response = (await client!.scheduleList()) as { schedules?: unknown };
    const schedules = Array.isArray((response as { schedules?: unknown })?.schedules)
      ? ((response as { schedules: unknown[] }).schedules)
      : Array.isArray(response)
        ? (response as unknown[])
        : [];
    const projections: HeartbeatProjection[] = [];
    for (const raw of schedules) {
      if (typeof raw !== "object" || raw === null) continue;
      const projection = projectScheduleForVisibility(raw as Record<string, unknown>, seatAgentIds);
      if (projection !== null) projections.push(projection);
    }
    return { ok: true, heartbeats: projections };
  } catch (error) {
    // The bounded honest message: enough to diagnose, never a dump. This text
    // lands in the durable projection through the pump's error-carrying path.
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: message.length > 240 ? message.slice(0, 240) : message };
  } finally {
    if (client !== null) {
      await client.close().catch(() => undefined);
    }
  }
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
  // A1-phase-2b: heartbeat projection enumerator. Injectable so tests never
  // open loopback connections to a real daemon; ok:false means enumeration
  // failure (the fail-safe consumes last-known durable projection).
  readonly heartbeatEnumerator?: (seatAgentIds: ReadonlyMap<string, string>) => Promise<HeartbeatEnumeration>;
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
  // Heartbeat fallback signals, ms epoch on the bridge clock. Activity is
  // stamped by non-heartbeat doorbells only; the heartbeat reference is
  // stamped when the fallback fires. Both start null (bootstrap).
  lastActivityAt: number | null;
  lastHeartbeatAt: number | null;
  // WS4-02a: turn-completion observations captured in the hook hot path,
  // consumed by the pump against durable dispatch expectations. In-memory
  // by design - the hot path is synchronous and never writes. Bounded
  // FIFO; the loss window (hook fires, bridge dies before the next pump)
  // is documented residual risk, and restart survival is anchored in the
  // durable expectation states, not in these observations.
  pendingCompletions: CompletionObservation[];
  // WS4-02b: cached urgency signals consumed by the heartbeat fallback
  // evaluation, updated only where evidence actually flows - the dispatch
  // expectation scan each pump and the sweep gather. A failed or absent
  // read never rewrites the last-known cache: absence of evidence flow is
  // not evidence of absence. Both start false before the first evidence.
  urgencyExpectationOpen: boolean;
  urgencyDeskWorkOpen: boolean;
  // WS5-01a: first-open observation per seat for permission waits lacking
  // platform timestamps. In-memory and honest about it: the age bound is
  // since bridge start, never earlier; a cleared wait resets the entry.
  permissionFirstOpenAt: Record<string, number>;
  // WS5-01a: escalation keys staged this pump, consumed by the post-flush
  // delivery resolution. In-memory only - the durable ledger carries the
  // pending state across restarts.
  pendingEscalationKeys: string[];
}

const CONTROL_PLANE_ROLES = new Set(["watcher", "supervisor"]);
const MAX_PENDING_COMPLETIONS = 64;
const NO_ROOM_GAP = "No SLP room exists for this workspace; attention has nowhere to route";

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

export class PluginAttentionBridge {
  private readonly deskRuntime: DeskRuntime;
  private readonly roomRuntime: BridgeRoomRuntimeLike;
  private readonly clock: () => number;
  private readonly pumpIntervalMs: number;
  private readonly setTimeoutFn: (callback: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  // A1-phase-2b: injectable so tests never open loopback connections to a
  // real daemon - production uses the default platform enumerator.
  private readonly heartbeatEnumerator: (seatAgentIds: ReadonlyMap<string, string>) => Promise<HeartbeatEnumeration>;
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
    this.heartbeatEnumerator = options.heartbeatEnumerator ?? enumerateHeartbeatProjection;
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
    // WS4-02a: capture turn completions before the control-plane
    // suppression - dispatch recipients can be any seat including the
    // supervisor, and completion observation is expectation tracking,
    // not doorbell routing. The capture is the exact hook-plane signal:
    // the turn id rides in the doorbell refs when the platform exposes
    // it, which lets the pump correlate completions to the exact turn
    // that picked a dispatch up.
    if (input.event === "agent.turn.completed") {
      const agentId = typeof input.agentId === "string" && input.agentId.trim().length > 0 ? input.agentId.slice(0, 128) : agent.id.slice(0, 128);
      let turnId: string | null = null;
      if (Array.isArray(input.refs)) {
        for (const ref of input.refs) {
          if (typeof ref === "string" && ref.startsWith("turn:")) {
            turnId = ref.slice("turn:".length, "turn:".length + 128);
            break;
          }
        }
      }
      const capture = this.entryFor(agent.cwd, agent.workspaceId);
      capture.pendingCompletions.push({ agentId, turnId, at: this.clock() });
      while (capture.pendingCompletions.length > MAX_PENDING_COMPLETIONS) capture.pendingCompletions.shift();
    }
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
  // WS5-01b: preserved as a documented no-op because index.server.ts
  // (outside this tranche's scope) invokes it on every turn completion.
  // Watcher turn output no longer carries attention meaning: the ingest
  // boundary it fed is retired. Turn completions that matter to dispatch
  // tracking are already captured in enqueueDoorbell's completion path.
  async handleWatcherTurnAfter(
    agent: BridgeAgentLike,
    outcome: { readonly kind: string },
    paseo: BridgePaseoLike,
  ): Promise<void> {
    void agent;
    void outcome;
    this.bindPaseo(paseo);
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
    entry?: BridgeRoomEntry,
  ): Promise<{ entries: { seat: string; agentId: string; count: number | null; oldestSince: string | null }[]; notes: string[] }> {
    const entries: { seat: string; agentId: string; count: number | null; oldestSince: string | null }[] = [];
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
      let platformOldestMs: number | null = null;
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
              // WS5-01a (R5): extract platform timing evidence when the
              // permission entries carry it - requestedAt/createdAt/at as
              // ISO string or epoch ms. Absence of a timestamp is honest
              // unknown, never an invented fresh wait.
              for (const item of pending) {
                if (typeof item !== "object" || item === null) continue;
                const record = item as Record<string, unknown>;
                for (const field of ["requestedAt", "createdAt", "at"]) {
                  const raw = record[field];
                  let parsed: number | null = null;
                  if (typeof raw === "string") {
                    const ms = Date.parse(raw);
                    if (Number.isFinite(ms)) parsed = ms;
                  } else if (typeof raw === "number" && Number.isFinite(raw)) {
                    parsed = raw;
                  }
                  if (parsed !== null && (platformOldestMs === null || parsed < platformOldestMs)) {
                    platformOldestMs = parsed;
                  }
                  if (parsed !== null) break;
                }
              }
            } else {
              notes.push(`permission probe for seat ${seatKey} returned a malformed shape: pendingPermissions is not an array; count unknown`.slice(0, 256));
            }
          }
        }
      } catch (error) {
        notes.push(`permission probe for seat ${seatKey} failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 256));
      }
      // Timing evidence resolution: platform timestamps win; otherwise the
      // bridge's own first-open observation bounds the wait honestly (since
      // bridge start, never earlier). A cleared wait resets the observation.
      let oldestSince: string | null = null;
      if (typeof count === "number" && count > 0) {
        if (platformOldestMs !== null) {
          oldestSince = new Date(platformOldestMs).toISOString();
        } else if (entry !== undefined) {
          let tracked = entry.permissionFirstOpenAt[seatKey];
          if (tracked === undefined) {
            tracked = this.clock();
            entry.permissionFirstOpenAt[seatKey] = tracked;
            notes.push(`permission wait for seat ${seatKey} has no platform timestamp; age tracking starts now and undercounts the true wait`.slice(0, 256));
          }
          oldestSince = new Date(tracked).toISOString();
        }
      } else if (entry !== undefined) {
        delete entry.permissionFirstOpenAt[seatKey];
      }
      entries.push({ seat: seatKey, agentId, count, oldestSince });
    }
    return { entries, notes };
  }

  /**
   * WS4-02b: probe the durable dispatch expectation store for open
   * per-state-class scalar counts. Counts only - expectation text and
   * payloads never enter the digest. An absent store is a truthful zero:
   * no expectations exist. Every failure mode (corrupt/unreadable store,
   * thrown read) yields explicit null counts plus a note; null is never
   * rewritten to zero because zero is a genuine observation. Terminal
   * states (completed, expired-unknown) carry no open-work signal and are
   * never counted. Never throws.
   */
  private async probeExpectationCounts(
    entry: BridgeRoomEntry,
  ): Promise<{ counts: { admitted: number; escalated: number; pickedUp: number } | null; notes: string[] }> {
    try {
      const store = expectationStoreFor(path.join(this.deskRuntime.deskDirFor(entry.cwd), "dispatch-expectations.json"));
      const read = await store.read();
      if (read.kind === "absent") {
        return { counts: { admitted: 0, escalated: 0, pickedUp: 0 }, notes: [] };
      }
      if (read.kind === "unavailable") {
        return {
          counts: null,
          notes: [`dispatch expectation counts unavailable: ${read.error} - explicit null, never an invented zero`.slice(0, 256)],
        };
      }
      const counts = { admitted: 0, escalated: 0, pickedUp: 0 };
      for (const expectation of read.expectations) {
        if (expectation.state === "admitted") counts.admitted += 1;
        else if (expectation.state === "escalated") counts.escalated += 1;
        else if (expectation.state === "picked-up") counts.pickedUp += 1;
      }
      return { counts, notes: [] };
    } catch (error) {
      return {
        counts: null,
        notes: [`dispatch expectation counts probe failed: ${error instanceof Error ? error.message : String(error)} - explicit null, never an invented zero`.slice(0, 256)],
      };
    }
  }

  /**
   * Gather the durable inputs for one sweep: the continuity echo from the
   * state file and the reconcile digest from desk-durable open items. The
   * desk read mirrors the DeskRuntime.status guard - events/ledger existence
   * is checked before opening because DeskStore.open writes on open, and the
   * read path must never create desk state. Never throws: every failure
   * becomes explicit unavailable content instead.
   */
  private async gatherReconcileDigest(entry: BridgeRoomEntry, room: RoomState, paseo: BridgePaseoLike): Promise<ReconcileDigest> {
    // WS5-01b: the continuity echo is retired with the watcher. What survives
    // is the reconcile digest - the escalation machinery's desk evidence.
    const permissions = await this.probePermissionCounts(room, paseo, entry);
    const expectations = await this.probeExpectationCounts(entry);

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
      reconcile = buildReconcileDigest({ kind: "absent", pendingPermissions: permissions.entries, permissionNotes: permissions.notes, expectationCounts: expectations.counts, expectationNotes: expectations.notes });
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
          expectationCounts: expectations.counts,
          expectationNotes: expectations.notes,
        });
      } catch (error) {
        reconcile = buildReconcileDigest({ kind: "unavailable", error: error instanceof Error ? error.message : String(error), pendingPermissions: permissions.entries, permissionNotes: permissions.notes, expectationCounts: expectations.counts, expectationNotes: expectations.notes });
      }
    }
    // WS4-02b: the digest content is this pump's desk-work evidence.
    // Non-terminal assignments or incomplete merge entries mean open work;
    // an absent desk truthfully means none; an unavailable desk is no
    // evidence flow, so the last-known cache stands. Incidents and
    // capability gaps are deliberately excluded - they are attention
    // records, not work items.
    if (reconcile.status === "ok") {
      entry.urgencyDeskWorkOpen = reconcile.assignments.length > 0 || reconcile.mergeQueue.length > 0;
    } else if (reconcile.status === "absent") {
      entry.urgencyDeskWorkOpen = false;
    }
    return reconcile;
  }

  /**
   * WS5-01b: public read-only evidence surface for the reconcile digest.
   * The digest no longer travels in sweep payloads (retired); it feeds the
   * mechanical escalation machinery internally. This surface exists so the
   * evidence wiring - live permission probes, desk reads, expectation
   * counts - remains observable and pinnable. It creates no desk state and
   * delivers nothing.
   */
  async gatherReconcileEvidence(cwd: string, workspaceId: string, paseo: BridgePaseoLike): Promise<ReconcileDigest | null> {
    this.bindPaseo(paseo);
    let room: RoomState | null = null;
    try {
      room = await this.roomRuntime.findRoomForWorkspace(cwd, workspaceId, paseo);
    } catch {
      return null;
    }
    if (room === null) return null;
    const entry = this.entryFor(cwd, workspaceId);
    return this.gatherReconcileDigest(entry, room, paseo);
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
   * timers. The primitive is pure; the bridge owns the mutable signals.
   * A room is active when non-heartbeat activity has been seen since the
   * most recent heartbeat fired (or ever, before the first one), OR when
   * a cached urgency signal says open work exists: unresolved dispatch
   * expectations in the admitted/escalated classes, or non-terminal desk
   * work. Urgency is inclusion-only - activity-only rooms are never
   * demoted. The cached signals lag the scan/gather evidence by at most
   * one pump because evaluation runs first in pump order; that lag is
   * bounded and documented. Firing stamps the heartbeat reference and
   * enqueues a heartbeat doorbell whose detail names exactly which signal
   * class or classes drove the active determination (activity,
   * expectation-open, desk-work-open) ahead of the primitive's verbatim
   * reason. An idle determination carries no driver label. The heartbeat
   * doorbell is evidence of the room cadence state; it routes nowhere in
   * the retired design.
   */
  private evaluateHeartbeatForEntry(entry: BridgeRoomEntry): void {
    if (entry.workspaceId === null) return;
    const now = this.clock();
    const activityActive = entry.lastActivityAt !== null && (entry.lastHeartbeatAt === null || entry.lastActivityAt > entry.lastHeartbeatAt);
    const active = activityActive || entry.urgencyExpectationOpen || entry.urgencyDeskWorkOpen;
    const decision = evaluateHeartbeat({
      now,
      active,
      lastActivityAt: entry.lastActivityAt,
      lastHeartbeatAt: entry.lastHeartbeatAt,
    });
    if (!decision.due) return;
    entry.lastHeartbeatAt = now;
    // The pure primitive cannot know which evidence class drove the
    // active determination, so the bridge composes the driver label
    // itself - exactly the true classes in one deterministic order.
    const drivers: string[] = [];
    if (activityActive) drivers.push("activity");
    if (entry.urgencyExpectationOpen) drivers.push("expectation-open");
    if (entry.urgencyDeskWorkOpen) drivers.push("desk-work-open");
    const detail = active ? `active-signals: ${drivers.join("+")} | ${decision.reason}` : decision.reason;
    // WS5-01b: the heartbeat is a surviving MESSAGE PATH, delivered to the
    // supervisor at cadence - pure mechanical state, zero inference. It no
    // longer enters the collector: doorbells are activity evidence and the
    // heartbeat is explicitly not activity. Content is exactly the driver
    // label plus the primitive reason, bounded and ASCII.
    entry.service.stageHeartbeat(`room heartbeat - ${detail}`.slice(0, 240));
  }

  /**
   * WS4-02a dispatch expectation scan inside the existing pump - no new
   * timers. Two passes over the durable expectation file per room:
   *
   * Pass 1 resolves admitted/escalated expectations: the recipient
   * timeline tail is scanned for exact positive pickup evidence (the
   * tool_call whose callId is paseo-agent-message:<messageId>); absence
   * is ambiguous and never loss proof. Aged non-pickup escalates exactly
   * once through the attention pipeline as a desk.blocker doorbell with
   * honest unknown-language distinguishing recipient-busy from
   * recipient-idle-aging; the expiry transition is terminal-unknown.
   *
   * Pass 2 continues completions: a picked-up expectation whose exact
   * recipient turn completion was captured in the hook plane notifies
   * the sender exactly once, deduped and restart-anchored by the durable
   * completionNotifiedAt. The notification send is direct and never
   * creates a recursive tracked expectation. Never throws into the pump:
   * scan failures are absence-of-evidence for the round, and the
   * file-unavailable case surfaces as one deduped blocker doorbell.
   */
  private async scanDispatchExpectations(entry: BridgeRoomEntry, paseo: BridgePaseoLike): Promise<void> {
    if (entry.workspaceId === null) return;
    const store = expectationStoreFor(path.join(this.deskRuntime.deskDirFor(entry.cwd), "dispatch-expectations.json"));
    const read = await store.read();
    if (read.kind === "absent") {
      // Truthful closed urgency: an absent store means no expectations exist.
      entry.urgencyExpectationOpen = false;
      return;
    }
    if (read.kind === "unavailable") {
      // WS5-01b: no desk.blocker doorbell - the watcher feed is retired.
      // Unavailability is absence of evidence this round; the urgency cache
      // stands rather than inventing either answer. Residual risk documented
      // in the tranche handoff: an unreadable store no longer surfaces as a
      // message.
      return;
    }
    const now = this.clock();

    for (const expectation of read.expectations) {
      if (expectation.state !== "admitted" && expectation.state !== "escalated") continue;
      let pickup: PickupScanResult = { found: false };
      try {
        const page = await paseo.agents.ref(expectation.recipientAgentId).timeline.refetch({ direction: "tail", limit: DISPATCH_SCAN_LIMIT, wholeTurns: true });
        pickup = scanTimelineForPickup(page.entries, expectation.messageId);
      } catch {
        // A scan failure is absence of evidence this round, never proof of loss.
      }
      let classification: "busy" | "idle" | "other" = "other";
      let statusLabel = "unavailable";
      const ageMs = now - Date.parse(expectation.admittedAt);
      if (!pickup.found && ageMs >= DISPATCH_ESCALATE_AFTER_MS) {
        try {
          const ref = paseo.agents.ref(expectation.recipientAgentId) as { refresh?: () => Promise<unknown> };
          if (typeof ref.refresh === "function") {
            const refreshed = await ref.refresh();
            const agent = refreshed === null ? null : unwrapRefreshedAgent(refreshed);
            const classified = classifyRecipient(agent);
            classification = classified.classification;
            statusLabel = classified.statusLabel;
          }
        } catch {
          // Classification failure leaves the honest unavailable/other labels.
        }
      }
      const decision = decideScanAction({ expectation, pickup, classification, statusLabel, nowMs: now });
      if (decision.kind === "pickup") {
        await store.transition(expectation.id, "picked-up", `exact pickup evidence observed: ${decision.ref}`.slice(0, 240), { pickupRef: decision.ref }).catch(() => null);
      } else if (decision.kind === "escalate") {
        const transitioned = await store
          .transition(expectation.id, "escalated", decision.detail, { escalatedAt: new Date(now).toISOString() })
          .catch(() => null);
        if (transitioned !== null) {
          // WS5-01b: no desk.blocker doorbell - the watcher feed it existed
          // for is retired. The escalation surfaces mechanically in this
          // same pump: processEscalations reads the escalated state and the
          // classification detail rides verbatim from the durable evidence.
          void transitioned;
        }
      } else if (decision.kind === "expire") {
        const transitioned = await store
          .transition(expectation.id, "expired-unknown", buildExpiryDetail(expectation))
          .catch(() => null);
        if (transitioned !== null) {
          // WS5-01b: expiry is terminal-unknown recorded in durable state.
          // No doorbell: the escalation at the aging threshold already
          // surfaced the anomaly mechanically; expiry finalizes the record.
          void transitioned;
        }
      }
    }

    const reread = await store.read();
    if (reread.kind !== "ok") return;
    // WS4-02b: the post-scan reread is the freshest open-work evidence
    // this pump. Admitted and escalated are exactly the urgency-driving
    // classes - picked-up is verifiably in-flight work and terminal
    // states carry no open signal. A failed reread is no evidence flow,
    // so the last-known cache stands rather than inventing either answer.
    entry.urgencyExpectationOpen = reread.expectations.some(
      (expectation) => expectation.state === "admitted" || expectation.state === "escalated",
    );
    for (const expectation of reread.expectations) {
      if (expectation.state !== "picked-up" || expectation.completionNotifiedAt !== null) continue;
      const match = entry.pendingCompletions.find((observation) => completionMatches(expectation, observation));
      if (match === undefined) continue;
      try {
        // The source is the recipient agent whose turn completed: it is
        // live by construction and the attribution is truthful - the
        // completion fact originates with that seat. The text states
        // plainly that this is a control-plane observation notice.
        await paseo.agents.ref(expectation.senderAgentId).send(buildCompletionText(expectation), {
          sourceAgentId: expectation.recipientAgentId,
          activeTurnBehavior: "queue",
        });
        await store
          .transition(expectation.id, "completed", `completion notification sent to ${expectation.senderSeat}; exactly-once anchored here`, {
            completionNotifiedAt: new Date(now).toISOString(),
          })
          .catch(() => null);
      } catch {
        // Notification send failure retries on a later pump; the
        // unbounded-retry exposure is documented residual risk.
      }
    }
  }

  /**
   * WS5-01a: mechanical escalation orchestration inside the existing pump -
   * zero LLM involvement, no new timers. Detection reads durable desk state:
   * handoff events since the cursor, the reconcile digest, escalated dispatch
   * expectations, and activity timestamps. The ledger write is atomic and
   * carries the cursor advance in the same write as the anomaly records, so
   * an interrupted pump cannot lose events: anything not yet durably recorded
   * is re-scanned next pump. A corrupt ledger is explicit unavailability and
   * is never overwritten with an invented-empty state - mutations refuse.
   * Never throws.
   */
  private async processEscalations(entry: BridgeRoomEntry, reconcile: ReconcileDigest, room: RoomState): Promise<void> {
    try {
      const ledgerPath = path.join(this.deskRuntime.deskDirFor(entry.cwd), "escalations.json");
      let ledger: EscalationLedger | null = null;
      let ledgerAvailable = true;
      try {
        const raw = await readFile(ledgerPath, "utf8");
        try {
          ledger = validateEscalationLedger(JSON.parse(raw));
          if (ledger === null) ledgerAvailable = false;
        } catch {
          ledger = null;
          ledgerAvailable = false;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          ledger = emptyEscalationLedger();
        } else {
          ledgerAvailable = false;
        }
      }
      if (!ledgerAvailable || ledger === null) {
        // Corrupt or unreadable ledger: refuse mutation rather than
        // overwriting in-flight tracking with invented-empty state.
        return;
      }
      const asReadJson = JSON.stringify(ledger);
      // Desk event scan since the cursor, bounded per pump. The cursor
      // advances only over events actually processed; anything beyond the
      // cap waits for the next pump - nothing is skipped silently.
      const newHandoffEvents: { seq: number; handoffType: string; handoffId: string; assignmentId: string }[] = [];
      // FIX-escalation-closure: every handoff event regardless of type is
      // closure-response evidence; the scan collects it alongside detection
      // events inside the same cursor discipline.
      const handoffResponses: { assignmentId: string; seq: number }[] = [];
      // WS5-01b: declaration events are captured in the same cursor scan -
      // the declared judgment rides verbatim into mechanical escalation.
      const newDeclarationEvents: { seq: number; declarationType: string; declarationId: string; declaredBy: string; summary: string }[] = [];
      let scannedMaxSeq = ledger.lastEventSeq;
      try {
        const eventsRaw = await readFile(path.join(this.deskRuntime.deskDirFor(entry.cwd), "events.jsonl"), "utf8");
        let processed = 0;
        for (const line of eventsRaw.split(/\r?\n/)) {
          if (processed >= ESCALATION_EVENT_SCAN_MAX) break;
          if (line.trim().length === 0) continue;
          let event: { seq?: unknown; type?: unknown; payload?: { handoff?: { id?: unknown; type?: unknown; assignmentId?: unknown }; declaration?: { id?: unknown; declaredBy?: unknown; summary?: unknown } } };
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (typeof event.seq !== "number" || event.seq <= ledger.lastEventSeq) continue;
          processed += 1;
          if (event.seq > scannedMaxSeq) scannedMaxSeq = event.seq;
          if (event.type === "human_needed_declared" || event.type === "dependency_declared") {
            const declaration = (event.payload as { declaration?: { id?: unknown; declaredBy?: unknown; summary?: unknown } } | undefined)?.declaration;
            if (typeof declaration?.id === "string") {
              newDeclarationEvents.push({
                seq: event.seq,
                declarationType: event.type === "human_needed_declared" ? "human-needed" : "dependency",
                declarationId: declaration.id,
                declaredBy: typeof declaration.declaredBy === "string" ? declaration.declaredBy : "unknown",
                summary: typeof declaration.summary === "string" ? declaration.summary : "",
              });
            }
            continue;
          }
          if (event.type !== "handoff_submitted") continue;
          const handoff = event.payload?.handoff;
          if (typeof handoff?.id === "string" && typeof handoff.type === "string") {
            const assignmentId = typeof handoff.assignmentId === "string" ? handoff.assignmentId : "unknown";
            // FIX-escalation-closure: every handoff type rides the response
            // stream - a ready handoff is the observable answer to a reopen
            // or blockage, and closure is impossible if it is filtered out.
            handoffResponses.push({ assignmentId, seq: event.seq });
            if (handoff.type === "reopen" || handoff.type === "blocked" || handoff.type === "dependency") {
              newHandoffEvents.push({
                seq: event.seq,
                handoffType: handoff.type,
                handoffId: handoff.id,
                assignmentId,
              });
            }
          }
        }
      } catch {
        // No events file or unreadable: zero new events is the truthful
        // scan result; the cursor does not advance.
      }

      // Escalated dispatch expectations wire in by identity.
      const escalatedExpectations: { id: string; detail: string }[] = [];
      try {
        const store = expectationStoreFor(path.join(this.deskRuntime.deskDirFor(entry.cwd), "dispatch-expectations.json"));
        const read = await store.read();
        if (read.kind === "ok") {
          for (const expectation of read.expectations) {
            if (expectation.state !== "escalated") continue;
            // The transition reason is durable in the evidence tail - it IS
            // the scan's honest classification language, carried verbatim.
            const detail = expectation.evidence.length > 0 ? expectation.evidence[expectation.evidence.length - 1]! : "";
            escalatedExpectations.push({ id: expectation.id, detail });
          }
        }
      } catch {
        // Unavailable expectations are no evidence either way.
      }

      const now = this.clock();
      // A1-phase-2b: heartbeat visibility. Enumerate the platform schedule
      // store over the loopback client; on success the durable projection is
      // rewritten wholesale (it is a projection of platform truth, never an
      // accumulator); on failure the last-known durable projection stands -
      // a failed read never rewrites evidence, and detection consumes the
      // last-known state rather than a fabricated empty.
      const seatAgentIds = new Map<string, string>();
      for (const role of ["lead", "supervisor", "peer", "reviewer", "watcher"]) {
        const agentId = liveSeatAgentId(room, role);
        if (typeof agentId === "string" && agentId.length > 0) seatAgentIds.set(role, agentId);
      }
      const projectionPath = path.join(this.deskRuntime.deskDirFor(entry.cwd), "heartbeats.json");
      let heartbeatsForDetection: readonly HeartbeatProjection[] = [];
      const enumeration = await this.heartbeatEnumerator(seatAgentIds);
      // FIX-heartbeat-projection R4: the projection carries a liveness signal.
      // enumeratedAt is last-SUCCESSFUL-enumeration time and refreshes on a
      // bounded cadence even when content is unchanged, so staleness beyond
      // the window is positive evidence of failure; failures carry the bounded
      // error through lastEnumerationError. enumeratedAt is never refreshed by
      // a failure write - it measures success, honestly.
      const LIVENESS_WINDOW_MS = 5 * 60_000;
      let existingLedger: HeartbeatProjectionLedger | null = null;
      let projectionFileExists = false;
      try {
        const existing = await readFile(projectionPath, "utf8");
        projectionFileExists = true;
        existingLedger = validateHeartbeatProjectionLedger(JSON.parse(existing));
      } catch {
        existingLedger = null;
      }
      if (enumeration.ok) {
        heartbeatsForDetection = enumeration.heartbeats;
        const projectionLedger: HeartbeatProjectionLedger = {
          version: 2,
          enumeratedAt: now,
          heartbeats: enumeration.heartbeats,
          lastEnumerationError: null,
        };
        // Content equality ignores only the timestamp: heartbeat shape and
        // error state are the content; the timestamp rides every write.
        const unchangedProjection =
          existingLedger !== null &&
          existingLedger.lastEnumerationError === null &&
          JSON.stringify({ ...existingLedger, enumeratedAt: 0 }) === JSON.stringify({ ...projectionLedger, enumeratedAt: 0 });
        // An absent projection file and an empty projection are semantically
        // identical (zero known heartbeats): never create desk state just to
        // record emptiness - the absent-desk read-path pin's exact intent.
        const emptyOverAbsent = enumeration.heartbeats.length === 0 && !projectionFileExists;
        // The liveness rewrite: unchanged content still rewrites once the
        // durable enumeratedAt ages past the window - staleness beyond the
        // window can then only mean enumeration is not succeeding.
        const staleBeyondWindow = existingLedger === null || now - existingLedger.enumeratedAt >= LIVENESS_WINDOW_MS;
        if (!emptyOverAbsent && (!unchangedProjection || staleBeyondWindow)) {
          await writeFileAtomic(projectionPath, JSON.stringify(projectionLedger, null, 2));
        }
      } else {
        // Failure: last-known stands for detection, never a fabricated empty.
        heartbeatsForDetection = existingLedger?.heartbeats ?? [];
        // Error-carrying write, bounded by the same window: skip while the
        // identical error is already durable within the window - no write
        // amplification - but never suppress a new or changed failure. The
        // write preserves last-known heartbeats and the last-success
        // enumeratedAt verbatim; only the error evidence freshens.
        const existingError = existingLedger?.lastEnumerationError ?? null;
        const sameErrorWithinWindow =
          existingError !== null && existingError.message === enumeration.message && now - existingError.at < LIVENESS_WINDOW_MS;
        if (!sameErrorWithinWindow) {
          const failureLedger: HeartbeatProjectionLedger = {
            version: 2,
            enumeratedAt: existingLedger?.enumeratedAt ?? 0,
            heartbeats: existingLedger?.heartbeats ?? [],
            lastEnumerationError: { at: now, message: enumeration.message },
          };
          await writeFileAtomic(projectionPath, JSON.stringify(failureLedger, null, 2));
        }
      }
      // A Human decision is pending while any notified anomaly remains open.
      const humanDecisionPending = ledger.records.some((r) => r.open && r.notificationCount > 0);
      const detections = detectEscalations({
        now,
        reconcile,
        lastActivityAt: entry.lastActivityAt,
        escalatedExpectations,
        newHandoffEvents,
        newDeclarationEvents,
        humanDecisionPending,
        heartbeats: heartbeatsForDetection,
      });
      // FIX-escalation-closure: lifecycle resolution evidence. Assignment
      // statuses come from the same desk snapshot the reconcile digest reads
      // (terminal included - closure needs exactly what the digest filters
      // out); an unavailable desk means no closure evidence this pump, never
      // invented state.
      let assignmentStatuses: { id: string; status: string }[] = [];
      try {
        const store = await this.deskRuntime.open(entry.cwd);
        const snapshot = await store.getSnapshot();
        assignmentStatuses = Object.values(snapshot.assignments).map((assignment) => ({ id: assignment.id, status: assignment.status }));
      } catch {
        assignmentStatuses = [];
      }
      ledger = upsertEscalationDetections(ledger, detections, now, { assignmentStatuses, handoffResponses });
      // Cursor and records advance in the same atomic write - the durable
      // record exists before the cursor moves, never after.
      ledger = { ...ledger, lastEventSeq: scannedMaxSeq };

      const due = selectEscalationsForNotification(ledger, now);
      const stagedKeys: string[] = [];
      if (due.length > 0) {
        entry.service.stageEscalation(formatEscalationMessage(due));
        ledger = {
          ...ledger,
          records: ledger.records.map((record) =>
            due.some((d) => d.key === record.key) ? { ...record, notifyState: "pending" as const } : record,
          ),
        };
        for (const record of due) stagedKeys.push(record.key);
      }
      // Write only when state actually changed: a no-op pump must never
      // create desk state on what is otherwise a read path (the absent-desk
      // pin's exact intent). Detection, closure, cursor advance and staging
      // are the mutations; serialize-compare catches them all.
      const finalJson = JSON.stringify(ledger, null, 2);
      if (finalJson !== JSON.stringify(JSON.parse(asReadJson), null, 2)) {
        await writeFileAtomic(ledgerPath, finalJson);
      }
      entry.pendingEscalationKeys = stagedKeys;
    } catch {
      // Escalation processing never breaks the pump; the next pump retries
      // from durable state.
      entry.pendingEscalationKeys = [];
    }
  }

  /**
   * Delivery resolution after the flush completes: the outbox journal is
   * the honest record of what happened to the staged escalation. Sent
   * marks notifiedAt; anything else returns the record to unnotified so a
   * later pump retries inside the repeat window. Never claims queue state
   * the platform does not expose.
   */
  private async resolveEscalationDeliveries(entry: BridgeRoomEntry, flushResult: { readonly outcomes: readonly { readonly tag: string | undefined; readonly outcome: "sent" | "dropped" }[] }): Promise<void> {
    const escalationOutcomes = flushResult.outcomes.filter((o) => o.tag === "mechanical-escalation");
    if (escalationOutcomes.length === 0) return;
    try {
      const ledgerPath = path.join(this.deskRuntime.deskDirFor(entry.cwd), "escalations.json");
      const raw = await readFile(ledgerPath, "utf8");
      const ledger = validateEscalationLedger(JSON.parse(raw));
      if (ledger === null) return;
      const now = this.clock();
      const anySent = escalationOutcomes.some((o) => o.outcome === "sent");
      const records = ledger.records.map((record) => {
        if (record.notifyState !== "pending") return record;
        if (anySent) {
          return { ...record, notifiedAt: now, notifyState: "delivered" as const, notificationCount: record.notificationCount + 1 };
        }
        // Dropped after retries: honest unknown - back to unnotified so the
        // repeat window governs the next attempt. Still-retrying entries
        // produce no outcome and never reach this branch.
        return { ...record, notifyState: "unnotified" as const };
      });
      await writeFileAtomic(ledgerPath, JSON.stringify({ ...ledger, records }, null, 2));
    } catch {
      // Resolution failure leaves records pending; the gate treats them as
      // in flight, which is the honest unknown state.
    }
  }

  private async pumpInner(paseo: BridgePaseoLike): Promise<void> {
    for (const entry of this.rooms.values()) {
      const room = await this.refreshEntry(entry, paseo);
      if (room === null) {
        entry.unroutableDoorbells += entry.service.dropPendingDoorbells();
        continue;
      }
      this.evaluateHeartbeatForEntry(entry);
      await this.scanDispatchExpectations(entry, paseo).catch(() => undefined);
      const reconcile = await this.gatherReconcileDigest(entry, room, paseo);
      await this.processEscalations(entry, reconcile, room);
      entry.service.tick();
      const flushResult = await entry.service.flush();
      await this.resolveEscalationDeliveries(entry, flushResult);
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
    // WS5-01b: the watcher is retired in every room, even where the seat
    // still exists operationally. The RPC contract union is fixed outside
    // this tranche's scope, so the truthful retirement state rides the
    // capability_gap shape: the primitive is absent BY DESIGN, which the
    // text states exactly. Never report watcher-verified - nothing is verified.
    const watcher: AttentionWatcherState = !entry.roomSeen
      ? { status: "capability_gap", mode: "direct-unverified", missingPrimitive: NO_ROOM_GAP }
      : { status: "capability_gap", mode: "direct-unverified", missingPrimitive: "watcher retired in the mechanical-escalation design (spec item d/5) - deliberate, never a malfunction" };
    return {
      ok: true,
      workspaceId: entry.workspaceId ?? workspaceId,
      watcher,
      pending: {
        keys: entry.service.pendingKeyCount(),
        doorbells: entry.service.pendingDoorbellCount(),
        // Report batching is retired with the watcher boundary: zero is
        // truthful here - no report items can ever accumulate.
        reportItems: 0,
        outboundSends: entry.service.pendingSendCount(),
      },
      deliveries: entry.service.deliveryJournal(),
      sendErrors: entry.service.sendErrors(),
      suppressedControlPlaneDoorbells: this.suppressedControlPlane,
      unroutableDoorbells: entry.unroutableDoorbells,
      // The routing journal is retired with the boundary it recorded.
      // Empty is truthful: no routing decisions happen in the retired
      // design; escalations journal in the delivery ledger instead.
      journal: [],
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
      sendPrompt: async (agentId: string, text: string, options?: { readonly activeTurnBehavior?: "queue" }): Promise<void> => {
        if (this.paseo === null) throw new Error("paseo sender is not bound yet");
        // Queue semantics pass through verbatim from the service - escalation
        // and sweep traffic never steers or interrupts a recipient turn.
        await this.paseo.agents.ref(agentId).send(text, options?.activeTurnBehavior === undefined ? undefined : { activeTurnBehavior: options.activeTurnBehavior });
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
    const entry: BridgeRoomEntry = { cwd: canonicalCwd, service, seatCache, workspaceId, roomSeen: false, unroutableDoorbells: 0, lastActivityAt: null, lastHeartbeatAt: null, pendingCompletions: [], urgencyExpectationOpen: false, urgencyDeskWorkOpen: false, permissionFirstOpenAt: {}, pendingEscalationKeys: [] };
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
