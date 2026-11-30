import assert from "node:assert/strict";
import { access, appendFile, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes, DeskStore } from "../../server/desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { TEST_COMMIT_SHA, TEST_COMMIT_SHA_2, assignmentInput, deskDirFor, evidence, leadActor, makeClock, makeIdFactory, makeTempRepo, openTestStore, otherPeerActor, peerActor, reviewerActor, seedAcceptedQueueItem, supervisorActor } from "./test-helpers.ts";

async function assertDeskRejection(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof DeskError, true, `expected DeskError, got ${String(error)}`);
    assert.equal((error as DeskError).code, code);
    return true;
  });
}

async function readJsonLines(path: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(path, "utf8");
  if (text.length === 0) {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("handoff, candidate, review, verdict and integration enqueue persist through the event log", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const assignment = await store.createAssignment(leadActor, assignmentInput());
  assert.equal(assignment.status, "open");
  assert.equal(assignment.revision, 1);

  const handoff = await store.submitHandoff(peerActor, {
    assignmentId: assignment.id,
    type: "ready",
    summary: "Implementation is ready for independent review",
    evidenceRefs: [evidence("handoff-summary")],
    dependencyAssignmentId: null,
  });
  assert.equal(handoff.type, "ready");

  const candidate = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });
  assert.equal(candidate.revision, 1);
  assert.equal(candidate.assignmentRevision, 1);
  assert.equal(candidate.status, "active");

  const review = await store.submitReview(reviewerActor, {
    candidateId: candidate.id,
    verdict: "approve",
    findings: [],
    summary: "Exact candidate inspected",
  });
  assert.equal(review.candidateRevision, 1);

  const verdict = await store.recordVerdict(leadActor, {
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    decision: "accept",
    inspectionEvidenceRefs: [evidence("git-diff", "diff"), evidence("gate-output", "gate")],
    unresolvedUncertainty: null,
    summary: "Accepted after diff and evidence inspection",
  });
  assert.equal(verdict.decision, "accept");

  const queueItem = await store.enqueueIntegration(leadActor, {
    candidateId: candidate.id,
    lane: "main",
  });
  assert.equal(queueItem.position, 1);
  assert.equal(queueItem.status, "queued");

  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.assignments[assignment.id]?.status, "accepted");
  assert.equal(snapshot.assignments[assignment.id]?.candidateRev, 1);
  assert.equal(snapshot.candidates[candidate.id]?.status, "accepted");
  assert.equal(snapshot.reviews[review.id]?.verdict, "approve");
  assert.equal(snapshot.mergeQueue[queueItem.id]?.candidateId, candidate.id);
  assert.equal(snapshot.lastSequence, 6);

  const eventsPath = join(deskDir, "events.jsonl");
  const lines = await readJsonLines(eventsPath);
  assert.deepEqual(lines.map((line) => line.seq), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(lines.map((line) => line.type), [
    "assignment_created",
    "handoff_submitted",
    "candidate_registered",
    "review_submitted",
    "verdict_recorded",
    "integration_enqueued",
  ]);

  const ledger = JSON.parse(await readFile(join(deskDir, "ledger.json"), "utf8")) as { lastSequence: number };
  assert.equal(ledger.lastSequence, 6);

  const entries = await readdir(deskDir);
  for (const directory of ["assignments", "candidates", "reviews", "handoffs", "incidents", "integrations"]) {
    assert.equal(entries.includes(directory), true, `missing desk artifact directory ${directory}`);
  }
  assert.equal(entries.some((entry) => entry.endsWith(".tmp")), false, "atomic writes must not leak temp files");
});

