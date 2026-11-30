/**
 * Room orchestrator. Plans and creates the core seats (supervisor,
 * lead, watcher) through narrow injected interfaces - never the concrete
 * Paseo SDK - so the plugin wiring adapts PaseoApi at the edge. Peers
 * are never launched automatically: decomposition and peer creation are
 * the Lead's authority, enforced here by a server-side check that the
 * requesting actor is the room's current lead seat.
 *
 * Idempotency: starting or reopening a room never duplicates a seat
 * whose recorded agent id is still alive per the injected liveness
 * lookup. A missing or dead seat is recorded as an incident and left
 * alone - replacement happens only through an explicit replaceSeat call.
 * Liveness "unknown" is fail-closed: no relaunch, because a duplicate
 * writer is worse than a missing one.
 */
import { randomUUID } from "node:crypto";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomError, RoomErrorCodes } from "./errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { buildRolePrompt, seatTitle } from "./prompts.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { RoomStore } from "./store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { CORE_SEAT_ROLES, METADATA_KEYS, ROLE_AUTHORITIES, ROOM_DEFAULTS, ROOM_LIMITS, type LivenessAnswer, type RoomActor, type RoomProviderFamily, type RoomRole, type RoomSeat, type RoomState } from "./types.ts";

/**
 * Seat permission posture sets — the WS6-02 named posture classes. Every
 * modeId literal in the room lives here, never scattered through the wiring.
 * The semantics are spike-evidenced in tests/activation/permission-spike-evidence.md:
 *
 * - "working-shell-mediated" (smart): the only zero-click-capable posture for
 *   shell-needing seats. The provider's fast model auto-runs routine shell and
 *   workspace edits proceed without clicks, while destructive and
 *   external-effect operations are never auto-approved — the negative pin
 *   blocked an unmediated delete for 150s in this mode (spike R4). Mediation
 *   means the operation surfaces as a permission request to the room's
 *   mediation chain, whose terminal authority is always the Human; the posture
 *   guarantee is that it is never silently auto-approved.
 * - "read-only-control-plane" (ask): capability restriction rather than a
 *   permission mode — shell and edit tools do not exist at all (spike R3), so
 *   no posture failure can ever produce a write. Read/search/control-plane
 *   work proceeds without clicks.
 *
 * "bypass" is never any seat's designed posture: spike R1 shows it executes
 * destructive operations with zero mediation, which the mission forbids.
 * toolPolicy.preapproved complements are deliberately absent: preapproval is
 * MCP-only and validated against servers in the creation request (spike R5),
 * while seat control-plane tools are plugin session-injected rather than
 * request-carried — a preapproval entry would fail creation validation, and
 * the zero-click harness evidence determines whether those tools need any
 * complement at all.
 */
export type SeatPostureSetName = "working-shell-mediated" | "read-only-control-plane";

export interface SeatPostureSet {
  readonly name: SeatPostureSetName;
  readonly modeId: "smart" | "ask";
}

export const SEAT_POSTURE_SETS: Readonly<Record<SeatPostureSetName, SeatPostureSet>> = {
  "working-shell-mediated": { name: "working-shell-mediated", modeId: "smart" },
  "read-only-control-plane": { name: "read-only-control-plane", modeId: "ask" },
};

/**
 * Per-role posture mapping. Working seats (lead decomposes/integrates, peer
 * implements) need shell and edits: they run the mediated working posture.
 * Oversight seats (supervisor questions/escalates, watcher observes) never
 * need to write: they run the capability-restricted read-only posture.
 */
export const ROLE_POSTURE_SET: Readonly<Record<RoomRole, SeatPostureSetName>> = {
  lead: "working-shell-mediated",
  peer: "working-shell-mediated",
  supervisor: "read-only-control-plane",
  watcher: "read-only-control-plane",
};

export function postureForRole(role: RoomRole): SeatPostureSet {
  return SEAT_POSTURE_SETS[ROLE_POSTURE_SET[role]];
}

