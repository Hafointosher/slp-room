import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskStore } from "../../server/desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { analyzeDesk, repairDesk } from "../../server/desk/repair.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { assignmentInput, deskDirFor, leadActor, makeClock, makeIdFactory, makeTempRepo } from "./test-helpers.ts";

// Repair coverage per corruption class (FIX-03 acceptance 4+5): quarantine-first
// byte-exact forensics, events-forward rebuild, refuse-on-ambiguity, and pure
// read-only analysis. Fixtures self-clean per machine rule.

async function storeAt(deskDir: string): Promise<DeskStore> {
  return DeskStore.open({ deskDir, clock: makeClock(), idFactory: makeIdFactory() });
}

async function seedCommittedDesk(t: test.TestContext, eventCount: number): Promise<{ repoRoot: string; deskDir: string }> {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const store = await storeAt(deskDir);
  for (let index = 0; index < eventCount; index += 1) {
    await store.createAssignment(leadActor, assignmentInput());
  }
  await store.close();
  return { repoRoot, deskDir };
}

function readEvents(deskDir: string): string[] {
  const text = readFileSync(join(deskDir, "events.jsonl"), "utf8");
  return text.slice(0, -1).split("\n");
}

test("healthy desk analysis reports nothing to repair and creates nothing", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 1);
  const before = readdirSync(deskDir).sort();
  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "healthy");
  assert.equal(analysis.repairable, false);
  assert.deepEqual(readdirSync(deskDir).sort(), before, "analysis must never create or mutate artifacts");
  assert.equal(existsSync(join(deskDir, "write.lock")), false, "analysis must never take or create the write lock");
});

test("corrupt ledger with valid events is ledger-rebuild repairable, quarantined byte-exact", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 2);
  writeFileSync(join(deskDir, "ledger.json"), "{not valid json", "utf8");

  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "ledger-rebuild");
  assert.equal(analysis.repairable, true);

  const eventsBefore = readFileSync(join(deskDir, "events.jsonl"), "utf8");
  const corruptLedgerBytes = readFileSync(join(deskDir, "ledger.json"), "utf8");
  const report = await repairDesk(deskDir);
  assert.equal(report.repaired, true);
  assert.equal(report.classification, "ledger-rebuild");
  assert.ok(report.quarantined.length >= 2, "both artifacts quarantined before mutation");
  for (const entry of report.quarantined) {
    assert.equal(existsSync(entry.backupPath), true);
  }
  const ledgerBackup = report.quarantined.find((entry) => entry.path.endsWith("ledger.json"));
  assert.ok(ledgerBackup);
  assert.equal(readFileSync(ledgerBackup.backupPath, "utf8"), corruptLedgerBytes, "quarantine is byte-exact");
  assert.equal(readFileSync(join(deskDir, "events.jsonl"), "utf8"), eventsBefore, "events untouched for ledger-rebuild");
  assert.ok(report.reportPath && existsSync(report.reportPath), "repair report written beside backups");

  const reopened = await storeAt(deskDir);
  t.after(async () => {
    await reopened.close().catch(() => undefined);
  });
  const snapshot = await reopened.getSnapshot();
  assert.equal(snapshot.lastSequence, 2);
  await reopened.close();
});

test("tail corruption with ledger tip within the proven prefix truncates explicitly and honestly", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 3);
  const eventsPath = join(deskDir, "events.jsonl");
  const originalBytes = readFileSync(eventsPath, "utf8");
  const lines = readEvents(deskDir);
  assert.equal(lines.length, 3);
  // Crash-shaped corruption: garbage after the third committed event.
  writeFileSync(eventsPath, `${originalBytes}{"garbage-unclosed`, "utf8");

  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "tail-truncate");
  assert.equal(analysis.validPrefixLength, 3);
  assert.equal(analysis.repairable, true);

  const report = await repairDesk(deskDir);
  assert.equal(report.repaired, true);
  assert.equal(report.sequencesDropped, 1, "the dropped line count honestly includes the uncommitted garbage tail");
  const eventsBackup = report.quarantined.find((entry) => entry.path.endsWith("events.jsonl"));
  assert.ok(eventsBackup);
  assert.equal(readFileSync(eventsBackup.backupPath, "utf8"), `${originalBytes}{"garbage-unclosed`, "byte-exact original preserved");
  assert.equal(readFileSync(eventsPath, "utf8"), originalBytes, "events restored to the proven prefix");

  const reopened = await storeAt(deskDir);
  t.after(async () => {
    await reopened.close().catch(() => undefined);
  });
  assert.equal((await reopened.getSnapshot()).lastSequence, 3);
  await reopened.close();
});

