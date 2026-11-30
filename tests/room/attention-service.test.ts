import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  RoomAttentionService,
  buildReconcileDigest,
} from "../../server/room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FakeHumanInbox, FakePromptSender, extractJson, makeMsClock } from "./test-helpers.ts";

function setupService(options: { watcherId?: string | null; supervisorId?: string | null } = {}) {
  const { clock, advance, set } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  const watcherId = options.watcherId === undefined ? "watcher-agent-1" : options.watcherId;
  const supervisorId = options.supervisorId === undefined ? "supervisor-agent-1" : options.supervisorId;
  const service = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: (role: string) => (role === "watcher" ? watcherId : role === "supervisor" ? supervisorId : null),
  });
  return { clock, advance, set, sender, inbox, service, watcherId, supervisorId };
}

test("enqueueDoorbell is synchronous and never returns a promise - hooks cannot block", () => {
  const { service } = setupService();
  const result = service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  assert.equal(result, undefined);
  const ticked = service.tick();
  assert.equal(typeof ticked, "object");
  assert.equal(ticked instanceof Promise, false, "tick is synchronous");
});







test("send failures are captured in the error journal instead of throwing", async () => {
  const { sender, service } = setupService();
  sender.failWith = new Error("simulated network failure");
  sender.failTimes = -1;
  // WS5-01b repair: staging rides the surviving mechanical-escalation
  // path; the watcher ingest boundary it replaced is retired.
  service.stageEscalation("test escalation detail");
  const flushed = await service.flush();
  assert.equal(flushed.failed >= 1, true, "failure reported in flush result");
  const errors = service.sendErrors();
  assert.ok(errors.length >= 1, "error journal records the failure");
  assert.match(errors[0]?.error ?? "", /simulated network failure/);
});

test("flush retries a failed send on the next flush and succeeds when the network recovers", async () => {
  const { sender, service, supervisorId } = setupService();
  sender.failWith = new Error("transient failure");
  sender.failTimes = 1;
  service.stageEscalation("test escalation detail");
  const first = await service.flush();
  assert.equal(first.failed, 1);
  assert.equal(sender.sends.length, 0);
  const second = await service.flush();
  assert.equal(second.failed, 0);
  assert.equal(sender.sendsTo(supervisorId as string).length, 1, "retried send eventually lands");
});

test("a missing supervisor agent id is reported as an error, never silently dropped", async () => {
  // WS5-01b repair: the staged send rides the surviving mechanical-escalation
  // path; the error-journal honesty under test is unchanged survivor machinery.
  const { service } = setupService({ watcherId: null, supervisorId: null });
  service.stageEscalation("test escalation detail");
  await service.flush();
  const errors = service.sendErrors();
  assert.ok(
    errors.some((entry) => /supervisor/i.test(entry.error) || /no agent/i.test(entry.error)),
    "unroutable message reported",
  );
});



test("flush on an empty outbox is a no-op", async () => {
  const { service } = setupService();
  const result = await service.flush();
  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
});




test("introspection: pending counts reflect collector state", async () => {
  const { advance, service } = setupService();
  assert.equal(service.pendingKeyCount(), 0);
  assert.equal(service.pendingDoorbellCount(), 0);
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  assert.equal(service.pendingKeyCount(), 1);
  assert.equal(service.pendingDoorbellCount(), 1);
  advance(3_000);
  service.tick();
  assert.equal(service.pendingKeyCount(), 0, "drained doorbells leave the collector");
  assert.equal(service.pendingDoorbellCount(), 0);
});

test("delivery journal records kind, target and outcome for successful sends", async () => {
  const { advance, sender, service, watcherId, supervisorId } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  // WS5-01b repair: drained doorbells stage no delivery at all - evidence
  // only. The urgent-attention journal entries ride the surviving
  // mechanical-escalation path.
  assert.equal(service.deliveryJournal().length, 0, "drained doorbells are never delivered in the retired design");
  service.stageEscalation("test escalation detail");
  await service.flush();
  const journal = service.deliveryJournal();
  const urgent = journal.filter((entry) => entry.kind === "urgent-attention");
  assert.equal(urgent.length, 2, "urgent reaches both the supervisor and the human inbox");
  assert.equal(urgent.some((entry) => entry.role === "supervisor" && entry.agentId === supervisorId), true);
  assert.equal(urgent.some((entry) => entry.role === "human-inbox"), true);
});

