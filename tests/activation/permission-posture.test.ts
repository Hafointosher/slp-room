import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  postureForRole,
  ROLE_POSTURE_SET,
  SEAT_POSTURE_SETS,
  type SeatPostureSetName,
} from "../../server/room/orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomRoleSchema } from "../../server/room/types.ts";

// WS6-02 posture-set classification pins. The semantics behind every assertion
// here are spike-evidenced verbatim in tests/activation/permission-spike-evidence.md;
// these pins exist so the classification cannot drift from the evidence without
// turning red.

test("posture classes are exactly two explicit named sets, never scattered literals", () => {
  const names = Object.keys(SEAT_POSTURE_SETS).sort();
  assert.deepEqual(names, ["read-only-control-plane", "working-shell-mediated"]);
  for (const [name, set] of Object.entries(SEAT_POSTURE_SETS)) {
    assert.equal(set.name, name, "set key and set name agree — one canonical definition point");
  }
});

test("working-shell-mediated resolves to smart — the only zero-click-capable shell posture (spike R3/R4)", () => {
  assert.equal(SEAT_POSTURE_SETS["working-shell-mediated"].modeId, "smart");
});

test("read-only-control-plane resolves to ask — capability restriction, stronger than mediation (spike R3)", () => {
  assert.equal(SEAT_POSTURE_SETS["read-only-control-plane"].modeId, "ask");
});

test("no posture set uses blanket bypass or any mode outside the spike-evidenced vocabulary", () => {
  // Spike R2: the provider's ACP mode vocabulary is exactly
  // accept-edits/smart/ask/plan/bypass. Spike R1: bypass executes destructive
  // operations with zero mediation and is forbidden as any seat's designed
  // posture. accept-edits mediates ALL shell including read-only (spike R3),
  // so it cannot satisfy the zero-click bar for shell-needing seats either.
  const allowed = new Set(["smart", "ask"]);
  for (const set of Object.values(SEAT_POSTURE_SETS)) {
    assert.ok(allowed.has(set.modeId), `posture mode ${set.modeId} is outside the evidenced zero-click vocabulary`);
    assert.notEqual(set.modeId, "bypass", "blanket bypass is never a designed posture");
  }
});

test("every room role maps to exactly one named posture set — exhaustiveness over the role enum", () => {
  for (const role of RoomRoleSchema.options) {
    const setName = ROLE_POSTURE_SET[role];
    assert.ok(setName !== undefined, `role ${role} has no posture mapping`);
    assert.ok(setName in SEAT_POSTURE_SETS, `role ${role} maps to unknown posture set ${String(setName)}`);
  }
  assert.equal(Object.keys(ROLE_POSTURE_SET).length, RoomRoleSchema.options.length, "no unmapped or extra roles");
});

test("working seats (lead, peer) run the shell-capable mediated posture", () => {
  const expected: SeatPostureSetName = "working-shell-mediated";
  assert.equal(ROLE_POSTURE_SET.lead, expected);
  assert.equal(ROLE_POSTURE_SET.peer, expected);
});

test("oversight seats (supervisor, watcher) run the read-only capability-restricted posture", () => {
  const expected: SeatPostureSetName = "read-only-control-plane";
  assert.equal(ROLE_POSTURE_SET.supervisor, expected);
  assert.equal(ROLE_POSTURE_SET.watcher, expected);
});

test("postureForRole resolves by reference to the canonical named sets — never a copy or a literal", () => {
  for (const role of RoomRoleSchema.options) {
    const resolved = postureForRole(role);
    const canonical = SEAT_POSTURE_SETS[ROLE_POSTURE_SET[role]];
    assert.equal(resolved, canonical, `role ${role} must resolve to the canonical set object, not a re-literal`);
  }
});

test("posture sets carry exactly name and modeId — no hidden complements or legacy surfaces", () => {
  // toolPolicy.preapproved is deliberately absent: it is MCP-only, validated
  // against servers in the creation request (spike R5), and seat control-plane
  // tools are plugin session-injected rather than request-carried, so a
  // preapproval entry would fail creation validation outright. auto_accept is
  // a legacy compat shim excluded by design (spike R7). If either ever becomes
  // part of a posture set this pin must turn red first and the evidence md
  // must gain the row that justifies it.
  for (const set of Object.values(SEAT_POSTURE_SETS)) {
    assert.deepEqual(Object.keys(set).sort(), ["modeId", "name"]);
  }
});
