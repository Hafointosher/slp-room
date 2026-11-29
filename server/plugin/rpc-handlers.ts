import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { ActivationApplyPayload, ActivationPlanPayload } from "../../shared/rpc.ts";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { Incident } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { PluginAttentionBridge } from "./attention-bridge.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { MergeIntegrationAdapter } from "./merge-adapter.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { PluginRoomRuntime, PaseoRoomApi } from "./room-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { agentRefetchResult } from "./room-runtime.ts";

export interface SlpActivationModule {
  plan(input: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
  apply(input: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface RpcHandlerRuntime {
  readonly deskRuntime: DeskRuntime;
  readonly attention: PluginAttentionBridge;
  readonly mergeAdapter: MergeIntegrationAdapter;
  readonly activation?: SlpActivationModule;
  readonly roomRuntime?: PluginRoomRuntime;
}

interface WorkspaceResolution {
  readonly workspaceId: string | null;
  readonly cwd: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly ref: unknown | null;
}

export interface RoomLifecycleProjection {
  readonly phase: "absent" | "starting" | "running" | "partial-failed" | "failed";
  readonly seats: Array<{ seatId: string; role: string; status: "planned" | "live" | "dead"; agentId: string | null }>;
  readonly incidents: Array<{ id: string; kind: string; seatId: string | null; detail: string; at: string }>;
  readonly lastError: string | null;
  readonly livenessBasis: "last-known-write";
}

/**
 * UX-10 room lifecycle projection. Phase semantics are current-state truth:
 * an all-live room is running even when its history carries recovered failure
 * incidents — the incidents stay surfaced in the projection regardless, so
 * nothing is hidden. Failure evidence is dead seats or launch-failed incidents;
 * liveness-check uncertainty and capability-gap records are not failure evidence.
 */
export function projectRoomLifecycle(room: unknown): RoomLifecycleProjection {
  const record = asRecord(room);
  if (record === null) {
    return { phase: "absent", seats: [], incidents: [], lastError: null, livenessBasis: "last-known-write" };
  }
  const seatsRaw = asRecord(record.seats);
  const seatValues: unknown[] = Array.isArray(record.seats) ? record.seats : seatsRaw !== null ? Object.values(seatsRaw) : [];
  const seats: RoomLifecycleProjection["seats"] = [];
  for (const value of seatValues) {
    const seat = asRecord(value);
    if (seat === null) continue;
    seats.push({
      seatId: typeof seat.seatId === "string" ? seat.seatId : "unknown",
      role: typeof seat.role === "string" ? seat.role : "unknown",
      status: seat.status === "live" || seat.status === "dead" ? seat.status : "planned",
      agentId: typeof seat.agentId === "string" ? seat.agentId : null,
    });
  }
  const incidents: RoomLifecycleProjection["incidents"] = [];
  if (Array.isArray(record.incidents)) {
    for (const value of record.incidents) {
      const incident = asRecord(value);
      if (incident === null) continue;
      incidents.push({
        id: typeof incident.id === "string" ? incident.id : "unknown",
        kind: typeof incident.kind === "string" ? incident.kind : "unknown",
        seatId: typeof incident.seatId === "string" ? incident.seatId : null,
        detail: typeof incident.detail === "string" ? incident.detail.slice(0, 8192) : "",
        at: typeof incident.at === "string" ? incident.at : "",
      });
    }
  }
  const live = seats.filter((seat) => seat.status === "live").length;
  const dead = seats.filter((seat) => seat.status === "dead").length;
  const failureEvidence = dead > 0 || incidents.some((incident) => incident.kind === "launch-failed");
  let phase: RoomLifecycleProjection["phase"];
  if (seats.length === 0) {
    phase = "starting";
  } else if (live === seats.length) {
    phase = "running";
  } else if (failureEvidence) {
    phase = live > 0 ? "partial-failed" : "failed";
  } else {
    phase = "starting";
  }
  const lastError = incidents.length > 0 ? incidents[incidents.length - 1]?.detail ?? null : null;
  // UX-17 A2: seat.status is persisted last-write, never re-validated on
  // this read path — the projection declares exactly that basis so no
  // rendering surface ever presents unvalidated liveness as confident truth.
  return { phase, seats, incidents, lastError, livenessBasis: "last-known-write" };
}

/**
 * UX-10 badge truth input. null means unknown — the room runtime is unavailable
 * or the lookup failed or the workspace has no host id to key a room by; a
 * non-null summary always carries honest phase evidence. Never false absence.
 */
async function workspaceRoomSummary(
  runtime: RpcHandlerRuntime,
  cwd: string,
  workspaceId: string | null,
  metadata: Readonly<Record<string, unknown>>,
  context: PluginHandlerContext,
): Promise<{ requested: boolean; phase: RoomLifecycleProjection["phase"] } | null> {
  const requested = metadata["slp/room"] === true || metadata["slp/room"] === "true";
  if (runtime.roomRuntime === undefined || workspaceId === null) return null;
  try {
    const room = await runtime.roomRuntime.findRoomForWorkspace(cwd, workspaceId, context.paseo as unknown as PaseoRoomApi);
    return { requested, phase: projectRoomLifecycle(room).phase };
  } catch {
    return null;
  }
}

interface WorkspaceRefLike {
  current(): unknown;
  refresh?(): Promise<unknown> | unknown;
  setMetadata?(patch: Record<string, unknown>): Promise<void> | void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function workspaceCwdFrom(value: unknown): string | null {
  const record = asRecord(value);
  const candidates = [record?.workspaceDirectory, record?.cwd, record?.directory, record?.path];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) return candidate;
  }
  return null;
}

function workspaceMetadataFrom(value: unknown): Readonly<Record<string, unknown>> {
  const record = asRecord(value);
  return typeof record?.metadata === "object" && record.metadata !== null
    ? (record.metadata as Readonly<Record<string, unknown>>)
    : {};
}

function paseoWorkspaces(context: PluginHandlerContext): Record<string, unknown> | null {
  return asRecord(asRecord(context)?.paseo)?.workspaces as Record<string, unknown> | null ?? null;
}

const WORKSPACE_LIST_PAGE_LIMIT = 200;
const WORKSPACE_LIST_MAX_PAGES = 64;

function workspaceListPageFrom(value: unknown): { entries: unknown[]; nextCursor: string | null } {
  const record = asRecord(value);
  const entries = Array.isArray(record?.entries) ? record.entries : [];
  const pageInfo = asRecord(record?.pageInfo);
  const nextCursor = typeof pageInfo?.nextCursor === "string" && pageInfo.nextCursor.length > 0 ? pageInfo.nextCursor : null;
  return { entries, nextCursor };
}

async function listAllHostWorkspaces(workspaces: Record<string, unknown>): Promise<unknown[]> {
  const list = workspaces.list;
  if (typeof list !== "function") {
    throw new Error("host API cannot enumerate workspaces server-side: paseo.workspaces.list is unavailable");
  }
  const entries: unknown[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < WORKSPACE_LIST_MAX_PAGES; page += 1) {
    const input: { page: { limit: number; cursor?: string } } = { page: { limit: WORKSPACE_LIST_PAGE_LIMIT } };
    if (cursor !== null) input.page.cursor = cursor;
    const result = workspaceListPageFrom(await (list as (input: unknown) => Promise<unknown>).call(workspaces, input));
    entries.push(...result.entries);
    cursor = result.nextCursor;
    if (cursor === null) return entries;
  }
  throw new Error(`host workspace enumeration exceeded ${WORKSPACE_LIST_MAX_PAGES} pages without completing`);
}

function hostWorkspaceIdFrom(value: unknown): string | null {
  const id = asRecord(value)?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function compareNullableStrings(left: string | null, right: string | null): number {
  return (left ?? "").localeCompare(right ?? "");
}

async function resolveWorkspace(
  input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined },
  context: PluginHandlerContext,
): Promise<WorkspaceResolution> {
  if (input.workspaceId !== undefined) {
    const workspaces = paseoWorkspaces(context);
    const refFactory = workspaces?.ref;
    if (typeof refFactory === "function") {
      const ref = (refFactory as (id: string) => WorkspaceRefLike).call(workspaces, input.workspaceId);
      let current = typeof ref.current === "function" ? ref.current() : null;
      if (current === null && typeof ref.refresh === "function") {
        current = await ref.refresh();
      }
      const cwd = workspaceCwdFrom(current) ?? workspaceCwdFrom(ref) ?? input.workspaceCwd ?? null;
      if (cwd !== null) {
        return {
          workspaceId: input.workspaceId,
          cwd,
          metadata: current === null ? workspaceMetadataFrom(ref) : workspaceMetadataFrom(current),
          ref,
        };
      }
    }
    if (input.workspaceCwd !== undefined) {
      return { workspaceId: input.workspaceId, cwd: input.workspaceCwd, metadata: {}, ref: null };
    }
    throw new Error(`workspace cwd is unavailable for workspace ${input.workspaceId}`);
  }
  if (input.workspaceCwd !== undefined) {
    return { workspaceId: null, cwd: input.workspaceCwd, metadata: {}, ref: null };
  }
  throw new Error("workspaceId or workspaceCwd is required");
}

function workspaceRef(runtime: RpcHandlerRuntime, resolution: WorkspaceResolution) {
  return runtime.mergeAdapter.workspaceRef(resolution.cwd, resolution.workspaceId);
}

function errorShape(error: unknown): { code: string; message: string } {
  const candidate = error as { code?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : "SLP_PLUGIN_RPC_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

function activationUnavailable() {
  return {
    code: "CAPABILITY_GAP" as const,
    family: "host" as const,
    capability: "provider-activation",
    missingPrimitive: "activation module is not registered",
    neededBy: "SLP activation control plane",
    ownerAction: "Register the provider activation module before applying activation",
  };
}

function activationAvailable(activation: SlpActivationModule | undefined) {
  return activation === undefined
    ? { available: false, reason: "activation module is not registered" }
    : { available: true };
}

function emptyOperations(status: "absent" | "unavailable", notes: string[]) {
  return {
    status,
    activeAssignment: null,
    latestCandidate: null,
    latestVerdict: null,
    mergeQueue: { depth: 0, queued: 0, running: 0 },
    notes,
    capabilityGaps: [],
  };
}

/**
 * Per-workspace desk operational truth projection. Never-create-on-read:
 * the existence guard runs before any open, mirroring the incidents read
 * in attentionList. "activeAssignment" is the most recently updated
 * assignment in any status - the status field exists precisely because
 * the lifecycle varies (open through integrated); null only when the
 * desk holds no assignments at all.
 */
async function buildWorkspaceOperations(runtime: RpcHandlerRuntime, cwd: string) {
  const deskStatus = await runtime.deskRuntime.status(cwd);
  if (!deskStatus.deskExists) return emptyOperations("absent", []);
  if (deskStatus.error !== null) return emptyOperations("unavailable", [deskStatus.error.message.slice(0, 512)]);
  try {
    const store = await runtime.deskRuntime.open(cwd);
    const snapshot = await store.getSnapshot();
    const assignments = Object.values(snapshot.assignments).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const active = assignments[0] ?? null;
    const candidates = Object.values(snapshot.candidates).sort(
      (left, right) => right.createdAt.localeCompare(left.createdAt) || right.revision - left.revision,
    );
    const candidate = candidates[0] ?? null;
    const verdicts = Object.values(snapshot.verdicts).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const verdict = verdicts[0] ?? null;
    const queueItems = Object.values(snapshot.mergeQueue);
    const queued = queueItems.filter((item) => item.status === "queued").length;
    const running = queueItems.filter((item) => item.status === "running").length;
    // UX-17 A4: desk-recorded capability gaps transport verbatim — the wire
    // truth is exactly the ledger truth (FIX-05 posture). Sorted stable so the
    // exposure is deterministic; the tri-state status governs interpretation.
    const capabilityGaps = Object.values(snapshot.capabilityGaps).sort((left, right) => left.id.localeCompare(right.id));
    return {
      status: "ok" as const,
      activeAssignment: active === null ? null : { id: active.id, status: active.status, revision: active.revision },
      latestCandidate: candidate === null
        ? null
        : { id: candidate.id, assignmentId: candidate.assignmentId, revision: candidate.revision, status: candidate.status, createdAt: candidate.createdAt },
      latestVerdict: verdict === null
        ? null
        : { id: verdict.id, candidateId: verdict.candidateId, decision: verdict.decision, createdAt: verdict.createdAt },
      mergeQueue: { depth: queued + running, queued, running },
      notes: [],
      capabilityGaps,
    };
  } catch (error) {
    return emptyOperations("unavailable", [(error instanceof Error ? error.message : String(error)).slice(0, 512)]);
  }
}

const INBOX_JSON_BEGIN = "---BEGIN-SLP-JSON---";
const INBOX_JSON_END = "---END-SLP-JSON---";

function extractFencedJson(text: string): string | null {
  const start = text.indexOf(INBOX_JSON_BEGIN);
  if (start < 0) return null;
  const end = text.indexOf(INBOX_JSON_END, start + INBOX_JSON_BEGIN.length);
  if (end < 0) return null;
  return text.slice(start + INBOX_JSON_BEGIN.length, end).trim();
}

interface AttentionItemExposure {
  at: string;
  class: "urgent" | "report" | "log";
  trigger: string;
  summary: string;
  agents: string[];
  refs: string[];
  asOf: string | null;
  evidenceRefs: string[];
  quotes: Array<{ ref: string; text: string }>;
}

/**
 * Re-projects validated watcher attention items from the durable Human
 * inbox journal (attention-inbox.jsonl inside the workspace desk
 * directory). Coverage is urgent-class items delivered to the inbox -
 * report-class batches route to the supervisor seat only, and this
 * surface never implies otherwise. Malformed lines count as parse
 * errors and are never fatal; the file missing is an honest absent.
 */
async function readInboxAttentionItems(
  runtime: RpcHandlerRuntime,
  cwd: string,
  limit: number,
): Promise<{ state: "ok" | "absent" | "unavailable"; items: AttentionItemExposure[]; parseErrors: number; notes: string[] }> {
  const filePath = join(runtime.deskRuntime.deskDirFor(cwd), "attention-inbox.jsonl");
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { state: "absent", items: [], parseErrors: 0, notes: [] };
    }
    return { state: "unavailable", items: [], parseErrors: 0, notes: [(error instanceof Error ? error.message : String(error)).slice(0, 512)] };
  }
  const items: AttentionItemExposure[] = [];
  let parseErrors = 0;
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const entry = JSON.parse(line) as { at?: unknown; text?: unknown };
      if (typeof entry.at !== "string" || typeof entry.text !== "string") {
        parseErrors += 1;
        continue;
      }
      const fenced = extractFencedJson(entry.text);
      if (fenced === null) {
        parseErrors += 1;
        continue;
      }
      const payload = JSON.parse(fenced) as { kind?: unknown; items?: unknown };
      if (payload.kind !== "urgent-attention" || !Array.isArray(payload.items)) continue;
      for (const envelope of payload.items as Array<Record<string, unknown>>) {
        const item = envelope?.item as Record<string, unknown> | undefined;
        if (item === undefined || item === null) continue;
        items.push({
          at: entry.at,
          class: item.class as AttentionItemExposure["class"],
          trigger: String(item.trigger),
          summary: String(item.summary),
          agents: Array.isArray(item.agents) ? (item.agents as string[]) : [],
          refs: Array.isArray(item.refs) ? (item.refs as string[]) : [],
          asOf: typeof item.asOf === "string" ? item.asOf : null,
          evidenceRefs: Array.isArray(envelope.evidenceRefs) ? (envelope.evidenceRefs as string[]) : [],
          quotes: Array.isArray(envelope.quotes)
            ? (envelope.quotes as Array<{ ref: string; text: string }>).map((quote) => ({ ref: String(quote.ref), text: String(quote.text) }))
            : [],
        });
      }
    } catch {
      parseErrors += 1;
    }
  }
  items.reverse();
  return { state: "ok", items: items.slice(0, limit), parseErrors, notes: [] };
}

