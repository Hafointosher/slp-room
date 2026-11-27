import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "../../server/desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { acquireDeskWriteLock, DESK_WRITE_LOCK_FILENAME } from "../../server/desk/lock.ts";

// Unit-level lock semantics (FIX-03 acceptance 2+5): injection-seamed liveness,
// publish-race grace, token-verified release, never-create discipline.

function makeDir(t: test.TestContext, label: string): string {
  const root = mkdtempSync(join(tmpdir(), `slp-fix03-lock-${label}-`));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test("acquire publishes holder provenance and release removes the lock", async (t) => {
  const root = makeDir(t, "basic");
  const lock = await acquireDeskWriteLock(root);
  const content = JSON.parse(readFileSync(join(root, DESK_WRITE_LOCK_FILENAME), "utf8")) as { pid: number; token: string };
  assert.equal(content.pid, process.pid);
  assert.equal(typeof content.token, "string");
  await lock.release();
  assert.equal(existsSync(join(root, DESK_WRITE_LOCK_FILENAME)), false);
});

test("contention with a live holder fails fast with distinguishing provenance", async (t) => {
  const root = makeDir(t, "contend");
  const first = await acquireDeskWriteLock(root, { pidAlive: () => true });
  t.after(async () => {
    await first.release().catch(() => undefined);
  });
  const error = await acquireDeskWriteLock(root, { pidAlive: () => true }).then(
    () => null,
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof DeskError);
  assert.equal((error as DeskError).code, DeskErrorCodes.STORE_ALREADY_OPEN);
  const details = (error as DeskError).details as Record<string, unknown>;
  assert.equal(details.reason, "write_lock_held");
  assert.equal(details.crossProcess, true);
  assert.equal((details.holder as { pid: number }).pid, process.pid);
});

test("dead-holder lock is stale-recovered with provenance recorded", async (t) => {
  const root = makeDir(t, "stale");
  writeFileSync(
    join(root, DESK_WRITE_LOCK_FILENAME),
    `${JSON.stringify({ pid: 424242, token: "dead-token", acquiredAt: "2026-01-01T00:00:00.000Z" })}\n`,
    "utf8",
  );
  const lock = await acquireDeskWriteLock(root, { pidAlive: () => false });
  assert.equal(lock.recovered?.reason, "dead-holder");
  assert.equal(lock.recovered?.pid, 424242);
  assert.equal(lock.recovered?.acquiredAt, "2026-01-01T00:00:00.000Z");
  const content = JSON.parse(readFileSync(join(root, DESK_WRITE_LOCK_FILENAME), "utf8")) as {
    recoveredFrom?: { pid: number | null; reason: string };
  };
  assert.equal(content.recoveredFrom?.reason, "dead-holder");
  assert.equal(content.recoveredFrom?.pid, 424242);
  await lock.release();
});

test("young unparseable lock is publish-race contention, never stale", async (t) => {
  const root = makeDir(t, "race");
  writeFileSync(join(root, DESK_WRITE_LOCK_FILENAME), "", "utf8");
  const error = await acquireDeskWriteLock(root, { pidAlive: () => false }).then(
    () => null,
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof DeskError, "young empty lock must be treated as held, not recovered");
  assert.equal((error as DeskError).code, DeskErrorCodes.STORE_ALREADY_OPEN);
});

test("token-verified release never removes a lock acquired by another", async (t) => {
  const root = makeDir(t, "token");
  const first = await acquireDeskWriteLock(root);
  // Simulate stale takeover: overwrite the lock with a different token holder.
  writeFileSync(
    join(root, DESK_WRITE_LOCK_FILENAME),
    `${JSON.stringify({ pid: 5150, token: "other-token", acquiredAt: new Date().toISOString() })}\n`,
    "utf8",
  );
  await first.release();
  assert.equal(existsSync(join(root, DESK_WRITE_LOCK_FILENAME)), true, "foreign-held lock must survive a stale release");
  const content = JSON.parse(readFileSync(join(root, DESK_WRITE_LOCK_FILENAME), "utf8")) as { token: string };
  assert.equal(content.token, "other-token");
});

test("acquisition never creates the desk directory", async (t) => {
  const root = makeDir(t, "nevercreate");
  const missing = join(root, "no-such-desk");
  const error = await acquireDeskWriteLock(missing).then(
    () => null,
    (failure: unknown) => failure,
  );
  assert.ok(error !== null, "acquisition in a nonexistent directory must fail");
  assert.equal(existsSync(missing), false, "failed acquisition never creates directories");
});

test("release is idempotent", async (t) => {
  const root = makeDir(t, "idem");
  mkdirSync(join(root, "sub"), { recursive: true });
  const lock = await acquireDeskWriteLock(root);
  await lock.release();
  await lock.release();
  assert.equal(existsSync(join(root, DESK_WRITE_LOCK_FILENAME)), false);
});
