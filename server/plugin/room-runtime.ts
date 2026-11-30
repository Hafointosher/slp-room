// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomOrchestrator, type LaunchRequest, type StartRoomInput } from "../room/orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomStore } from "../room/store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { LivenessAnswer, RoomActor, RoomState } from "../room/types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { canonicalizePath } from "../util/paths.ts";

interface AgentCreateHandle {
  readonly id: string;
}

interface WorkspaceAgentCreateOptions {
  readonly config: {
    readonly provider: string;
    readonly thinkingOptionId?: string;
    readonly modeId?: string;
  };
  readonly title?: string;
  readonly prompt?: string;
  readonly parent?: string;
  readonly env?: Record<string, string>;
  readonly metadata?: Record<string, string>;
  readonly labels?: Record<string, string>;
}

interface WorkspaceHandleLike {
  readonly agents: {
    create(options: WorkspaceAgentCreateOptions): Promise<AgentCreateHandle>;
  };
}

interface AgentHandleLike {
  refresh(): Promise<unknown>;
}

export interface PaseoRoomApi {
  readonly workspaces: {
    ref(workspaceId: string): WorkspaceHandleLike;
  };
  readonly agents: {
    ref(agentId: string): AgentHandleLike;
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function labelsAsRecord(labels: readonly string[]): Record<string, string> {
  return Object.fromEntries(labels.map((label) => [label, "true"]));
}

/**
 * Production host read-path unwrap semantics. refresh() resolves the
 * PaseoAgentRefetchResult ENVELOPE { agent, project } while current()
 * returns the BARE PaseoAgent — both legitimate shapes read through this
 * one helper, so no consumer ever keys fields off the envelope itself.
 * (UX-17 A1: exported for the permission-exposure read path; previously
 * private to the liveness path, which is why the exposure never unwrapped.)
 */
export function agentRefetchResult(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  return asRecord(record?.agent) ?? record;
}

export class PaseoAgentLauncher {
  private readonly paseo: PaseoRoomApi;

  constructor(paseo: PaseoRoomApi) {
    this.paseo = paseo;
  }

  async launch(request: LaunchRequest): Promise<{ agentId: string }> {
    const workspace = this.paseo.workspaces.ref(request.workspaceId);
    const options: WorkspaceAgentCreateOptions = {
      config: {
        provider: `${request.provider}/${request.model}`,
        thinkingOptionId: request.thinkingOption,
        // WS6-02: creation-time permission posture. The orchestrator resolves
        // the named posture set per role; modeId is the spike-proven wire
        // (tests/activation/permission-spike-evidence.md R6) — it must reach
        // the daemon in the creation config, never as a post-creation mutation.
        modeId: request.posture.modeId,
      },
      title: request.title,
      prompt: request.prompt,
      metadata: { ...request.metadata },
      labels: labelsAsRecord(request.labels),
      ...(request.parentAgentId !== undefined ? { parent: request.parentAgentId } : {}),
      ...(request.env !== undefined ? { env: { ...request.env } } : {}),
    };
    const agent = await workspace.agents.create(options);
    if (typeof agent.id !== "string" || agent.id.trim().length === 0) {
      throw new Error("Paseo returned an agent handle without an id");
    }
    return { agentId: agent.id };
  }
}

export class PaseoSeatLiveness {
  private readonly paseo: PaseoRoomApi;

  constructor(paseo: PaseoRoomApi) {
    this.paseo = paseo;
  }

  async check(agentId: string): Promise<LivenessAnswer> {
    try {
      const refreshed = await this.paseo.agents.ref(agentId).refresh();
      if (refreshed === null) return "dead";
      const agent = agentRefetchResult(refreshed);
      if (agent === null) return "unknown";
      if (typeof agent.archivedAt === "string" && agent.archivedAt.length > 0) return "dead";
      if (agent.status === "archived" || agent.status === "deleted") return "dead";
      return "alive";
    } catch {
      return "unknown";
    }
  }
}

interface RuntimeEntry {
  readonly store: RoomStore;
  readonly orchestrator: RoomOrchestrator;
  readonly paseo: PaseoRoomApi;
}

function runtimeKey(cwd: string): string {
  const canonical = canonicalizePath(cwd);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

export class PluginRoomRuntime {
  private readonly deskRuntime: DeskRuntime;
  private readonly entries = new Map<string, RuntimeEntry>();

  constructor(options: { deskRuntime: DeskRuntime }) {
    this.deskRuntime = options.deskRuntime;
  }

  private async entryFor(cwd: string, paseo: PaseoRoomApi): Promise<RuntimeEntry> {
    const key = runtimeKey(cwd);
    const existing = this.entries.get(key);
    if (existing !== undefined && existing.paseo === paseo) return existing;
    if (existing !== undefined) {
      await existing.store.close().catch(() => undefined);
      this.entries.delete(key);
    }
    const store = await RoomStore.open({ deskDir: this.deskRuntime.deskDirFor(cwd) });
    const orchestrator = new RoomOrchestrator({
      store,
      launcher: new PaseoAgentLauncher(paseo),
      liveness: new PaseoSeatLiveness(paseo),
    });
    const entry = { store, orchestrator, paseo };
    this.entries.set(key, entry);
    return entry;
  }

  async startRoom(input: StartRoomInput, paseo: PaseoRoomApi) {
    const entry = await this.entryFor(input.cwd, paseo);
    return await entry.orchestrator.startRoom(input);
  }

  async findRoomForWorkspace(cwd: string, workspaceId: string, paseo: PaseoRoomApi): Promise<RoomState | null> {
    const entry = await this.entryFor(cwd, paseo);
    const rooms = await entry.store.listRooms();
    return rooms.find((room) => room.workspaceId === workspaceId) ?? null;
  }

  async launchPeer(input: {
    cwd: string;
    roomId: string;
    actor: RoomActor;
    title: string;
    paseo: PaseoRoomApi;
  }) {
    const entry = await this.entryFor(input.cwd, input.paseo);
    return await entry.orchestrator.launchPeer(input.roomId, input.actor, { title: input.title });
  }

  async replaceSeat(input: { cwd: string; roomId: string; seatId: string; paseo: PaseoRoomApi }) {
    const entry = await this.entryFor(input.cwd, input.paseo);
    return await entry.orchestrator.replaceSeat(input.roomId, input.seatId);
  }

  async closeAll(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map((entry) => entry.store.close().catch(() => undefined)));
  }
}