test("delivery journal records dropped messages after the attempt cap", async () => {
  // WS5-01b repair: the staged send rides the surviving mechanical-escalation
  // path; the attempt-cap/drop machinery under test is unchanged survivor
  // infrastructure.
  const { sender, service, supervisorId } = setupService();
  sender.failWith = new Error("simulated daemon outage");
  sender.failTimes = -1;
  service.stageEscalation("test escalation detail");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await service.flush();
  }
  const journal = service.deliveryJournal();
  const dropped = journal.find((entry) => entry.kind === "urgent-attention" && entry.outcome === "dropped" && entry.role === "supervisor");
  assert.notEqual(dropped, undefined, "final drop is journaled");
  assert.equal(dropped?.agentId, supervisorId);
  assert.match(dropped?.error ?? "", /dropping message/);
});

test("delivery journal is bounded", async () => {
  const { advance, service } = setupService();
  for (let burst = 0; burst < 30; burst += 1) {
    service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: `peer-${burst}` });
    advance(3_000);
    service.tick();
    await service.flush();
  }
  assert.equal(service.deliveryJournal().length <= 200, true);
});

test("entries staged before seat resolution re-resolve the agent id at send time", async () => {
  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  let supervisorId: string | null = null;
  const service = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: (role: string) => (role === "watcher" ? null : supervisorId),
  });
  // WS5-01b repair: staging rides the surviving escalation path; the
  // re-resolution-at-send-time machinery under test is unchanged.
  service.stageEscalation("test escalation detail");
  await service.flush();
  assert.equal(sender.sends.length, 0, "unresolved supervisor cannot receive anything yet");
  supervisorId = "supervisor-agent-late";
  await service.flush();
  assert.equal(sender.sendsTo("supervisor-agent-late").length, 1, "retry re-resolves the seat once it exists");
});

// --- SLP-ATT-01: semantic classification, continuity echo, reconciliation digest ---

function fixtureContinuityState(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    sweepSequence: 3,
    updatedAt: "2026-01-01T00:00:05.000Z",
    coverage: { windowStart: "activity:peer-1:turn-1", windowEnd: "activity:peer-1:turn-7", agentsObserved: ["peer-1"], truncated: false },
    unknowns: ["peer-2 timeline unreadable"],
    ...overrides,
  };
}

test("buildReconcileDigest keeps only open and acknowledged items, sorted, with exact field shape", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [
      { id: "incident-b", state: "acknowledged", severity: "urgent", fingerprint: "fp-b" },
      { id: "incident-a", state: "open", severity: "warning", fingerprint: "fp-a" },
      { id: "incident-resolved", state: "resolved", severity: "info", fingerprint: "fp-r" },
      { id: "incident-noise", state: "noise", severity: "info", fingerprint: "fp-n" },
    ],
    capabilityGaps: [
      { id: "gap-b", status: "open", capability: "permission lease" },
      { id: "gap-a", status: "acknowledged", capability: "watcher seat" },
      { id: "gap-resolved", status: "resolved", capability: "old gap" },
    ],
    // SLP-WS4-02b in-place update justification: an unprobed expectation input
    // now degrades to explicit null counts plus an explanatory note. This pin's
    // intent is field shape with empty notes, so the fixture probes truthfully;
    // no assertion is weakened or removed.
    expectationCounts: { admitted: 0, escalated: 0, pickedUp: 0 },
  } as never);
  assert.equal(digest.status, "ok");
  assert.deepEqual(
    digest.incidents.map((entry) => entry.id),
    ["incident-a", "incident-b"],
    "open+acknowledged only, sorted by id",
  );
  assert.deepEqual(digest.incidents[0], { id: "incident-a", state: "open", severity: "warning", fingerprint: "fp-a" });
  assert.deepEqual(
    digest.capabilityGaps.map((entry) => entry.id),
    ["gap-a", "gap-b"],
    "open+acknowledged only, sorted by id",
  );
  assert.deepEqual(digest.capabilityGaps[0], { id: "gap-a", status: "acknowledged", capability: "watcher seat" });
  assert.deepEqual(digest.notes, []);
});