test("concurrent mutations are serialized with contiguous deterministic sequence numbers", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const count = 24;
  const assignments = await Promise.all(
    Array.from({ length: count }, (_, index) =>
      store.createAssignment(
        leadActor,
        assignmentInput({
          title: `Concurrent assignment ${index}`,
          scope: { paths: [`scope-${index}/**`], worktree: `worktree ${index}` },
        }),
      ),
    ),
  );

  assert.equal(new Set(assignments.map((assignment) => assignment.id)).size, count);
  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.lastSequence, count);
  assert.equal(Object.keys(snapshot.assignments).length, count);

  const lines = await readJsonLines(join(deskDir, "events.jsonl"));
  assert.deepEqual(lines.map((line) => line.seq), Array.from({ length: count }, (_, index) => index + 1));

  const hashes = lines.map((line) => line.hash);
  assert.equal(new Set(hashes).size, count, "event hash chain entries must be unique");
  for (const [index, line] of lines.entries()) {
    assert.equal(line.prevHash, index === 0 ? null : hashes[index - 1]);
  }

  const ledger = JSON.parse(await readFile(join(deskDir, "ledger.json"), "utf8")) as { lastSequence: number };
  assert.equal(ledger.lastSequence, count);
});

test("restart recovery replays valid events and rebuilds a missing ledger", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const first = await openTestStore(t, deskDir);

  const assignment = await first.store.createAssignment(leadActor, assignmentInput());
  const candidate = await first.store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate")],
  });
  await first.store.close();

  await rm(join(deskDir, "ledger.json"), { force: true });
  const second = await openTestStore(t, deskDir);
  const snapshot = await second.store.getSnapshot();

  assert.equal(snapshot.lastSequence, 2);
  assert.equal(snapshot.assignments[assignment.id]?.title, assignment.title);
  assert.equal(snapshot.candidates[candidate.id]?.commitSha, TEST_COMMIT_SHA);

  const rebuiltLedger = JSON.parse(await readFile(join(deskDir, "ledger.json"), "utf8")) as { lastSequence: number };
  assert.equal(rebuiltLedger.lastSequence, 2);
});

test("corrupt JSONL fails closed with a quarantined backup and never silently resets", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  await store.createAssignment(leadActor, assignmentInput());
  await store.close();

  const eventsPath = join(deskDir, "events.jsonl");
  await appendFile(eventsPath, "this is not json\n", "utf8");

  await assertDeskRejection(
    DeskStore.open({ deskDir, clock: makeClock(), idFactory: makeIdFactory() }),
    DeskErrorCodes.CORRUPT_EVENT_LOG,
  );

  const original = await readFile(eventsPath, "utf8");
  assert.equal(original.includes("this is not json"), true, "corrupt source log must be preserved");
  const quarantineEntries = await readdir(join(deskDir, "quarantine"));
  assert.equal(quarantineEntries.some((entry) => entry.startsWith("events.jsonl.")), true);

  const backupText = await readFile(
    join(deskDir, "quarantine", quarantineEntries.find((entry) => entry.startsWith("events.jsonl.")) ?? ""),
    "utf8",
  );
  assert.equal(backupText, original);
});

test("a schema-valid tampered event fails closed on hash-chain validation", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  await store.createAssignment(leadActor, assignmentInput());
  await store.close();

  const eventsPath = join(deskDir, "events.jsonl");
  const line = (await readFile(eventsPath, "utf8")).trimEnd();
  const event = JSON.parse(line) as { payload: { assignment: { title: string } } };
  event.payload.assignment.title = "tampered without rehash authority";
  await writeFile(eventsPath, `${JSON.stringify(event)}\n`, "utf8");

  await assertDeskRejection(
    DeskStore.open({ deskDir, clock: makeClock(), idFactory: makeIdFactory() }),
    DeskErrorCodes.CORRUPT_EVENT_LOG,
  );
});

test("truncated JSONL fails closed instead of replaying a partial tail", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  await store.createAssignment(leadActor, assignmentInput());
  await store.close();

  const eventsPath = join(deskDir, "events.jsonl");
  const bytes = await readFile(eventsPath);
  await writeFile(eventsPath, bytes.subarray(0, bytes.length - 2));

  await assertDeskRejection(
    DeskStore.open({ deskDir, clock: makeClock(), idFactory: makeIdFactory() }),
    DeskErrorCodes.CORRUPT_EVENT_LOG,
  );
  const preserved = await readFile(eventsPath);
  assert.equal(preserved.length, bytes.length - 2);
  const quarantineEntries = await readdir(join(deskDir, "quarantine"));
  assert.equal(quarantineEntries.some((entry) => entry.startsWith("events.jsonl.")), true);
});

