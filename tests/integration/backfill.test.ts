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

// FIX-08 conversion note: pre-migration this test exercised the CLI end-to-end
// against a direct-open temp desk. Post-FIX-08 the CLI is daemon-mediated by
// design (KI-19) — its positive path requires a live daemon wire and is pinned
// non-vacuously at handler level in tests/plugin/rpc-handlers.test.ts (the
// exact same write path through the daemon's own store, convergence and
// conflicting-content refusal included). What remains pinned here is the CLI's
// own contract: argument discipline and exit-code mapping, both testable
// without a daemon. A disposable-daemon harness was considered and rejected —
// heavy machinery duplication for a thin transport wrapper.
test("operator CLI: usage errors exit 1, daemon-unreachable refusal exits 2 (FIX-08 daemon-mediated shape)", async (t) => {
  const repoRoot = await makeTempRepo(t);

  // Usage class: missing required flags.
  const usage = runCli([repoRoot, "--assignment", "assignment-x"]);
  assert.equal(usage.status, 1, `usage stdout=${usage.stdout} stderr=${usage.stderr}`);

  // Missing evidence is a usage-class refusal — reconstruction without evidence
  // is synthetic history and the operator must say so explicitly.
  const noEvidence = runCli([
    repoRoot,
    "--assignment", "assignment-x",
    "--candidate", "candidate-x",
    "--revision", "1",
    "--lane", "main",
    "--commit-sha", TEST_COMMIT_SHA,
    "--integrated-at", "2026-11-25T09:30:00.000Z",
  ]);
  assert.equal(noEvidence.status, 1, `no-evidence stdout=${noEvidence.stdout} stderr=${noEvidence.stderr}`);

  // Malformed commit-sha is usage-class — the operator contract is exact.
  const badSha = runCli([
    repoRoot,
    "--assignment", "assignment-x",
    "--candidate", "candidate-x",
    "--revision", "1",
    "--lane", "main",
    "--commit-sha", "not-a-sha",
    "--integrated-at", "2026-11-25T09:30:00.000Z",
    "--evidence", "command:operator-git-show",
  ]);
  assert.equal(badSha.status, 1, `bad-sha stdout=${badSha.stdout} stderr=${badSha.stderr}`);

  // Daemon-unreachable is a refusal-class exit 2 — the mediated path fails
  // closed, never silently falls back to direct-open.
  const unreachable = runCli([
    repoRoot,
    "--assignment", "assignment-x",
    "--candidate", "candidate-x",
    "--revision", "1",
    "--lane", "main",
    "--commit-sha", TEST_COMMIT_SHA,
    "--integrated-at", "2026-11-25T09:30:00.000Z",
    "--evidence", "command:operator-git-show",
    "--host", "127.0.0.1:1",
  ]);
  assert.equal(unreachable.status, 2, `unreachable stdout=${unreachable.stdout} stderr=${unreachable.stderr}`);
  assert.equal(/cannot connect|refused/i.test(unreachable.stderr), true, `stderr=${unreachable.stderr}`);
});
