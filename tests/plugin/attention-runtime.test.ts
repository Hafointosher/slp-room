import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionRuntime } from "../../server/plugin/attention-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeMsClock } from "./test-helpers.ts";

test("doorbells debounce and drain into bounded direct-unverified dispatch history", () => {
  const { clock, advance } = makeMsClock();
  const attention = new PluginAttentionRuntime({ clock, autoStart: false, maxDirectDispatches: 2 });

  attention.enqueue({ event: "agent.turn.completed", workspaceId: "workspace-1", agentId: "agent-1", refs: ["agent:agent-1"] });
  attention.enqueue({ event: "agent.permission.requested", workspaceId: "workspace-1", agentId: "agent-1", refs: ["permission:p1"] });
  attention.tick();
  assert.equal(attention.snapshot().pending.keys, 1);
  assert.equal(attention.snapshot().pending.doorbells, 2);
  assert.equal(attention.snapshot().directDispatches.length, 0);

  advance(2_001);
  attention.tick();
  const snapshot = attention.snapshot();
  assert.equal(snapshot.pending.keys, 0);
  assert.equal(snapshot.directDispatches.length, 1);
  assert.equal(snapshot.directDispatches[0]?.verified, false);
  assert.equal(snapshot.directDispatches[0]?.doorbell.count, 2);
  assert.deepEqual(snapshot.directDispatches[0]?.doorbell.events, {
    "agent.turn.completed": 1,
    "agent.permission.requested": 1,
  });
  assert.equal(snapshot.watcher.status, "capability_gap");
  assert.match(snapshot.watcher.missingPrimitive, /Watcher model invocation/);
});

test("direct dispatch history is bounded oldest-first without dropping newer evidence silently", () => {
  const { clock, advance } = makeMsClock();
  const attention = new PluginAttentionRuntime({ clock, autoStart: false, maxDirectDispatches: 2 });

  for (const agentId of ["agent-1", "agent-2", "agent-3"]) {
    attention.enqueue({ event: "agent.turn.completed", workspaceId: "workspace-1", agentId, refs: [`agent:${agentId}`] });
  }
  advance(2_001);
  attention.tick();

  const dispatches = attention.snapshot().directDispatches;
  assert.equal(dispatches.length, 2);
  assert.deepEqual(dispatches.map((entry) => entry.doorbell.agentId), ["agent-2", "agent-3"]);
  assert.equal(attention.snapshot().droppedDirectDispatches, 1);
});

test("plugin-owned timer chain is unrefed when possible, does not overlap, and close clears it", () => {
  const timers = new Map<number, { callback: () => void; unrefed: boolean }>();
  let nextId = 1;
  let cleared: number[] = [];
  const fakeSetTimeout = (callback: () => void, _ms: number) => {
    const id = nextId++;
    const handle = {
      unref() {
        const entry = timers.get(id);
        if (entry) entry.unrefed = true;
        return handle;
      },
    };
    timers.set(id, { callback, unrefed: false });
    return handle as unknown as NodeJS.Timeout;
  };
  const fakeClearTimeout = (handle: NodeJS.Timeout) => {
    for (const [id] of timers) {
      if (!cleared.includes(id)) cleared.push(id);
    }
    timers.clear();
  };

  const { clock } = makeMsClock();
  const attention = new PluginAttentionRuntime({
    clock,
    autoStart: true,
    drainIntervalMs: 25,
    setTimeoutFn: fakeSetTimeout,
    clearTimeoutFn: fakeClearTimeout,
  });
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0]?.unrefed, true);

  attention.close();
  assert.equal(timers.size, 0);
  assert.equal(cleared.length, 1);
  assert.equal(attention.close(), undefined, "close is idempotent");
});

test("close rejects later doorbells conservatively without throwing on the hook path", () => {
  const { clock } = makeMsClock();
  const attention = new PluginAttentionRuntime({ clock, autoStart: false });
  attention.close();
  assert.equal(
    attention.enqueue({ event: "agent.turn.completed", workspaceId: "workspace-1", agentId: "agent-1" }),
    null,
  );
  assert.equal(attention.snapshot().pending.doorbells, 0);
});