test("buildReconcileDigest is bounded: overflow surfaces as truncation notes, never silent drops", () => {
  const incidents = Array.from({ length: 40 }, (_, index) => ({
    id: `incident-${String(index).padStart(3, "0")}`,
    state: "open",
    severity: "info",
    fingerprint: `fp-${index}`,
  }));
  const digest = buildReconcileDigest({ kind: "snapshot", incidents, capabilityGaps: [] } as never);
  assert.equal(digest.status, "ok");
  assert.ok(digest.incidents.length < incidents.length, "digest is capped");
  assert.ok(
    digest.notes.some((note) => /truncated/i.test(note) && /incident/i.test(note)),
    "truncation surfaces in notes",
  );
});

test("buildReconcileDigest absent and unavailable shapes are explicit, never empty-ok", () => {
  const absent = buildReconcileDigest({ kind: "absent" } as never);
  assert.equal(absent.status, "absent");
  assert.deepEqual(absent.incidents, []);
  assert.deepEqual(absent.capabilityGaps, []);
  const unavailable = buildReconcileDigest({ kind: "unavailable", error: "ledger quarantined mid-read" } as never);
  assert.equal(unavailable.status, "unavailable");
  assert.deepEqual(unavailable.incidents, []);
  assert.ok(unavailable.notes.some((note) => note.includes("ledger quarantined mid-read")), "error detail surfaces in notes");
});





// ---------------------------------------------------------------------------
// SLP-WS4-01: reconcile digest assignments, merge queue, permission counts
// ---------------------------------------------------------------------------

test("WS4-01: digest carries bounded non-terminal assignments and incomplete merge entries with exact small fields", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [
      { id: "assignment-2", status: "in_progress", ownerAgentId: "peer-1", updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: "assignment-1", status: "accepted", ownerAgentId: "peer-2", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "assignment-3", status: "integrated", ownerAgentId: "peer-1", updatedAt: "2026-01-03T00:00:00.000Z" },
      { id: "assignment-4", status: "cancelled", ownerAgentId: "peer-1", updatedAt: "2026-01-04T00:00:00.000Z" },
    ],
    mergeQueue: [
      { id: "queue-2", status: "queued", candidateId: "candidate-2", enqueuedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: "queue-1", status: "failed", candidateId: "candidate-1", enqueuedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z" },
      { id: "queue-3", status: "completed", candidateId: "candidate-3", enqueuedAt: "2026-01-03T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z" },
      { id: "queue-4", status: "cancelled", candidateId: "candidate-4", enqueuedAt: "2026-01-04T00:00:00.000Z", updatedAt: "2026-01-04T00:00:00.000Z" },
    ],
    pendingPermissions: [],
  } as never);
  assert.equal(digest.status, "ok");
  // Non-terminal only: integrated/cancelled assignments and completed/cancelled queue items are excluded.
  assert.deepEqual(digest.assignments, [
    { id: "assignment-1", status: "accepted", ownerAgentId: "peer-2", updatedAt: "2026-01-01T00:00:00.000Z" },
    { id: "assignment-2", status: "in_progress", ownerAgentId: "peer-1", updatedAt: "2026-01-02T00:00:00.000Z" },
  ], "non-terminal assignments sorted by id with exact small fields");
  assert.deepEqual(digest.mergeQueue, [
    { id: "queue-1", status: "failed", candidateId: "candidate-1", enqueuedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z" },
    { id: "queue-2", status: "queued", candidateId: "candidate-2", enqueuedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
  ], "incomplete merge-queue entries sorted by id with exact small fields");
});