export interface LaunchRequest {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly provider: string;
  readonly model: string;
  readonly thinkingOption: string;
  readonly title: string;
  readonly prompt: string;
  readonly env?: Record<string, string>;
  readonly metadata: Record<string, string>;
  readonly labels: string[];
  readonly parentAgentId?: string;
  readonly posture: SeatPostureSet;
}

export interface LaunchResult {
  readonly agentId: string;
}

/** Narrow launcher interface the plugin wiring implements over Paseo. */
export interface AgentLauncher {
  launch(request: LaunchRequest): Promise<LaunchResult>;
}

/** Tri-state liveness: "unknown" must never be collapsed into "dead". */
export interface SeatLiveness {
  check(agentId: string): Promise<LivenessAnswer>;
}

export interface StartRoomInput {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly roomId?: string;
  readonly providerFamily?: RoomProviderFamily;
  readonly model?: string;
  readonly thinkingOption?: string;
  readonly env?: Record<string, string>;
  // WS6-04: optional mission text threaded into the lead boot prompt. No persistent
  // mission state exists in room types — the boot branch is what the acceptance pins;
  // a durable carrier is Phase 1 scope, documented in the handoff.
  readonly mission?: string;
}

export type SeatAction = "launched" | "kept-live" | "dead-recorded" | "liveness-unknown" | "launch-failed";

export interface SeatOutcome {
  readonly seatId: string;
  readonly role: RoomRole;
  readonly action: SeatAction;
  readonly agentId: string | null;
}

export interface RoomStartResult {
  readonly roomId: string;
  readonly created: boolean;
  readonly seats: SeatOutcome[];
}

export interface ReplaceSeatResult {
  readonly seatId: string;
  readonly role: RoomRole;
  readonly action: "replaced";
  readonly agentId: string;
}

export interface LaunchPeerResult {
  readonly seatId: string;
  readonly role: "peer";
  readonly action: "launched";
  readonly agentId: string;
}

function providerIdFor(family: RoomProviderFamily, role: RoomRole): string {
  return `slp-${family}-${role}`;
}

function labelsFor(roomId: string, role: RoomRole, family: RoomProviderFamily): string[] {
  return ["slp", `slp-room-${roomId}`, `slp-role-${role}`, `slp-family-${family}`];
}

function metadataFor(roomId: string, seatId: string, role: RoomRole, family: RoomProviderFamily, parentLeadAgentId: string | null): Record<string, string> {
  const metadata: Record<string, string> = {
    [METADATA_KEYS.role]: role,
    [METADATA_KEYS.providerFamily]: family,
    [METADATA_KEYS.seatId]: seatId,
    [METADATA_KEYS.roomId]: roomId,
    [METADATA_KEYS.authorities]: ROLE_AUTHORITIES[role].join(","),
  };
  if (parentLeadAgentId !== null) {
    metadata[METADATA_KEYS.parentLeadId] = parentLeadAgentId;
  }
  return metadata;
}

function hasIncident(room: RoomState, kind: string, seatId: string | null, detail: string): boolean {
  return room.incidents.some((incident) => incident.kind === kind && incident.seatId === seatId && incident.detail === detail);
}

/**
 * The only correct way to resolve a seat for message routing: dead
 * seats keep their agent id for forensics, but sending to it would
 * black-hole the message. Wiring must resolve through this helper.
 */
export function liveSeatAgentId(room: RoomState | null, seatId: string): string | null {
  const seat = room?.seats[seatId];
  if (seat === undefined || seat.status !== "live") {
    return null;
  }
  return seat.agentId;
}

