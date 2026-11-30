import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { AssignmentGetInputSchema, AssignmentListInputSchema, AssignmentSchema, AssignmentSummarySchema, CandidateSchema, CapabilityGapSchema, DeskEventSchema, DeskSnapshotSchema, HandoffSchema, IncidentSchema, IntegrationAttemptSchema, MergeQueueItemSchema, ReviewSchema } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { TEST_COMMIT_SHA, TEST_SNAPSHOT_SHA, evidence, leadActor, peerActor, reviewerActor } from "./test-helpers.ts";

const at = "2026-01-01T00:00:00.000Z";

function validAssignment() {
  return {
    schemaVersion: 1,
    id: "assignment-1",
    title: "Implement desk",
    goal: "Persist room state",
    acceptance: ["Events replay"],
    scope: { paths: ["server/desk/**"], worktree: "worktree with spaces" },
    owner: { agentId: peerActor.id, role: "peer" },
    dependencies: [],
    status: "open",
    revision: 1,
    candidateRev: null,
    createdBy: leadActor.id,
    createdAt: at,
    updatedAt: at,
  };
}

function validCandidate() {
  return {
    schemaVersion: 1,
    id: "candidate-1",
    assignmentId: "assignment-1",
    revision: 1,
    assignmentRevision: 1,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("test-output")],
    createdBy: peerActor.id,
    status: "active",
    createdAt: at,
    invalidatedAt: null,
    invalidationReason: null,
  };
}

test("entity schemas accept the minimum durable desk entities", () => {
  assert.equal(AssignmentSchema.safeParse(validAssignment()).success, true);
  assert.equal(CandidateSchema.safeParse(validCandidate()).success, true);

  const review = {
    schemaVersion: 1,
    id: "review-1",
    candidateId: "candidate-1",
    candidateRevision: 1,
    reviewer: { agentId: reviewerActor.id, role: "reviewer" },
    verdict: "approve",
    findings: [
      {
        id: "finding-1",
        candidateId: "candidate-1",
        severity: "minor",
        summary: "Non-blocking note",
        evidenceRefs: [],
        status: "open",
      },
    ],
    summary: "Reviewed exact candidate",
    createdAt: at,
  };
  assert.equal(ReviewSchema.safeParse(review).success, true);

  const handoff = {
    schemaVersion: 1,
    id: "handoff-1",
    assignmentId: "assignment-1",
    type: "ready",
    summary: "Ready for review",
    evidenceRefs: [evidence("handoff")],
    dependencyAssignmentId: null,
    createdBy: peerActor.id,
    createdAt: at,
  };
  assert.equal(HandoffSchema.safeParse(handoff).success, true);

  const incident = {
    schemaVersion: 1,
    id: "incident-1",
    fingerprint: "fp-1",
    severity: "urgent",
    state: "open",
    sourceRefs: [evidence("activity", "activity")],
    quote: "line 1\nline 2",
    createdBy: "watcher-1",
    createdAt: at,
    updatedAt: at,
  };
  assert.equal(IncidentSchema.safeParse(incident).success, true);

  const queueItem = {
    schemaVersion: 1,
    id: "queue-1",
    assignmentId: "assignment-1",
    candidateId: "candidate-1",
    candidateRevision: 1,
    lane: "main",
    position: 1,
    status: "queued",
    enqueuedBy: leadActor.id,
    enqueuedAt: at,
    updatedAt: at,
    attemptIds: [],
  };
  assert.equal(MergeQueueItemSchema.safeParse(queueItem).success, true);

  const attempt = {
    schemaVersion: 1,
    id: "attempt-1",
    queueItemId: "queue-1",
    candidateId: "candidate-1",
    lane: "main",
    attemptNumber: 1,
    status: "running",
    gateEvidenceRefs: [],
    startedAt: at,
    finishedAt: null,
    error: null,
  };
  assert.equal(IntegrationAttemptSchema.safeParse(attempt).success, true);

  const gap = {
    schemaVersion: 1,
    id: "gap-1",
    family: "grok",
    capability: "plugin-tools",
    missingPrimitive: "ACP tool advertisement proof",
    neededBy: "slp desk tools",
    ownerAction: "Probe the provider live and record evidence",
    status: "open",
    evidenceRefs: [],
    firstSeenAt: at,
    lastSeenAt: at,
  };
  assert.equal(CapabilityGapSchema.safeParse(gap).success, true);
});

test("candidate schema requires an exact commit sha or immutable snapshot sha256", () => {
  const withoutPin = validCandidate();
  delete (withoutPin as Partial<typeof withoutPin>).commitSha;
  assert.equal(CandidateSchema.safeParse(withoutPin).success, false);

  const snapshotOnly = { ...withoutPin, snapshotSha: TEST_SNAPSHOT_SHA };
  assert.equal(CandidateSchema.safeParse(snapshotOnly).success, true);

  const badCommit = { ...validCandidate(), commitSha: "not-a-sha" };
  assert.equal(CandidateSchema.safeParse(badCommit).success, false);
});

test("review findings bind the exact candidate and incident quotes are bounded to ten lines", () => {
  const review = {
    schemaVersion: 1,
    id: "review-1",
    candidateId: "candidate-1",
    candidateRevision: 1,
    reviewer: { agentId: reviewerActor.id, role: "reviewer" },
    verdict: "request_changes",
    findings: [
      {
        id: "finding-1",
        candidateId: "candidate-2",
        severity: "blocking",
        summary: "Wrong candidate binding",
        evidenceRefs: [],
        status: "open",
      },
    ],
    summary: "Bad binding",
    createdAt: at,
  };
  assert.equal(ReviewSchema.safeParse(review).success, false);

  const incident = {
    schemaVersion: 1,
    id: "incident-1",
    fingerprint: "fp-1",
    severity: "warning",
    state: "open",
    sourceRefs: [],
    quote: Array.from({ length: 11 }, (_, index) => `line ${index + 1}`).join("\n"),
    createdBy: "watcher-1",
    createdAt: at,
    updatedAt: at,
  };
  assert.equal(IncidentSchema.safeParse(incident).success, false);
});

