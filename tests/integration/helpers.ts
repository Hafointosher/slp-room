import { createHash } from "node:crypto";

import type {
  GateEvidence,
  GateOutcome,
  GateOutputRef,
  ProcessOutputCapture,
} from "../../server/integration/gate-runner.ts";
import type {
  EnqueueMergeRequest,
  MergeQueueItem,
} from "../../server/integration/merge-queue.ts";

export function outputCapture(text: string, truncated = false): ProcessOutputCapture {
  return { text, bytes: Buffer.byteLength(text, "utf8"), truncated };
}

export function outputRef(text: string): GateOutputRef {
  return {
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    bytes: Buffer.byteLength(text, "utf8"),
    truncated: false,
    redactions: 0,
    excerpt: text,
    excerptBytes: Buffer.byteLength(text, "utf8"),
    excerptTruncated: false,
  };
}

export function gateEvidence(outcome: GateOutcome, exitCode: number | null): GateEvidence {
  return {
    schemaVersion: 1,
    outcome,
    invocation: {
      mode: "argv",
      argv: ["node", "--version"],
      commandHash: createHash("sha256").update(JSON.stringify(["node", "--version"])).digest("hex"),
    },
    cwd: "C:/fixture",
    exitCode,
    durationMs: 1,
    stdout: outputRef(""),
    stderr: outputRef(""),
    timedOut: false,
    killed: false,
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:00.001Z",
  };
}

export const leadAdmission = {
  kind: "lead" as const,
  actorId: "lead-1",
  verdictId: "verdict-1",
  admittedAt: "2026-01-01T00:00:00.000Z",
};

export function enqueueRequest(overrides: Partial<EnqueueMergeRequest> = {}): EnqueueMergeRequest {
  const base: EnqueueMergeRequest = {
    repoId: "repo-1",
    lane: "main",
    candidateId: "candidate-1",
    candidateRevision: "abc123",
    sourceBranch: "candidate/one",
    targetBranch: "main",
    integrationCwd: "C:/fixture/integration",
    gate: {
      command: { type: "argv", argv: ["node", "--version"] },
      timeoutMs: 1_000,
    },
    admission: leadAdmission,
    mergeMessage: "Merge candidate one",
  };
  return {
    ...base,
    ...overrides,
    gate: overrides.gate ?? base.gate,
    admission: overrides.admission ?? base.admission,
  };
}

export function storedItem(overrides: Partial<MergeQueueItem> & Pick<MergeQueueItem, "id" | "status">): MergeQueueItem {
  const base: MergeQueueItem = {
    schemaVersion: 1,
    id: overrides.id,
    repoId: "repo-1",
    lane: "main",
    candidateId: `candidate-${overrides.id}`,
    candidateRevision: "abc123",
    sourceBranch: `candidate/${overrides.id}`,
    targetBranch: "main",
    integrationCwd: "C:/fixture/integration",
    gate: {
      command: { type: "argv", argv: ["node", "--version"] },
      timeoutMs: 1_000,
    },
    admission: leadAdmission,
    mergeMessage: "Merge candidate",
    sequence: 1,
    status: overrides.status,
    enqueuedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    incidents: [],
  };
  return { ...base, ...overrides };
}