test("WS4-01: digest permission counts are scalar-only, deterministically ordered, never invented zeroes", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [
      { seat: "watcher", agentId: "agent-watcher-1", count: 0 },
      { seat: "lead", agentId: "agent-lead-1", count: 3 },
      { seat: "peer-1", agentId: "agent-peer-1", count: null },
    ],
    permissionNotes: ["peer-1 refresh failed: connection reset"],
  } as never);
  assert.equal(digest.status, "ok");
  // WS5-01a in-place update justification: entries gain the additive scalar
  // oldestSince field (permission-wait age, R5) - a string-or-null timestamp,
  // never text or payload, so the pin's scalar-only intent is unchanged.
  assert.deepEqual(digest.pendingPermissions, [
    { seat: "lead", agentId: "agent-lead-1", count: 3, oldestSince: null },
    { seat: "peer-1", agentId: "agent-peer-1", count: null, oldestSince: null },
    { seat: "watcher", agentId: "agent-watcher-1", count: 0, oldestSince: null },
  ], "counts sorted by seat, scalar only, null is never rewritten to zero");
  assert.equal(digest.notes.some((note) => note.includes("peer-1 refresh failed")), true, "probe failure notes survive");
  for (const entry of digest.pendingPermissions) {
    assert.deepEqual(Object.keys(entry).sort(), ["agentId", "count", "oldestSince", "seat"], "permission entries carry no text or payload fields");
  }
});

test("WS4-01: digest absent and unavailable shapes carry the extended keys empty", () => {
  const absent = buildReconcileDigest({ kind: "absent" } as never);
  assert.deepEqual(absent.assignments, []);
  assert.deepEqual(absent.mergeQueue, []);
  assert.deepEqual(absent.pendingPermissions, []);
  const unavailable = buildReconcileDigest({ kind: "unavailable", error: "ledger quarantined" } as never);
  assert.deepEqual(unavailable.assignments, []);
  assert.deepEqual(unavailable.mergeQueue, []);
  assert.deepEqual(unavailable.pendingPermissions, []);
});

test("WS4-01: digest bounding is truncation-honest for assignments, merge queue and permission counts", () => {
  const assignments = Array.from({ length: 40 }, (_, i) => ({
    id: "assignment-" + String(i).padStart(3, "0"),
    status: "in_progress",
    ownerAgentId: "peer-1",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments,
    mergeQueue: [],
    pendingPermissions: [],
  } as never);
  assert.equal(digest.assignments.length, 32, "bounded at 32");
  assert.equal(digest.notes.some((note) => note.includes("truncated") && note.includes("assignment")), true, "overflow surfaces as a truncation note, never silent");
});



// ---------------------------------------------------------------------------
// SLP-WS4-02b: reconcile digest dispatch-expectation counts - scalar, bounded,
// explicit null plus notes on every failure mode, never invented zeroes
// ---------------------------------------------------------------------------

test("WS4-02b: digest carries exact per-state-class dispatch expectation counts as scalars only", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [],
    expectationCounts: { admitted: 2, escalated: 1, pickedUp: 3 },
  } as never);
  assert.equal(digest.status, "ok");
  assert.deepEqual(digest.dispatchExpectations, { admitted: 2, escalated: 1, pickedUp: 3 }, "exact scalar counts per state class");
  assert.deepEqual(Object.keys(digest.dispatchExpectations).sort(), ["admitted", "escalated", "pickedUp"], "count entries carry no text or payload keys");
});

test("WS4-02b: expectation read failure yields explicit null counts plus notes, never invented zeroes", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [],
    expectationCounts: null,
    expectationNotes: ["dispatch expectation counts unavailable: store corrupt - explicit null, never an invented zero"],
  } as never);
  assert.equal(digest.status, "ok");
  assert.deepEqual(digest.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "failure is explicit null, never zero");
  assert.equal(digest.notes.some((note) => note.includes("never an invented zero")), true, "the failure note survives into the digest");
});

test("WS4-02b: absent and unavailable digest kinds still carry independently probed expectation counts", () => {
  const absent = buildReconcileDigest({ kind: "absent", expectationCounts: { admitted: 1, escalated: 0, pickedUp: 0 } } as never);
  assert.deepEqual(absent.dispatchExpectations, { admitted: 1, escalated: 0, pickedUp: 0 }, "truthful counts ride the absent shape - the probe is independent of desk state");
  const unavailable = buildReconcileDigest({ kind: "unavailable", error: "ledger quarantined", expectationCounts: null, expectationNotes: ["store corrupt mid-read"] } as never);
  assert.deepEqual(unavailable.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "null counts ride the unavailable shape");
  assert.equal(unavailable.notes.some((note) => note.includes("store corrupt mid-read")), true, "probe notes survive the unavailable shape");
});

