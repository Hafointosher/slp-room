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
  const capabilityGaps: unknown[] = [];
  const incidents: unknown[] = [];
  const store = {
    recordCapabilityGap: async (_actor: unknown, input: unknown) => {
      capabilityGaps.push(input);
      return { id: "capability-gap-1" };
    },
    recordIncident: async (_actor: unknown, input: unknown) => {
      incidents.push(input);
      return { id: "incident-1" };
    },
  };
  return {
    calls,
    capabilityGaps,
    incidents,
    ensureWorkspaceProtocol: async (cwd: string) => {
      calls.push(`protocol:${cwd}`);
      return { path: "C:\\repo\\.paseo-slp\\workspace-protocol.md", created: true };
    },
    open: async (cwd: string) => {
      calls.push(`open:${cwd}`);
      return store;
    },
  };
}

function activatedConfig() {
  return {
    providers: {
      "slp-devin-supervisor": { enabled: true },
      "slp-devin-lead": { enabled: true },
      "slp-devin-watcher": { enabled: true },
    },
  };
}

function readActivatedConfig() {
  return async () => activatedConfig();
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
      readDaemonConfig: readActivatedConfig(),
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
    readDaemonConfig: readActivatedConfig(),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(desk.calls, ["protocol:C:\\repo", "open:C:\\repo"]);
  assert.equal(errors.length, 1);
});

test("UX-12 preflight: missing slp providers record a capability gap and never start the room", async () => {
  const desk = fakeDeskRuntime();
  let roomStarted = false;
  const consoleErrors: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => consoleErrors.push(args);
  try {
    await initializeEnabledWorkspace(hookWorkspace({ "slp/enabled": true, "slp/room": true }), desk as never, {
      startRoom: async () => {
        roomStarted = true;
      },
      readDaemonConfig: async () => ({ providers: {} }),
    });
  } finally {
    console.error = originalError;
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(roomStarted, false, "broken room record is never created when activation is missing");
  assert.equal(desk.capabilityGaps.length, 1, "capability gap is recorded machine-readably");
  const gap = desk.capabilityGaps[0] as { family: string; missingPrimitive: string; capability: string };
  assert.equal(gap.family, "devin");
  assert.match(gap.missingPrimitive, /slp-devin-supervisor/);
  assert.match(gap.missingPrimitive, /slp-devin-lead/);
  assert.match(gap.missingPrimitive, /slp-devin-watcher/);
  assert.equal(consoleErrors.length >= 1, true, "console.error floor fires");
});

test("UX-12 preflight: partially missing providers fail closed listing exactly the missing ids", async () => {
  const desk = fakeDeskRuntime();
  let roomStarted = false;
  await initializeEnabledWorkspace(hookWorkspace({ "slp/room": true }), desk as never, {
    startRoom: async () => {
      roomStarted = true;
    },
    readDaemonConfig: async () => ({
      providers: { "slp-devin-supervisor": { enabled: true }, "slp-devin-lead": { enabled: true } },
    }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(roomStarted, false);
  assert.equal(desk.capabilityGaps.length, 1);
  const gap = desk.capabilityGaps[0] as { missingPrimitive: string };
  assert.match(gap.missingPrimitive, /slp-devin-watcher/);
  assert.equal(/slp-devin-supervisor/.test(gap.missingPrimitive), false, "present providers are not misreported");
});

test("UX-12 preflight: absent config reader fails closed rather than creating an unverifiable room", async () => {
  const desk = fakeDeskRuntime();
  let roomStarted = false;
  await initializeEnabledWorkspace(hookWorkspace({ "slp/room": true }), desk as never, {
    startRoom: async () => {
      roomStarted = true;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(roomStarted, false, "no broken room when provider existence cannot be verified");
  assert.equal(desk.capabilityGaps.length, 1, "unverifiable activation is itself a capability gap");
});

test("UX-12 outcomes: launch-failed seats aggregate into one desk incident with console.error per seat", async () => {
  const desk = fakeDeskRuntime();
  const consoleErrors: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => consoleErrors.push(args);
  try {
    await initializeEnabledWorkspace(hookWorkspace({ "slp/room": true }), desk as never, {
      startRoom: async () => ({
        roomId: "room-1",
        created: true,
        seats: [
          { seatId: "supervisor", role: "supervisor", action: "launch-failed", agentId: null },
          { seatId: "lead", role: "lead", action: "launched", agentId: "agent-1" },
          { seatId: "watcher", role: "watcher", action: "launch-failed", agentId: null },
        ],
      }),
      readDaemonConfig: readActivatedConfig(),
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.error = originalError;
  }
  assert.equal(desk.incidents.length, 1, "exactly one aggregated incident, not one per seat");
  const incident = desk.incidents[0] as { severity: string; quote: string };
  assert.match(incident.quote, /supervisor/);
  assert.match(incident.quote, /watcher/);
  assert.equal(/lead/.test(incident.quote), false, "successful seats are not misreported");
  const seatErrors = consoleErrors.filter((args) => /launch/i.test(String(args[0])) || /launch/i.test(String(args[1])));
  assert.equal(seatErrors.length >= 2, true, "console.error floor fires per failed seat");
});

test("UX-12 outcomes: fully successful room start records no incident", async () => {
  const desk = fakeDeskRuntime();
  await initializeEnabledWorkspace(hookWorkspace({ "slp/room": true }), desk as never, {
    startRoom: async () => ({
      roomId: "room-1",
      created: true,
      seats: [
        { seatId: "supervisor", role: "supervisor", action: "launched", agentId: "a1" },
        { seatId: "lead", role: "lead", action: "launched", agentId: "a2" },
        { seatId: "watcher", role: "watcher", action: "launched", agentId: "a3" },
      ],
    }),
    readDaemonConfig: readActivatedConfig(),
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(desk.incidents.length, 0);
  assert.equal(desk.capabilityGaps.length, 0);
});
