import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  AttentionRouter,
  DEFAULT_BATCH_WINDOW_MS,
  MIN_BATCH_WINDOW_MS,
  MAX_BATCH_WINDOW_MS,
} from "../../server/attention/router.ts";
import { FingerprintFilter, fingerprintAttentionItem } from "../../server/attention/fingerprint.ts";
import { validateWatcherOutput, QUOTE_MAX_LINES } from "../../server/attention/watcher-output.ts";
import type { AttentionItem, WatcherOutput } from "../../server/attention/watcher-output.ts";
import type { CoalescedDoorbellBatch } from "../../server/attention/collector.ts";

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

function outputWith(items: Array<Partial<AttentionItem>>, extra: Record<string, unknown> = {}): WatcherOutput {
  const raw = {
    attention: items.map((i) => ({
      class: "report",
      trigger: "agent.turn.failed",
      summary: "something happened",
      agents: ["peer-1"],
      refs: ["activity:peer-1:turn-7"],
      // Required by the ATT-01 staleness contract: every attention item carries
      // asOf (ISO 8601 timestamp of newest primary evidence, or explicit null).
      asOf: "2026-01-01T00:00:07Z",
      ...i,
    })),
    evidenceRefs: ["activity:peer-1:turn-7"],
    quote: [{ ref: "activity:peer-1:turn-7", text: "Error: boom" }],
    coverage: {
      windowStart: null,
      windowEnd: null,
      agentsObserved: ["peer-1"],
      truncated: false,
    },
    confidence: "medium",
    unknowns: [],
    ...extra,
  };
  const validated = validateWatcherOutput(raw);
  if (!validated.ok) throw new Error("test fixture invalid: " + JSON.stringify(validated.diagnostics));
  return validated.output;
}

function batch(overrides: Partial<CoalescedDoorbellBatch> = {}): CoalescedDoorbellBatch {
  return {
    key: "ws/a1",
    workspaceId: "ws",
    agentId: "a1",
    firstAt: 1000,
    lastAt: 2000,
    count: 1,
    events: { "agent.turn.failed": 1 },
    refs: ["activity:a1:turn-2"],
    details: [],
    doorbellIds: ["db-1"],
    ...overrides,
  };
}

describe("router construction and config", () => {
  test("default batch window is within the spec range 30-120s", () => {
    assert.ok(DEFAULT_BATCH_WINDOW_MS >= 30_000);
    assert.ok(DEFAULT_BATCH_WINDOW_MS <= 120_000);
    assert.equal(MIN_BATCH_WINDOW_MS, 30_000);
    assert.equal(MAX_BATCH_WINDOW_MS, 120_000);
  });

  test("batch window outside 30-120s is rejected", () => {
    const { clock } = makeClock();
    assert.throws(() => new AttentionRouter({ clock, batchWindowMs: 10_000 }), /batch/i);
    assert.throws(() => new AttentionRouter({ clock, batchWindowMs: 300_000 }), /batch/i);
    new AttentionRouter({ clock, batchWindowMs: 30_000 });
    new AttentionRouter({ clock, batchWindowMs: 120_000 });
  });
});

describe("urgent routing — immediate dispatch", () => {
  test("urgent items dispatch immediately to supervisor AND human inbox", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const result = r.routeWatcherReport(outputWith([{ class: "urgent" }]));
    assert.equal(result.urgent.length, 1);
    const env = result.urgent[0]!;
    assert.equal(env.disposition, "dispatch-now");
    assert.deepEqual([...env.recipients].sort(), ["human-inbox", "supervisor"]);
    assert.equal(env.mode, "watcher-verified");
    assert.equal(env.verified, true);
    assert.equal(env.item.class, "urgent");
    assert.equal(typeof env.fingerprint, "string");
  });

  test("urgent envelopes carry bounded evidence refs and quotes", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const result = r.routeWatcherReport(outputWith([{ class: "urgent" }]));
    const env = result.urgent[0]!;
    assert.ok(env.evidenceRefs.includes("activity:peer-1:turn-7"));
    assert.ok(env.quotes.length >= 1);
  });

  test("no batching or delay applies to urgent items", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    r.routeWatcherReport(outputWith([{ class: "urgent" }]));
    assert.equal(r.pendingReportCount(), 0, "urgent never enters the report batch");
  });
});