test("WS4-02b: an unprobed digest degrades to explicit null counts with an explanatory note, never silent zeroes", () => {
  const digest = buildReconcileDigest({ kind: "snapshot", incidents: [], capabilityGaps: [], assignments: [], mergeQueue: [], pendingPermissions: [] } as never);
  assert.deepEqual(digest.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "unprobed is explicit null - zero would be a genuine observation claim");
  assert.equal(digest.notes.some((note) => /not probed/.test(note) && /never/.test(note)), true, "the unprobed note explains the nulls");
});


// ---------------------------------------------------------------------------
// FIX-escalation-closure adversarial pins: lifecycle closure per kind,
// non-closure while the condition persists, declaration non-closure honesty,
// notification invariants, and the production self-healing shape.
// ---------------------------------------------------------------------------

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  emptyEscalationLedger,
  upsertEscalationDetections,
  detectEscalations,
  validateHeartbeatProjectionLedger,
  HEARTBEAT_PROJECTION_CAPACITY,
  selectEscalationsForNotification,
  ESCALATION_REPEAT_MS,
} from "../../server/room/attention-service.ts";

function handoffRecord(overrides: Record<string, unknown> = {}) {
  return {
    key: "handoff:h-1",
    kind: "reopen-handoff" as const,
    detail: "reopen-handoff: handoff h-1 on assignment assignment-a1 (desk event seq 100)",
    firstDetectedAt: 1000,
    lastDetectedAt: 1000,
    notifiedAt: 1000,
    notifyState: "delivered" as const,
    notificationCount: 5,
    open: true,
    ...overrides,
  };
}

test("closure: handoff record closes when its assignment reaches a terminal status", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "integrated" }],
    handoffResponses: [],
  });
  assert.equal(result.records[0]?.open, false, "terminal assignment closes the handoff anomaly");
});

test("closure: handoff record closes when a newer handoff response is scanned on the same assignment", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "in_progress" }],
    handoffResponses: [{ assignmentId: "assignment-a1", seq: 150 }],
  });
  assert.equal(result.records[0]?.open, false, "the response handoff supersedes the reopen anomaly");
});

test("non-closure: handoff record stays open while the assignment is live and no response exists", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "in_progress" }],
    handoffResponses: [],
  });
  assert.equal(result.records[0]?.open, true, "genuinely-unresolved anomaly stays open");
});

test("non-closure: a same-or-older response seq never closes the record", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "in_progress" }],
    handoffResponses: [{ assignmentId: "assignment-a1", seq: 100 }, { assignmentId: "assignment-a1", seq: 60 }],
  });
  assert.equal(result.records[0]?.open, true, "only a strictly newer response is resolution evidence");
});

test("non-closure: a response on a different assignment never closes the record", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "in_progress" }],
    handoffResponses: [{ assignmentId: "assignment-OTHER", seq: 999 }],
  });
  assert.equal(result.records[0]?.open, true, "response linkage is per-assignment, never cross-contaminating");
});

test("self-healing: pre-closure archaeological records resolve linkage from detail text and close on terminal state", () => {
  // The production shape exactly: no structured linkage fields, linkage only
  // in the deterministic detail text, high notification count.
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord()] };
  assert.equal("assignmentId" in (ledger.records[0] ?? {}), false, "the archaeological shape has no structured linkage");
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "integrated" }],
    handoffResponses: [],
  });
  assert.equal(result.records[0]?.open, false, "the 20 production records close through the natural lifecycle");
});

test("self-healing: archaeological records also close through detail-parsed response evidence", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord()] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "in_progress" }],
    handoffResponses: [{ assignmentId: "assignment-a1", seq: 101 }],
  });
  assert.equal(result.records[0]?.open, false, "detail-parsed seq 100 plus response seq 101 closes");
});

