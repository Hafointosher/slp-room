import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { AssignmentCreateInput, DeskActor, EvidenceRef } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskStore } from "../../server/desk/index.ts";

export const TEST_COMMIT_SHA = "a".repeat(40);
export const TEST_COMMIT_SHA_2 = "c".repeat(40);
export const TEST_SNAPSHOT_SHA = "b".repeat(64);

export const leadActor: DeskActor = { id: "lead-1", role: "lead" };
export const peerActor: DeskActor = { id: "peer-1", role: "peer" };
export const otherPeerActor: DeskActor = { id: "peer-2", role: "peer" };
export const reviewerActor: DeskActor = { id: "reviewer-1", role: "reviewer" };
export const supervisorActor: DeskActor = { id: "supervisor-1", role: "supervisor" };

export function evidence(ref: string, kind: EvidenceRef["kind"] = "test"): EvidenceRef {
  return { kind, ref };
}

export function makeClock(startIso = "2026-01-01T00:00:00.000Z"): () => string {
  const start = Date.parse(startIso);
  let tick = 0;
  return () => {
    const value = new Date(start + tick * 1000).toISOString();
    tick += 1;
    return value;
  };
}

export function makeIdFactory(): (kind: string) => string {
  const counters = new Map<string, number>();
  return (kind: string) => {
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    return `${kind}-${String(next).padStart(3, "0")}`;
  };
}

async function rmWindowsRetry(root: string): Promise<void> {
  const retryable = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      if (!retryable.has((error as NodeJS.ErrnoException).code ?? "")) break;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
  throw lastError;
}

export async function makeTempRepo(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "slp room desk-"));
  t.after(async () => {
    await rmWindowsRetry(root);
  });
  return root;
}

export function deskDirFor(repoRoot: string): string {
  return join(repoRoot, "repo root with spaces", ".paseo-slp", "desk");
}

export async function openTestStore(
  t: TestContext,
  deskDir: string,
): Promise<{ store: DeskStore; clock: () => string; ids: (kind: string) => string }> {
  const clock = makeClock();
  const ids = makeIdFactory();
  const store = await DeskStore.open({ deskDir, clock, idFactory: ids });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return { store, clock, ids };
}

export function assignmentInput(overrides: Partial<AssignmentCreateInput> = {}): AssignmentCreateInput {
  return {
    title: "Implement scoped change",
    goal: "Produce a reviewed implementation candidate",
    acceptance: ["Tests pass", "Scope is preserved"],
    scope: { paths: ["src/**"], worktree: "worktree with spaces" },
    owner: { agentId: peerActor.id, role: "peer" },
    dependencies: [],
    ...overrides,
  };
}

// FIX-04: shared fixture chain — assignment → handoff → candidate → review →
// accept verdict → enqueued queue item. Mirrors the production truth path so
// semantic pins exercise realistic state, never synthetic shortcuts.
export async function seedAcceptedQueueItem(store: DeskStore, lane = "main") {
  const assignment = await store.createAssignment(leadActor, assignmentInput());
  await store.submitHandoff(peerActor, {
    assignmentId: assignment.id,
    type: "ready",
    summary: "Implementation is ready for independent review",
    evidenceRefs: [evidence("handoff-summary")],
    dependencyAssignmentId: null,
  });
  const candidate = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });
  await store.submitReview(reviewerActor, {
    candidateId: candidate.id,
    verdict: "approve",
    findings: [],
    summary: "Exact candidate inspected",
  });
  await store.recordVerdict(leadActor, {
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    decision: "accept",
    inspectionEvidenceRefs: [evidence("git-diff", "diff"), evidence("gate-output", "gate")],
    unresolvedUncertainty: null,
    summary: "Accepted after diff and evidence inspection",
  });
  const queueItem = await store.enqueueIntegration(leadActor, { candidateId: candidate.id, lane });
  return { assignment, candidate, queueItem };
}