describe("report routing — batched with configurable window and fake clock", () => {
  test("report items do not dispatch immediately; flush before window returns null", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 60_000 });
    const result = r.routeWatcherReport(outputWith([{ class: "report" }]));
    assert.equal(result.urgent.length, 0);
    assert.equal(result.batchedCount, 1);
    advance(59_999);
    assert.equal(r.flushDue(), null, "not yet due");
  });

  test("flush after the window releases the batch to the supervisor", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 60_000 });
    r.routeWatcherReport(outputWith([{ class: "report" }]));
    advance(60_000);
    const env = r.flushDue();
    assert.ok(env, "batch released at window boundary");
    assert.deepEqual(env!.recipients, ["supervisor"], "report batch goes to supervisor only");
    assert.equal(env!.items.length, 1);
    assert.equal(env!.mode, "watcher-verified");
    assert.equal(env!.verified, true);
  });

  test("window is configurable within the spec range (30s)", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 30_000 });
    r.routeWatcherReport(outputWith([{ class: "report" }]));
    advance(29_999);
    assert.equal(r.flushDue(), null);
    advance(1);
    assert.ok(r.flushDue());
  });

  test("batch window starts at the first batched item, not at construction", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 30_000 });
    advance(500_000); // lots of time passes before anything is batched
    r.routeWatcherReport(outputWith([{ class: "report" }]));
    advance(29_999);
    assert.equal(r.flushDue(), null, "window measured from first item");
    advance(1);
    assert.ok(r.flushDue());
  });

  test("multiple report items across ingests accumulate into one batch flush", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 30_000 });
    r.routeWatcherReport(outputWith([{ class: "report", trigger: "desk.handoff" }]));
    advance(5_000);
    r.routeWatcherReport(outputWith([{ class: "report", trigger: "desk.verdict", agents: ["lead-1"] }]));
    r.routeWatcherReport(outputWith([{ class: "report", trigger: "agent.turn.canceled", agents: ["peer-2"] }]));
    advance(25_000);
    const env = r.flushDue();
    assert.ok(env);
    assert.equal(env!.items.length, 3, "all distinct items in one batch");
    assert.equal(r.pendingReportCount(), 0, "batch drained after flush");
  });

  test("flushDue on empty batch returns null", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    assert.equal(r.flushDue(), null);
  });

  test("flushPending force-releases before the window (shutdown path)", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 120_000 });
    r.routeWatcherReport(outputWith([{ class: "report" }]));
    const env = r.flushPending();
    assert.ok(env, "force flush without waiting");
    assert.equal(env!.items.length, 1);
    assert.equal(r.pendingReportCount(), 0);
  });

  test("batch envelope aggregates evidence refs deduplicated", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 30_000 });
    r.routeWatcherReport(outputWith([{ class: "report", refs: ["activity:p:1"] }], { evidenceRefs: ["activity:p:1", "desk:h:1"] }));
    r.routeWatcherReport(outputWith([{ class: "report", trigger: "desk.blocker", refs: ["activity:p:1", "desk:h:2"] }]));
    advance(30_000);
    const env = r.flushDue();
    assert.ok(env);
    const refs = env!.evidenceRefs;
    assert.equal(new Set(refs).size, refs.length, "deduplicated");
    assert.ok(refs.includes("activity:p:1"));
  });
});