test("a newline-clean truncation is detected by ledger/event-head mismatch", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  await store.createAssignment(leadActor, assignmentInput({ title: "first" }));
  await store.createAssignment(leadActor, assignmentInput({ title: "second" }));
  await store.close();

  const eventsPath = join(deskDir, "events.jsonl");
  const text = await readFile(eventsPath, "utf8");
  const firstLine = text.split("\n")[0];
  await writeFile(eventsPath, `${firstLine}\n`, "utf8");

  await assertDeskRejection(
    DeskStore.open({ deskDir, clock: makeClock(), idFactory: makeIdFactory() }),
    DeskErrorCodes.CORRUPT_EVENT_LOG,
  );
});

test("corrupt ledger is quarantined and rebuilt from the valid event source of truth", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const first = await openTestStore(t, deskDir);
  const assignment = await first.store.createAssignment(leadActor, assignmentInput());
  await first.store.close();

  await writeFile(join(deskDir, "ledger.json"), "{not valid json", "utf8");
  const second = await openTestStore(t, deskDir);
  const snapshot = await second.store.getSnapshot();
  assert.equal(snapshot.assignments[assignment.id]?.id, assignment.id);

  const quarantineEntries = await readdir(join(deskDir, "quarantine"));
  assert.equal(quarantineEntries.some((entry) => entry.startsWith("ledger.json.")), true);
  const rebuilt = JSON.parse(await readFile(join(deskDir, "ledger.json"), "utf8")) as { lastSequence: number };
  assert.equal(rebuilt.lastSequence, 1);
});

test("schema-valid ledger content drift is quarantined before rebuild from events", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const first = await openTestStore(t, deskDir);
  const assignment = await first.store.createAssignment(leadActor, assignmentInput({ title: "event truth" }));
  await first.store.close();

  const ledgerPath = join(deskDir, "ledger.json");
  const drifted = JSON.parse(await readFile(ledgerPath, "utf8")) as {
    assignments: Record<string, { title: string }>;
  };
  drifted.assignments[assignment.id]!.title = "tampered ledger";
  await writeFile(ledgerPath, `${JSON.stringify(drifted)}\n`, "utf8");

  const second = await openTestStore(t, deskDir);
  const snapshot = await second.store.getSnapshot();
  assert.equal(snapshot.assignments[assignment.id]?.title, "event truth");
  const quarantineEntries = await readdir(join(deskDir, "quarantine"));
  assert.equal(quarantineEntries.some((entry) => entry.startsWith("ledger.json.")), true);
});

test("explicit undefined optional input properties are canonicalized as absent before hashing", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const input = assignmentInput();
  Object.defineProperty(input.scope, "worktree", { value: undefined, enumerable: true, writable: true });

  const assignment = await store.createAssignment(leadActor, input);
  assert.equal("worktree" in assignment.scope, false);
  assert.equal((await store.getSnapshot()).lastSequence, 1);
  const lines = await readJsonLines(join(deskDir, "events.jsonl"));
  assert.equal(lines.length, 1);
});

test("malformed mutation input fails schema validation before any event is appended", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  await assertDeskRejection(
    store.createAssignment(leadActor, assignmentInput({ acceptance: [] })),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );
  assert.equal((await store.getSnapshot()).lastSequence, 0);

  let eventsText = "";
  try {
    eventsText = await readFile(join(deskDir, "events.jsonl"), "utf8");
  } catch {
    eventsText = "";
  }
  assert.equal(eventsText, "");
});