function asArrayOfRecords(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value.filter((entry): entry is Record<string, unknown> => asRecord(entry) !== null);
  const record = asRecord(value);
  if (record === null) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const entry of Object.values(record)) {
    const entryRecord = asRecord(entry);
    if (entryRecord !== null && typeof entryRecord.role === "string") {
      out.push(entryRecord);
    } else if (Array.isArray(entry)) {
      for (const nested of entry) {
        const nestedRecord = asRecord(nested);
        if (nestedRecord !== null && typeof nestedRecord.role === "string") out.push(nestedRecord);
      }
    }
  }
  return out;
}

interface SeatPermissionWire {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly title: string | null;
}

interface SeatExposureWire {
  readonly role: string;
  readonly seatId: string;
  readonly agentId: string | null;
  readonly permissions: {
    readonly state: "ok" | "unavailable";
    readonly pending: SeatPermissionWire[];
    readonly error: string | null;
  };
}

/**
 * Per-seat pending-permission truth. The host read path is
 * paseo.agents.ref(agentId).refresh() then snapshot.pendingPermissions
 * (PaseoAgentHandle, @getpaseo/client index.d.ts:341). Every failure -
 * missing API, missing agent, refresh rejection - is explicit
 * unavailable state, never silent empty.
 */
async function buildSeatExposure(context: PluginHandlerContext, room: unknown): Promise<SeatExposureWire[]> {
  if (room === null || room === undefined) return [];
  const seats = asArrayOfRecords(asRecord(room)?.seats);
  const agentsApi = asRecord(asRecord(context)?.paseo)?.agents as Record<string, unknown> | null ?? null;
  const out: SeatExposureWire[] = [];
  for (const seat of seats) {
    const role = typeof seat.role === "string" ? seat.role : "unknown";
    const seatId = typeof seat.seatId === "string" && seat.seatId.length > 0 ? seat.seatId : role;
    const agentId = typeof seat.agentId === "string" ? seat.agentId : null;
    let permissions: { state: "ok" | "unavailable"; pending: SeatPermissionWire[]; error: string | null };
    if (agentId === null) {
      permissions = { state: "unavailable", pending: [], error: "seat has no live agent bound" };
    } else if (agentsApi === null || typeof agentsApi.ref !== "function") {
      permissions = { state: "unavailable", pending: [], error: "host agents API is unavailable" };
    } else {
      try {
        const ref = (agentsApi.ref as (id: string) => { refresh?: () => Promise<unknown>; current?: () => unknown }).call(agentsApi, agentId);
        let snapshot = typeof ref.current === "function" ? ref.current() : null;
        if (snapshot === null && typeof ref.refresh === "function") {
          snapshot = await ref.refresh();
        }
        // UX-17 A1: unwrap through the one production semantics — refresh()
        // resolves the { agent, project } envelope, current() returns the bare
        // agent. The pre-UX-17 read keyed pendingPermissions off the envelope
        // itself, so every seat rendered a false-green zero.
        const agent = agentRefetchResult(snapshot);
        // Refresh outcomes are distinguished honestly, never conflated:
        // refresh-null, malformed snapshot, and genuine empty are different
        // truths and only the last may render green.
        if (snapshot === null || snapshot === undefined) {
          permissions = { state: "unavailable", pending: [], error: "agent snapshot unavailable: refresh returned null — the agent may be gone or unreachable" };
        } else if (agent === null) {
          permissions = { state: "unavailable", pending: [], error: "agent snapshot malformed: not a record in any recognized shape" };
        } else if (!Array.isArray(agent.pendingPermissions)) {
          permissions = { state: "unavailable", pending: [], error: "agent snapshot malformed: pendingPermissions is missing or not an array — production schema requires it, so its absence means a foreign shape" };
        } else {
          const pending = (agent.pendingPermissions as unknown[]).slice(0, 64).map((entry) => {
            const record = asRecord(entry) ?? {};
            return {
              id: String(record.id ?? ""),
              name: String(record.name ?? ""),
              kind: String(record.kind ?? "other"),
              title: typeof record.title === "string" ? record.title.slice(0, 512) : null,
            };
          });
          permissions = { state: "ok", pending, error: null };
        }
      } catch (error) {
        permissions = { state: "unavailable", pending: [], error: (error instanceof Error ? error.message : String(error)).slice(0, 1024) };
      }
    }
    out.push({ role, seatId, agentId, permissions });
  }
  out.sort((left, right) => String(left.role).localeCompare(String(right.role)));
  return out;
}

