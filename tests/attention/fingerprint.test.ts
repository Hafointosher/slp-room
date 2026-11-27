import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  FingerprintFilter,
  fingerprintAttentionItem,
  DEFAULT_FINGERPRINT_TTL_MS,
} from "../../server/attention/fingerprint.ts";
import type { FingerprintSnapshotEntry } from "../../server/attention/fingerprint.ts";
import type { AttentionItem } from "../../server/attention/watcher-output.ts";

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

function item(overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    class: "urgent",
    trigger: "agent.turn.failed",
    summary: "peer-1 turn failed",
    agents: ["peer-1"],
    refs: ["activity:peer-1:turn-7"],
    // Required by the ATT-01 staleness contract: every attention item carries
    // asOf (ISO 8601 timestamp of newest primary evidence, or explicit null).
    asOf: "2026-01-01T00:00:07Z",
    ...overrides,
  };
}

describe("fingerprint computation", () => {
  test("is deterministic and stable for identical content", () => {
    const fp1 = fingerprintAttentionItem(item());
    const fp2 = fingerprintAttentionItem(item());
    assert.equal(fp1, fp2);
    assert.match(fp1, /^[0-9a-f]{64}$/, "sha256 hex");
  });

  test("agent/ref ordering does not change the fingerprint", () => {
    const a = item({ agents: ["peer-1", "peer-2"], refs: ["activity:p:1", "activity:p:2"] });
    const b = item({ agents: ["peer-2", "peer-1"], refs: ["activity:p:2", "activity:p:1"] });
    assert.equal(fingerprintAttentionItem(a), fingerprintAttentionItem(b));
  });

  test("duplicate agents/refs in input collapse before hashing", () => {
    const a = item({ agents: ["peer-1"], refs: ["activity:p:1"] });
    const b = item({ agents: ["peer-1", "peer-1"], refs: ["activity:p:1", "activity:p:1"] });
    assert.equal(fingerprintAttentionItem(a), fingerprintAttentionItem(b));
  });

  test("summary text does not affect the fingerprint (LLM rephrasing is stable)", () => {
    const a = item({ summary: "peer-1 turn failed with a type error" });
    const b = item({ summary: "completely different prose describing the same event" });
    assert.equal(fingerprintAttentionItem(a), fingerprintAttentionItem(b));
  });

  test("class changes the fingerprint (escalation is not suppressed)", () => {
    const a = item({ class: "report" });
    const b = item({ class: "urgent" });
    assert.notEqual(fingerprintAttentionItem(a), fingerprintAttentionItem(b));
  });

  test("trigger changes the fingerprint", () => {
    const a = item({ trigger: "agent.turn.failed" });
    const b = item({ trigger: "desk.blocker" });
    assert.notEqual(fingerprintAttentionItem(a), fingerprintAttentionItem(b));
  });

  test("agents and refs change the fingerprint", () => {
    assert.notEqual(
      fingerprintAttentionItem(item({ agents: ["peer-1"] })),
      fingerprintAttentionItem(item({ agents: ["peer-2"] })),
    );
    assert.notEqual(
      fingerprintAttentionItem(item({ refs: ["activity:p:1"] })),
      fingerprintAttentionItem(item({ refs: ["activity:p:2"] })),
    );
  });
});

