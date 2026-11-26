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

export interface InitializeWorkspaceOptions {
  /** Room start can outlive the hook window; callers route errors via onRoomStartError. */
  startRoom?(workspace: PluginHookWorkspace): Promise<void>;
  onRoomStartError?(error: unknown): void;
}

export async function initializeEnabledWorkspace(
  workspace: PluginHookWorkspace,
  deskRuntime: DeskRuntime,
  options: InitializeWorkspaceOptions = {},
): Promise<void> {
  const mode = workspaceSlpSetupRequested(workspace.metadata);
  if (mode === "off") return;
  await deskRuntime.ensureWorkspaceProtocol(workspace.cwd, workspace.name ?? workspace.cwd);
  await deskRuntime.open(workspace.cwd);
  if (mode === "room" && options.startRoom) {
    void options.startRoom(workspace).catch((error: unknown) => options.onRoomStartError?.(error));
  }
}
