import type {
  AgentToolDefinition,
  PluginHookAgent,
  PluginHookRequests,
  PluginHookWorkspace,
  PluginSessionOpenRequest,
  PluginTurnOutcome,
} from "@getpaseo/plugin/server";
import type { AgentPermissionRequest, AgentPermissionResponse, JsonValue } from "@getpaseo/protocol/agent-types";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DoorbellInput } from "../attention/doorbell.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { permissionEvent, turnAfterEvent } from "../attention/doorbell.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { instructionFragmentsForRole, parseSlpProviderId, SLP_SCHEMA_VERSION } from "./roles-fallback.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { CORE_SEAT_ROLES, ROOM_DEFAULTS } from "../room/types.ts";

type AgentCreateRequest = PluginHookRequests["agent.create.before"];

export function transformAgentCreateRequest<Request extends AgentCreateRequest>(request: Request): Request {
  const identity = parseSlpProviderId(request.config.provider);
  if (identity === null) return request;
  const metadata: Record<string, JsonValue> = { ...(request.metadata ?? {}) };
  metadata["slp/role"] = identity.role;
  metadata["slp/providerFamily"] = identity.providerFamily;
  metadata["slp/schemaVersion"] = SLP_SCHEMA_VERSION;
  return { ...request, metadata } as Request;
}

export function transformAgentOpenRequest(
  request: PluginSessionOpenRequest,
  slpTools: readonly AgentToolDefinition[],
): PluginSessionOpenRequest {
  const identity = parseSlpProviderId(request.provider);
  if (identity === null) return request;

  const existingPrompt = [...(request.appendSystemPrompt ?? [])];
  const existingPromptSet = new Set(existingPrompt);
  const fragments = instructionFragmentsForRole(identity.role).filter((fragment) => !existingPromptSet.has(fragment));
  const existingToolNames = new Set(request.tools.map((tool) => tool.name));
  const toolsToAdd = slpTools.filter((tool) => !existingToolNames.has(tool.name));
  if (fragments.length === 0 && toolsToAdd.length === 0) return request;
  return {
    ...request,
    appendSystemPrompt: [...existingPrompt, ...fragments],
    tools: [...request.tools, ...toolsToAdd],
  };
}

function attributedSlpAgent(agent: PluginHookAgent): boolean {
  return agent.workspaceId !== null && agent.workspaceId.trim().length > 0 && parseSlpProviderId(agent.provider) !== null;
}

export function turnAfterDoorbellInput(event: {
  readonly agent: PluginHookAgent;
  readonly turnId: string | null;
  readonly outcome: PluginTurnOutcome;
}): DoorbellInput | null {
  if (!attributedSlpAgent(event.agent)) return null;
  const kind = turnAfterEvent(event.outcome.kind);
  if (kind === null) return null;
  const refs = [`agent:${event.agent.id}`];
  if (event.turnId !== null) refs.push(`turn:${event.turnId}`);
  let detail = `turn ${event.outcome.kind}`;
  if (event.outcome.kind === "failed") detail = `turn failed: ${event.outcome.error.message}`;
  if (event.outcome.kind === "canceled") detail = `turn canceled: ${event.outcome.reason}`;
  return {
    event: kind,
    workspaceId: event.agent.workspaceId as string,
    agentId: event.agent.id,
    refs,
    detail,
  };
}

export function permissionBeforeDoorbellInput(event: {
  readonly agent: PluginHookAgent;
  readonly request: AgentPermissionRequest;
}): DoorbellInput | null {
  if (!attributedSlpAgent(event.agent)) return null;
  const kind = permissionEvent("before");
  if (kind === null) return null;
  return {
    event: kind,
    workspaceId: event.agent.workspaceId as string,
    agentId: event.agent.id,
    refs: [`agent:${event.agent.id}`, `permission:${event.request.id}`],
    detail: `permission requested: ${event.request.kind}/${event.request.name}`,
  };
}

export function permissionAfterDoorbellInput(event: {
  readonly agent: PluginHookAgent;
  readonly requestId: string;
  readonly resolution: AgentPermissionResponse;
}): DoorbellInput | null {
  if (!attributedSlpAgent(event.agent)) return null;
  const kind = permissionEvent("after");
  if (kind === null) return null;
  return {
    event: kind,
    workspaceId: event.agent.workspaceId as string,
    agentId: event.agent.id,
    refs: [`agent:${event.agent.id}`, `permission:${event.requestId}`],
    detail: `permission decided: ${event.resolution.behavior}`,
  };
}

export function workspaceSlpEnablementRequested(metadata: Readonly<Record<string, JsonValue>>): boolean {
  const value = metadata["slp/enabled"];
  return value === true || value === "true";
}

export type SlpSetupMode = "off" | "desk" | "room";

