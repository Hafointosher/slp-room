import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineAgentTool, type AgentToolContext, type AgentToolDefinition, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { sha256HexUtf8, stableStringify } from "../desk/canonical.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { isDeskError, type DeskStore } from "../desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { TrustedSlpActor } from "./actors.ts";

const SNAPSHOT_ALGORITHM = "slp.snapshot.v1";

const SnapshotComputeInputSchema = z.strictObject({
  assignmentId: z.string().min(1).max(128),
  baseCommit: z.string().min(1).max(128),
  files: z.array(z.string().max(1024)).min(1).max(256),
});

type SnapshotComputeInput = z.output<typeof SnapshotComputeInputSchema>;

type SnapshotComputeErrorCode =
  | "SLP_SNAPSHOT_AUTHORITY_REQUIRED"
  | "SLP_SNAPSHOT_ASSIGNMENT_NOT_FOUND"
  | "SLP_SNAPSHOT_SCOPE_MISMATCH"
  | "SLP_SNAPSHOT_PATH_INVALID"
  | "SLP_SNAPSHOT_PATH_ESCAPES_ROOT"
  | "SLP_SNAPSHOT_FILE_NOT_FOUND"
  | "SLP_SNAPSHOT_FILE_READ_FAILED";

class SnapshotComputeError extends Error {
  readonly code: SnapshotComputeErrorCode;
  readonly details?: unknown;

