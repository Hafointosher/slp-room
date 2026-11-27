import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { ATTENTION_TRIGGER_CATALOG } from "../../server/attention/triggers.ts";

test("watcher trigger catalog is complete, unique, and explicit", () => {
  const names = ATTENTION_TRIGGER_CATALOG.map((entry) => entry.trigger);
  assert.equal(new Set(names).size, names.length);
  for (const required of ["destructive", "permission-blocked", "human-needed", "reopen-request", "dependency-request", "acceptance-gap", "stall"]) {
    assert.equal(names.includes(required), true, `missing ${required}`);
  }
  for (const entry of ATTENTION_TRIGGER_CATALOG) {
    assert.match(entry.class, /^(urgent|report|log)$/);
    assert.ok(entry.meaning.length > 0);
  }
});

test("catalog entries are semantic triggers, never raw lifecycle event names", () => {
  // KI-05 defect anatomy: raw lifecycle events (agent.turn.completed) emitted as
  // triggers was the noise defect. Catalog names are semantic hyphenated tokens;
  // a dot in a trigger name is the lifecycle-event form and proves re-invention
  // rather than normalization from the hardening design table.
  for (const entry of ATTENTION_TRIGGER_CATALOG) {
    assert.equal(entry.trigger.includes("."), false, `${entry.trigger} is a raw lifecycle event name, not a semantic trigger`);
    assert.match(entry.trigger, /^[a-z][a-z0-9-]*$/, `${entry.trigger} must be a lowercase hyphenated token`);
  }
});

test("catalog is the normalized design table: exact entry count and actor/class integrity", () => {
  // The hardening plan table carries exactly 21 rows; normalization copies the
  // table, it never re-invents it. Actor values are the closed enum from the design.
  assert.equal(ATTENTION_TRIGGER_CATALOG.length, 21);
  const actors = new Set(ATTENTION_TRIGGER_CATALOG.map((entry) => entry.actor));
  for (const actor of actors) {
    assert.match(actor, /^(any|lead|peer|reviewer|peer-or-lead)$/);
  }
  const byTrigger = new Map(ATTENTION_TRIGGER_CATALOG.map((entry) => [entry.trigger, entry] as const));
  // Design-table class resolution pinned in the plan: safety/authority/dependency/acceptance-gap
  // stay report-or-urgent; noise reclassification resolves these four as log.
  assert.equal(byTrigger.get("destructive")?.class, "urgent");
  assert.equal(byTrigger.get("permission-blocked")?.class, "report");
  assert.equal(byTrigger.get("stall")?.class, "report");
  assert.equal(byTrigger.get("over-coordination")?.class, "log");
  assert.equal(byTrigger.get("direction-change")?.class, "log");
  assert.equal(byTrigger.get("struggle")?.class, "log");
  assert.equal(byTrigger.get("review-noise")?.class, "log");
  assert.equal(byTrigger.get("acceptance")?.class, "log");
});

test("catalog entries are immutable plain data safe for JSON payload embedding", () => {
  // The catalog is embedded into every sweep payload via JSON.stringify; entries
  // must be plain data with exactly the four contract keys.
  for (const entry of ATTENTION_TRIGGER_CATALOG) {
    assert.deepEqual(Object.keys(entry).sort(), ["actor", "class", "meaning", "trigger"]);
    const roundTrip = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
    assert.deepEqual(roundTrip, entry as unknown as Record<string, unknown>);
  }
});