describe("FingerprintFilter duplicate suppression", () => {
  test("first sighting is new, immediate resighting is duplicate", () => {
    const { clock } = makeClock();
    const f = new FingerprintFilter({ clock });
    const fp = fingerprintAttentionItem(item());
    assert.equal(f.mark(fp).duplicate, false);
    assert.equal(f.mark(fp).duplicate, true);
  });

  test("distinct fingerprints are independent", () => {
    const { clock } = makeClock();
    const f = new FingerprintFilter({ clock });
    const fp1 = fingerprintAttentionItem(item());
    const fp2 = fingerprintAttentionItem(item({ trigger: "desk.blocker" }));
    f.mark(fp1);
    assert.equal(f.mark(fp2).duplicate, false);
  });

  test("has() checks without recording", () => {
    const { clock } = makeClock();
    const f = new FingerprintFilter({ clock });
    const fp = fingerprintAttentionItem(item());
    assert.equal(f.has(fp), false);
    assert.equal(f.has(fp), false, "has does not record");
    f.mark(fp);
    assert.equal(f.has(fp), true);
  });

  test("duplicates expire after ttl so persistent issues re-alert", () => {
    const { clock, advance } = makeClock();
    const f = new FingerprintFilter({ clock, ttlMs: 1000 });
    const fp = fingerprintAttentionItem(item());
    f.mark(fp);
    advance(999);
    assert.equal(f.mark(fp).duplicate, true);
    advance(2); // now 1001ms after first sighting
    assert.equal(f.mark(fp).duplicate, false, "re-alert allowed after ttl");
  });

  test("duplicate hits do not extend the suppression window", () => {
    const { clock, advance } = makeClock();
    const f = new FingerprintFilter({ clock, ttlMs: 1000 });
    const fp = fingerprintAttentionItem(item());
    f.mark(fp); // t0
    advance(900);
    assert.equal(f.mark(fp).duplicate, true, "still inside window");
    advance(200); // 1100ms after FIRST sighting
    assert.equal(f.mark(fp).duplicate, false, "window measured from first sighting, not last hit");
  });

  test("restart dedupe: snapshot restore suppresses in a fresh instance", () => {
    const { clock } = makeClock();
    const f1 = new FingerprintFilter({ clock });
    const fp = fingerprintAttentionItem(item());
    f1.mark(fp);
    const snap = f1.snapshot();
    const serialized = JSON.parse(JSON.stringify(snap)) as typeof snap; // survives JSON round-trip
    const f2 = new FingerprintFilter({ clock, snapshot: serialized });
    assert.equal(f2.mark(fp).duplicate, true, "duplicate across restart");
  });

  test("restored entries still expire by ttl measured from original sighting", () => {
    const { clock, set } = makeClock(1_000_000);
    const f1 = new FingerprintFilter({ clock, ttlMs: 5000 });
    const fp = fingerprintAttentionItem(item());
    f1.mark(fp); // at 1_000_000
    const snap = f1.snapshot();
    set(1_006_001); // 6+ seconds later, after "restart"
    // a restart preserves configuration, so the new instance runs the same ttl
    const f2 = new FingerprintFilter({ clock, ttlMs: 5000, snapshot: snap });
    assert.equal(f2.mark(fp).duplicate, false, "expired even across restart");
  });

  test("snapshot is deterministic and sorted", () => {
    const { clock } = makeClock();
    const f = new FingerprintFilter({ clock });
    const fps = [
      fingerprintAttentionItem(item({ trigger: "a" })),
      fingerprintAttentionItem(item({ trigger: "z" })),
      fingerprintAttentionItem(item({ trigger: "m" })),
    ];
    for (const fp of fps) f.mark(fp);
    const s1 = JSON.stringify(f.snapshot());
    const s2 = JSON.stringify(f.snapshot());
    assert.equal(s1, s2, "snapshot deterministic");
    const entries = f.snapshot().entries;
    const sorted = [...entries].sort((x, y) => (x.fingerprint < y.fingerprint ? -1 : 1));
    assert.deepEqual(
      entries.map((e) => e.fingerprint),
      sorted.map((e) => e.fingerprint),
      "entries sorted by fingerprint",
    );
  });

  test("maxEntries evicts the oldest sighting", () => {
    const { clock, advance } = makeClock();
    const f = new FingerprintFilter({ clock, maxEntries: 2 });
    const fp1 = fingerprintAttentionItem(item({ trigger: "t1" }));
    const fp2 = fingerprintAttentionItem(item({ trigger: "t2" }));
    const fp3 = fingerprintAttentionItem(item({ trigger: "t3" }));
    f.mark(fp1);
    advance(10);
    f.mark(fp2);
    advance(10);
    f.mark(fp3); // exceeds capacity, fp1 evicted
    assert.equal(f.has(fp1), false, "oldest evicted");
    assert.equal(f.has(fp2), true);
    assert.equal(f.has(fp3), true);
    assert.ok(f.size() <= 2);
  });

  test("corrupt or foreign snapshot input is rejected loudly", () => {
    const { clock } = makeClock();
    assert.throws(
      () => new FingerprintFilter({ clock, snapshot: { version: 99, entries: [] } as never }),
      /snapshot/i,
    );
    assert.throws(
      () => new FingerprintFilter({ clock, snapshot: { entries: "nope" } as never }),
    );
  });

  test("malformed fingerprint entries in snapshot are dropped, valid ones kept", () => {
    const { clock } = makeClock();
    const fp = fingerprintAttentionItem(item());
    const f1 = new FingerprintFilter({ clock });
    f1.mark(fp);
    const snap = f1.snapshot();
    // structurally well-typed but semantically invalid: bad hash shape, negative times
    (snap.entries as FingerprintSnapshotEntry[]).push({ fingerprint: "not-a-sha", firstSeenAt: -5, lastSeenAt: -5 });
    const f2 = new FingerprintFilter({ clock, snapshot: snap });
    assert.equal(f2.has(fp), true, "valid entries survive");
    assert.equal(f2.size(), 1, "malformed entry dropped");
  });

  test("default ttl constant is exported and positive", () => {
    assert.ok(DEFAULT_FINGERPRINT_TTL_MS > 0);
  });

  test("invalid constructor options throw", () => {
    const { clock } = makeClock();
    assert.throws(() => new FingerprintFilter({ clock, ttlMs: 0 }));
    assert.throws(() => new FingerprintFilter({ clock, maxEntries: 0 }));
  });
});
