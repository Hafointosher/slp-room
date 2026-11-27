import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { IntegrationAttemptInputSchema } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { deskDirFor, evidence, leadActor, makeTempRepo, openTestStore, seedAcceptedQueueItem, TEST_COMMIT_SHA } from "../desk/test-helpers.ts";

// FIX-04 acceptance 3 pins (KI-12): truthful explicit-operator backfill for the
// pre-machinery integrations. The contract under test:
//   - reconstruction is schema-distinguishable from witnessed-live forever
//   - true commitSha/startedAt/finishedAt carried, never synthetic zeros
//   - queue items never fabricated for the pre-machinery era
//   - the monument shape (genuine item) completes truthfully
//   - the operator CLI is explicit-only with honest exit codes

const SCRIPT = join(process.cwd(), "scripts", "slp-integration-backfill.mjs");

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    shell: false,
    timeout: 60000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

test("reconstructed-historical backfill is schema-distinguishable and carries structural truth", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { assignment, candidate } = await seedAcceptedQueueItem(store);

  // The pre-machinery shape: integration happened before the queue existed, so
  // the honest attestation links NO queue item — fabricating one would be
  // synthetic truth about a machinery era that did not exist yet.
  const attestation = await store.attestIntegration(leadActor, {
    queueItemId: null,
    assignmentId: assignment.id,
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    lane: "main",
    commitSha: TEST_COMMIT_SHA,
    integratedAt: "2026-11-25T09:30:00.000Z",
    evidenceRefs: [evidence("operator-git-show", "command")],
    note: "integrated before the attempt machinery existed",
  });

  assert.equal(attestation.provenance, "reconstructed-historical");
  assert.equal(attestation.commitSha, TEST_COMMIT_SHA);
  assert.equal(attestation.integratedAt, "2026-11-25T09:30:00.000Z");
  assert.equal(attestation.createdBy, leadActor.id);

  const snapshot = await store.getSnapshot();
  // Distinguishable forever: lives in the attestation record, never among
  // witnessed attempts — and witness records carry no reconstruction marker.
  assert.equal(snapshot.integrationAttestations[attestation.id]?.provenance, "reconstructed-historical");
  assert.equal(snapshot.integrationAttempts[attestation.id], undefined);

  // Truth survives replay exactly.
  await store.close();
  const reopened = await openTestStore(t, deskDir);
  const replayed = await reopened.store.getSnapshot();
  assert.equal(replayed.integrationAttestations[attestation.id]?.integratedAt, "2026-11-25T09:30:00.000Z");
  assert.equal(replayed.assignments[assignment.id]?.status, "integrated");
});

test("backfill input refinement: reconstruction without commitSha, timestamps or evidence is impossible", () => {
  // The schema refinement is the guarantee that reconstructed history ALWAYS
  // carries structural truth links — a bare provenance label is never enough.
  const base = {
    queueItemId: "merge-queue-item-x",
    status: "succeeded" as const,
    gateEvidenceRefs: [evidence("gate", "gate")],
    error: null,
    commitSha: TEST_COMMIT_SHA,
    startedAt: "2026-11-25T09:00:00.000Z",
    finishedAt: "2026-11-25T09:30:00.000Z",
    provenance: "reconstructed-historical" as const,
  };
  assert.equal(IntegrationAttemptInputSchema.safeParse(base).success, true);
  assert.equal(IntegrationAttemptInputSchema.safeParse({ ...base, commitSha: undefined }).success, false);
  assert.equal(IntegrationAttemptInputSchema.safeParse({ ...base, startedAt: undefined }).success, false);
  assert.equal(IntegrationAttemptInputSchema.safeParse({ ...base, finishedAt: undefined }).success, false);
  assert.equal(IntegrationAttemptInputSchema.safeParse({ ...base, gateEvidenceRefs: [] }).success, false);
  // Witnessed-live records carry no such obligation — the refinement is scoped
  // to reconstruction exactly.
  const witnessed = { queueItemId: "merge-queue-item-x", status: "running" as const, gateEvidenceRefs: [], error: null };
  assert.equal(IntegrationAttemptInputSchema.safeParse(witnessed).success, true);
});

test("operator CLI: usage errors exit 1, honest attestation exits 0, refusal exits 2", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const { assignment, candidate, queueItem } = await seedAcceptedQueueItem(store);
  await store.close();

  // Usage class: missing required flags.
  const usage = runCli([deskDir, "--assignment", assignment.id]);
  assert.equal(usage.status, 1, `usage stdout=${usage.stdout} stderr=${usage.stderr}`);

  // Missing evidence is a usage-class refusal — reconstruction without evidence
  // is synthetic history and the operator must say so explicitly.
  const noEvidence = runCli([
    deskDir,
    "--assignment", assignment.id,
    "--candidate", candidate.id,
    "--revision", String(candidate.revision),
    "--lane", "main",
    "--commit-sha", TEST_COMMIT_SHA,
    "--integrated-at", "2026-11-25T09:30:00.000Z",
  ]);
  assert.equal(noEvidence.status, 1, `no-evidence stdout=${noEvidence.stdout} stderr=${noEvidence.stderr}`);

  // Honest invocation against the monument shape (genuine queue item): exit 0,
  // item completed truthfully with the TRUE timestamp.
  const honest = runCli([
    deskDir,
    "--assignment", assignment.id,
    "--candidate", candidate.id,
    "--revision", String(candidate.revision),
    "--lane", "main",
    "--commit-sha", TEST_COMMIT_SHA,
    "--integrated-at", "2026-11-25T09:30:00.000Z",
    "--queue-item-id", queueItem.id,
    "--evidence", "command:operator-git-show-328a720",
    "--note", "KI-01 reconciliation",
  ]);
  assert.equal(honest.status, 0, `honest stdout=${honest.stdout} stderr=${honest.stderr}`);
  assert.equal(honest.stdout.includes("reconstructed-historical"), true);

  // Refusal class: the same integration attested twice exits 2 with explanation.
  const duplicate = runCli([
    deskDir,
    "--assignment", assignment.id,
    "--candidate", candidate.id,
    "--revision", String(candidate.revision),
    "--lane", "main",
    "--commit-sha", TEST_COMMIT_SHA,
    "--integrated-at", "2026-11-25T09:30:00.000Z",
    "--evidence", "command:duplicate-attempt",
  ]);
  assert.equal(duplicate.status, 2, `duplicate stdout=${duplicate.stdout} stderr=${duplicate.stderr}`);
  assert.equal(duplicate.stderr.includes("refused"), true);

  // Post-state: the monument completed truthfully, non-vacuity pinned.
  const reopened = await openTestStore(t, deskDir);
  const snapshot = await reopened.store.getSnapshot();
  assert.equal(snapshot.mergeQueue[queueItem.id]?.status, "completed");
  assert.equal(snapshot.mergeQueue[queueItem.id]?.updatedAt, "2026-11-25T09:30:00.000Z");
  assert.equal(Object.keys(snapshot.integrationAttestations).length, 1);
  const only = Object.values(snapshot.integrationAttestations)[0];
  assert.equal(only?.commitSha, TEST_COMMIT_SHA);
  assert.equal(only?.provenance, "reconstructed-historical");
});