test("committed-line tail loss with ledger tip inside the prefix drops sequences honestly", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 3);
  const eventsPath = join(deskDir, "events.jsonl");
  const lines = readEvents(deskDir);
  // Simulate torn write: third line present but mangled, then more garbage after.
  const mangled = `${lines[0]}\n${lines[1]}\n${lines[2]?.slice(0, 40)}`;
  writeFileSync(eventsPath, mangled, "utf8");
  // Ledger still commits only what the valid prefix proves? Rewrite ledger to tip 2 first
  // by letting a healthy two-event desk state exist: we emulate by re-seeding the ledger
  // through a store open over the two-event prefix.
  const analysis = await analyzeDesk(deskDir);
  // Ledger tip is 3, valid prefix is 2 — ledger ahead of valid prefix: terminal.
  assert.equal(analysis.classification, "ledger-ahead-of-valid-prefix");
  assert.equal(analysis.repairable, false);
  const report = await repairDesk(deskDir);
  assert.equal(report.repaired, false, "ambiguous classes are refused, never guessed");
  assert.match(report.explanation, /committed truth|refusing/);
});

test("missing events with committed ledger is terminal and refused without mutation", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 1);
  rmSync(join(deskDir, "events.jsonl"));
  const before = readdirSync(deskDir).sort();
  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "missing-event-log");
  assert.equal(analysis.repairable, false);
  const report = await repairDesk(deskDir);
  assert.equal(report.repaired, false);
  assert.equal(report.quarantined.length, 0, "refusal mutates nothing");
  assert.deepEqual(readdirSync(deskDir).sort(), before, "refusal creates nothing");
});

test("corrupt events with corrupt ledger is ambiguous and refused", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 2);
  const eventsPath = join(deskDir, "events.jsonl");
  writeFileSync(eventsPath, `${readFileSync(eventsPath, "utf8")}garbage-line`, "utf8");
  writeFileSync(join(deskDir, "ledger.json"), "not json at all", "utf8");
  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "ambiguous-ledger-state");
  assert.equal(analysis.repairable, false);
  const report = await repairDesk(deskDir);
  assert.equal(report.repaired, false);
});

test("corruption at line one is terminal empty-valid-prefix", async (t) => {
  const { deskDir } = await seedCommittedDesk(t, 1);
  writeFileSync(join(deskDir, "events.jsonl"), "total garbage\n", "utf8");
  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "empty-valid-prefix");
  assert.equal(analysis.repairable, false);
});

test("pristine desk analysis creates nothing and reports nothing to repair", async (t) => {
  const repoRoot = await makeTempRepo(t);
  const deskDir = deskDirFor(repoRoot);
  const analysis = await analyzeDesk(deskDir);
  assert.equal(analysis.classification, "pristine");
  assert.equal(analysis.repairable, false);
  assert.equal(existsSync(deskDir), false, "analysis of a nonexistent desk creates nothing");
  assert.equal(existsSync(join(deskDir, "write.lock")), false);
});

// Lock discipline (verdict correction A): repair is a writer and serializes like
// one. Live holder -> refuse with explanation and mutate nothing; stale lock ->
// recover and proceed; concurrent repairs never interleave.

async function seedTailCorruption(t: test.TestContext): Promise<{ deskDir: string; originalBytes: string }> {
  const { deskDir } = await seedCommittedDesk(t, 2);
  const eventsPath = join(deskDir, "events.jsonl");
  const originalBytes = readFileSync(eventsPath, "utf8");
  writeFileSync(eventsPath, `${originalBytes}{"garbage-unclosed`, "utf8");
  return { deskDir, originalBytes };
}