test("declarations never close: no measurable complement exists, they are genuinely-pending by design", () => {
  const declaration = {
    key: "human-needed:hn-1",
    kind: "human-needed-declared" as const,
    detail: "human-needed-declared: declared by lead (desk event seq 255): needs a decision",
    firstDetectedAt: 1000,
    lastDetectedAt: 1000,
    notifiedAt: 1000,
    notifyState: "delivered" as const,
    notificationCount: 4,
    open: true,
  };
  const ledger = { ...emptyEscalationLedger(), records: [declaration] };
  const result = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "integrated" }],
    handoffResponses: [{ assignmentId: "assignment-a1", seq: 9999 }],
  });
  assert.equal(result.records[0]?.open, true, "declaration stays open even with maximal resolution evidence");
});

test("zero-spam invariant: closed records never renotify; genuinely-open records retain reminder behavior", () => {
  const closed = handoffRecord({ key: "handoff:closed", open: false, notifiedAt: 1000 });
  const openRecord = handoffRecord({ key: "handoff:still-open", open: true, notifiedAt: 1000 });
  const ledger = { ...emptyEscalationLedger(), records: [closed, openRecord] };
  const due = selectEscalationsForNotification(ledger, 1000 + ESCALATION_REPEAT_MS + 1);
  assert.deepEqual(due.map((r) => r.key), ["handoff:still-open"], "only the open record is due; the closed one never renotifies");
});

test("creation: new handoff detections birth records with structured linkage", () => {
  const detection = {
    key: "handoff:h-new",
    kind: "blocked-handoff" as const,
    detail: "blocked-handoff: handoff h-new on assignment assignment-a2 (desk event seq 42)",
    assignmentId: "assignment-a2",
    eventSeq: 42,
  };
  const result = upsertEscalationDetections(emptyEscalationLedger(), [detection], 5000, {
    assignmentStatuses: [{ id: "assignment-a2", status: "in_progress" }],
    handoffResponses: [],
  });
  assert.equal(result.records[0]?.assignmentId, "assignment-a2");
  assert.equal(result.records[0]?.eventSeq, 42);
  assert.equal(result.records[0]?.open, true, "a fresh detection on live work is genuinely open");
});

test("no closure without resolution evidence: pre-fix behavior preserved when the pump cannot assemble state", () => {
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const result = upsertEscalationDetections(ledger, [], 2000);
  assert.equal(result.records[0]?.open, true, "absent evidence is never closure - conservative default holds");
});

test("suppression restore: once genuinely-open records close, no open notified record remains to suppress stall detection", () => {
  // This pins the humanDecisionPending semantic the bridge computes:
  // records.some(open && notificationCount > 0). After lifecycle closure of
  // the notified anomaly, the predicate input is false and room-idle-stall
  // detection is restored - the exact production defect inverted.
  const ledger = { ...emptyEscalationLedger(), records: [handoffRecord({ assignmentId: "assignment-a1", eventSeq: 100 })] };
  const closedResult = upsertEscalationDetections(ledger, [], 2000, {
    assignmentStatuses: [{ id: "assignment-a1", status: "integrated" }],
    handoffResponses: [],
  });
  const stillPending = closedResult.records.some((r) => r.open && r.notificationCount > 0);
  assert.equal(stillPending, false, "closure restores the stall detector - the permanent suppression is gone");
});

// ---------------------------------------------------------------------------
// A1-phase-2b: heartbeat visibility - accumulation detection, closure-by-
// absence, and projection validation. Condition-kind by design: the anomaly
// is a state of the world, so bounding or deleting the heartbeat closes the
// record the next pump with zero additional machinery.
// ---------------------------------------------------------------------------

function minimalReconcile() {
  return {
    status: "ok" as const,
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [],
    dispatchExpectations: { admitted: null, escalated: null, pickedUp: null },
    notes: [],
  };
}

function heartbeatInput(heartbeats: readonly Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  return {
    now: 10_000,
    reconcile: minimalReconcile(),
    lastActivityAt: 9_000,
    escalatedExpectations: [],
    newHandoffEvents: [],
    newDeclarationEvents: [],
    humanDecisionPending: false,
    heartbeats,
    ...overrides,
  } as unknown as Parameters<typeof detectEscalations>[0];
}

