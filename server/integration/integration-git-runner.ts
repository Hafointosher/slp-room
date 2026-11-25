import type { ProcessRunResult, ProcessRunner } from "./process-runner.ts";

export interface IntegrationMergeRequest {
  itemId: string;
  cwd: string;
  targetBranch: string;
  sourceBranch: string;
  mergeMessage: string;
  signal?: AbortSignal | undefined;
}

export type IntegrationMergeResult =
  | {
      outcome: "merged";
      beforeRevision: string;
      afterRevision: string;
      message: string;
    }
  | {
      outcome: "conflict";
      conflicts: string[];
      message: string;
      mergeAborted?: boolean | undefined;
    }
  | { outcome: "failed"; message: string }
  | { outcome: "cancelled"; message: string };

export interface IntegrationMergeRunner {
  merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult>;
}

function validLocalBranchName(value: string): boolean {
  if (value.trim().length === 0 || value !== value.trim()) return false;
  if (value.startsWith("-") || value.endsWith("/") || value.endsWith(".")) return false;
  if (value.includes("..") || value.includes("@{")) return false;
  return !(/[\s~^:?*[\]\\]/.test(value) || /[\x00-\x1f\x7f]/.test(value));
}

function resultMessage(result: ProcessRunResult): string {
  const parts = [result.error, result.stderr.text.trim(), result.stdout.text.trim()].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  if (parts.length > 0) return parts.join("\n");
  if (result.timedOut) return "git command timed out";
  return `git exited ${String(result.exitCode)}`;
}

/** Local-only git merge executor: it never pushes, publishes, deploys, or uses a shell. */
export class GitCliMergeRunner implements IntegrationMergeRunner {
  private readonly processRunner: ProcessRunner;
  private readonly timeoutMs: number;
  private readonly gitExecutable: string;

  constructor(options: { processRunner: ProcessRunner; timeoutMs?: number | undefined; gitExecutable?: string | undefined }) {
    this.processRunner = options.processRunner;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.gitExecutable = options.gitExecutable ?? "git";
  }

  async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
    if (!validLocalBranchName(request.targetBranch) || !validLocalBranchName(request.sourceBranch)) {
      return { outcome: "failed", message: "source or target branch is not a safe local git branch name" };
    }
    if (request.signal?.aborted) return { outcome: "cancelled", message: "merge cancelled before git started" };

    const current = await this.git(["symbolic-ref", "--short", "HEAD"], request);
    if (request.signal?.aborted) return { outcome: "cancelled", message: "merge cancelled while reading the current branch" };
    if (current.exitCode !== 0) return { outcome: "failed", message: `git could not read the current branch: ${resultMessage(current)}` };
    const currentBranch = current.stdout.text.trim();
    if (currentBranch !== request.targetBranch) {
      return {
        outcome: "failed",
        message: `integration worktree is on the wrong branch: expected ${request.targetBranch}, found ${currentBranch || "<detached>"}`,
      };
    }

    const dirty = await this.git(["status", "--porcelain", "--untracked-files=all"], request);
    if (request.signal?.aborted) return { outcome: "cancelled", message: "merge cancelled while checking the worktree" };
    if (dirty.exitCode !== 0) {
      return { outcome: "failed", message: `git could not check worktree cleanliness: ${resultMessage(dirty)}` };
    }
    if (dirty.stdout.text.trim().length > 0) {
      return {
        outcome: "failed",
        message: "integration worktree is dirty or has untracked files; local merge refused",
      };
    }

    const before = await this.git(["rev-parse", "--verify", `${request.targetBranch}^{commit}`], request);
    if (before.exitCode !== 0 || before.stdout.text.trim().length === 0) {
      return { outcome: "failed", message: `git could not resolve ${request.targetBranch}: ${resultMessage(before)}` };
    }
    const beforeRevision = before.stdout.text.trim();

    const merged = await this.git(
      ["merge", "--no-ff", "-m", request.mergeMessage, request.sourceBranch],
      request,
    );
    if (request.signal?.aborted) return { outcome: "cancelled", message: "merge cancelled while git merge was running" };
    if (merged.exitCode !== 0) {
      const conflictsResult = await this.git(["diff", "--name-only", "--diff-filter=U", "-z"], request);
      const conflicts = conflictsResult.stdout.text.split("\0").filter((line) => line.length > 0);
      const message = resultMessage(merged);
      if (conflictsResult.exitCode === 0 && conflicts.length > 0) {
        const aborted = await this.git(["merge", "--abort"], request);
        return {
          outcome: "conflict",
          conflicts,
          message,
          mergeAborted: aborted.exitCode === 0,
        };
      }
      return { outcome: "failed", message };
    }

    const after = await this.git(["rev-parse", "HEAD"], request);
    if (after.exitCode !== 0 || after.stdout.text.trim().length === 0) {
      return { outcome: "failed", message: `git merge exited 0 but HEAD could not be read: ${resultMessage(after)}` };
    }
    return {
      outcome: "merged",
      beforeRevision,
      afterRevision: after.stdout.text.trim(),
      message: "git merge exited 0",
    };
  }

  private async git(args: string[], request: IntegrationMergeRequest): Promise<ProcessRunResult> {
    return await this.processRunner.run({
      executable: this.gitExecutable,
      args,
      cwd: request.cwd,
      timeoutMs: this.timeoutMs,
      signal: request.signal,
      maxOutputBytes: 64 * 1024,
    });
  }
}
