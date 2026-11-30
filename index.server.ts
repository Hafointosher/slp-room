import type { PluginServerContribution } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FileGateOutputStore, GateRunner, LocalProcessRunner } from "./server/integration/gate-runner.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createConfigActivationModule } from "./server/plugin/activation-module.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpDeskTools } from "./server/plugin/agent-tools.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionBridge } from "./server/plugin/attention-bridge.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "./server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  initializeEnabledWorkspace,
  mediatePermissionIfReadOnly,
  permissionAfterDoorbellInput,
  permissionBeforeDoorbellInput,
  transformAgentCreateRequest,
  transformAgentOpenRequest,
  turnAfterDoorbellInput,
  WORKSPACE_CREATE_ACTOR,
} from "./server/plugin/hooks.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { MergeIntegrationAdapter } from "./server/plugin/merge-adapter.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createRpcHandlers } from "./server/plugin/rpc-handlers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginRoomRuntime } from "./server/plugin/room-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  slpActivationApplyRpc,
  slpActivationPlanRpc,
  slpAttentionListRpc,
  slpMergeGateRunRpc,
  slpMergeQueueStatusRpc,
  slpOperatorAttestIntegrationRpc,
  slpPingRpc,
  slpRoomStartRpc,
  slpRoomStatusRpc,
  slpSeatReplaceRpc,
  slpStatusRpc,
  slpWorkspaceDisableRpc,
  slpWorkspaceEnableRpc,
} from "./shared/rpc.ts";

export default function contribute(server: Parameters<PluginServerContribution>[0]) {
  const deskRuntime = new DeskRuntime();
  const roomRuntime = new PluginRoomRuntime({ deskRuntime });
  const attention = new PluginAttentionBridge({ deskRuntime, roomRuntime, autoStart: true });
  const processRunner = new LocalProcessRunner();
  const mergeAdapter = new MergeIntegrationAdapter({
    deskRuntime,
    gateRunner: {
      async run(input) {
        const outputStore = new FileGateOutputStore(
          `${deskRuntime.integrationDirFor(input.cwd)}/gate-output`,
        );
        const runner = new GateRunner({ processRunner, outputStore });
        return await runner.run(input);
      },
    },
  });
  const tools = createSlpDeskTools({ deskRuntime, roomRuntime });
  const handlers = createRpcHandlers({
    deskRuntime,
    attention,
    mergeAdapter,
    activation: createConfigActivationModule(),
    roomRuntime,
  });

  const unregisterHooks = [
    server.addHook("agent.create.before", async ({ request }) => transformAgentCreateRequest(request)),
    server.addHook("agent.open.before", async ({ request }) => transformAgentOpenRequest(request, tools)),
    server.addHook("agent.turn.after", async (event, context) => {
      attention.bindPaseo(context.paseo as never);
      const input = turnAfterDoorbellInput(event);
      if (input !== null) attention.enqueueDoorbell(input, event.agent as never);
      await attention.handleWatcherTurnAfter(event.agent as never, event.outcome, context.paseo as never).catch(() => undefined);
    }),
    server.addHook("agent.permission.before", async (event, context) => {
      attention.bindPaseo(context.paseo as never);
      const input = permissionBeforeDoorbellInput(event);
      if (input !== null) attention.enqueueDoorbell(input, event.agent as never);
      // WS6-02 deterministic permission mediation: mechanical auto-approval of
      // the proven read-only class only; everything else falls through to the
      // Human untouched. Errors inside are already contained; the catch is the
      // final fail-safe so a mediation fault can never block the request.
      await mediatePermissionIfReadOnly(event, context.paseo as never).catch((error: unknown) =>
        console.error("[slp-room] permission mediation hook fault — request falls through to human", error),
      );
    }),
    server.addHook("agent.permission.after", async (event, context) => {
      attention.bindPaseo(context.paseo as never);
      const input = permissionAfterDoorbellInput(event);
      if (input !== null) attention.enqueueDoorbell(input, event.agent as never);
    }),
    server.addHook("workspace.create.after", async ({ workspace }, context) => {
      try {
        await initializeEnabledWorkspace(workspace, deskRuntime, {
          startRoom: (created) =>
            roomRuntime.startRoom({ workspaceId: created.id, cwd: created.cwd }, context.paseo as never),
          onRoomStartError: (error) =>
            console.error("[slp-room] room start after workspace.create failed", error),
          readDaemonConfig: async () => {
            const paseo = context.paseo as { config?: { get?: () => Promise<{ config: unknown }> } };
            const current = await paseo.config?.get?.();
            return current?.config;
          },
        });
      } catch (error) {
        // Hook failures must not create a hidden command chain or block unrelated
        // workspace creation — but they must never be white-swallowed either.
        console.error("[slp-room] workspace.create.after initialization failed", error);
        // Where a desk exists to receive it, the failure is also recorded machine-readably.
        // Best-effort only: when the desk itself failed to initialize there is nothing to
        // receive the incident, and the console.error above is the floor.
        try {
          const store = await deskRuntime.open(workspace.cwd);
          await store.recordIncident(WORKSPACE_CREATE_ACTOR, {
            fingerprint: `workspace-init-failure:${workspace.id}`,
            severity: "urgent",
            sourceRefs: [{ kind: "file", ref: workspace.cwd }],
            quote: `workspace initialization failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        } catch {
          // No desk exists to receive the incident — the floor above already fired.
        }
      }
    }),
    server.addHook("workspace.archive.after", async ({ workspace }) => {
      await deskRuntime.close(workspace.cwd).catch(() => undefined);
    }),
  ];

  server.handle(slpPingRpc, handlers.ping);
  server.handle(slpStatusRpc, handlers.status);
  server.handle(slpWorkspaceEnableRpc, handlers.workspaceEnable);
  server.handle(slpWorkspaceDisableRpc, handlers.workspaceDisable);
  server.handle(slpActivationPlanRpc, handlers.activationPlan);
  server.handle(slpActivationApplyRpc, handlers.activationApply);
  server.handle(slpAttentionListRpc, handlers.attentionList);
  server.handle(slpRoomStartRpc, handlers.roomStart);
  server.handle(slpRoomStatusRpc, handlers.roomStatus);
  server.handle(slpMergeQueueStatusRpc, handlers.mergeQueueStatus);
  server.handle(slpMergeGateRunRpc, handlers.mergeGateRun);
  server.handle(slpSeatReplaceRpc, handlers.seatReplace);
  server.handle(slpOperatorAttestIntegrationRpc, handlers.operatorAttestIntegration);

  return async () => {
    for (const unregister of unregisterHooks.splice(0).reverse()) {
      try {
        unregister();
      } catch {
        // Cleanup continues even when one host unregister callback fails.
      }
    }
    await attention.close().catch(() => undefined);
    await roomRuntime.closeAll().catch(() => undefined);
    await deskRuntime.closeAll().catch(() => undefined);
  };
}