function boundedHeartbeat(overrides: Record<string, unknown> = {}) {
  return {
    name: "hb-peer-1",
    targetRole: "peer",
    cadence: "cron:*/15 * * * *",
    maxRuns: 4,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: "active",
    lastRunAt: null,
    ...overrides,
  };
}

test("heartbeat detection: missing maxRuns is an unbounded anomaly with exact key", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null })]));
  const anomaly = detections.find((d) => d.kind === "heartbeat-anomaly");
  assert.ok(anomaly, "missing maxRuns must surface");
  assert.equal(anomaly?.key, "heartbeat-anomaly:unbounded:hb-peer-1");
  assert.match(anomaly?.detail ?? "", /missing maxRuns/);
});

test("heartbeat detection: missing expiresAt is an unbounded anomaly", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat({ expiresAt: null })]));
  const anomaly = detections.find((d) => d.kind === "heartbeat-anomaly");
  assert.ok(anomaly, "missing expiresAt must surface");
  assert.match(anomaly?.detail ?? "", /missing expiresAt/);
});

test("heartbeat detection: both bounds missing produces exactly one anomaly naming both", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null, expiresAt: null })]));
  const anomalies = detections.filter((d) => d.kind === "heartbeat-anomaly");
  assert.equal(anomalies.length, 1, "one heartbeat, one anomaly - never duplicated");
  assert.match(anomalies[0]?.detail ?? "", /missing maxRuns and expiresAt/);
});

test("heartbeat detection: a fully bounded heartbeat is invisible to detection", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat()]));
  assert.equal(detections.filter((d) => d.kind === "heartbeat-anomaly").length, 0);
});

test("heartbeat detection: per-seat over-density is an anomaly; one per seat is not", () => {
  const dense = detectEscalations(heartbeatInput([
    boundedHeartbeat({ name: "hb-peer-1" }),
    boundedHeartbeat({ name: "hb-peer-2" }),
  ]));
  const density = dense.find((d) => d.key === "heartbeat-anomaly:density:peer");
  assert.ok(density, "two heartbeats on one seat must surface");
  assert.match(density?.detail ?? "", /2 heartbeats target peer/);
  const sparse = detectEscalations(heartbeatInput([
    boundedHeartbeat({ name: "hb-peer-1" }),
    boundedHeartbeat({ name: "hb-lead-1", targetRole: "lead" }),
  ]));
  assert.equal(sparse.filter((d) => d.key.startsWith("heartbeat-anomaly:density")).length, 0);
});

test("heartbeat detection: empty projection yields zero anomalies - absence of enumeration is never evidence", () => {
  const detections = detectEscalations(heartbeatInput([]));
  assert.equal(detections.filter((d) => d.kind === "heartbeat-anomaly").length, 0);
});

test("heartbeat closure-by-absence: deletion of the unbounded heartbeat closes the record next pump", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null })]));
  let ledger = upsertEscalationDetections(emptyEscalationLedger(), detections, 10_000);
  assert.equal(ledger.records[0]?.open, true);
  // Next pump: the heartbeat was deleted - no detection, condition closes.
  ledger = upsertEscalationDetections(ledger, [], 20_000);
  const record = ledger.records.find((r) => r.key === "heartbeat-anomaly:unbounded:hb-peer-1");
  assert.equal(record?.open, false, "absence of the condition closes it for free");
});

test("heartbeat closure-by-absence: bounding the heartbeat closes the record exactly like deletion", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null })]));
  let ledger = upsertEscalationDetections(emptyEscalationLedger(), detections, 10_000);
  // Next pump: the operator armed maxRuns - the bounded heartbeat produces
  // zero detections, the exact same absence path as deletion.
  const bounded = detectEscalations(heartbeatInput([boundedHeartbeat()]));
  assert.equal(bounded.length, 0, "control: bounded means no detection");
  ledger = upsertEscalationDetections(ledger, bounded, 20_000);
  const record = ledger.records.find((r) => r.key === "heartbeat-anomaly:unbounded:hb-peer-1");
  assert.equal(record?.open, false);
});