export class RoomOrchestrator {
  private readonly store: RoomStore;
  private readonly launcher: AgentLauncher;
  private readonly liveness: SeatLiveness;
  private readonly clock: () => string;
  private readonly idFactory: (kind: string) => string;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: {
    store: RoomStore;
    launcher: AgentLauncher;
    liveness: SeatLiveness;
    clock?: () => string;
    idFactory?: (kind: string) => string;
  }) {
    this.store = options.store;
    this.launcher = options.launcher;
    this.liveness = options.liveness;
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.idFactory = options.idFactory ?? ((kind: string) => `${kind}-${randomUUID()}`);
  }

  /** Serialize all mutating operations so concurrent calls cannot race. */
  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async getRoom(roomId: string): Promise<RoomState | null> {
    return this.store.getRoom(roomId);
  }

  private buildLaunchRequest(room: RoomState, seatId: string, role: RoomRole, parentLeadAgentId: string | null, env: Record<string, string> | undefined, briefTitle?: string, mission?: string): LaunchRequest {
    const request: LaunchRequest = {
      workspaceId: room.workspaceId,
      cwd: room.cwd,
      provider: providerIdFor(room.providerFamily, role),
      model: room.model,
      thinkingOption: room.thinkingOption,
      title: seatTitle(role, room.roomId, briefTitle),
      prompt: buildRolePrompt({
        role,
        roomId: room.roomId,
        workspaceId: room.workspaceId,
        cwd: room.cwd,
        providerFamily: room.providerFamily,
        ...(mission !== undefined ? { mission } : {}),
      }),
      metadata: metadataFor(room.roomId, seatId, role, room.providerFamily, parentLeadAgentId),
      labels: labelsFor(room.roomId, role, room.providerFamily),
      posture: postureForRole(role),
      ...(parentLeadAgentId !== null ? { parentAgentId: parentLeadAgentId } : {}),
    };
    if (env !== undefined) {
      return { ...request, env };
    }
    return request;
  }

  private async recordIncident(roomId: string, kind: "seat-dead" | "launch-failed" | "liveness-check-failed" | "capability-gap" | "lead-replaced-peers-reparented", seatId: string | null, detail: string): Promise<void> {
    await this.store.mutateRoom(roomId, (room) => {
      if (hasIncident(room, kind, seatId, detail)) {
        return room;
      }
      const incidents = [
        ...room.incidents,
        { id: this.idFactory("incident"), kind, seatId, detail, at: this.clock() },
      ];
      while (incidents.length > ROOM_LIMITS.incidents) {
        incidents.shift();
      }
      return {
        ...room,
        incidents,
        updatedAt: this.clock(),
      };
    });
  }

  private newCoreSeat(seatId: string, role: RoomRole, family: RoomProviderFamily, model: string, thinkingOption: string): RoomSeat {
    return {
      seatId,
      role,
      providerFamily: family,
      providerId: providerIdFor(family, role),
      model,
      thinkingOption,
      agentId: null,
      status: "planned",
      incarnation: 1,
      priorAgentIds: [],
      parentLeadAgentId: null,
      launchedAt: null,
      updatedAt: this.clock(),
    };
  }

  /**
   * Start or reopen a room. Creates the room state on first use, then
   * ensures the three core seats. Never launches peers.
   */
  async startRoom(input: StartRoomInput): Promise<RoomStartResult> {
    return this.serialized(async () => {
      const existing = await this.findRoomForWorkspace(input.workspaceId);
      let roomId: string;
      let created = false;
      if (existing !== null) {
        roomId = existing.roomId;
      } else {
        roomId = input.roomId ?? this.idFactory("room");
        const family = input.providerFamily ?? ROOM_DEFAULTS.providerFamily;
        const model = input.model ?? ROOM_DEFAULTS.model;
        const thinkingOption = input.thinkingOption ?? ROOM_DEFAULTS.thinkingOption;
        const now = this.clock();
        const seats: Record<string, RoomSeat> = {};
        // WS6-04 freeze: new rooms create the lead seat only. WS5-01b retired the
        // watcher/supervisor attention machinery but never the creation loop —
        // oversight seats kept launching into contract-enforced idleness, burning
        // provider capacity for zero function. Retirement of that remainder happens
        // here. Existing rooms are unaffected: the ensure loop below iterates the
        // seats present in room state, so pre-freeze rooms keep their recorded seats.
        for (const role of CORE_SEAT_ROLES) {
          if (role !== "lead") continue;
          seats[role] = this.newCoreSeat(role, role, family, model, thinkingOption);
        }
        await this.store.upsertRoom({
          schemaVersion: 1,
          roomId,
          workspaceId: input.workspaceId,
          cwd: input.cwd,
          providerFamily: family,
          model,
          thinkingOption,
          seats,
          incidents: [],
          createdAt: now,
          updatedAt: now,
        });
        created = true;
      }
      const seats: SeatOutcome[] = [];
      // WS6-04 freeze: ensure only the seats the room state actually carries. New
      // rooms hold the lead alone; pre-freeze rooms keep their recorded oversight
      // seats on the idempotent keep-live path. Never iterate CORE_SEAT_ROLES here —
      // absent frozen seats must not be recreated or throw.
      const roomState = await this.store.getRoom(roomId);
      for (const role of Object.keys(roomState?.seats ?? {})) {
        seats.push(await this.ensureCoreSeat(roomId, role as RoomRole, input.env, input.mission));
      }
      return { roomId, created, seats };
    });
  }

  private async findRoomForWorkspace(workspaceId: string): Promise<RoomState | null> {
    const rooms = await this.store.listRooms();
    return rooms.find((room) => room.workspaceId === workspaceId) ?? null;
  }

  private async ensureCoreSeat(roomId: string, role: RoomRole, env: Record<string, string> | undefined, mission?: string): Promise<SeatOutcome> {
    const room = await this.store.getRoom(roomId);
    if (room === null) {
      throw new RoomError(RoomErrorCodes.ROOM_NOT_FOUND, "room does not exist", { roomId });
    }
    const seat = room.seats[role];
    if (seat === undefined) {
      throw new RoomError(RoomErrorCodes.SEAT_NOT_FOUND, "core seat missing from room state", { roomId, role });
    }

    if (seat.agentId !== null && seat.status === "live") {
      const answer = await this.checkLiveness(seat.agentId);
      if (answer === "alive") {
        return { seatId: seat.seatId, role, action: "kept-live", agentId: seat.agentId };
      }
      if (answer === "unknown") {
        await this.recordIncident(roomId, "liveness-check-failed", seat.seatId, `liveness check for seat ${seat.seatId} returned unknown; refusing to risk a duplicate`);
        return { seatId: seat.seatId, role, action: "liveness-unknown", agentId: seat.agentId };
      }
      await this.store.mutateRoom(roomId, (current) => {
        const target = current.seats[seat.seatId];
        if (target === undefined) {
          return current;
        }
        return {
          ...current,
          seats: { ...current.seats, [seat.seatId]: { ...target, status: "dead" as const, updatedAt: this.clock() } },
          updatedAt: this.clock(),
        };
      });
      await this.recordIncident(
        roomId,
        "seat-dead",
        seat.seatId,
        `seat ${seat.seatId} agent ${seat.agentId} is dead or missing; replacement requires an explicit request`,
      );
      return { seatId: seat.seatId, role, action: "dead-recorded", agentId: seat.agentId };
    }

    if (seat.status === "dead") {
      // The death incident was recorded when the death was first
      // detected; replacement is only ever an explicit request.
      return { seatId: seat.seatId, role, action: "dead-recorded", agentId: seat.agentId };
    }

    return this.launchIntoSeat(roomId, seat, null, env, role, undefined, mission);
  }

  private async checkLiveness(agentId: string): Promise<LivenessAnswer> {
    try {
      return await this.liveness.check(agentId);
    } catch {
      return "unknown";
    }
  }

  private async launchIntoSeat(
    roomId: string,
    seat: RoomSeat,
    parentLeadAgentId: string | null,
    env: Record<string, string> | undefined,
    role: RoomRole,
    briefTitle?: string,
    mission?: string,
  ): Promise<SeatOutcome & { agentId: string | null }> {
    const room = await this.store.getRoom(roomId);
    if (room === null) {
      throw new RoomError(RoomErrorCodes.ROOM_NOT_FOUND, "room does not exist", { roomId });
    }
    const request = this.buildLaunchRequest(room, seat.seatId, role, parentLeadAgentId, env, briefTitle, mission);
    let agentId: string;
    try {
      const result = await this.launcher.launch(request);
      agentId = result.agentId;
    } catch (error) {
      await this.recordIncident(
        roomId,
        "launch-failed",
        seat.seatId,
        `launch of seat ${seat.seatId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { seatId: seat.seatId, role, action: "launch-failed", agentId: null };
    }
    const now = this.clock();
    await this.store.mutateRoom(roomId, (current) => {
      const target = current.seats[seat.seatId];
      if (target === undefined) {
        return current;
      }
      return {
        ...current,
        seats: {
          ...current.seats,
          [seat.seatId]: { ...target, agentId, status: "live" as const, launchedAt: now, updatedAt: now },
        },
        updatedAt: now,
      };
    });
    return { seatId: seat.seatId, role, action: "launched", agentId };
  }

  /**
   * Explicitly replace a dead or unreachable seat. Refused while the
   * current agent still checks out alive - replacement is a recovery
   * action, never a casual one.
   */
  async replaceSeat(roomId: string, seatId: string, options: { env?: Record<string, string> } = {}): Promise<ReplaceSeatResult> {
    return this.serialized(async () => {
      const room = await this.store.getRoom(roomId);
      if (room === null) {
        throw new RoomError(RoomErrorCodes.ROOM_NOT_FOUND, "room does not exist", { roomId });
      }
      const seat = room.seats[seatId];
      if (seat === undefined) {
        throw new RoomError(RoomErrorCodes.SEAT_NOT_FOUND, "seat does not exist in this room", { roomId, seatId });
      }
      if (seat.agentId !== null && seat.status === "live") {
        const answer = await this.checkLiveness(seat.agentId);
        if (answer === "alive") {
          throw new RoomError(RoomErrorCodes.SEAT_STILL_LIVE, "refusing to replace a seat whose agent is still alive", {
            roomId,
            seatId,
            agentId: seat.agentId,
          });
        }
        // UX-16 fail-closed: unknown liveness is not death evidence. Replacing
        // on unknown risks two live incarnations of one seat — the exact
        // duplication hazard the still-live refusal exists against. Only
        // positively-dead evidence permits replacement, and unknown is typed
        // distinctly so the operator sees unverifiable, never conflated.
        if (answer === "unknown") {
          throw new RoomError(RoomErrorCodes.SEAT_LIVENESS_UNVERIFIED, "refusing to replace a seat whose liveness cannot be verified — unknown is never death evidence and never implicit force; verify daemon/agent state and retry the replacement once the check can complete", {
            roomId,
            seatId,
            agentId: seat.agentId,
          });
        }
      }
      const priorAgentIds = seat.agentId !== null ? [...seat.priorAgentIds, seat.agentId] : [...seat.priorAgentIds];
      const now = this.clock();
      await this.store.mutateRoom(roomId, (current) => {
        const target = current.seats[seatId];
        if (target === undefined) {
          return current;
        }
        return {
          ...current,
          seats: {
            ...current.seats,
            [seatId]: {
              ...target,
              agentId: null,
              status: "planned" as const,
              incarnation: target.incarnation + 1,
              priorAgentIds,
              updatedAt: now,
            },
          },
          updatedAt: now,
        };
      });
      const reloaded = await this.store.getRoom(roomId);
      const planned = reloaded?.seats[seatId];
      if (planned === undefined) {
        throw new RoomError(RoomErrorCodes.SEAT_NOT_FOUND, "seat disappeared during replacement", { roomId, seatId });
      }
      const outcome = await this.launchIntoSeat(roomId, planned, planned.parentLeadAgentId, options.env, seat.role);
      if (outcome.action !== "launched" || outcome.agentId === null) {
        throw new RoomError(RoomErrorCodes.WRITE_FAILED, "replacement launch failed; incident recorded", { roomId, seatId });
      }
      // UX-16: replacing the LEAD must not silently strand peer routing. Peer
      // records carry parentLeadAgentId, which drives every future launch —
      // reparent them to the new lead incarnation. The honest caveat: host
      // parenting is immutable for already-live peers; they stay parented to
      // the prior (dead) lead agent until their own relaunch, and the incident
      // says exactly that rather than misclassifying or hiding it.
      if (seat.role === "lead") {
        const reparentedAt = this.clock();
        await this.store.mutateRoom(roomId, (current) => {
          const seats: typeof current.seats = { ...current.seats };
          let changed = false;
          for (const [id, peerSeat] of Object.entries(current.seats)) {
            if (peerSeat.role === "peer" && peerSeat.parentLeadAgentId !== outcome.agentId) {
              seats[id] = { ...peerSeat, parentLeadAgentId: outcome.agentId, updatedAt: reparentedAt };
              changed = true;
            }
          }
          return changed ? { ...current, seats, updatedAt: reparentedAt } : current;
        });
        await this.recordIncident(
          roomId,
          "lead-replaced-peers-reparented",
          seatId,
          `lead seat replaced with agent ${outcome.agentId}; peer records reparented for future launches — live peers remain host-parented to the prior lead agent until their own relaunch`,
        );
      }
      return { seatId, role: seat.role, action: "replaced", agentId: outcome.agentId };
    });
  }

  /**
   * The only path peers ever enter a room: an explicit request whose
   * actor IS the room's current lead seat. Both the role and the seat
   * binding are checked server-side - authority never comes from a
   * prompt or a caller claim alone.
   */
  async launchPeer(roomId: string, actor: RoomActor, input: { title: string; env?: Record<string, string> }): Promise<LaunchPeerResult> {
    return this.serialized(async () => {
      const room = await this.store.getRoom(roomId);
      if (room === null) {
        throw new RoomError(RoomErrorCodes.ROOM_NOT_FOUND, "room does not exist", { roomId });
      }
      const leadSeat = room.seats.lead;
      const isRoomLead =
        actor.role === "lead" && leadSeat !== undefined && leadSeat.agentId !== null && leadSeat.agentId === actor.id;
      if (!isRoomLead) {
        throw new RoomError(RoomErrorCodes.AUTHORITY_LEAD_REQUIRED, "only the room Lead may create peers", {
          actorId: actor.id,
          actorRole: actor.role,
          roomId,
        });
      }
      // UX-16: identity match is not enough — a dead-recorded lead seat whose
      // agentId still matches the actor must not spawn peers. Peer authority
      // derives from a LIVE lead incarnation; typed distinctly from the
      // not-the-lead refusal because recovery, not impersonation, is the answer.
      if (leadSeat !== undefined && leadSeat.status !== "live") {
        throw new RoomError(RoomErrorCodes.LEAD_SEAT_NOT_LIVE, "the lead seat is not live — replace the dead lead before creating peers", {
          actorId: actor.id,
          roomId,
          leadStatus: leadSeat.status,
        });
      }
      const seatId = this.idFactory("peer-seat");
      const now = this.clock();
      const peerSeat: RoomSeat = {
        seatId,
        role: "peer",
        providerFamily: room.providerFamily,
        providerId: providerIdFor(room.providerFamily, "peer"),
        model: room.model,
        thinkingOption: room.thinkingOption,
        agentId: null,
        status: "planned",
        incarnation: 1,
        priorAgentIds: [],
        parentLeadAgentId: leadSeat.agentId,
        launchedAt: null,
        updatedAt: now,
      };
      await this.store.mutateRoom(roomId, (current) => ({
        ...current,
        seats: { ...current.seats, [seatId]: peerSeat },
        updatedAt: this.clock(),
      }));
      const outcome = await this.launchIntoSeat(roomId, peerSeat, leadSeat.agentId, input.env, "peer", input.title);
      if (outcome.action !== "launched" || outcome.agentId === null) {
        throw new RoomError(RoomErrorCodes.WRITE_FAILED, "peer launch failed; incident recorded", { roomId, seatId });
      }
      return { seatId, role: "peer", action: "launched", agentId: outcome.agentId };
    });
  }
}
