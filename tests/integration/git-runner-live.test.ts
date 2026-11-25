import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";

import { GitCliMergeRunner } from "../../server/integration/integration-git-runner.ts";
import { LocalProcessRunner } from "../../server/integration/process-runner.ts";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, { cwd, encoding: "utf8" });
  return result.stdout;
}

async function fixtureRepo(t: TestContext): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "slp-room-git-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const repo = path.join(root, "repo with spaces");
  await mkdir(repo, { recursive: true });
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.name", "SLP Test"]);
  await git(repo, ["config", "user.email", "slp-test@example.invalid"]);
  await git(repo, ["config", "core.autocrlf", "false"]);
  await writeFile(path.join(repo, "file.txt"), "base\n", "utf8");
  await git(repo, ["add", "file.txt"]);
  await git(repo, ["commit", "-m", "base"]);
  return repo;
}

test("live git runner merges a local candidate branch without network effects", async (t) => {
  const repo = await fixtureRepo(t);
  await git(repo, ["checkout", "-b", "candidate/topic"]);
  await writeFile(path.join(repo, "file.txt"), "base\ncandidate\n", "utf8");
  await git(repo, ["commit", "-am", "candidate"]);
  const candidateRevision = (await git(repo, ["rev-parse", "HEAD"])).trim();
  await git(repo, ["checkout", "main"]);
  const beforeRevision = (await git(repo, ["rev-parse", "HEAD"])).trim();
  const runner = new GitCliMergeRunner({ processRunner: new LocalProcessRunner(), timeoutMs: 5_000 });

  const result = await runner.merge({
    itemId: "live-merge",
    cwd: repo,
    targetBranch: "main",
    sourceBranch: "candidate/topic",
    mergeMessage: "Merge candidate/topic",
  });

  assert.equal(result.outcome, "merged");
  if (result.outcome !== "merged") throw new Error("expected merge");
  assert.equal(result.beforeRevision, beforeRevision);
  assert.notEqual(result.afterRevision, beforeRevision);
  assert.equal(await readFile(path.join(repo, "file.txt"), "utf8"), "base\ncandidate\n");
  const mergedParents = (await git(repo, ["rev-list", "--parents", "-n", "1", "HEAD"])).trim().split(/\s+/);
  assert.equal(mergedParents.length, 3);
  assert.equal(mergedParents[2], candidateRevision);
  assert.equal((await git(repo, ["status", "--porcelain"])).trim(), "");
});

test("live git runner refuses to merge into a dirty integration worktree", async (t) => {
  const repo = await fixtureRepo(t);
  await git(repo, ["checkout", "-b", "candidate/topic"]);
  await writeFile(path.join(repo, "file.txt"), "candidate\n", "utf8");
  await git(repo, ["commit", "-am", "candidate"]);
  await git(repo, ["checkout", "main"]);
  const beforeRevision = (await git(repo, ["rev-parse", "HEAD"])).trim();
  await writeFile(path.join(repo, "untracked-local.txt"), "do not touch\n", "utf8");
  const runner = new GitCliMergeRunner({ processRunner: new LocalProcessRunner(), timeoutMs: 5_000 });

  const result = await runner.merge({
    itemId: "live-dirty",
    cwd: repo,
    targetBranch: "main",
    sourceBranch: "candidate/topic",
    mergeMessage: "Merge candidate/topic",
  });

  assert.equal(result.outcome, "failed");
  if (result.outcome !== "failed") throw new Error("expected failure");
  assert.match(result.message, /dirty|uncommitted|untracked/i);
  assert.equal((await git(repo, ["rev-parse", "HEAD"])).trim(), beforeRevision);
  assert.equal(await readFile(path.join(repo, "untracked-local.txt"), "utf8"), "do not touch\n");
});

test("live git runner reports a real conflict and aborts the merge state", async (t) => {
  const repo = await fixtureRepo(t);
  await git(repo, ["checkout", "-b", "candidate/conflict"]);
  await writeFile(path.join(repo, "file.txt"), "candidate\n", "utf8");
  await git(repo, ["commit", "-am", "candidate"]);
  await git(repo, ["checkout", "main"]);
  await writeFile(path.join(repo, "file.txt"), "main\n", "utf8");
  await git(repo, ["commit", "-am", "main"]);
  const runner = new GitCliMergeRunner({ processRunner: new LocalProcessRunner(), timeoutMs: 5_000 });

  const result = await runner.merge({
    itemId: "live-conflict",
    cwd: repo,
    targetBranch: "main",
    sourceBranch: "candidate/conflict",
    mergeMessage: "Merge candidate/conflict",
  });

  assert.equal(result.outcome, "conflict");
  if (result.outcome !== "conflict") throw new Error("expected conflict");
  assert.deepEqual(result.conflicts, ["file.txt"]);
  assert.equal(result.mergeAborted, true);
  assert.equal(await readFile(path.join(repo, "file.txt"), "utf8"), "main\n");
  assert.equal((await git(repo, ["status", "--porcelain"])).trim(), "");
});
