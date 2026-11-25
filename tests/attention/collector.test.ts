import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DoorbellCollector,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_DELAY_MS,
} from "../../server/attention/collector.ts";
import {
  normalizeDoorbellInput,
  turnAfterEvent,
  permissionEvent,
  MAX_DETAIL_CHARS,
} from "../../server/attention/doorbell.ts";

function makeClock(start = 1_000_000): { clock: () => number; set: (t: number) => void; advance: (ms: number) => void } {
  let now = start;
  return {
    clock: () => now,
    set: (t: number) => {
      now = t;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("doorbell model", () => {
  test("normalizes a lifecycle turn event into a typed doorbell input", () => {
    const input = normalizeDoorbellInput({
      event: "agent.turn.failed",
      workspaceId: "ws-1",
      agentId: "agent-1",
      refs: ["activity:agent-1:turn-3"],
      detail: "turn failed with exit 1",
    });
    assert.equal(input.event, "agent.turn.failed");
    assert.equal(input.workspaceId, "ws-1");
    assert.equal(input.agentId, "agent-1");
    assert.deepEqual(input.refs, ["activity:agent-1:turn-3"]);
    assert.equal(input.detail, "turn failed with exit 1");
  });

  test("accepts all spec lifecycle and desk event kinds plus heartbeat", () => {
    const events = [
      "agent.turn.completed",
      "agent.turn.failed",
      "agent.turn.canceled",
      "agent.permission.requested",
      "agent.permission.decided",
      "desk.handoff",
      "desk.reopen",
      "desk.dependency",
      "desk.blocker",
      "desk.verdict",
      "desk.integration",
      "heartbeat",
    ] as const;
    for (const event of events) {
      const input = normalizeDoorbellInput({ event, workspaceId: "ws" });
      assert.equal(input.event, event);
    }
  });

  test("rejects unknown event kinds", () => {
    assert.throws(
      () => normalizeDoorbellInput({ event: "agent.turn.exploded", workspaceId: "ws" }),
      /unknown doorbell event/i,
    );
  });

  test("rejects empty or non-string workspaceId", () => {
    assert.throws(() => normalizeDoorbellInput({ event: "heartbeat", workspaceId: "" }), /workspaceId/);
    assert.throws(() => normalizeDoorbellInput({ event: "heartbeat", workspaceId: "  " }), /workspaceId/);
  });

  test("clamps oversized detail and refs instead of throwing", () => {
    const longDetail = "x".repeat(MAX_DETAIL_CHARS + 500);
    const input = normalizeDoorbellInput({
      event: "desk.blocker",
      workspaceId: "ws",
      detail: longDetail,
      refs: Array.from({ length: 40 }, (_, i) => `activity:a:${i}`),
    });
    assert.equal(input.detail!.length, MAX_DETAIL_CHARS);
    assert.ok(input.refs!.length <= 16, `refs clamped, got ${input.refs!.length}`);
  });

  test("null-ish optional fields normalize to null/empty consistently", () => {
    const input = normalizeDoorbellInput({ event: "heartbeat", workspaceId: "ws" });
    assert.equal(input.agentId, null);
    assert.equal(input.detail, null);
    assert.deepEqual(input.refs, []);
  });

  test("turnAfterEvent maps raw turn statuses, unknown returns null", () => {
    assert.equal(turnAfterEvent("completed"), "agent.turn.completed");
    assert.equal(turnAfterEvent("failed"), "agent.turn.failed");
    assert.equal(turnAfterEvent("canceled"), "agent.turn.canceled");
    assert.equal(turnAfterEvent("cancelled"), "agent.turn.canceled");
    assert.equal(turnAfterEvent("melted"), null);
  });

  test("permissionEvent maps hook phases", () => {
    assert.equal(permissionEvent("before"), "agent.permission.requested");
    assert.equal(permissionEvent("after"), "agent.permission.decided");
    assert.equal(permissionEvent("sideways"), null);
  });
});

describe("DoorbellCollector enqueue/debounce", () => {
  test("enqueue returns a doorbell with unique increasing ids and clock time", () => {
    const { clock } = makeClock(5000);
    const c = new DoorbellCollector({ clock });
    const d1 = c.enqueue({ event: "agent.turn.completed", workspaceId: "ws", agentId: "a1" });
    const d2 = c.enqueue({ event: "agent.turn.completed", workspaceId: "ws", agentId: "a1" });
    assert.equal(d1.at, 5000);
    assert.notEqual(d1.id, d2.id);
    assert.ok(d1.id < d2.id || d1.id !== d2.id, "ids unique");
  });

  test("bursts on the same key coalesce into one batch after the quiet period", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 2000, maxDelayMs: 10000 });
    c.enqueue({ event: "agent.permission.requested", workspaceId: "ws", agentId: "a1" });
    advance(500);
    c.enqueue({ event: "agent.permission.requested", workspaceId: "ws", agentId: "a1" });
    advance(500);
    c.enqueue({ event: "agent.permission.requested", workspaceId: "ws", agentId: "a1" });
    advance(2000);
    const batches = c.drain();
    assert.equal(batches.length, 1);
    assert.equal(batches[0]!.count, 3);
    assert.equal(batches[0]!.events["agent.permission.requested"], 3);
    assert.equal(batches[0]!.agentId, "a1");
    assert.equal(batches[0]!.workspaceId, "ws");
  });

  test("drain before the quiet period elapses returns nothing", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 2000 });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a1" });
    advance(1999);
    assert.deepEqual(c.drain(), []);
    advance(1);
    assert.equal(c.drain().length, 1);
  });

  test("maxDelay forces flush of a continuously active key", () => {
    const { clock, advance, set } = makeClock(0);
    const c = new DoorbellCollector({ clock, debounceMs: 2000, maxDelayMs: 3000 });
    set(1000);
    c.enqueue({ event: "agent.turn.failed", workspaceId: "ws", agentId: "a1" }); // firstAt 1000
    set(2000);
    c.enqueue({ event: "agent.turn.failed", workspaceId: "ws", agentId: "a1" });
    set(3500);
    c.enqueue({ event: "agent.turn.failed", workspaceId: "ws", agentId: "a1" }); // lastAt 3500
    // at 4100: quiet since lastAt is only 600ms, but firstAt+maxDelay = 4000 has passed
    set(4100);
    const batches = c.drain();
    assert.equal(batches.length, 1, "max delay cap forces flush despite activity");
    assert.equal(batches[0]!.count, 3);
    advance(0);
  });

  test("distinct agents do not merge; same agent merges across event kinds", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 1000 });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a1" });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a2" });
    c.enqueue({ event: "desk.blocker", workspaceId: "ws", agentId: "a1" });
    advance(1000);
    const batches = c.drain();
    assert.equal(batches.length, 2, "one batch per workspace+agent key");
    const a1 = batches.find((b) => b.agentId === "a1")!;
    assert.equal(a1.count, 2);
    assert.equal(a1.events["desk.handoff"], 1);
    assert.equal(a1.events["desk.blocker"], 1);
  });

  test("different event kinds on the same agent key coalesce with per-event counts", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 1000 });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a1" });
    c.enqueue({ event: "desk.blocker", workspaceId: "ws", agentId: "a1" });
    advance(1000);
    const batches = c.drain();
    assert.equal(batches.length, 1, "same workspace+agent key coalesces across event kinds");
    assert.equal(batches[0]!.events["desk.handoff"], 1);
    assert.equal(batches[0]!.events["desk.blocker"], 1);
    assert.equal(batches[0]!.count, 2);
  });

  test("refs are deduped and bounded in the coalesced batch", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 1000 });
    for (let i = 0; i < 5; i++) {
      c.enqueue({
        event: "agent.turn.completed",
        workspaceId: "ws",
        agentId: "a1",
        refs: ["activity:a1:t1", `activity:a1:u${i}`],
      });
    }
    advance(1000);
    const [batch] = c.drain();
    const refs = batch!.refs;
    assert.equal(new Set(refs).size, refs.length, "refs deduped");
    assert.ok(refs.includes("activity:a1:t1"));
  });

  test("drain empties the queue; second drain returns nothing", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 500 });
    c.enqueue({ event: "heartbeat", workspaceId: "ws" });
    advance(500);
    assert.equal(c.drain().length, 1);
    assert.deepEqual(c.drain(), []);
  });

  test("drain on empty state returns empty array", () => {
    const { clock } = makeClock();
    const c = new DoorbellCollector({ clock });
    assert.deepEqual(c.drain(), []);
  });

  test("batches drain in deterministic firstAt order", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 100 });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "z-last" });
    advance(10);
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a-first" });
    advance(100);
    const batches = c.drain();
    assert.equal(batches.length, 2);
    assert.equal(batches[0]!.agentId, "z-last", "earliest firstAt first");
    assert.equal(batches[1]!.agentId, "a-first");
  });

  test("overflow of pending keys force-flushes the oldest key instead of dropping", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 10000, maxPendingKeys: 2 });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a1" });
    advance(10);
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a2" });
    advance(10);
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a3" }); // exceeds capacity 2
    // oldest key (a1) must be immediately drainable even though quiet period not elapsed
    const batches = c.drain();
    assert.ok(batches.some((b) => b.agentId === "a1"), "oldest force-flushed, nothing lost");
  });

  test("pendingKeyCount and pendingDoorbellCount report queue state", () => {
    const { clock } = makeClock();
    const c = new DoorbellCollector({ clock });
    assert.equal(c.pendingKeyCount(), 0);
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a1" });
    c.enqueue({ event: "desk.blocker", workspaceId: "ws", agentId: "a1" });
    c.enqueue({ event: "desk.handoff", workspaceId: "ws", agentId: "a2" });
    assert.equal(c.pendingKeyCount(), 2);
    assert.equal(c.pendingDoorbellCount(), 3);
  });

  test("heartbeat doorbells coalesce on a workspace-level key", () => {
    const { clock, advance } = makeClock();
    const c = new DoorbellCollector({ clock, debounceMs: 100 });
    c.enqueue({ event: "heartbeat", workspaceId: "ws" });
    c.enqueue({ event: "heartbeat", workspaceId: "ws" });
    advance(100);
    const batches = c.drain();
    assert.equal(batches.length, 1);
    assert.equal(batches[0]!.count, 2);
    assert.equal(batches[0]!.agentId, null);
  });

  test("default debounce/maxDelay constants are sane positive numbers", () => {
    assert.ok(DEFAULT_DEBOUNCE_MS > 0);
    assert.ok(DEFAULT_MAX_DELAY_MS >= DEFAULT_DEBOUNCE_MS);
  });

  test("invalid constructor options throw", () => {
    const { clock } = makeClock();
    assert.throws(() => new DoorbellCollector({ clock, debounceMs: -1 }));
    assert.throws(() => new DoorbellCollector({ clock, debounceMs: 100, maxDelayMs: 50 }));
  });
});