test("role authority is enforced by mutations: supervisor cannot mutate, peer cannot verdict, self-review is rejected", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  await assertDeskRejection(
    store.createAssignment(supervisorActor, assignmentInput()),
    DeskErrorCodes.AUTHORITY_LEAD_REQUIRED,
  );

  const assignment = await store.createAssignment(leadActor, assignmentInput());
  const candidate = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });
  const sequenceBeforeRejections = (await store.getSnapshot()).lastSequence;

  await assertDeskRejection(
    store.submitReview({ ...peerActor, reviewerFor: [assignment.id] }, {
      candidateId: candidate.id,
      verdict: "approve",
      findings: [],
      summary: "Attempted self-review",
    }),
    DeskErrorCodes.SELF_REVIEW_FORBIDDEN,
  );

  await assertDeskRejection(
    store.recordVerdict(peerActor, {
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      decision: "accept",
      inspectionEvidenceRefs: [evidence("diff", "diff")],
      unresolvedUncertainty: null,
      summary: "Peer cannot accept",
    }),
    DeskErrorCodes.AUTHORITY_LEAD_REQUIRED,
  );

  await assertDeskRejection(
    store.enqueueIntegration(peerActor, { candidateId: candidate.id, lane: "main" }),
    DeskErrorCodes.AUTHORITY_LEAD_REQUIRED,
  );

  assert.equal((await store.getSnapshot()).lastSequence, sequenceBeforeRejections);
});

test("candidate registration follows the Lead/owner-Peer ownership rule", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const assignment = await store.createAssignment(leadActor, assignmentInput());

  await assertDeskRejection(
    store.registerCandidate(otherPeerActor, {
      assignmentId: assignment.id,
      worktree: "other worktree",
      commitSha: TEST_COMMIT_SHA,
      evidenceRefs: [evidence("candidate-test-output")],
    }),
    DeskErrorCodes.AUTHORITY_OWNER_REQUIRED,
  );

  const leadCandidate = await store.registerCandidate(leadActor, {
    assignmentId: assignment.id,
    worktree: "lead worktree",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });
  assert.equal(leadCandidate.createdBy, leadActor.id);
});

test("material assignment updates invalidate active candidates and stale candidates reject review and verdict", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const assignment = await store.createAssignment(leadActor, assignmentInput());
  const candidate = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });

  const updated = await store.updateAssignment(leadActor, assignment.id, {
    scope: { paths: ["changed/**"], worktree: "worktree with spaces" },
  });
  assert.equal(updated.revision, 2);

  let snapshot = await store.getSnapshot();
  assert.equal(snapshot.candidates[candidate.id]?.status, "stale");
  assert.equal(snapshot.candidates[candidate.id]?.invalidationReason, "assignment_revision_changed");

  await assertDeskRejection(
    store.submitReview(reviewerActor, {
      candidateId: candidate.id,
      verdict: "approve",
      findings: [],
      summary: "Stale review attempt",
    }),
    DeskErrorCodes.CANDIDATE_STALE,
  );

  await assertDeskRejection(
    store.recordVerdict(leadActor, {
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      decision: "accept",
      inspectionEvidenceRefs: [evidence("diff", "diff")],
      unresolvedUncertainty: null,
      summary: "Stale verdict attempt",
    }),
    DeskErrorCodes.CANDIDATE_STALE,
  );

  const replacement = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA_2,
    evidenceRefs: [evidence("replacement")],
  });
  assert.equal(replacement.revision, 2);
  assert.equal(replacement.assignmentRevision, 2);
  snapshot = await store.getSnapshot();
  assert.equal(snapshot.candidates[replacement.id]?.status, "active");
});

test("manual candidate invalidation returns the committed stale candidate state", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  const assignment = await store.createAssignment(leadActor, assignmentInput());
  const candidate = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: "worktree with spaces",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });

  const invalidated = await store.invalidateCandidate(leadActor, candidate.id, "manual_lead_invalidation");
  assert.equal(invalidated.status, "stale");
  assert.equal(invalidated.invalidationReason, "manual_lead_invalidation");
  assert.notEqual(invalidated.invalidatedAt, null);

  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.candidates[candidate.id]?.status, "stale");
});

