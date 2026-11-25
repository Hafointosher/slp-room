import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateHeartbeat,
  createHeartbeatPolicy,
  DEFAULT_HEARTBEAT_POLICY,
  ACTIVE_HEARTBEAT_MS,
  IDLE_HEARTBEAT_MS,
} from "../../server/attention/heartbeat.ts";

const MIN = 60_000;

describe("heartbeat policy defaults match spec", () => {
  test("active 15 minutes, idle 60 minutes", () => {
    assert.equal(ACTIVE_HEARTBEAT_MS, 15 * MIN);
    assert.equal(IDLE_HEARTBEAT_MS, 60 * MIN);
    assert.equal(DEFAULT_HEARTBEAT_POLICY.activeMs, 15 * MIN);
    assert.equal(DEFAULT_HEARTBEAT_POLICY.idleMs, 60 * MIN);
  });
});

describe("evaluateHeartbeat — pure function, no timers", () => {
  test("bootstrap: no prior activity or heartbeat is immediately due", () => {
    const d = evaluateHeartbeat({ now: 1000, active: true, lastActivityAt: null, lastHeartbeatAt: null });
    assert.equal(d.due, true);
    assert.match(d.reason, /bootstrap|no prior/i);
  });

  test("active room: not due before 15m since last signal, due after", () => {
    const t0 = 1_000_000;
    const notYet = evaluateHeartbeat({
      now: t0 + 14 * MIN,
      active: true,
      lastActivityAt: t0,
      lastHeartbeatAt: null,
    });
    assert.equal(notYet.due, false);
    assert.equal(notYet.state, "active");
    assert.equal(notYet.intervalMs, 15 * MIN);

    const due = evaluateHeartbeat({
      now: t0 + 15 * MIN,
      active: true,
      lastActivityAt: t0,
      lastHeartbeatAt: null,
    });
    assert.equal(due.due, true, "due exactly at the active interval boundary");
  });

  test("idle room: uses the 60m interval", () => {
    const t0 = 1_000_000;
    const notYet = evaluateHeartbeat({
      now: t0 + 30 * MIN,
      active: false,
      lastActivityAt: t0,
      lastHeartbeatAt: null,
    });
    assert.equal(notYet.due, false);
    assert.equal(notYet.state, "idle");
    assert.equal(notYet.intervalMs, 60 * MIN);

    const due = evaluateHeartbeat({
      now: t0 + 60 * MIN,
      active: false,
      lastActivityAt: t0,
      lastHeartbeatAt: null,
    });
    assert.equal(due.due, true);
  });

  test("a fired heartbeat resets the reference point", () => {
    const t0 = 1_000_000;
    // last activity 20m ago (would be due on activity alone), but heartbeat fired 5m ago
    const d = evaluateHeartbeat({
      now: t0 + 20 * MIN,
      active: true,
      lastActivityAt: t0,
      lastHeartbeatAt: t0 + 15 * MIN,
    });
    assert.equal(d.due, false, "recent heartbeat suppresses");
    assert.equal(d.referenceAt, t0 + 15 * MIN, "reference is the latest signal");
  });

  test("the more recent of activity/heartbeat wins as reference", () => {
    const t0 = 1_000_000;
    const d = evaluateHeartbeat({
      now: t0 + 10 * MIN,
      active: true,
      lastActivityAt: t0 + 8 * MIN,
      lastHeartbeatAt: t0,
    });
    assert.equal(d.referenceAt, t0 + 8 * MIN);
    assert.equal(d.due, false);
  });

  test("nextDueAt projects the next deadline when not due", () => {
    const t0 = 1_000_000;
    const d = evaluateHeartbeat({
      now: t0 + 5 * MIN,
      active: true,
      lastActivityAt: t0,
      lastHeartbeatAt: null,
    });
    assert.equal(d.due, false);
    assert.equal(d.nextDueAt, t0 + 15 * MIN);
  });

  test("custom policy overrides the defaults", () => {
    const policy = createHeartbeatPolicy({ activeMs: 5 * MIN, idleMs: 10 * MIN });
    const t0 = 1_000_000;
    const d = evaluateHeartbeat(
      { now: t0 + 6 * MIN, active: true, lastActivityAt: t0, lastHeartbeatAt: null },
      policy,
    );
    assert.equal(d.due, true, "custom active interval of 5m already elapsed");
    const d2 = evaluateHeartbeat(
      { now: t0 + 6 * MIN, active: false, lastActivityAt: t0, lastHeartbeatAt: null },
      policy,
    );
    assert.equal(d2.due, false, "custom idle interval of 10m not yet elapsed");
  });

  test("policy can be partial and falls back to spec defaults", () => {
    const policy = createHeartbeatPolicy({ activeMs: 5 * MIN });
    assert.equal(policy.activeMs, 5 * MIN);
    assert.equal(policy.idleMs, 60 * MIN);
  });

  test("invalid policy values are rejected", () => {
    assert.throws(() => createHeartbeatPolicy({ activeMs: 0 }), /positive/i);
    assert.throws(() => createHeartbeatPolicy({ activeMs: -5 }), /positive/i);
    assert.throws(() => createHeartbeatPolicy({ idleMs: Number.NaN }), /positive|finite/i);
    assert.throws(() => evaluateHeartbeat(
      { now: 0, active: true, lastActivityAt: null, lastHeartbeatAt: null },
      { activeMs: -1, idleMs: 1000 },
    ));
  });

  test("decision is pure: same inputs give same outputs, no state mutation", () => {
    const input = { now: 1_000_000, active: true, lastActivityAt: 999_000, lastHeartbeatAt: null };
    const d1 = evaluateHeartbeat(input);
    const d2 = evaluateHeartbeat(input);
    assert.deepEqual(d1, d2);
  });

  test("timestamps in the future (clock skew) never produce negative due-ness crash", () => {
    const d = evaluateHeartbeat({
      now: 1000,
      active: true,
      lastActivityAt: 5000, // "future" activity — skewed clock
      lastHeartbeatAt: null,
    });
    assert.equal(d.due, false, "future reference cannot be overdue");
    assert.equal(typeof d.nextDueAt, "number");
  });

  test("bootstrap nextDueAt accounts for a heartbeat firing right now", () => {
    const d = evaluateHeartbeat({ now: 2000, active: false, lastActivityAt: null, lastHeartbeatAt: null });
    assert.equal(d.due, true);
    assert.equal(d.nextDueAt, 2000 + 60 * MIN, "next due one idle interval after firing now");
  });
});