  constructor(code: SnapshotComputeErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "SnapshotComputeError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface SnapshotComputePrepared {
  readonly cwd: string;
  readonly trusted: TrustedSlpActor;
}

export interface SnapshotComputeToolOptions {
  readonly prepare: (context: AgentToolContext) => Promise<SnapshotComputePrepared>;
  readonly openStore: (cwd: string) => Promise<DeskStore>;
}

function errorShape(error: unknown): Record<string, unknown> {
  if (isDeskError(error)) {
    const shaped: Record<string, unknown> = { code: error.code, message: error.message };
    if (error.details !== undefined) shaped.details = error.details;
    return shaped;
  }
  const candidate = error as { code?: unknown; message?: unknown; details?: unknown };
  const shaped: Record<string, unknown> = {
    code: typeof candidate.code === "string" ? candidate.code : "SLP_PLUGIN_TOOL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
  if (candidate.details !== undefined) shaped.details = candidate.details;
  return shaped;
}

function fail(error: unknown): AgentToolResult {
  const shaped = errorShape(error);
  return {
    text: `${String(shaped.code)}: ${String(shaped.message)}`,
    structuredContent: { ok: false, error: shaped },
    isError: true,
  };
}

function requireTrustedSnapshotActor(trusted: TrustedSlpActor): void {
  if (
    trusted.trust !== "slp-metadata" ||
    (trusted.actor.role !== "lead" && trusted.actor.role !== "peer" && trusted.actor.role !== "reviewer")
  ) {
    throw new SnapshotComputeError(
      "SLP_SNAPSHOT_AUTHORITY_REQUIRED",
      "only a trusted lead, peer, or reviewer actor may compute an SLP snapshot",
      { role: trusted.actor.role, trust: trusted.trust },
    );
  }
}

function invalidPath(value: string, reason: string): never {
  throw new SnapshotComputeError("SLP_SNAPSHOT_PATH_INVALID", "snapshot file path is not a safe repo-relative POSIX-style path", {
    path: value,
    reason,
  });
}

function validateRepoRelativePath(value: string): string {
  if (value.length === 0) invalidPath(value, "empty");
  if (value.includes("\0")) invalidPath(value, "nul-byte");
  if (value.includes("\\")) invalidPath(value, "backslash-separator");
  if (/^[A-Za-z]:/.test(value)) invalidPath(value, "drive-qualified");
  if (value.startsWith("//")) invalidPath(value, "unc-or-device");
  if (value.startsWith("/")) invalidPath(value, "absolute");
  const segments = value.split("/");
  if (segments.some((segment) => segment.length === 0)) invalidPath(value, "empty-segment");
  if (segments.includes(".")) invalidPath(value, "dot-segment");
  if (segments.includes("..")) invalidPath(value, "dot-dot-segment");
  return value;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function normalizeInputPaths(paths: string[]): string[] {
  const deduplicated = new Set<string>();
  for (const value of paths) {
    deduplicated.add(validateRepoRelativePath(value));
  }
  return [...deduplicated].sort(compareCodeUnits);
}

function normalizeScopePaths(paths: string[]): string[] {
  return [...new Set(paths)].sort(compareCodeUnits);
}

function assertExactScopeSet(assignmentId: string, requested: string[], scoped: string[]): void {
  const requestedSet = new Set(requested);
  const scopedSet = new Set(scoped);
  const missing = scoped.filter((value) => !requestedSet.has(value));
  const extra = requested.filter((value) => !scopedSet.has(value));
  if (missing.length > 0 || extra.length > 0 || requested.length !== scoped.length) {
    throw new SnapshotComputeError(
      "SLP_SNAPSHOT_SCOPE_MISMATCH",
      "snapshot file list must exactly equal the assignment scope path set after normalization and deduplication",
      { assignmentId, missing, extra },
    );
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

function assertInsideRoot(root: string, resolvedFile: string, relativePath: string): void {
  const relative = path.relative(root, resolvedFile);
  if (relative.length === 0 || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new SnapshotComputeError("SLP_SNAPSHOT_PATH_ESCAPES_ROOT", "resolved snapshot file escapes the canonical workspace root", {
      path: relativePath,
      resolvedFile,
    });
  }
}

function resolveFile(root: string, relativePath: string): string {
  const candidate = path.resolve(root, ...relativePath.split("/"));
  try {
    const resolvedFile = realpathSync.native(candidate);
    assertInsideRoot(root, resolvedFile, relativePath);
    return resolvedFile;
  } catch (error) {
    if (isNotFound(error)) {
      throw new SnapshotComputeError("SLP_SNAPSHOT_FILE_NOT_FOUND", "snapshot file does not exist", { path: relativePath });
    }
    throw error;
  }
}

function sha256Bytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function computeSnapshot(input: SnapshotComputeInput, prepared: SnapshotComputePrepared, openStore: SnapshotComputeToolOptions["openStore"]) {
  requireTrustedSnapshotActor(prepared.trusted);
  const requestedPaths = normalizeInputPaths(input.files);
  const store = await openStore(prepared.cwd);
  const deskSnapshot = await store.getSnapshot();
  const assignment = deskSnapshot.assignments[input.assignmentId];
  if (assignment === undefined) {
    throw new SnapshotComputeError("SLP_SNAPSHOT_ASSIGNMENT_NOT_FOUND", "snapshot assignment does not exist in the desk", {
      assignmentId: input.assignmentId,
    });
  }
  const scopedPaths = normalizeScopePaths(assignment.scope.paths);
  assertExactScopeSet(input.assignmentId, requestedPaths, scopedPaths);

  const canonicalRoot = realpathSync.native(prepared.cwd);
  const files = [];
  for (const relativePath of requestedPaths) {
    const resolvedFile = resolveFile(canonicalRoot, relativePath);
    let bytes: Buffer;
    try {
      bytes = await readFile(resolvedFile);
    } catch (error) {
      if (isNotFound(error)) {
        throw new SnapshotComputeError("SLP_SNAPSHOT_FILE_NOT_FOUND", "snapshot file does not exist", { path: relativePath });
      }
      throw new SnapshotComputeError("SLP_SNAPSHOT_FILE_READ_FAILED", "snapshot file could not be read", {
        path: relativePath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    files.push({
      bytes: bytes.length,
      path: relativePath,
      sha256: sha256Bytes(bytes),
    });
  }

  const canonicalValue = {
    algorithm: SNAPSHOT_ALGORITHM,
    assignmentId: input.assignmentId,
    baseCommit: input.baseCommit,
    files,
  };
  const canonicalJson = stableStringify(canonicalValue);
  return {
    algorithm: SNAPSHOT_ALGORITHM,
    assignmentId: input.assignmentId,
    baseCommit: input.baseCommit,
    canonicalJson,
    canonicalBytes: Buffer.byteLength(canonicalJson, "utf8"),
    snapshotSha256: sha256HexUtf8(canonicalJson),
    files,
  };
}

export function createSnapshotComputeTool(options: SnapshotComputeToolOptions): AgentToolDefinition {
  return defineAgentTool({
    name: "slp_snapshot_compute",
    title: "Compute SLP snapshot",
    description:
      "Compute a byte-exact confined exact-set snapshot with algorithm slp.snapshot.v1 entirely inside the controlled plugin process. v1 does not claim backward compatibility with the ad hoc SLP-01 digest format.",
    input: SnapshotComputeInputSchema,
    async execute(input, context) {
      try {
        const prepared = await options.prepare(context);
        const snapshot = await computeSnapshot(input, prepared, options.openStore);
        return {
          structuredContent: {
            ok: true,
            ...snapshot,
            actor: prepared.trusted.actor,
            actorTrust: prepared.trusted.trust,
          },
          isError: false,
        };
      } catch (error) {
        return fail(error);
      }
    },
  });
}