async function writeWorkspaceMetadata(
  resolution: WorkspaceResolution,
  patch: Record<string, unknown>,
): Promise<{ written: boolean; warning: string | null }> {
  if (resolution.workspaceId === null || resolution.ref === null) {
    return { written: false, warning: "workspace metadata cannot be written without an authoritative workspaceId" };
  }
  const ref = resolution.ref as WorkspaceRefLike;
  if (typeof ref.setMetadata !== "function") {
    return { written: false, warning: "workspace metadata mutation is unavailable in the host API" };
  }
  try {
    await ref.setMetadata(patch);
    return { written: true, warning: null };
  } catch (error) {
    return { written: false, warning: `workspace metadata write failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function createRpcHandlers(runtime: RpcHandlerRuntime) {
  return {
    async ping(_input: Record<string, never>, _context: PluginHandlerContext) {
      return {
        ok: true,
        pluginId: "slp-room" as const,
        schemaVersion: 1 as const,
        runtime: "server" as const,
        capabilities: {
          desk: true,
          attention: true,
          activation: runtime.activation !== undefined,
          mergeGate: true,
          mergeExecution: false as const,
        },
        message: "slp-room plugin server is alive",
      };
    },

    async status(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined },
      context: PluginHandlerContext,
    ) {
      let selectedWorkspace = null;
      let selectionError: { code: string; message: string } | null = null;
      if (input.workspaceId !== undefined || input.workspaceCwd !== undefined) {
        try {
          const resolution = await resolveWorkspace(input, context);
          const desk = await runtime.deskRuntime.status(resolution.cwd);
          const operations = await buildWorkspaceOperations(runtime, resolution.cwd);
          selectedWorkspace = {
            workspace: workspaceRef(runtime, resolution),
            enabled: resolution.metadata["slp/enabled"] === true,
            desk,
            operations,
            room: await workspaceRoomSummary(runtime, resolution.cwd, resolution.workspaceId, resolution.metadata, context),
          };
        } catch (error) {
          // UX-17 A3: resolution failure is typed wire truth, never a silent
          // null — the client renders honest unknown with the failure detail
          // instead of guessing, and never borrows another workspace's row.
          selectedWorkspace = null;
          selectionError = errorShape(error);
        }
      }

      // The SLP registry is every host workspace carrying the `slp/enabled` metadata key
      // (true or false), enumerated from the daemon workspace list independent of any
      // selection input. Enumeration failure must propagate: returning a partial or empty
      // registry here would display false absence-of-enablement as truth.
      const workspacesApi = paseoWorkspaces(context) ?? {};
      const hostEntries = await listAllHostWorkspaces(workspacesApi);
      const registry = [];
      for (const entry of hostEntries) {
        const metadata = workspaceMetadataFrom(entry);
        if (!("slp/enabled" in metadata)) continue;
        const cwd = workspaceCwdFrom(entry);
        if (cwd === null) continue;
        const desk = await runtime.deskRuntime.status(cwd);
        const operations = await buildWorkspaceOperations(runtime, cwd);
        const workspaceId = hostWorkspaceIdFrom(entry);
        registry.push({
          workspace: runtime.mergeAdapter.workspaceRef(cwd, workspaceId),
          enabled: metadata["slp/enabled"] === true,
          desk,
          operations,
          room: await workspaceRoomSummary(runtime, cwd, workspaceId, metadata, context),
        });
      }
      registry.sort((left, right) =>
        compareNullableStrings(left.workspace.workspaceId, right.workspace.workspaceId) ||
        left.workspace.cwd.localeCompare(right.workspace.cwd),
      );

      return {
        ok: true,
        plugin: { id: "slp-room" as const, deskSchemaVersion: 1 as const, deskEventSchemaVersion: 1 as const },
        activation: activationAvailable(runtime.activation),
        selectedWorkspace,
        selectionError,
        workspaces: registry,
      };
    },

    async workspaceEnable(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const before = await runtime.deskRuntime.status(resolution.cwd);
      const protocol = await runtime.deskRuntime.ensureWorkspaceProtocol(
        resolution.cwd,
        resolution.workspaceId ?? resolution.cwd,
      );
      await runtime.deskRuntime.open(resolution.cwd);
      const metadata = await writeWorkspaceMetadata(resolution, { "slp/enabled": true, "slp/schemaVersion": 1 });
      const warnings = metadata.warning === null ? [] : [metadata.warning];
      const desk = await runtime.deskRuntime.status(resolution.cwd);
      return {
        status: metadata.written ? ("enabled" as const) : ("enabled_without_metadata" as const),
        workspace: workspaceRef(runtime, resolution),
        metadataWritten: metadata.written,
        warnings,
        created: { protocolTemplate: protocol.created, desk: !before.deskExists },
        paths: { deskDir: runtime.deskRuntime.deskDirFor(resolution.cwd), protocolPath: protocol.path },
        desk,
      };
    },

    async workspaceDisable(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      await runtime.deskRuntime.close(resolution.cwd);
      const metadata = await writeWorkspaceMetadata(resolution, { "slp/enabled": false });
      const warnings = metadata.warning === null ? [] : [metadata.warning];
      return {
        status: "disabled" as const,
        workspace: workspaceRef(runtime, resolution),
        metadataWritten: metadata.written,
        warnings,
        deskOpen: runtime.deskRuntime.isOpen(resolution.cwd),
      };
    },

    // FIX-08 (KI-19): daemon-mediated operator mutation path. The operator is
    // the human/script reaching the daemon RPC surface — never an agent session
    // — so this method is the operator-class entry point into the SAME desk
    // write path the daemon itself uses: the store opened here is the daemon's
    // own lock-holding store, so tail-revalidation and fail-closed discipline
    // apply identically. No backdoor, no parallel write path. The actor id is
    // truthful provenance, not a claim of seat identity.
    async operatorAttestIntegration(
      input: {
        workspaceId?: string | undefined;
        workspaceCwd?: string | undefined;
        queueItemId: string | null;
        assignmentId: string;
        candidateId: string;
        candidateRevision: number;
        lane: string;
        commitSha: string;
        integratedAt: string;
        evidenceRefs: Array<{ kind: "command" | "diff" | "file" | "test" | "activity" | "gate" | "review" | "integration" | "other"; ref: string; label?: string | undefined; sha256?: string | undefined }>;
        note: string | null;
      },
      context: PluginHandlerContext,
    ) {
      let resolution: WorkspaceResolution | null = null;
      try {
        resolution = await resolveWorkspace(input, context);
        const store = await runtime.deskRuntime.open(resolution.cwd);
        const operatorActor = { id: "operator:daemon-rpc", role: "lead" as const };
        const before = (await store.getSnapshot()).lastSequence;
        const attestation = await store.attestIntegration(operatorActor, {
          queueItemId: input.queueItemId,
          assignmentId: input.assignmentId,
          candidateId: input.candidateId,
          candidateRevision: input.candidateRevision,
          lane: input.lane as never,
          commitSha: input.commitSha,
          integratedAt: input.integratedAt,
          evidenceRefs: input.evidenceRefs,
          note: input.note,
        });
        // Converged means the content-addressed retry safety in the store
        // returned the existing attestation without mutating — derivable
        // exactly from sequence stability since attestations never mutate
        // anything else.
        const converged = (await store.getSnapshot()).lastSequence === before;
        return {
          status: "ok" as const,
          workspace: workspaceRef(runtime, resolution),
          attestation,
          converged,
        };
      } catch (error) {
        return {
          status: "error" as const,
          workspace: resolution === null ? null : workspaceRef(runtime, resolution),
          error: errorShape(error),
        };
      }
    },

    async activationPlan(input: Record<string, unknown>, context: PluginHandlerContext) {
      if (runtime.activation === undefined) {
        return { status: "capability_gap" as const, capabilityGap: activationUnavailable() };
      }
      try {
        const resolution = await resolveWorkspace(input as { workspaceId?: string; workspaceCwd?: string }, context);
        const plan = await runtime.activation.plan({ ...input, workspace: workspaceRef(runtime, resolution), paseo: context.paseo });
        return { status: "ok" as const, plan: plan as ActivationPlanPayload };
      } catch (error) {
        return { status: "error" as const, error: errorShape(error) };
      }
    },

    async activationApply(input: Record<string, unknown>, context: PluginHandlerContext) {
      if (runtime.activation === undefined) {
        return { status: "capability_gap" as const, capabilityGap: activationUnavailable() };
      }
      try {
        const resolution = await resolveWorkspace(input as { workspaceId?: string; workspaceCwd?: string }, context);
        const result = await runtime.activation.apply({ ...input, workspace: workspaceRef(runtime, resolution), paseo: context.paseo });
        return { status: "ok" as const, result: result as ActivationApplyPayload };
      } catch (error) {
        return { status: "error" as const, error: errorShape(error) };
      }
    },

    async attentionList(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined; limit?: number | undefined },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      await runtime.attention.refresh(resolution.cwd, resolution.workspaceId, context.paseo as never);
      const snapshot = runtime.attention.snapshot(resolution.cwd, resolution.workspaceId);
      const limit = input.limit ?? 50;
      let incidents: Incident[] = [];
      const deskStatus = await runtime.deskRuntime.status(resolution.cwd);
      if (deskStatus.deskExists && deskStatus.error === null) {
        try {
          const deskSnapshot = await (await runtime.deskRuntime.open(resolution.cwd)).getSnapshot();
          incidents = Object.values(deskSnapshot.incidents)
            .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
            .slice(-limit)
            .reverse();
        } catch {
          incidents = [];
        }
      }
      const inbox = await readInboxAttentionItems(runtime, resolution.cwd, limit);
      return {
        ok: true,
        workspaceId: resolution.workspaceId,
        watcher: snapshot.watcher,
        pending: snapshot.pending,
        deliveries: snapshot.deliveries.slice(-limit).reverse().map((entry) => ({ ...entry })),
        sendErrors: snapshot.sendErrors.slice(-limit).reverse().map((entry) => ({ ...entry })),
        suppressedControlPlaneDoorbells: snapshot.suppressedControlPlaneDoorbells,
        unroutableDoorbells: snapshot.unroutableDoorbells,
        journal: snapshot.journal.slice(-limit).reverse(),
        incidents,
        items: inbox.items,
        itemsSource: {
          state: inbox.state,
          coverage: "human-inbox-urgent" as const,
          parseErrors: inbox.parseErrors,
          notes: inbox.notes,
        },
      };
    },

    async roomStart(
      input: {
        workspaceId?: string | undefined;
        workspaceCwd?: string | undefined;
        roomId?: string | undefined;
        providerFamily?: "codex" | "claude" | "devin" | "grok" | undefined;
        model?: string | undefined;
        thinkingOption?: string | undefined;
      },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const workspace = workspaceRef(runtime, resolution);
      if (runtime.roomRuntime === undefined) {
        return { status: "error" as const, workspace, error: { code: "SLP_ROOM_RUNTIME_UNAVAILABLE", message: "room runtime is not registered" } };
      }
      if (resolution.workspaceId === null) {
        return { status: "error" as const, workspace, error: { code: "SLP_ROOM_WORKSPACE_ID_REQUIRED", message: "room start requires an authoritative workspaceId" } };
      }
      try {
        const result = await runtime.roomRuntime.startRoom(
          {
            workspaceId: resolution.workspaceId,
            cwd: resolution.cwd,
            ...(input.roomId !== undefined ? { roomId: input.roomId } : {}),
            ...(input.providerFamily !== undefined ? { providerFamily: input.providerFamily } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.thinkingOption !== undefined ? { thinkingOption: input.thinkingOption } : {}),
          },
          context.paseo as unknown as PaseoRoomApi,
        );
        const room = await runtime.roomRuntime.findRoomForWorkspace(resolution.cwd, resolution.workspaceId, context.paseo as unknown as PaseoRoomApi);
        return { status: "ok" as const, workspace, ...result, room: room as unknown as Record<string, unknown> | null };
      } catch (error) {
        return { status: "error" as const, workspace, error: errorShape(error) };
      }
    },

    async roomStatus(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const workspace = workspaceRef(runtime, resolution);
      if (runtime.roomRuntime === undefined || resolution.workspaceId === null) {
        return { ok: true, workspace, room: null, seats: [], projection: projectRoomLifecycle(null) };
      }
      const room = await runtime.roomRuntime.findRoomForWorkspace(resolution.cwd, resolution.workspaceId, context.paseo as unknown as PaseoRoomApi);
      const seats = await buildSeatExposure(context, room);
      return { ok: true, workspace, room: room as unknown as Record<string, unknown> | null, seats, projection: projectRoomLifecycle(room) };
    },

    // UX-11: replaceSeat operator surface. The traversal resolves the room
    // for the workspace honestly (absent room is a typed failure, never a
    // synthetic success) and hands off to the orchestrator implementation —
    // recovery-only semantics (SEAT_STILL_LIVE) are enforced there and the
    // typed refusal rides errorShape back uncollapsed.
    async seatReplace(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined; seatId: string },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const workspace = workspaceRef(runtime, resolution);
      if (runtime.roomRuntime === undefined) {
        return { status: "error" as const, workspace, error: { code: "SLP_ROOM_RUNTIME_UNAVAILABLE", message: "room runtime is not registered" } };
      }
      if (resolution.workspaceId === null) {
        return { status: "error" as const, workspace, error: { code: "SLP_ROOM_WORKSPACE_ID_REQUIRED", message: "seat replacement requires an authoritative workspaceId" } };
      }
      try {
        const room = await runtime.roomRuntime.findRoomForWorkspace(resolution.cwd, resolution.workspaceId, context.paseo as unknown as PaseoRoomApi);
        if (room === null) {
          return {
            status: "error" as const,
            workspace,
            error: { code: "SLP_ROOM_ROOM_NOT_FOUND", message: "no room exists for this workspace — start one before replacing seats" },
          };
        }
        const result = await runtime.roomRuntime.replaceSeat({
          cwd: resolution.cwd,
          roomId: room.roomId,
          seatId: input.seatId,
          paseo: context.paseo as unknown as PaseoRoomApi,
        });
        return { status: "ok" as const, workspace, ...result };
      } catch (error) {
        return { status: "error" as const, workspace, error: errorShape(error) };
      }
    },

    async mergeQueueStatus(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const status = await runtime.mergeAdapter.status(resolution.cwd, resolution.workspaceId);
      return { ok: true, ...status };
    },

    async mergeGateRun(
      input: {
        workspaceId?: string | undefined;
        workspaceCwd?: string | undefined;
        command?: unknown;
        timeoutMs: number;
      },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const request: {
        workspaceCwd: string;
        workspaceId: string | null;
        timeoutMs: number;
        command?: never;
      } = {
        workspaceCwd: resolution.cwd,
        workspaceId: resolution.workspaceId,
        timeoutMs: input.timeoutMs,
      };
      if (input.command !== undefined) {
        (request as { command?: unknown }).command = input.command;
      }
      return await runtime.mergeAdapter.runGate(request as Parameters<MergeIntegrationAdapter["runGate"]>[0]);
    },
  };
}
