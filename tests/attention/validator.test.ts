import { test, describe } from "node:test";
import assert from "node:assert/strict";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { AttentionRouter } from "../../server/attention/router.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { ATTENTION_TRIGGER_CATALOG } from "../../server/attention/triggers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomAttentionService } from "../../server/room/attention-service.ts";

// SLP-WS5-01a: adversary acceptance migration (adv-2 validator probe).
// R2: the routing boundary must reject trigger names outside the catalog -
// in the old build 75/100 routed items were raw doorbells. The adversary
// probe drove validateWatcherOutput directly; the migrated pins drive the
// enforced routing boundary, which is where rejection must be effective.

function makeClock(start = 1_000_000) {
  let now = start;
  return {
    clock: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function watcherJson(items: readonly Record<string, unknown>[]): string {
  return JSON.stringify({
    attention: items.map((item) => ({
      summary: "summary",
      agents: ["peer-1"],
      refs: [],
      asOf: "2026-01-01T00:00:07.000Z",
      ...item,
    })),
    evidenceRefs: [],
    quote: [],
    coverage: { windowStart: null, windowEnd: null, agentsObserved: ["peer-1"], truncated: false },
    confidence: "high",
    unknowns: [],
  });
}

describe("WS5-01a validator: off-catalog triggers never route (R2, adv-2 migration)", () => {
  test("a raw doorbell event name as trigger is rejected and never routes urgent", () => {
    const { clock } = makeClock();
    const router = new AttentionRouter({ clock, triggerCatalog: ATTENTION_TRIGGER_CATALOG });
    const result = router.ingestWatcherText(watcherJson([{ class: "urgent", trigger: "agent.turn.completed" }]));
    assert.equal(result.ok, true, "the report itself is schema-valid");
    if (result.ok) {
      assert.equal(result.routing.urgent.length, 0, "off-catalog urgent never dispatches");
      assert.equal(result.routing.batchedCount, 0, "off-catalog never batches");
      assert.equal(result.routing.recorded.length, 0, "off-catalog never records as log either");
      assert.equal(result.routing.rejectedOffCatalog, 1, "the rejection is counted exactly");
    }
  });

  test("production noise shape: every raw doorbell trigger is rejected across classes", () => {
    const { clock } = makeClock();
    const router = new AttentionRouter({ clock, triggerCatalog: ATTENTION_TRIGGER_CATALOG });
    // The exact noise family from the production probe: lifecycle events and
    // desk event names used as if they were triggers.
    const noise = [
      { class: "urgent", trigger: "agent.turn.failed" },
      { class: "report", trigger: "agent.turn.completed" },
      { class: "report", trigger: "agent.permission.requested" },
      { class: "log", trigger: "desk.handoff" },
      { class: "report", trigger: "desk.blocker" },
      { class: "urgent", trigger: "desk.verdict" },
    ];
    const result = router.ingestWatcherText(watcherJson(noise));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.routing.urgent.length, 0, "zero off-catalog items route urgent");
      assert.equal(result.routing.batchedCount, 0, "zero off-catalog items batch");
      assert.equal(result.routing.recorded.length, 0, "zero off-catalog items record");
      assert.equal(result.routing.rejectedOffCatalog, noise.length, "every off-catalog item counted");
    }
  });

  test("in-catalog triggers route exactly as before, mixed reports partially reject", () => {
    const { clock } = makeClock();
    const router = new AttentionRouter({ clock, triggerCatalog: ATTENTION_TRIGGER_CATALOG });
    const result = router.ingestWatcherText(
      watcherJson([
        { class: "urgent", trigger: "destructive" },
        { class: "report", trigger: "agent.turn.canceled" },
        { class: "report", trigger: "reopen-request" },
      ]),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.routing.urgent.length, 1, "in-catalog urgent routes");
      assert.equal(result.routing.batchedCount, 1, "in-catalog report batches");
      assert.equal(result.routing.rejectedOffCatalog, 1, "only the off-catalog item is rejected");
    }
  });

  test("rejections are journaled with the trigger name, never silently dropped", () => {
    const { clock } = makeClock();
    const router = new AttentionRouter({ clock, triggerCatalog: ATTENTION_TRIGGER_CATALOG });
    router.ingestWatcherText(watcherJson([{ class: "urgent", trigger: "invented-trigger-name" }]));
    const journal = router.journal();
    const rejection = journal.find((entry) => entry.kind === "off-catalog-rejected");
    assert.ok(rejection !== undefined, "the rejection is visible in the journal");
    if (rejection !== undefined && rejection.kind === "off-catalog-rejected") {
      assert.equal(rejection.trigger, "invented-trigger-name");
    }
  });

  test("a router constructed without a catalog has nothing to enforce against", () => {
    const { clock } = makeClock();
    const router = new AttentionRouter({ clock });
    const result = router.ingestWatcherText(watcherJson([{ class: "urgent", trigger: "agent.turn.completed" }]));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.routing.rejectedOffCatalog, 0, "no catalog means no membership check is possible");
    }
  });

  test("the production service ingest path enforces the catalog end to end", () => {
    const { clock } = makeClock();
    const sends: { agentId: string; text: string }[] = [];
    const service = new RoomAttentionService({
      clock,
      sender: { sendPrompt: async (agentId: string, text: string) => void sends.push({ agentId, text }) },
      inbox: { post: async () => undefined },
      resolveAgentId: () => "agent-supervisor-1",
    });
    const result = service.ingestWatcherText(watcherJson([{ class: "urgent", trigger: "agent.turn.failed" }]));
    assert.equal(result.ok, true, "schema-valid text is accepted at the boundary");
    assert.equal(result.urgentCount, 0, "the off-catalog urgent never reaches the outbox");
    const catalogResult = service.ingestWatcherText(watcherJson([{ class: "urgent", trigger: "destructive", summary: "genuine in-catalog urgent" }]));
    assert.equal(catalogResult.urgentCount, 1, "an in-catalog urgent routes exactly");
  });
});
