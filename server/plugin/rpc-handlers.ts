import type { PluginHandlerContext } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { Incident } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { PluginAttentionRuntime } from "./attention-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { MergeIntegrationAdapter } from "./merge-adapter.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { PluginRoomRuntime, PaseoRoomApi } from "./room-runtime.ts";

export interface SlpActivationModule {
  plan(input: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
  apply(input: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface RpcHandlerRuntime {
  readonly deskRuntime: DeskRuntime;
  readonly attention: PluginAttentionRuntime;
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
      if (input.workspaceId !== undefined || input.workspaceCwd !== undefined) {
        try {
          const resolution = await resolveWorkspace(input, context);
          const desk = await runtime.deskRuntime.status(resolution.cwd);
          selectedWorkspace = {
            workspace: workspaceRef(runtime, resolution),
            enabled: resolution.metadata["slp/enabled"] === true,
            desk,
          };
        } catch {
          selectedWorkspace = null;
        }
      }
      return {
        ok: true,
        plugin: { id: "slp-room" as const, deskSchemaVersion: 1 as const, deskEventSchemaVersion: 1 as const },
        activation: activationAvailable(runtime.activation),
        selectedWorkspace,
        workspaces: selectedWorkspace === null ? [] : [selectedWorkspace],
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

    async activationPlan(input: Record<string, unknown>, context: PluginHandlerContext) {
      if (runtime.activation === undefined) {
        return { status: "capability_gap" as const, capabilityGap: activationUnavailable() };
      }
      try {
        const resolution = await resolveWorkspace(input as { workspaceId?: string; workspaceCwd?: string }, context);
        const plan = await runtime.activation.plan({ ...input, workspace: workspaceRef(runtime, resolution), paseo: context.paseo });
        return { status: "ok" as const, plan };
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
        return { status: "ok" as const, result };
      } catch (error) {
        return { status: "error" as const, error: errorShape(error) };
      }
    },

    async attentionList(
      input: { workspaceId?: string | undefined; workspaceCwd?: string | undefined; limit?: number | undefined },
      context: PluginHandlerContext,
    ) {
      const resolution = await resolveWorkspace(input, context);
      const snapshot = runtime.attention.snapshot();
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
      const directDispatches = snapshot.directDispatches
        .filter((entry) => resolution.workspaceId === null || entry.doorbell.workspaceId === resolution.workspaceId)
        .slice(-limit)
        .reverse()
        .map((entry) => ({
          ...entry,
          recipients: [...entry.recipients],
          evidenceRefs: [...entry.evidenceRefs],
          details: [...entry.details],
          doorbell: {
            ...entry.doorbell,
            events: Object.fromEntries(
              Object.entries(entry.doorbell.events).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
            ),
          },
        }));
      return {
        ok: true,
        workspaceId: resolution.workspaceId,
        watcher: snapshot.watcher,
        pending: snapshot.pending,
        droppedDirectDispatches: snapshot.droppedDirectDispatches,
        directDispatches,
        journal: snapshot.journal.slice(-limit).reverse(),
        incidents,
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
        return { ok: true, workspace, room: null };
      }
      const room = await runtime.roomRuntime.findRoomForWorkspace(resolution.cwd, resolution.workspaceId, context.paseo as unknown as PaseoRoomApi);
      return { ok: true, workspace, room: room as unknown as Record<string, unknown> | null };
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
