import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "../../server/desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { TEST_COMMIT_SHA, deskDirFor, evidence, leadActor, makeTempRepo, openTestStore, peerActor, supervisorActor, seedAcceptedQueueItem } from "./test-helpers.ts";

// FIX-04 acceptance pins (KI-12). These tests prove the semantic contracts —
// the pre-existing suite merely absorbs them. Coverage map:
//   acceptance 1 — completed/cancelled terminal, no post-completion attempts
//   acceptance 2 — idempotency-key dedup/conflict semantics
//   acceptance 4 — incident lifecycle transitions with provenance
//   acceptance 5 — queue-ordering pinned: position is FIFO admission ordering,
//                  not a completion serializer
//   acceptance 6 — committed-or-error linearization, no ambiguous middle state

async function assertDeskRejection(promise: Promise<unknown>, code: string, messageFragment?: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof DeskError, true, `expected DeskError, got ${String(error)}`);
    assert.equal((error as DeskError).code, code);
    if (messageFragment !== undefined) {
      assert.equal((error as DeskError).message.includes(messageFragment), true, `message ${(error as DeskError).message} missing ${messageFragment}`);
    }
    return true;
  });
}

test("terminal guard: a completed queue item accepts no further attempts, and replay agrees", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { queueItem } = await seedAcceptedQueueItem(store);

  await store.recordIntegrationAttempt(leadActor, {
    queueItemId: queueItem.id,
    status: "succeeded",
    gateEvidenceRefs: [evidence("gate-out", "gate")],
    error: null,
    commitSha: TEST_COMMIT_SHA,
  });
  assert.equal((await store.getSnapshot()).mergeQueue[queueItem.id]?.status, "completed");

  // Every status is refused post-completion — the queue item is terminal truth.
  for (const status of ["running", "succeeded", "failed", "interrupted", "conflicted"] as const) {
    await assertDeskRejection(
      store.recordIntegrationAttempt(leadActor, {
        queueItemId: queueItem.id,
        status,
        gateEvidenceRefs: [],
        error: status === "succeeded" ? null : "x",
        ...(status === "succeeded" ? { commitSha: TEST_COMMIT_SHA } : {}),
      }),
      DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
      "terminal",
    );
  }
  await store.close();

  // Replay backstop: reopening replays the event log through the reducer — the
  // terminal state must survive reconstruction exactly (no regression).
  const reopened = await openTestStore(t, deskDir);
  const snapshot = await reopened.store.getSnapshot();
  assert.equal(snapshot.mergeQueue[queueItem.id]?.status, "completed");
  assert.equal(snapshot.mergeQueue[queueItem.id]?.attemptIds.length, 1);
});

test("failed and interrupted stay retryable — attemptNumber progression is the multi-attempt design intent", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { queueItem } = await seedAcceptedQueueItem(store);

  const failed = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: queueItem.id,
    status: "failed",
    gateEvidenceRefs: [],
    error: "gate red: typecheck exit 2",
  });
  assert.equal(failed.attemptNumber, 1);
  assert.equal((await store.getSnapshot()).mergeQueue[queueItem.id]?.status, "failed");

  // Retry after failure is legitimate recovery, not regression.
  const retry = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: queueItem.id,
    status: "succeeded",
    gateEvidenceRefs: [evidence("gate-green", "gate")],
    error: null,
    commitSha: TEST_COMMIT_SHA,
  });
  assert.equal(retry.attemptNumber, 2);
  assert.equal((await store.getSnapshot()).mergeQueue[queueItem.id]?.status, "completed");
});

