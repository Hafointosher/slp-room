import assert from "node:assert/strict";
import test from "node:test";
import type { PluginHookWorkspace } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  initializeEnabledWorkspace,
  workspaceSlpSetupRequested,
} from "../../server/plugin/hooks.ts";

function hookWorkspace(metadata: Record<string, unknown>): PluginHookWorkspace {
  return {
    id: "ws-1",
    projectId: "proj-1",
    cwd: "C:\\repo",
    name: "repo",
    archivedAt: null,
    metadata: metadata as PluginHookWorkspace["metadata"],
  };
}

function fakeDeskRuntime() {
  const calls: string[] = [];
  return {
    calls,
    ensureWorkspaceProtocol: async (cwd: string) => {
      calls.push(`protocol:${cwd}`);
      return { path: "C:\\repo\\.paseo-slp\\workspace-protocol.md", created: true };
    },
    open: async (cwd: string) => {
      calls.push(`open:${cwd}`);
      return { ok: true };
    },
  };
}

test("workspaceSlpSetupRequested maps metadata to setup mode", () => {
  assert.equal(workspaceSlpSetupRequested({}), "off");
  assert.equal(workspaceSlpSetupRequested({ "slp/enabled": false }), "off");
  assert.equal(workspaceSlpSetupRequested({ "slp/enabled": true }), "desk");
  assert.equal(workspaceSlpSetupRequested({ "slp/enabled": "true" }), "desk");
  assert.equal(workspaceSlpSetupRequested({ "slp/enabled": true, "slp/room": true }), "room");
  assert.equal(workspaceSlpSetupRequested({ "slp/room": true }), "room");
  assert.equal(workspaceSlpSetupRequested({ "slp/room": "true" }), "room");
  assert.equal(workspaceSlpSetupRequested({ "slp/enabled": true, "slp/room": false }), "desk");
});

test("initializeEnabledWorkspace does nothing without metadata", async () => {
  const desk = fakeDeskRuntime();
  await initializeEnabledWorkspace(hookWorkspace({}), desk as never, {});
  assert.deepEqual(desk.calls, []);
});

test("initializeEnabledWorkspace bootstraps desk only for desk mode", async () => {
  const desk = fakeDeskRuntime();
  let roomStarted = false;
  await initializeEnabledWorkspace(hookWorkspace({ "slp/enabled": true }), desk as never, {
    startRoom: async () => {
      roomStarted = true;
    },
  });
  assert.deepEqual(desk.calls, ["protocol:C:\\repo", "open:C:\\repo"]);
  assert.equal(roomStarted, false);
});

test("initializeEnabledWorkspace starts the room for room mode", async () => {
  const desk = fakeDeskRuntime();
  const started: string[] = [];
  await initializeEnabledWorkspace(
    hookWorkspace({ "slp/enabled": true, "slp/room": true }),
    desk as never,
    {
      startRoom: async (workspace: PluginHookWorkspace) => {
        started.push(workspace.id);
      },
    },
  );
  assert.deepEqual(desk.calls, ["protocol:C:\\repo", "open:C:\\repo"]);
  assert.deepEqual(started, ["ws-1"]);
});

test("initializeEnabledWorkspace survives room start failure", async () => {
  const desk = fakeDeskRuntime();
  const errors: unknown[] = [];
  await initializeEnabledWorkspace(hookWorkspace({ "slp/room": true }), desk as never, {
    startRoom: async () => {
      throw new Error("spawn failed");
    },
    onRoomStartError: (error: unknown) => errors.push(error),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(desk.calls, ["protocol:C:\\repo", "open:C:\\repo"]);
  assert.equal(errors.length, 1);
});