export function workspaceSlpSetupRequested(metadata: Readonly<Record<string, JsonValue>>): SlpSetupMode {
  const room = metadata["slp/room"];
  if (room === true || room === "true") return "room";
  return workspaceSlpEnablementRequested(metadata) ? "desk" : "off";
}

export interface RoomStartOutcomeLike {
  readonly seats?: readonly { readonly seatId: string; readonly role: string; readonly action: string }[];
}

/** Actor identity for plugin-side writes triggered by workspace creation — operator-class, truthful provenance. */
export const WORKSPACE_CREATE_ACTOR = { id: "operator:workspace-create", role: "lead" as const };

export interface InitializeWorkspaceOptions {
  /** Room start can outlive the hook window; callers route errors via onRoomStartError. */
  startRoom?(workspace: PluginHookWorkspace): Promise<RoomStartOutcomeLike | void>;
  onRoomStartError?(error: unknown): void;
  /** Narrow daemon-config read for the activation preflight; must resolve to the daemon config object. */
  readDaemonConfig?(): Promise<unknown>;
}

function daemonProvidersOf(config: unknown): Record<string, unknown> {
  if (typeof config !== "object" || config === null || Array.isArray(config)) return {};
  const providers = (config as Record<string, unknown>).providers;
  if (typeof providers !== "object" || providers === null || Array.isArray(providers)) return {};
  return providers as Record<string, unknown>;
}

export function requiredRoomProviderIds(): string[] {
  return CORE_SEAT_ROLES.map((role) => `slp-${ROOM_DEFAULTS.providerFamily}-${role}`);
}

export async function initializeEnabledWorkspace(
  workspace: PluginHookWorkspace,
  deskRuntime: DeskRuntime,
  options: InitializeWorkspaceOptions = {},
): Promise<void> {
  const mode = workspaceSlpSetupRequested(workspace.metadata);
  if (mode === "off") return;
  await deskRuntime.ensureWorkspaceProtocol(workspace.cwd, workspace.name ?? workspace.cwd);
  const store = await deskRuntime.open(workspace.cwd);
  if (mode !== "room" || options.startRoom === undefined) return;

  // Activation preflight: a room auto-start against missing slp-* providers fails every
  // seat launch and leaves a broken room record with the failure visible nowhere.
  // Fail closed instead: record the capability gap machine-readably and never start the
  // room. An absent config reader means existence is unverifiable — same failure shape.
  const requiredIds = requiredRoomProviderIds();
  let missingIds: string[] | null = null;
  if (options.readDaemonConfig === undefined) {
    missingIds = null;
  } else {
    const config = await options.readDaemonConfig();
    const providers = daemonProvidersOf(config);
    missingIds = requiredIds.filter((id) => !(id in providers));
  }
  if (missingIds === null || missingIds.length > 0) {
    const detail =
      missingIds === null
        ? "daemon config unreadable in the workspace-create hook; provider existence unverifiable"
        : `missing providers: ${missingIds.join(", ")}`;
    console.error(`[slp-room] workspace ${workspace.id}: slp provider activation missing — room not started (${detail})`);
    await store
      .recordCapabilityGap(WORKSPACE_CREATE_ACTOR, {
        family: ROOM_DEFAULTS.providerFamily,
        capability: "slp provider activation",
        missingPrimitive: detail,
        neededBy: `room auto-start for workspace ${workspace.id} (${workspace.cwd})`,
        ownerAction: "apply slp activation for this daemon before creating room-enabled workspaces",
        evidenceRefs: [{ kind: "file", ref: workspace.cwd }],
      })
      .catch((error: unknown) => console.error("[slp-room] failed to record activation capability gap", error));
    return;
  }

  void options
    .startRoom(workspace)
    .then((outcome) => {
      const seats = outcome?.seats;
      if (!Array.isArray(seats)) return;
      const failed = seats.filter((seat) => seat.action === "launch-failed");
      if (failed.length === 0) return;
      // Launch failures are outcomes, not rejections: without this aggregation they
      // surface nowhere beyond room state nobody watches. Floor is console.error per
      // failed seat; the machine-readable surface is one aggregated desk incident.
      for (const seat of failed) {
        console.error(`[slp-room] seat launch failed: ${seat.seatId} (${seat.role}) in workspace ${workspace.id}`);
      }
      void store
        .recordIncident(WORKSPACE_CREATE_ACTOR, {
          fingerprint: `room-start-launch-failures:${workspace.id}`,
          severity: "urgent",
          sourceRefs: [{ kind: "file", ref: workspace.cwd }],
          quote: `room auto-start seat launch failures: ${failed.map((seat) => `${seat.seatId}(${seat.role})`).join(", ")}`,
        })
        .catch((error: unknown) => console.error("[slp-room] failed to record launch-failure incident", error));
    })
    .catch((error: unknown) => options.onRoomStartError?.(error));
}