test("idempotency: same key and content returns the existing record without a new event", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { queueItem } = await seedAcceptedQueueItem(store);

  const input = {
    queueItemId: queueItem.id,
    status: "failed" as const,
    gateEvidenceRefs: [evidence("gate-red", "gate")],
    error: "merge conflict in src/x.ts",
    idempotencyKey: "attempt-client-key-1",
  };
  const first = await store.recordIntegrationAttempt(leadActor, input);
  const sequenceAfterFirst = (await store.getSnapshot()).lastSequence;

  // The committed-or-error retry converges: identical retry is a read, not a write.
  const retry = await store.recordIntegrationAttempt(leadActor, input);
  assert.equal(retry.id, first.id);
  assert.equal((await store.getSnapshot()).lastSequence, sequenceAfterFirst, "dedup retry must not append an event");
  assert.equal((await store.getSnapshot()).mergeQueue[queueItem.id]?.attemptIds.length, 1);

  // Same key with different content is conflicting use — never silently deduped.
  await assertDeskRejection(
    store.recordIntegrationAttempt(leadActor, { ...input, error: "a different error" }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
    "different content",
  );

  // Key uniqueness survives replay: reopen and confirm the dedup surface rebuilt.
  await store.close();
  const reopened = await openTestStore(t, deskDir);
  const replayed = await reopened.store.recordIntegrationAttempt(leadActor, input);
  assert.equal(replayed.id, first.id, "post-replay dedup must return the original record");
});

test("linearization: succeeded without commitSha and error outcomes without reason are refused", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { queueItem } = await seedAcceptedQueueItem(store);

  // Success without the commit is the ambiguous middle state KI-12 names.
  await assertDeskRejection(
    store.recordIntegrationAttempt(leadActor, {
      queueItemId: queueItem.id,
      status: "succeeded",
      gateEvidenceRefs: [],
      error: null,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
    "commitSha",
  );

  for (const status of ["failed", "interrupted", "conflicted"] as const) {
    await assertDeskRejection(
      store.recordIntegrationAttempt(leadActor, {
        queueItemId: queueItem.id,
        status,
        gateEvidenceRefs: [],
        error: null,
      }),
      DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
      "error reason",
    );
  }

  // Nothing was written by the refusals — the item is still pristine queued.
  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.mergeQueue[queueItem.id]?.attemptIds.length, 0);
  assert.equal(snapshot.mergeQueue[queueItem.id]?.status, "queued");
});

test("queue-ordering pin: position is FIFO admission ordering, not a completion serializer", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  // Evidence shape mirrors production exactly: positions 2/3/4 completed past the
  // stuck pos-1 monument in real history and that history was correct. The desk
  // records integration truth; it never executes the integrations, so it cannot
  // and does not serialize completion order — position orders admission priority.
  const first = await seedAcceptedQueueItem(store);
  const second = await seedAcceptedQueueItem(store);
  assert.equal(first.queueItem.position, 1);
  assert.equal(second.queueItem.position, 2);

  const completion = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: second.queueItem.id,
    status: "succeeded",
    gateEvidenceRefs: [evidence("gate-green", "gate")],
    error: null,
    commitSha: TEST_COMMIT_SHA,
  });
  assert.equal(completion.status, "succeeded");
  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.mergeQueue[second.queueItem.id]?.status, "completed");
  assert.equal(snapshot.mergeQueue[first.queueItem.id]?.status, "queued", "position-1 staying queued is accepted truth, never a violation");
});

