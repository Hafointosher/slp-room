import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { Candidate } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes, assertCanEnqueueIntegration, assertCanMutateAssignment, assertCanRecordVerdict, assertCanSubmitReview } from "../../server/desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { TEST_COMMIT_SHA, leadActor, otherPeerActor, peerActor, reviewerActor, supervisorActor } from "./test-helpers.ts";

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    schemaVersion: 1,
    id: "candidate-1",
    assignmentId: "assignment-1",
    revision: 1,
    assignmentRevision: 1,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [],
    createdBy: peerActor.id,
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    invalidatedAt: null,
    invalidationReason: null,
    ...overrides,
  };
}

function assertDeskError(fn: () => void, code: string): void {
  assert.throws(
    fn,
    (error: unknown) => error instanceof DeskError && error.code === code,
    `expected DeskError ${code}`,
  );
}

test("only Lead can record a verdict and Peer is rejected with an exact authority error", () => {
  assert.doesNotThrow(() => assertCanRecordVerdict(leadActor));
  assertDeskError(() => assertCanRecordVerdict(peerActor), DeskErrorCodes.AUTHORITY_LEAD_REQUIRED);
  assertDeskError(() => assertCanRecordVerdict(supervisorActor), DeskErrorCodes.AUTHORITY_LEAD_REQUIRED);
});

test("only Lead can enqueue integration and mutate assignments", () => {
  assert.doesNotThrow(() => assertCanEnqueueIntegration(leadActor));
  assertDeskError(() => assertCanEnqueueIntegration(peerActor), DeskErrorCodes.AUTHORITY_LEAD_REQUIRED);

  assert.doesNotThrow(() => assertCanMutateAssignment(leadActor));
  assertDeskError(() => assertCanMutateAssignment(supervisorActor), DeskErrorCodes.AUTHORITY_LEAD_REQUIRED);
  assertDeskError(() => assertCanMutateAssignment(peerActor), DeskErrorCodes.AUTHORITY_LEAD_REQUIRED);
});

test("reviewer authority allows reviewer seats and peer review subroles only", () => {
  const exactCandidate = candidate();
  assert.doesNotThrow(() => assertCanSubmitReview(reviewerActor, exactCandidate));
  assert.doesNotThrow(() =>
    assertCanSubmitReview({ id: "peer-reviewer", role: "peer", reviewerFor: ["assignment-1"] }, exactCandidate),
  );
  assertDeskError(() => assertCanSubmitReview(otherPeerActor, exactCandidate), DeskErrorCodes.AUTHORITY_REVIEWER_REQUIRED);
  assertDeskError(() => assertCanSubmitReview(leadActor, exactCandidate), DeskErrorCodes.AUTHORITY_REVIEWER_REQUIRED);
});

test("self-review is rejected before reviewer-subrole authority is accepted", () => {
  const exactCandidate = candidate({ createdBy: peerActor.id });
  assertDeskError(
    () => assertCanSubmitReview({ ...peerActor, reviewerFor: ["assignment-1"] }, exactCandidate),
    DeskErrorCodes.SELF_REVIEW_FORBIDDEN,
  );

  const reviewerNamedLikeWriter = { id: peerActor.id, role: "reviewer" as const };
  assertDeskError(
    () => assertCanSubmitReview(reviewerNamedLikeWriter, exactCandidate),
    DeskErrorCodes.SELF_REVIEW_FORBIDDEN,
  );
});
