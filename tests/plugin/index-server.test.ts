import assert from "node:assert/strict";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import contribute from "../../index.server.ts";

function fakeServer() {
  const hooks = new Map<string, Array<(...args: never[]) => unknown>>();
  const rpcs: string[] = [];
  const removals: string[] = [];
  const server = {
    addHook(name: string, handler: (...args: never[]) => unknown) {
      const entries = hooks.get(name) ?? [];
      entries.push(handler);
      hooks.set(name, entries);
      return () => removals.push(name);
    },
    handle(contract: { name: string }) {
      rpcs.push(contract.name);
    },
    registerSettings() {
      throw new Error("settings are not expected in this wiring test");
    },
    registerProvider() {},
    registerUsageSource() {},
    registerWorktreeManager() {
      return () => {};
    },
  };
  return { server: server as unknown as PluginServerContext, hooks, rpcs, removals };
}

test("index.server.ts is a directory-plugin server contribution registering hooks, RPCs, and async cleanup", async () => {
  const { server, hooks, rpcs, removals } = fakeServer();
  const cleanup = contribute(server);

  for (const hook of [
    "agent.create.before",
    "agent.open.before",
    "agent.turn.after",
    "agent.permission.before",
    "agent.permission.after",
    "workspace.create.after",
    "workspace.archive.after",
  ]) {
    assert.equal((hooks.get(hook) ?? []).length, 1, hook);
  }
  assert.deepEqual(rpcs, [
    "slp_ping",
    "slp_status",
    "slp_workspace_enable",
    "slp_workspace_disable",
    "slp_activation_plan",
    "slp_activation_apply",
    "slp_attention_list",
    "slp_room_start",
    "slp_room_status",
    "slp_merge_queue_status",
    "slp_merge_gate_run",
  ]);
  assert.equal(typeof cleanup, "function");

  await cleanup();
  assert.deepEqual([...removals].sort(), [
    "agent.create.before",
    "agent.open.before",
    "agent.permission.after",
    "agent.permission.before",
    "agent.turn.after",
    "workspace.archive.after",
    "workspace.create.after",
  ].sort());
});