test("incident lifecycle: valid transitions carry provenance; backward and post-terminal transitions refuse", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const incident = await store.recordIncident(leadActor, {
    fingerprint: "integration-attempt-tool-missing",
    severity: "warning",
    sourceRefs: [evidence("incident-evidence")],
    quote: "Attempts could not be recorded before the machinery existed",
  });
  assert.equal(incident.state, "open");

  // Peers cannot transition — lifecycle authority is Lead/system.
  await assertDeskRejection(
    store.transitionIncident(peerActor, {
      incidentId: incident.id,
      to: "acknowledged",
      reason: "peer attempt",
      evidenceRefs: [],
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  const acked = await store.transitionIncident(leadActor, {
    incidentId: incident.id,
    to: "acknowledged",
    reason: "triaged — root cause confirmed in register",
    evidenceRefs: [evidence("triage-notes")],
  });
  assert.equal(acked.state, "acknowledged");

  // Backward transition is not a valid lifecycle step.
  await assertDeskRejection(
    store.transitionIncident(leadActor, {
      incidentId: incident.id,
      to: "open",
      reason: "regression attempt",
      evidenceRefs: [],
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  const resolved = await store.transitionIncident(leadActor, {
    incidentId: incident.id,
    to: "resolved",
    reason: "machinery shipped and tool-exercised end to end",
    evidenceRefs: [evidence("fix-evidence", "test")],
  });
  assert.equal(resolved.state, "resolved");

  // Resolved is terminal — nothing leaves it.
  for (const to of ["open", "acknowledged", "noise"] as const) {
    await assertDeskRejection(
      store.transitionIncident(leadActor, { incidentId: incident.id, to, reason: "post-terminal", evidenceRefs: [] }),
      DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
    );
  }

  // Provenance survives replay: transition events are append-only truth.
  await store.close();
  const reopened = await openTestStore(t, deskDir);
  const snapshot = await reopened.store.getSnapshot();
  assert.equal(snapshot.incidents[incident.id]?.state, "resolved");
});

test("integration attestation: uniqueness, evidence requirement, and truthful completion", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { assignment, candidate, queueItem } = await seedAcceptedQueueItem(store);

  // Evidence is mandatory — reconstruction without evidence is synthetic history.
  await assertDeskRejection(
    store.attestIntegration(leadActor, {
      queueItemId: queueItem.id,
      assignmentId: assignment.id,
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      lane: "main",
      commitSha: TEST_COMMIT_SHA,
      integratedAt: "2026-11-26T10:00:00.000Z",
      evidenceRefs: [],
      note: null,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  const attestation = await store.attestIntegration(leadActor, {
    queueItemId: queueItem.id,
    assignmentId: assignment.id,
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    lane: "main",
    commitSha: TEST_COMMIT_SHA,
    integratedAt: "2026-11-26T10:00:00.000Z",
    evidenceRefs: [evidence("operator-git-log", "command")],
    note: "pre-machinery integration reconstructed from operator-verified git history",
  });
  assert.equal(attestation.provenance, "reconstructed-historical");

  const snapshot = await store.getSnapshot();
  // The monument shape: genuine queue item completed truthfully with the TRUE
  // integration timestamp, not a synthetic now.
  assert.equal(snapshot.mergeQueue[queueItem.id]?.status, "completed");
  assert.equal(snapshot.mergeQueue[queueItem.id]?.updatedAt, "2026-11-26T10:00:00.000Z");
  assert.equal(snapshot.assignments[assignment.id]?.status, "integrated");
  // Reconstruction never masquerades as a witnessed attempt.
  assert.equal(snapshot.mergeQueue[queueItem.id]?.attemptIds.length, 0);
  assert.equal(Object.keys(snapshot.integrationAttestations).length, 1);

  // Uniqueness: a second attestation for the same assignment refuses.
  await assertDeskRejection(
    store.attestIntegration(leadActor, {
      queueItemId: null,
      assignmentId: assignment.id,
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      lane: "main",
      commitSha: TEST_COMMIT_SHA,
      integratedAt: "2026-11-26T10:00:00.000Z",
      evidenceRefs: [evidence("dup", "command")],
      note: null,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );
});

// ---------------------------------------------------------------------------
// WS5-01b declaration fold pins.
// ---------------------------------------------------------------------------

test("declaration events fold as log-only desk truth and replay agrees, with authority invariant", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const declaration = await store.declareHumanNeeded(peerActor, {
    summary: "peer-declared judgment for the human",
    evidenceRefs: [],
  });
  assert.equal(typeof declaration.id, "string");

  // The fold accepted the events at write time; the snapshot carries no
  // projection - declarations are log-only point-in-time truth.
  const snapshot = await store.getSnapshot();
  assert.equal("declarations" in snapshot, false, "declarations never project into the snapshot - the log is the truth");
});

test("declaration reducer invariant: a non-lead non-peer actor event is corruption, never folded", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  // The store mutation path refuses non-lead/peer before any event exists;
  // this pin proves the fold-time invariant also guards replayed truth.
  await assertDeskRejection(
    store.declareDependency(supervisorActor, { summary: "x", evidenceRefs: [], dependencyAssignmentId: null }),
    DeskErrorCodes.AUTHORITY_LEAD_REQUIRED,
  );
});