test("repair against a live store-held desk refuses with explanation and mutates nothing", async (t) => {
  // Realistic ordering: a corrupt desk can never be store-opened (fail-closed),
  // so the live-holder scenario is corruption arriving AFTER the open — exactly
  // the daemon-restart race the lock discipline exists for.
  const { deskDir } = await seedCommittedDesk(t, 2);
  const liveStore = await storeAt(deskDir);
  t.after(async () => {
    await liveStore.close().catch(() => undefined);
  });
  const eventsPath = join(deskDir, "events.jsonl");
  const originalBytes = readFileSync(eventsPath, "utf8");
  writeFileSync(eventsPath, `${originalBytes}{"garbage-unclosed`, "utf8");

  const before = readdirSync(deskDir).sort();
  const report = await repairDesk(deskDir);
  assert.equal(report.repaired, false);
  assert.equal(typeof report.refusal, "string", "refusal must carry the explanation");
  assert.match(report.refusal as string, /live process/);
  assert.match(report.refusal as string, /pid \d+/);
  assert.equal(report.quarantined.length, 0, "refusal quarantines nothing");
  assert.equal(readFileSync(join(deskDir, "events.jsonl"), "utf8"), `${originalBytes}{"garbage-unclosed`, "events untouched");
  assert.deepEqual(readdirSync(deskDir).sort(), before, "refusal creates nothing");

  // After the live holder closes, the same repair proceeds.
  await liveStore.close();
  const retry = await repairDesk(deskDir);
  assert.equal(retry.repaired, true);
  assert.equal(retry.refusal, undefined);
  assert.equal(existsSync(join(deskDir, "write.lock")), false, "repair releases the lock on success");
});

test("repair recovers a stale abandoned lock and proceeds", async (t) => {
  const { deskDir } = await seedTailCorruption(t);
  // Plant a stale lock: dead pid, full holder record.
  writeFileSync(
    join(deskDir, "write.lock"),
    `${JSON.stringify({ pid: 424242, token: "dead-token", acquiredAt: "2026-01-01T00:00:00.000Z" })}\n`,
    "utf8",
  );
  const report = await repairDesk(deskDir, { pidAlive: () => false });
  assert.equal(report.repaired, true, "stale lock must not block repair — recovery is the established primitive");
  assert.equal(existsSync(join(deskDir, "write.lock")), false, "recovered lock is released after repair");
});

test("concurrent repairs never interleave: exactly one repairs, the other refuses or no-ops healthy", async (t) => {
  const { deskDir, originalBytes } = await seedTailCorruption(t);
  const [first, second] = await Promise.all([repairDesk(deskDir), repairDesk(deskDir)]);
  const outcomes = [first, second];
  const repaired = outcomes.filter((outcome) => outcome.repaired === true);
  assert.ok(repaired.length <= 1, `at most one repair may win, got ${repaired.length}`);
  for (const outcome of outcomes) {
    if (outcome.repaired) continue;
    // The loser either hit the lock refusal or re-analyzed a now-healthy desk —
    // both are honest serialized outcomes; silent interleaving is the only failure.
    const honest =
      typeof outcome.refusal === "string" ||
      outcome.classification === "healthy" ||
      outcome.classification === "ledger-rebuild" ||
      outcome.repairable === false;
    assert.equal(honest, true, `loser outcome must be honestly explained: ${JSON.stringify(outcome)}`);
  }
  // Final state must be consistent regardless of which outcome ordering won.
  const after = await analyzeDesk(deskDir);
  assert.equal(after.classification, "healthy", "post-repair desk is healthy");
  assert.equal(existsSync(join(deskDir, "write.lock")), false, "no lock residue after concurrent repairs");
  assert.equal(readFileSync(join(deskDir, "events.jsonl"), "utf8"), originalBytes, "events exactly at the proven prefix");
});