describe("log routing — recorded only", () => {
  test("log items dispatch nowhere and are recorded in the journal", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const result = r.routeWatcherReport(outputWith([{ class: "log" }]));
    assert.equal(result.urgent.length, 0);
    assert.equal(result.batchedCount, 0);
    assert.equal(result.recorded.length, 1);
    assert.equal(result.recorded[0]!.disposition, "record-only");
    const journal = r.journal();
    assert.ok(
      journal.some((e) => e.kind === "log-attention"),
      "log-attention journal entry exists",
    );
  });

  test("log items never enter the report batch", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    r.routeWatcherReport(outputWith([{ class: "log" }]));
    assert.equal(r.pendingReportCount(), 0);
  });
});

describe("duplicate suppression across the pipeline", () => {
  test("identical attention in consecutive reports is suppressed the second time", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const out = outputWith([{ class: "urgent" }]);
    const first = r.routeWatcherReport(out);
    assert.equal(first.urgent.length, 1);
    const second = r.routeWatcherReport(out);
    assert.equal(second.urgent.length, 0, "no duplicate dispatch");
    assert.equal(second.suppressed.length, 1);
    assert.equal(second.suppressed[0]!.disposition, "suppressed-duplicate");
    assert.ok(r.journal().some((e) => e.kind === "duplicate-suppressed"), "suppression journaled");
  });

  test("suppression applies before classification, including log class", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const out = outputWith([{ class: "log" }]);
    r.routeWatcherReport(out);
    const second = r.routeWatcherReport(out);
    assert.equal(second.recorded.length, 0, "duplicate log not re-recorded");
    assert.equal(second.suppressed.length, 1);
  });

  test("rephrased summary with same substance is still suppressed", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    r.routeWatcherReport(outputWith([{ class: "urgent", summary: "turn failed badly" }]));
    const second = r.routeWatcherReport(outputWith([{ class: "urgent", summary: "the turn did not succeed at all" }]));
    assert.equal(second.suppressed.length, 1, "summary excluded from fingerprint");
  });

  test("restart dedupe: persisted fingerprints suppress in a fresh router", () => {
    const { clock } = makeClock();
    const filter1 = new FingerprintFilter({ clock });
    const r1 = new AttentionRouter({ clock, filter: filter1 });
    const out = outputWith([{ class: "urgent" }]);
    r1.routeWatcherReport(out);
    const snap = filter1.snapshot();
    // simulate restart: brand new router + filter restored from persisted snapshot
    const filter2 = new FingerprintFilter({ clock, snapshot: JSON.parse(JSON.stringify(snap)) });
    const r2 = new AttentionRouter({ clock, filter: filter2 });
    const result = r2.routeWatcherReport(out);
    assert.equal(result.urgent.length, 0);
    assert.equal(result.suppressed.length, 1, "duplicate suppressed across restart");
  });
});

describe("strict validation at the routing boundary", () => {
  test("malformed JSON never routes and produces a typed diagnostic record", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const result = r.ingestWatcherText("{ this is not valid json");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.diagnostics[0]!.code, "invalid-json");
    }
    assert.equal(r.pendingReportCount(), 0);
    assert.ok(
      r.journal().some((e) => e.kind === "validation-diagnostic"),
      "diagnostic recorded in journal",
    );
  });

  test("schema-violating JSON never routes", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const result = r.ingestWatcherText(JSON.stringify({ attention: "not-an-array" }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.diagnostics.some((d) => d.code === "schema-violation"));
    }
    assert.equal(r.journal().filter((e) => e.kind === "validation-diagnostic").length, 1);
  });

  test("valid output routes and returns the routing outcome", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const out = outputWith([{ class: "urgent" }, { class: "report", trigger: "desk.handoff" }, { class: "log", trigger: "agent.turn.completed" }]);
    const result = r.ingestWatcherText(JSON.stringify(out));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.routing.urgent.length, 1);
      assert.equal(result.routing.batchedCount, 1);
      assert.equal(result.routing.recorded.length, 1);
    }
  });

  test("over-long quotes are truncated inside dispatched envelopes", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const longQuote = Array.from({ length: 40 }, (_, i) => `evidence line ${i}`).join("\n");
    const out = outputWith([{ class: "urgent" }], { quote: [{ ref: "activity:peer-1:turn-7", text: longQuote }] });
    const result = r.ingestWatcherText(JSON.stringify(out));
    assert.equal(result.ok, true);
    if (result.ok) {
      const env = result.routing.urgent[0]!;
      assert.ok(env.quotes.length >= 1);
      assert.ok(env.quotes[0]!.text.split("\n").length <= QUOTE_MAX_LINES, "quote capped in envelope");
      assert.equal(env.quotes[0]!.truncated, true);
    }
  });

  test("malformed ingest does not corrupt subsequent valid routing", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    r.ingestWatcherText("garbage{{{");
    r.ingestWatcherText("also not json");
    const result = r.ingestWatcherText(JSON.stringify(outputWith([{ class: "urgent" }])));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.routing.urgent.length, 1);
  });
});