test("heartbeat closure adversary: the record stays open while the condition persists", () => {
  const detections = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null })]));
  let ledger = upsertEscalationDetections(emptyEscalationLedger(), detections, 10_000);
  const again = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null })]));
  ledger = upsertEscalationDetections(ledger, again, 20_000);
  const record = ledger.records.find((r) => r.key === "heartbeat-anomaly:unbounded:hb-peer-1");
  assert.equal(record?.open, true, "a persistent condition never closes");
});

test("heartbeat projection validation: exact round-trip preserves every field", () => {
  const ledger = {
    version: 2 as const,
    enumeratedAt: 10_000,
    heartbeats: [boundedHeartbeat()],
    lastEnumerationError: null,
  };
  const validated = validateHeartbeatProjectionLedger(JSON.parse(JSON.stringify(ledger)));
  assert.ok(validated, "a well-formed projection validates");
  assert.equal(validated?.heartbeats[0]?.name, "hb-peer-1");
  assert.equal(validated?.heartbeats[0]?.maxRuns, 4);
  assert.equal(validated?.heartbeats[0]?.targetRole, "peer");
  assert.equal(validated?.heartbeats[0]?.status, "active");
  assert.equal(validated?.lastEnumerationError, null);
  assert.equal(validated?.enumeratedAt, 10_000);
});

test("heartbeat projection validation: corrupt shapes reject explicit-null, never repair", () => {
  assert.equal(validateHeartbeatProjectionLedger(null), null);
  assert.equal(validateHeartbeatProjectionLedger({}), null);
  assert.equal(validateHeartbeatProjectionLedger({ version: 1, enumeratedAt: 1, heartbeats: [] }), null, "v1 rejects outright - reset-and-rewrite is the honest transition");
  assert.equal(validateHeartbeatProjectionLedger({ version: 1, enumeratedAt: "now", heartbeats: [] }), null);
  assert.equal(
    validateHeartbeatProjectionLedger({ version: 2, enumeratedAt: 1, heartbeats: [{ name: 42, targetRole: "peer", cadence: "x", maxRuns: 1, expiresAt: null, status: "active", lastRunAt: null }], lastEnumerationError: null }),
    null,
    "wrong-typed fields reject",
  );
  assert.equal(
    validateHeartbeatProjectionLedger({ version: 2, enumeratedAt: 1, heartbeats: [boundedHeartbeat({ maxRuns: "4" })], lastEnumerationError: null }),
    null,
    "string maxRuns rejects - null-or-number only",
  );
  const oversized = {
    version: 2,
    enumeratedAt: 1,
    lastEnumerationError: null,
    heartbeats: Array.from({ length: HEARTBEAT_PROJECTION_CAPACITY + 1 }, (_, i) => boundedHeartbeat({ name: `hb-${i}` })),
  };
  assert.equal(validateHeartbeatProjectionLedger(oversized), null, "over-capacity rejects - the bound is enforced");
  const atCapacity = {
    version: 2,
    enumeratedAt: 1,
    lastEnumerationError: null,
    heartbeats: Array.from({ length: HEARTBEAT_PROJECTION_CAPACITY }, (_, i) => boundedHeartbeat({ name: `hb-${i}`, targetRole: i % 2 === 0 ? "peer" : "lead" })),
  };
  assert.ok(validateHeartbeatProjectionLedger(atCapacity), "exactly-at-capacity validates");
});

test("detection behaviorally unchanged: status/lastRunAt variance never alters detection output", () => {
  // The reshape added status/lastRunAt and dropped runsConsumed/armedBy;
  // detection reads only name/targetRole/maxRuns/expiresAt. Same heartbeat,
  // different run-state fields: detections must be byte-identical.
  const base = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null })]));
  const varied = detectEscalations(heartbeatInput([boundedHeartbeat({ maxRuns: null, status: "completed", lastRunAt: "2026-11-30T19:25:22.204Z" })]));
  assert.deepEqual(varied, base, "detection output is invariant to the reshaped run-state fields");
  const quiet = detectEscalations(heartbeatInput([boundedHeartbeat({ status: "paused", lastRunAt: "2026-11-30T03:01:14.624Z" })]));
  assert.equal(quiet.filter((d) => d.kind === "heartbeat-anomaly").length, 0, "run-state never creates or suppresses anomalies");
});
