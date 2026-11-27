import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DoorbellCollector } from "../../server/attention/collector.ts";
import { AttentionRouter } from "../../server/attention/router.ts";
import { FingerprintFilter } from "../../server/attention/fingerprint.ts";
import { evaluateHeartbeat } from "../../server/attention/heartbeat.ts";
import { turnAfterEvent } from "../../server/attention/doorbell.ts";

function makeClock(start = 1_000_000) {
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

describe("end-to-end composition of attention primitives (no Paseo, fake clock)", () => {
  test("hook burst -> debounce -> watcher report -> validated routing -> batch flush", () => {
    const { clock, advance } = makeClock();
    const collector = new DoorbellCollector({ clock, debounceMs: 2_000, maxDelayMs: 10_000 });
    const filter = new FingerprintFilter({ clock });
    const router = new AttentionRouter({ clock, batchWindowMs: 60_000, filter });

    // 1. hook path: a peer turn fails, then a blocker arrives in the same burst
    const event = turnAfterEvent("failed");
    assert.ok(event !== null);
    collector.enqueue({ event, workspaceId: "ws-1", agentId: "peer-1", refs: ["activity:peer-1:turn-7"] });
    advance(200);
    collector.enqueue({ event: "desk.blocker", workspaceId: "ws-1", agentId: "peer-1", detail: "blocked on schema decision" });

    // 2. nothing drains before the quiet period; heartbeat is not due either
    advance(1_000);
    assert.deepEqual(collector.drain(), []);
    const hb = evaluateHeartbeat({ now: clock(), active: true, lastActivityAt: clock(), lastHeartbeatAt: null });
    assert.equal(hb.due, false);

    // 3. quiet period elapses: one coalesced batch covering both events
    advance(1_000);
    const batches = collector.drain();
    assert.equal(batches.length, 1);
    assert.equal(batches[0]!.count, 2);

    // 4. watcher observes and returns exact JSON; router ingests the raw text
    // SLP-ATT-01 in-place update justification: attention items gain the required
    // asOf key (staleness detectability). Fixtures gain valid ISO values; the
    // routing behavior under test is unchanged and no assertion is weakened.
    const watcherJson = JSON.stringify({
      attention: [
        {
          class: "urgent",
          trigger: "agent.turn.failed",
          summary: "peer-1 turn failed and is blocked on a schema decision",
          agents: ["peer-1"],
          refs: ["activity:peer-1:turn-7"],
          asOf: "2026-01-01T00:00:07.000Z",
        },
        {
          class: "report",
          trigger: "desk.blocker",
          summary: "peer-1 raised a blocker",
          agents: ["peer-1"],
          refs: ["desk:blocker:b-1"],
          asOf: "2026-01-01T00:00:07.000Z",
        },
      ],
      evidenceRefs: ["activity:peer-1:turn-7", "desk:blocker:b-1"],
      quote: [{ ref: "activity:peer-1:turn-7", text: "TypeError: cannot read properties of undefined" }],
      coverage: { windowStart: "activity:peer-1:turn-1", windowEnd: "activity:peer-1:turn-7", agentsObserved: ["peer-1"], truncated: false },
      confidence: "high",
      unknowns: [],
    });
    const ingested = router.ingestWatcherText(watcherJson);
    assert.equal(ingested.ok, true);
    if (ingested.ok) {
      assert.equal(ingested.routing.urgent.length, 1, "urgent dispatched immediately");
      assert.equal(ingested.routing.batchedCount, 1, "report held for batching");
    }

    // 5. the report batch flushes only after the configured window
    advance(59_999);
    assert.equal(router.flushDue(), null);
    advance(1);
    const flushed = router.flushDue();
    assert.ok(flushed);
    assert.equal(flushed!.items.length, 1);

    // 6. watcher offline path: a new doorbell burst forwards direct-unverified
    collector.enqueue({ event: "agent.turn.canceled", workspaceId: "ws-1", agentId: "peer-2" });
    advance(2_000);
    const offlineBatches = collector.drain();
    assert.equal(offlineBatches.length, 1);
    const direct = router.routeDirect(offlineBatches[0]!, { reason: "watcher-offline" });
    assert.equal(direct.verified, false);
    assert.match(direct.verificationMark, /unverified/i);

    // 7. heartbeat fallback after 15 quiet minutes in an active room
    const lastActivity = clock();
    advance(15 * 60_000);
    const hbDue = evaluateHeartbeat({ now: clock(), active: true, lastActivityAt: lastActivity, lastHeartbeatAt: null });
    assert.equal(hbDue.due, true, "fallback fires only after the active interval");
  });

  test("restart simulation: fingerprints persisted and restored suppress re-alerts", () => {
    const { clock, advance } = makeClock();
    const filter1 = new FingerprintFilter({ clock });
    const router1 = new AttentionRouter({ clock, filter: filter1 });
    const report = JSON.stringify({
      attention: [
        { class: "urgent", trigger: "desk.verdict", summary: "verdict recorded", agents: ["lead-1"], refs: ["desk:verdict:v-1"], asOf: "2026-01-01T00:00:07.000Z" },
      ],
      evidenceRefs: ["desk:verdict:v-1"],
      quote: [],
      coverage: { windowStart: null, windowEnd: null, agentsObserved: [], truncated: false },
      confidence: "medium",
      unknowns: [],
    });
    const first = router1.ingestWatcherText(report);
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.routing.urgent.length, 1);

    // persist + restart
    const persisted = JSON.stringify(filter1.snapshot());
    advance(500);
    const filter2 = new FingerprintFilter({ clock, snapshot: JSON.parse(persisted) });
    const router2 = new AttentionRouter({ clock, filter: filter2 });
    const second = router2.ingestWatcherText(report);
    assert.equal(second.ok, true);
    if (second.ok) {
      assert.equal(second.routing.urgent.length, 0);
      assert.equal(second.routing.suppressed.length, 1, "re-alert suppressed across restart");
    }
  });
});