test("dependency reopen invalidates downstream active candidates", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const dependency = await store.createAssignment(leadActor, assignmentInput({ title: "dependency" }));
  const dependent = await store.createAssignment(
    leadActor,
    assignmentInput({ title: "dependent", dependencies: [dependency.id] }),
  );
  const dependentCandidate = await store.registerCandidate(peerActor, {
    assignmentId: dependent.id,
    worktree: "dependent worktree",
    commitSha: TEST_COMMIT_SHA,
    evidenceRefs: [evidence("candidate-test-output")],
  });

  await store.submitHandoff(peerActor, {
    assignmentId: dependency.id,
    type: "reopen",
    summary: "Dependency must be reworked",
    evidenceRefs: [evidence("reopen")],
    dependencyAssignmentId: null,
  });

  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.candidates[dependentCandidate.id]?.status, "stale");
  assert.equal(snapshot.candidates[dependentCandidate.id]?.invalidationReason, `dependency_reopened:${dependency.id}`);
});

test("concurrent integration enqueue is deterministic FIFO per lane", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const candidates = [];
  for (let index = 0; index < 6; index += 1) {
    const assignment = await store.createAssignment(leadActor, assignmentInput({ title: `queue ${index}` }));
    const candidate = await store.registerCandidate(peerActor, {
      assignmentId: assignment.id,
      worktree: `worktree ${index}`,
      commitSha: TEST_COMMIT_SHA,
      evidenceRefs: [evidence("candidate-test-output")],
    });
    await store.recordVerdict(leadActor, {
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      decision: "accept",
      inspectionEvidenceRefs: [evidence(`diff ${index}`, "diff")],
      unresolvedUncertainty: null,
      summary: "Accepted",
    });
    candidates.push(candidate);
  }

  const items = await Promise.all(
    candidates.map((candidate) => store.enqueueIntegration(leadActor, { candidateId: candidate.id, lane: "main" })),
  );
  assert.deepEqual(items.map((item) => item.position), [1, 2, 3, 4, 5, 6]);

  const snapshot = await store.getSnapshot();
  const positions = Object.values(snapshot.mergeQueue)
    .filter((item) => item.lane === "main")
    .map((item) => item.position)
    .sort((a, b) => a - b);
  assert.deepEqual(positions, [1, 2, 3, 4, 5, 6]);
});

test("Windows paths with spaces work and a case-variant second writer is rejected", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows case-insensitive path collision check");
    return;
  }

  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  await store.createAssignment(leadActor, assignmentInput());

  await access(join(deskDir, "events.jsonl"));
  const caseVariant = deskDir.replace("repo root with spaces", "RePo RoOt WiTh SpAcEs");
  assert.notEqual(caseVariant, deskDir);
  await assertDeskRejection(
    DeskStore.open({ deskDir: caseVariant, clock: makeClock(), idFactory: makeIdFactory() }),
    DeskErrorCodes.STORE_ALREADY_OPEN,
  );
});

test("KI-16b split-brain regression: 8.3-aliased and long-form paths yield exactly one DeskStore", async (t) => {
  if (process.platform !== "win32") {
    t.skip("8.3 aliasing is a win32 defect class");
    return;
  }
  const repoRoot = await makeTempRepo(t);
  const shortFormRoot = repoRoot; // mkdtemp under tmpdir() is 8.3-aliased on this machine class
  const { realpathSync } = await import("node:fs");
  const longFormRoot = realpathSync.native(repoRoot).replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");

  const shortDesk = deskDirFor(shortFormRoot);
  const longDesk = deskDirFor(longFormRoot);

  const first = await DeskStore.open({ deskDir: shortDesk, clock: makeClock(), idFactory: makeIdFactory() });
  t.after(async () => {
    await first.close().catch(() => undefined);
  });

  if (shortDesk !== longDesk) {
    // Aliasing present: the long-form open of the same physical desk must bind
    // to the same store slot — a second instance would fork sequence/hash and
    // brick the desk with SLP_DESK_CORRUPT_EVENT_LOG.
    await assertDeskRejection(
      DeskStore.open({ deskDir: longDesk, clock: makeClock(), idFactory: makeIdFactory() }),
      DeskErrorCodes.STORE_ALREADY_OPEN,
    );
  }

  // Sequence continuity proof through the single physical store: writes via the
  // aliased handle land in one coherent event log readable from either form.
  const assignment = await first.createAssignment(leadActor, assignmentInput());
  assert.equal(assignment.revision, 1);
  const eventsPath = join(longDesk, "events.jsonl");
  await access(eventsPath);
  const lines = await readJsonLines(eventsPath);
  assert.ok(lines.length > 0, "single physical event log must be readable through the long-form path");
});

