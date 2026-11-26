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
  permissionAfterDoorbellInput,
  permissionBeforeDoorbellInput,
  transformAgentCreateRequest,
  transformAgentOpenRequest,
  turnAfterDoorbellInput,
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
  slpPingRpc,
  slpRoomStartRpc,
  slpRoomStatusRpc,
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
            roomRuntime
              .startRoom({ workspaceId: created.id, cwd: created.cwd }, context.paseo as never)
              .then(() => undefined),
          onRoomStartError: (error) =>
            console.error("[slp-room] room start after workspace.create failed", error),
        });
      } catch {
        // Hook failures must not create a hidden command chain or block unrelated workspace creation.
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
