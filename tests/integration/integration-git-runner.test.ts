import assert from "node:assert/strict";
import test from "node:test";

import type { ProcessRunRequest, ProcessRunResult } from "../../server/integration/gate-runner.ts";
import { GitCliMergeRunner } from "../../server/integration/integration-git-runner.ts";
import { outputCapture } from "./helpers.ts";

class ScriptedProcessRunner {
  readonly requests: ProcessRunRequest[] = [];
  private readonly script: (request: ProcessRunRequest) => ProcessRunResult;

  constructor(script: (request: ProcessRunRequest) => ProcessRunResult) {
    this.script = script;
  }

  async run(request: ProcessRunRequest): Promise<ProcessRunResult> {
    this.requests.push({ ...request, args: [...request.args] });
    return this.script(request);
  }
}

function result(exitCode: number, stdout = "", stderr = ""): ProcessRunResult {
  return {
    exitCode,
    stdout: outputCapture(stdout),
    stderr: outputCapture(stderr),
    timedOut: false,
    killed: false,
  };
}

function commandKey(request: ProcessRunRequest): string {
  return [request.executable, ...request.args].join(" ");
}

test("git CLI merge runner performs a local-only merge and reports before/after revisions", async () => {
  const runner = new ScriptedProcessRunner((request) => {
    const key = commandKey(request);
    if (key === "git symbolic-ref --short HEAD") return result(0, "main\n");
    if (key === "git status --porcelain --untracked-files=all") return result(0, "");
    if (key === "git rev-parse --verify main^{commit}") return result(0, "before-sha\n");
    if (key === "git merge --no-ff -m Merge candidate candidate/topic") return result(0, "Merge made\n");
    if (key === "git rev-parse HEAD") return result(0, "after-sha\n");
    throw new Error(`unexpected command: ${key}`);
  });
  const git = new GitCliMergeRunner({ processRunner: runner, timeoutMs: 1_000 });

  const merge = await git.merge({
    itemId: "item-1",
    cwd: "C:/fixture/integration",
    targetBranch: "main",
    sourceBranch: "candidate/topic",
    mergeMessage: "Merge candidate",
  });

  assert.deepEqual(merge, {
    outcome: "merged",
    beforeRevision: "before-sha",
    afterRevision: "after-sha",
    message: "git merge exited 0",
  });
  assert.deepEqual(
    runner.requests.map(commandKey),
    [
      "git symbolic-ref --short HEAD",
      "git status --porcelain --untracked-files=all",
      "git rev-parse --verify main^{commit}",
      "git merge --no-ff -m Merge candidate candidate/topic",
      "git rev-parse HEAD",
    ],
  );
  assert.equal(runner.requests.every((request) => request.executable === "git"), true);
  assert.equal(runner.requests.some((request) => ["push", "publish", "deploy"].includes(request.args[0] ?? "")), false);
});

test("git CLI merge runner reports conflict paths and aborts the local merge state", async () => {
  const runner = new ScriptedProcessRunner((request) => {
    const key = commandKey(request);
    if (key === "git symbolic-ref --short HEAD") return result(0, "main\n");
    if (key === "git status --porcelain --untracked-files=all") return result(0, "");
    if (key === "git rev-parse --verify main^{commit}") return result(0, "before-sha\n");
    if (key === "git merge --no-ff -m Merge candidate candidate/topic") return result(1, "", "CONFLICT");
    if (key === "git diff --name-only --diff-filter=U -z") return result(0, "src/a.ts\0src/b.ts\0");
    if (key === "git merge --abort") return result(0, "");
    throw new Error(`unexpected command: ${key}`);
  });
  const git = new GitCliMergeRunner({ processRunner: runner, timeoutMs: 1_000 });

  const merge = await git.merge({
    itemId: "item-conflict",
    cwd: "C:/fixture/integration",
    targetBranch: "main",
    sourceBranch: "candidate/topic",
    mergeMessage: "Merge candidate",
  });

  assert.equal(merge.outcome, "conflict");
  if (merge.outcome !== "conflict") throw new Error("expected conflict");
  assert.deepEqual(merge.conflicts, ["src/a.ts", "src/b.ts"]);
  assert.match(merge.message, /CONFLICT/);
  assert.equal(merge.mergeAborted, true);
  assert.deepEqual(
    runner.requests.map(commandKey),
    [
      "git symbolic-ref --short HEAD",
      "git status --porcelain --untracked-files=all",
      "git rev-parse --verify main^{commit}",
      "git merge --no-ff -m Merge candidate candidate/topic",
      "git diff --name-only --diff-filter=U -z",
      "git merge --abort",
    ],
  );
});

test("git CLI merge runner fails closed when the integration worktree is on the wrong branch", async () => {
  const runner = new ScriptedProcessRunner((request) => {
    const key = commandKey(request);
    if (key === "git symbolic-ref --short HEAD") return result(0, "other-branch\n");
    throw new Error(`unexpected command: ${key}`);
  });
  const git = new GitCliMergeRunner({ processRunner: runner, timeoutMs: 1_000 });

  const merge = await git.merge({
    itemId: "item-wrong-branch",
    cwd: "C:/fixture/integration",
    targetBranch: "main",
    sourceBranch: "candidate/topic",
    mergeMessage: "Merge candidate",
  });

  assert.equal(merge.outcome, "failed");
  if (merge.outcome !== "failed") throw new Error("expected failure");
  assert.match(merge.message, /wrong branch|expected main|other-branch/i);
  assert.equal(runner.requests.length, 1);
});

test("git CLI merge runner rejects option-shaped branch names before invoking git", async () => {
  const runner = new ScriptedProcessRunner(() => result(0));
  const git = new GitCliMergeRunner({ processRunner: runner, timeoutMs: 1_000 });

  const merge = await git.merge({
    itemId: "item-bad-ref",
    cwd: "C:/fixture/integration",
    targetBranch: "-upload-pack=dangerous",
    sourceBranch: "candidate/topic",
    mergeMessage: "Merge candidate",
  });

  assert.equal(merge.outcome, "failed");
  assert.equal(runner.requests.length, 0);
});