// FIX-06 (KI-18): tail revalidation under the held write lock — the append path
// refuses typed when the in-memory tip diverges from the on-disk tail.
test("post-surgery divergence: a live store refuses its next mutation typed, and nothing lands", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);
  await store.createAssignment(leadActor, assignmentInput({ title: "first" }));
  await store.createAssignment(leadActor, assignmentInput({ title: "second" }));

  // Operator-surgery shape exactly: the log is externally rewritten while this
  // store lives — truncate away the final event byte-exact.
  const eventsPath = join(deskDir, "events.jsonl");
  const before = await readFile(eventsPath);
  const text = before.toString("utf8");
  const lines = text.split("\n").filter((line) => line.length > 0);
  assert.equal(lines.length, 2, "fixture sanity: two committed events");
  const truncated = `${lines[0]}\n`;
  await writeFile(eventsPath, truncated, "utf8");

  const refusal = await store.createAssignment(leadActor, assignmentInput({ title: "must not land" })).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(refusal instanceof DeskError, `expected DeskError, got ${String(refusal)}`);
  assert.equal((refusal as DeskError).code, DeskErrorCodes.STALE_STORE_STATE);
  const details = (refusal as DeskError).details as { inMemoryTip: { seq: number }; onDiskTip: { seq?: number; status: string }; recovery: string };
  assert.equal(details.inMemoryTip.seq, 2, "refusal carries the in-memory tip for diagnosis");
  assert.equal(details.onDiskTip.status, "ok");
  assert.equal(typeof details.recovery, "string");

  // The refusal is total: nothing appended, no fork, no partial write.
  const afterText = (await readFile(eventsPath)).toString("utf8");
  assert.equal(afterText, truncated, "the refused mutation must not append a single byte");
});

test("readEventLogTailTip correctness: empty, single-line, multi-line, giant-line expansion, torn and unparseable tails", async (t) => {
  const { readEventLogTailTip } = await import("../../server/desk/store.ts");
  const repoRoot = await makeTempRepo(t);
  const target = join(repoRoot, "tail-log.jsonl");

  // Missing file reads as empty — pre-first-write state.
  assert.deepEqual(await readEventLogTailTip(target), { status: "empty" });

  // Empty file reads as empty.
  await writeFile(target, "", "utf8");
  assert.deepEqual(await readEventLogTailTip(target), { status: "empty" });

  // Single-line log: the one event is the tip.
  const one = JSON.stringify({ seq: 1, hash: "aaa" });
  await writeFile(target, `${one}\n`, "utf8");
  assert.deepEqual(await readEventLogTailTip(target), { status: "ok", seq: 1, hash: "aaa" });

  // Multi-line: exactly the final line is the tip, earlier lines irrelevant.
  await writeFile(target, `${one}\n${JSON.stringify({ seq: 2, hash: "bbb" })}\n${JSON.stringify({ seq: 3, hash: "ccc" })}\n`, "utf8");
  assert.deepEqual(await readEventLogTailTip(target), { status: "ok", seq: 3, hash: "ccc" });

  // Giant final line — far beyond the 16KB initial window: expansion must still
  // capture it complete. This pins the correctness property, not the constant.
  const giantPayload = "g".repeat(128 * 1024);
  await writeFile(target, `${one}\n${JSON.stringify({ seq: 2, hash: "giant", payload: giantPayload })}\n`, "utf8");
  assert.deepEqual(await readEventLogTailTip(target), { status: "ok", seq: 2, hash: "giant" });

  // Torn tail — content after the final newline (crash-mid-write shape).
  await writeFile(target, `${one}\n{"seq":2,"hash":"par`, "utf8");
  const torn = await readEventLogTailTip(target);
  assert.equal(torn.status, "unparseable");

  // Syntactically complete but schema-invalid final line.
  await writeFile(target, `${one}\nnot json at all\n`, "utf8");
  const bad = await readEventLogTailTip(target);
  assert.equal(bad.status, "unparseable");
});