describe("direct/unverified mode when watcher is offline", () => {
  test("direct doorbell dispatch is explicitly marked unverified", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const env = r.routeDirect(batch(), { reason: "watcher-offline" });
    assert.equal(env.mode, "direct-unverified");
    assert.equal(env.verified, false);
    assert.equal(typeof env.verificationMark, "string");
    assert.match(env.verificationMark, /unverified/i);
  });

  test("direct mode dispatches immediately to supervisor only, bypassing batch window", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock, batchWindowMs: 120_000 });
    const env = r.routeDirect(batch());
    assert.equal(env.disposition, "dispatch-now");
    assert.deepEqual(env.recipients, ["supervisor"]);
    assert.equal(r.pendingReportCount(), 0);
  });

  test("direct envelope carries the doorbell event counts, refs and a bounded detail", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const env = r.routeDirect(
      batch({
        events: { "agent.turn.failed": 2, "desk.blocker": 1 },
        count: 3,
        refs: ["activity:a1:turn-2"],
      }),
    );
    assert.equal(env.doorbell.count, 3);
    assert.equal(env.doorbell.events["agent.turn.failed"], 2);
    assert.ok(env.evidenceRefs.includes("activity:a1:turn-2"));
  });

  test("direct mode never claims watcher verification anywhere", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const env = r.routeDirect(batch());
    const serialized = JSON.stringify(env);
    assert.equal(env.verified, false);
    assert.ok(!serialized.includes('"watcher-verified"'), "no verified mode leakage");
  });
});

describe("journal behavior", () => {
  test("journal is bounded and drops oldest entries", () => {
    const { clock, advance } = makeClock();
    const r = new AttentionRouter({ clock, journalCapacity: 5 });
    for (let i = 0; i < 8; i++) {
      advance(10);
      r.routeWatcherReport(outputWith([{ class: "log", trigger: `trigger-${i}`, agents: [`a-${i}`] }]));
    }
    const journal = r.journal();
    assert.ok(journal.length <= 5, `bounded at capacity, got ${journal.length}`);
    const kinds = journal.filter((e) => e.kind === "log-attention");
    assert.ok(kinds.length > 0);
  });

  test("journal entries carry timestamps from the injected clock", () => {
    const { clock } = makeClock(777_000);
    const r = new AttentionRouter({ clock });
    r.routeWatcherReport(outputWith([{ class: "log" }]));
    const entry = r.journal()[0]!;
    assert.equal(entry.at, 777_000);
  });
});

describe("fingerprint integration sanity", () => {
  test("router uses the same fingerprint function as the filter", () => {
    const { clock } = makeClock();
    const r = new AttentionRouter({ clock });
    const out = outputWith([{ class: "urgent" }]);
    const result = r.routeWatcherReport(out);
    const expected = fingerprintAttentionItem(out.attention[0]!);
    assert.equal(result.urgent[0]!.fingerprint, expected);
  });
});