test("desk events are schema-versioned discriminated objects", () => {
  const event = {
    schemaVersion: 1,
    seq: 1,
    id: `evt-1-${"0".repeat(16)}`,
    at,
    actor: leadActor,
    type: "assignment_created",
    payload: { assignment: validAssignment() },
    prevHash: null,
    hash: "0".repeat(64),
  };
  assert.equal(DeskEventSchema.safeParse(event).success, true);
  assert.equal(DeskEventSchema.safeParse({ ...event, schemaVersion: 2 }).success, false);
  assert.equal(DeskEventSchema.safeParse({ ...event, type: "unknown_event" }).success, false);
});

test("desk snapshot schema validates the materialized ledger shape", () => {
  const snapshot = {
    schemaVersion: 1,
    lastSequence: 0,
    eventLogHeadHash: null,
    assignments: {},
    candidates: {},
    reviews: {},
    verdicts: {},
    handoffs: {},
    incidents: {},
    integrationAttempts: {},
    integrationAttestations: {},
    mergeQueue: {},
    capabilityGaps: {},
  };
  assert.equal(DeskSnapshotSchema.safeParse(snapshot).success, true);
  assert.equal(DeskSnapshotSchema.safeParse({ ...snapshot, schemaVersion: 0 }).success, false);
});

test("CW-01: assignment read-projection schemas are strict contract shapes", () => {
  // The summary projection is exactly the nine contract keys.
  const summary = {
    id: "assignment-1",
    title: "Implement desk",
    status: "open",
    revision: 1,
    candidateRev: null,
    owner: { agentId: peerActor.id, role: "peer" },
    dependencies: [],
    createdAt: at,
    updatedAt: at,
  };
  assert.equal(AssignmentSummarySchema.safeParse(summary).success, true);

  // Strict: full-projection extras are refused — summary can never silently morph.
  assert.equal(AssignmentSummarySchema.safeParse({ ...summary, goal: "smuggled goal" }).success, false);
  assert.equal(AssignmentSummarySchema.safeParse({ ...summary, acceptance: ["x"] }).success, false);
  assert.equal(AssignmentSummarySchema.safeParse({ ...summary, scope: { paths: ["x"] } }).success, false);
  assert.equal(AssignmentSummarySchema.safeParse({ ...summary, schemaVersion: 1 }).success, false);

  // Missing keys are refused — the projection is exact, never partial.
  const { updatedAt: _omitted, ...missingKey } = summary;
  assert.equal(AssignmentSummarySchema.safeParse(missingKey).success, false);

  // List input: {} and both projections valid; anything else schema-refused.
  assert.equal(AssignmentListInputSchema.safeParse({}).success, true);
  assert.equal(AssignmentListInputSchema.safeParse({ projection: "full" }).success, true);
  assert.equal(AssignmentListInputSchema.safeParse({ projection: "summary" }).success, true);
  assert.equal(AssignmentListInputSchema.safeParse({ projection: "bogus" }).success, false);
  assert.equal(AssignmentListInputSchema.safeParse({ projection: "full", actor: { id: "attacker", role: "lead" } }).success, false);

  // Get input: exactly assignmentId, nothing else.
  assert.equal(AssignmentGetInputSchema.safeParse({ assignmentId: "assignment-1" }).success, true);
  assert.equal(AssignmentGetInputSchema.safeParse({}).success, false);
  assert.equal(AssignmentGetInputSchema.safeParse({ assignmentId: "" }).success, false);
  assert.equal(AssignmentGetInputSchema.safeParse({ assignmentId: "assignment-1", actor: { id: "attacker", role: "lead" } }).success, false);
});

// ---------------------------------------------------------------------------
// WS5-01b declaration schema pins.
// ---------------------------------------------------------------------------

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { HumanNeededDeclareInputSchema, DependencyDeclareInputSchema } from "../../shared/desk-schema.ts";

test("declaration input schemas accept valid lead/peer judgment and round-trip exactly", () => {
  const human = HumanNeededDeclareInputSchema.parse({
    summary: "the integration order needs a Human decision",
    evidenceRefs: [{ kind: "activity", ref: "activity-1" }],
  });
  assert.equal(human.summary, "the integration order needs a Human decision");
  const dep = DependencyDeclareInputSchema.parse({
    summary: "blocked on the schema decision",
    evidenceRefs: [],
    dependencyAssignmentId: "assignment-abc",
  });
  assert.equal(dep.dependencyAssignmentId, "assignment-abc");
});

test("declaration input schemas are strict: extras, empties and wrong shapes are rejected", () => {
  assert.throws(() => HumanNeededDeclareInputSchema.parse({
    summary: "x",
    evidenceRefs: [],
    authority: "lead",
  }), "extra keys are rejected - strict judgment input");
  assert.throws(() => HumanNeededDeclareInputSchema.parse({
    summary: "",
    evidenceRefs: [],
  }), "empty summary is rejected - a declaration without content is no declaration");
  assert.throws(() => DependencyDeclareInputSchema.parse({
    summary: "x",
    evidenceRefs: [],
  }), "dependencyAssignmentId is required even when null - absence is a schema violation");
  const nullable = DependencyDeclareInputSchema.parse({ summary: "x", evidenceRefs: [], dependencyAssignmentId: null });
  assert.equal(nullable.dependencyAssignmentId, null, "null is the honest open reference");
});