// CW-01: integration-attempt timestamps are structurally truthful. Validation
// uses the store clock — a fixed clock makes the exact recording instant
// deterministic, so equality/past/future are pinned without wall-clock flakiness.
test("integration-attempt future-dating is refused before append; equality, ordering and past reconstruction stay truthful", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const recordingNow = "2026-06-01T12:00:00.000Z";
  const fixedClock = () => recordingNow;
  const store = await DeskStore.open({ deskDir, clock: fixedClock, idFactory: makeIdFactory() });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });

  const past = "2026-06-01T11:00:00.000Z";
  const pastLater = "2026-06-01T11:30:00.000Z";
  const future = "2026-06-01T13:00:00.000Z";
  const futureLater = "2026-06-01T13:30:00.000Z";

  // --- Rejection direction, all against the first item: nothing may land. ---
  const first = await seedAcceptedQueueItem(store);
  const sequenceAfterSeed = (await store.getSnapshot()).lastSequence;

  // Running attempt with a future start — in-flight markers are not future truth.
  await assertDeskRejection(
    store.recordIntegrationAttempt(leadActor, {
      queueItemId: first.queueItem.id,
      status: "running",
      gateEvidenceRefs: [evidence("gate", "gate")],
      error: null,
      startedAt: future,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  // Future-dated finishedAt on a terminal outcome.
  await assertDeskRejection(
    store.recordIntegrationAttempt(leadActor, {
      queueItemId: first.queueItem.id,
      status: "succeeded",
      gateEvidenceRefs: [evidence("gate", "gate")],
      error: null,
      commitSha: TEST_COMMIT_SHA,
      startedAt: past,
      finishedAt: future,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  // Future-dated startedAt on a terminal outcome.
  await assertDeskRejection(
    store.recordIntegrationAttempt(leadActor, {
      queueItemId: first.queueItem.id,
      status: "succeeded",
      gateEvidenceRefs: [evidence("gate", "gate")],
      error: null,
      commitSha: TEST_COMMIT_SHA,
      startedAt: future,
      finishedAt: futureLater,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  // finishedAt preceding startedAt remains invalid — both in the past, so the
  // refusal is isolated to the ordering rule, never the future-dating rule.
  await assertDeskRejection(
    store.recordIntegrationAttempt(leadActor, {
      queueItemId: first.queueItem.id,
      status: "succeeded",
      gateEvidenceRefs: [evidence("gate", "gate")],
      error: null,
      commitSha: TEST_COMMIT_SHA,
      startedAt: pastLater,
      finishedAt: past,
    }),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  // The rejections are total: no sequence advance, no attempt recorded.
  assert.equal((await store.getSnapshot()).lastSequence, sequenceAfterSeed, "refused future-dated inputs must never append");
  assert.equal((await store.getSnapshot()).mergeQueue[first.queueItem.id]?.attemptIds.length, 0, "no attempt may be recorded by a refusal");
  assert.equal((await store.getSnapshot()).mergeQueue[first.queueItem.id]?.status, "queued");

  // --- Equality direction: timestamps exactly at the recording instant are valid. ---
  const second = await seedAcceptedQueueItem(store);
  const running = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: second.queueItem.id,
    status: "running",
    gateEvidenceRefs: [evidence("gate", "gate")],
    error: null,
    startedAt: recordingNow,
  });
  assert.equal(running.startedAt, recordingNow, "equality with the recording time is witnessed truth, not future-dating");
  assert.equal(running.finishedAt, null);

  const completed = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: second.queueItem.id,
    status: "succeeded",
    gateEvidenceRefs: [evidence("gate", "gate")],
    error: null,
    commitSha: TEST_COMMIT_SHA,
    startedAt: recordingNow,
    finishedAt: recordingNow,
  });
  assert.equal(completed.finishedAt, recordingNow, "finishedAt equality with the recording time is valid");

  // --- Past direction: witnessed-live explicit past startedAt lands exactly. ---
  const third = await seedAcceptedQueueItem(store);
  const witnessed = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: third.queueItem.id,
    status: "running",
    gateEvidenceRefs: [evidence("gate", "gate")],
    error: null,
    startedAt: past,
  });
  assert.equal(witnessed.startedAt, past, "an explicit past start is recorded exactly, never rewritten to now");

  // --- Reconstruction direction: reconstructed-historical past timestamps remain valid. ---
  const fourth = await seedAcceptedQueueItem(store);
  const reconstructed = await store.recordIntegrationAttempt(leadActor, {
    queueItemId: fourth.queueItem.id,
    status: "succeeded",
    gateEvidenceRefs: [evidence("operator-git-log", "command")],
    error: null,
    commitSha: TEST_COMMIT_SHA,
    startedAt: past,
    finishedAt: pastLater,
    provenance: "reconstructed-historical",
  });
  assert.equal(reconstructed.startedAt, past);
  assert.equal(reconstructed.finishedAt, pastLater);
  assert.equal(reconstructed.provenance, "reconstructed-historical");
});

// ---------------------------------------------------------------------------
// WS5-01b declaration pins (spec item 3/e): structured declaration mutations.
// ---------------------------------------------------------------------------

test("human-needed and dependency declarations persist through the event log with exact shape", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  const assignment = await store.createAssignment(leadActor, assignmentInput());

  const humanNeeded = await store.declareHumanNeeded(leadActor, {
    summary: "the integration order needs a Human decision between options A and B",
    evidenceRefs: [evidence("activity")],
  });
  assert.equal(humanNeeded.declaredBy, leadActor.id);
  assert.equal(typeof humanNeeded.createdAt, "string");

  const dependency = await store.declareDependency(peerActor, {
    summary: "the merge depends on the schema decision landing first",
    evidenceRefs: [],
    dependencyAssignmentId: assignment.id,
  });
  assert.equal(dependency.dependencyAssignmentId, assignment.id);
  assert.equal(dependency.declaredBy, peerActor.id);

  const events = await readJsonLines(join(deskDir, "events.jsonl"));
  const humanEvent = events.find((event) => event.type === "human_needed_declared") as { payload: { declaration: { summary: string } } };
  assert.notEqual(humanEvent, undefined, "the declaration is a hash-chained desk event");
  assert.equal(humanEvent.payload.declaration.summary, "the integration order needs a Human decision between options A and B");
  const depEvent = events.find((event) => event.type === "dependency_declared");
  assert.notEqual(depEvent, undefined, "the dependency declaration is a hash-chained desk event");
});

test("declaration authority: supervisor is a typed refusal, lead and peer both declare", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  await assertDeskRejection(
    store.declareHumanNeeded(supervisorActor, { summary: "the watcher must never declare", evidenceRefs: [] }),
    DeskErrorCodes.AUTHORITY_LEAD_REQUIRED,
  );
  await assertDeskRejection(
    store.declareDependency(supervisorActor, { summary: "x", evidenceRefs: [], dependencyAssignmentId: null }),
    DeskErrorCodes.AUTHORITY_LEAD_REQUIRED,
  );

  const asLead = await store.declareHumanNeeded(leadActor, { summary: "lead judgment", evidenceRefs: [] });
  const asPeer = await store.declareHumanNeeded(peerActor, { summary: "peer judgment", evidenceRefs: [] });
  assert.notEqual(asLead.id, asPeer.id, "both authorities declare independently");
});

test("dependency declaration requires an existing dependency assignment; strict input rejects extras", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const { store } = await openTestStore(t, deskDir);

  await assertDeskRejection(
    store.declareDependency(leadActor, { summary: "dangling reference", evidenceRefs: [], dependencyAssignmentId: "assignment-does-not-exist" }),
    DeskErrorCodes.ASSIGNMENT_NOT_FOUND,
  );
  await assertDeskRejection(
    store.declareHumanNeeded(leadActor, { summary: "extra keys", evidenceRefs: [], authority: "lead" } as never),
    DeskErrorCodes.SCHEMA_VALIDATION_FAILED,
  );

  const nullable = await store.declareDependency(leadActor, { summary: "no specific target", evidenceRefs: [], dependencyAssignmentId: null });
  assert.equal(nullable.dependencyAssignmentId, null, "null is an honest open reference");
});
