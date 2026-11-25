import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { EvidenceRef } from "../../shared/desk-schema.ts";

export const TEST_COMMIT_SHA = "d".repeat(40);
export const TEST_SNAPSHOT_SHA = "e".repeat(64);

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

export async function makeTempWorkspace(t: TestContext, prefix = "slp plugin workspace-"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => {
    await rmWindowsRetry(root);
  });
  return root;
}

export function evidence(ref: string, kind: EvidenceRef["kind"] = "test"): EvidenceRef {
  return { kind, ref };
}

export function makeIsoClock(startIso = "2026-01-01T00:00:00.000Z"): () => string {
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

export function makeMsClock(start = 1_000): { clock: () => number; advance: (ms: number) => void } {
  let now = start;
  return {
    clock: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

export function assignmentInput(ownerAgentId = "seat-peer-1") {
  return {
    title: "Implement bounded change",
    goal: "Produce an inspectable candidate",
    acceptance: ["fast tests pass"],
    scope: { paths: ["src/**"], worktree: "worktree with spaces" },
    owner: { agentId: ownerAgentId, role: "peer" as const },
    dependencies: [],
  };
}
