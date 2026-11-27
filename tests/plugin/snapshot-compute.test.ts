import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import type { AgentToolContext, AgentToolDefinition, PluginHookAgent } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpDeskTools } from "../../server/plugin/agent-tools.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { assignmentInput, makeIdFactory, makeIsoClock, makeTempWorkspace } from "./test-helpers.ts";

const BASE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const GOLDEN_CANONICAL = "{\"algorithm\":\"slp.snapshot.v1\",\"assignmentId\":\"assignment-001\",\"baseCommit\":\"0123456789abcdef0123456789abcdef01234567\",\"files\":[{\"bytes\":6,\"path\":\"alpha.txt\",\"sha256\":\"b6a98d9ce9a2d9149288fa3df42d377c3e42737afdcdaf714e33c0a100b51060\"},{\"bytes\":5,\"path\":\"zeta.txt\",\"sha256\":\"2088d0c4b41022d90f663fa8d8156cb525241b55d30ecdf922c38f94f7efda4c\"}]}";
const GOLDEN_SHA256 = "055d7230b6665cb8824c1cd8fac14e8b5973aecdd6cca78ccbf43dc35e61025f";

function agentFor(cwd: string, role: string | null, overrides: Partial<PluginHookAgent> = {}): PluginHookAgent {
  const family = role === "reviewer" ? "claude" : "codex";
  const provider = role === null ? "codex" : `slp-${family}-${role}`;
  const metadata: Record<string, unknown> = {};
  if (role !== null) {
    metadata["slp/role"] = role;
    metadata["slp/providerFamily"] = family;
    metadata["slp/schemaVersion"] = 1;
    metadata["slp/seatId"] = `seat-${role}-1`;
  }
  return {
    id: `agent-${role ?? "unknown"}-1`,
    workspaceId: "workspace-1",
    parentAgentId: null,
    provider,
    cwd,
    title: null,
    background: false,
    metadata: metadata as PluginHookAgent["metadata"],
    ...overrides,
  };
}

function contextFor(agent: PluginHookAgent): AgentToolContext {
  return {
    agent,
    paseo: {},
    signal: new AbortController().signal,
  } as unknown as AgentToolContext;
}

function tool(tools: AgentToolDefinition[], name: string): AgentToolDefinition {
  const found = tools.find((candidate) => candidate.name === name);
  assert.notEqual(found, undefined, `missing tool ${name}`);
  return found!;
}

async function executeTool(tools: AgentToolDefinition[], name: string, input: unknown, agent: PluginHookAgent) {
  return await tool(tools, name).execute(input, contextFor(agent));
}

function structured(result: unknown): Record<string, unknown> {
  const value = (result as { structuredContent?: unknown }).structuredContent;
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  return value as Record<string, unknown>;
}

async function makeTools(t: Parameters<typeof makeTempWorkspace>[0]) {
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  return createSlpDeskTools({
    deskRuntime,
    workspaceCwdForAgent: async (agent) => agent.cwd,
  });
}

function writeBytes(cwd: string, relativePath: string, bytes: Buffer): void {
  const target = join(cwd, ...relativePath.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

async function createAssignment(tools: AgentToolDefinition[], cwd: string, scopePaths: string[]): Promise<string> {
  const input = {
    ...assignmentInput(),
    scope: { paths: scopePaths, worktree: cwd },
  };
  const created = await executeTool(tools, "slp_assignment_create", input, agentFor(cwd, "lead"));
  assert.equal(created.isError, false, JSON.stringify(structured(created)));
  const assignment = structured(created).assignment as Record<string, unknown>;
  return assignment.id as string;
}

async function executeSnapshot(tools: AgentToolDefinition[], assignmentId: string, files: string[], agent: PluginHookAgent) {
  return await executeTool(tools, "slp_snapshot_compute", { assignmentId, baseCommit: BASE_COMMIT, files }, agent);
}

function errorOf(result: unknown): Record<string, unknown> {
  const content = structured(result);
  assert.equal(content.ok, false);
  return content.error as Record<string, unknown>;
}

function sha256Bytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("slp_snapshot_compute is registered with strict input and an explicit v1 compatibility contract", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const tools = await makeTools(t);
  const snapshotTool = tool(tools, "slp_snapshot_compute");

  assert.match(snapshotTool.description, /slp\.snapshot\.v1/);
  assert.match(snapshotTool.description, /does not claim backward compatibility with the ad hoc SLP-01 digest format/);
  const valid = { assignmentId: "assignment-1", baseCommit: BASE_COMMIT, files: ["package.json"] };
  assert.equal(snapshotTool.input.safeParse(valid).success, true);
  assert.equal(snapshotTool.input.safeParse({ ...valid, actor: { id: "attacker", role: "lead" } }).success, false);
});

test("golden vector pins exact canonical bytes and digest with structured-only success output", async (t) => {
  const cwd = await makeTempWorkspace(t);
  writeBytes(cwd, "alpha.txt", Buffer.from("alpha\n", "utf8"));
  writeBytes(cwd, "zeta.txt", Buffer.from("zeta\n", "utf8"));
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["zeta.txt", "alpha.txt"]);

  const result = await executeSnapshot(tools, assignmentId, ["zeta.txt", "alpha.txt"], agentFor(cwd, "peer"));
  assert.equal(result.isError, false, JSON.stringify(structured(result)));
  assert.equal((result as { text?: unknown }).text, undefined);
  const content = structured(result);
  assert.equal(content.ok, true);
  assert.equal(content.algorithm, "slp.snapshot.v1");
  assert.equal(content.assignmentId, "assignment-001");
  assert.equal(content.baseCommit, BASE_COMMIT);
  assert.equal(content.canonicalJson, GOLDEN_CANONICAL);
  assert.equal(content.canonicalBytes, 342);
  assert.equal(content.snapshotSha256, GOLDEN_SHA256);
  assert.deepEqual(content.files, [
    { bytes: 6, path: "alpha.txt", sha256: "b6a98d9ce9a2d9149288fa3df42d377c3e42737afdcdaf714e33c0a100b51060" },
    { bytes: 5, path: "zeta.txt", sha256: "2088d0c4b41022d90f663fa8d8156cb525241b55d30ecdf922c38f94f7efda4c" },
  ]);
});

test("repeated invocation is deterministic and duplicate input paths are normalized away", async (t) => {
  const cwd = await makeTempWorkspace(t);
  writeBytes(cwd, "alpha.txt", Buffer.from("alpha\n", "utf8"));
  writeBytes(cwd, "zeta.txt", Buffer.from("zeta\n", "utf8"));
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["alpha.txt", "zeta.txt"]);
  const peer = agentFor(cwd, "peer");

  const first = await executeSnapshot(tools, assignmentId, ["zeta.txt", "alpha.txt", "zeta.txt"], peer);
  const second = await executeSnapshot(tools, assignmentId, ["alpha.txt", "zeta.txt", "alpha.txt"], peer);
  assert.equal(first.isError, false);
  assert.equal(second.isError, false);
  for (const key of ["canonicalJson", "canonicalBytes", "snapshotSha256", "files"]) {
    assert.deepEqual(structured(second)[key], structured(first)[key]);
  }
});

test("trusted lead, peer, and reviewer actors can compute while missing or unauthorized actors cannot", async (t) => {
  const cwd = await makeTempWorkspace(t);
  writeBytes(cwd, "valid.txt", Buffer.from("valid\n", "utf8"));
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["valid.txt"]);

  for (const role of ["lead", "peer", "reviewer"]) {
    const result = await executeSnapshot(tools, assignmentId, ["valid.txt"], agentFor(cwd, role));
    assert.equal(result.isError, false, `${role} should be trusted`);
    assert.equal(structured(result).actorTrust, "slp-metadata");
  }

  for (const agent of [agentFor(cwd, null), agentFor(cwd, "supervisor"), agentFor(cwd, "watcher")]) {
    const result = await executeSnapshot(tools, assignmentId, ["valid.txt"], agent);
    assert.equal(result.isError, true);
    assert.equal(errorOf(result).code, "SLP_SNAPSHOT_AUTHORITY_REQUIRED");
  }
});

test("exact-set enforcement rejects both subset and superset file lists", async (t) => {
  const cwd = await makeTempWorkspace(t);
  writeBytes(cwd, "a.txt", Buffer.from("a\n", "utf8"));
  writeBytes(cwd, "b.txt", Buffer.from("b\n", "utf8"));
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["a.txt", "b.txt"]);
  const peer = agentFor(cwd, "peer");

  const subset = await executeSnapshot(tools, assignmentId, ["a.txt"], peer);
  assert.equal(subset.isError, true);
  assert.equal(errorOf(subset).code, "SLP_SNAPSHOT_SCOPE_MISMATCH");
  assert.deepEqual((errorOf(subset).details as Record<string, unknown>).missing, ["b.txt"]);

  const superset = await executeSnapshot(tools, assignmentId, ["a.txt", "b.txt", "c.txt"], peer);
  assert.equal(superset.isError, true);
  assert.equal(errorOf(superset).code, "SLP_SNAPSHOT_SCOPE_MISMATCH");
  assert.deepEqual((errorOf(superset).details as Record<string, unknown>).extra, ["c.txt"]);
});

test("path validation rejects every invalid repo-relative path class", async (t) => {
  const cwd = await makeTempWorkspace(t);
  writeBytes(cwd, "valid.txt", Buffer.from("valid\n", "utf8"));
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["valid.txt"]);
  const peer = agentFor(cwd, "peer");
  const cases = [
    { label: "empty", path: "", reason: "empty" },
    { label: "absolute", path: "/tmp/outside.txt", reason: "absolute" },
    { label: "drive-qualified", path: "C:/tmp/outside.txt", reason: "drive-qualified" },
    { label: "UNC/device", path: "//?/C:/tmp/outside.txt", reason: "unc-or-device" },
    { label: "NUL byte", path: "nul\0byte.txt", reason: "nul-byte" },
    { label: "backslash separator", path: "dir\\file.txt", reason: "backslash-separator" },
    { label: "empty segment", path: "dir//file.txt", reason: "empty-segment" },
    { label: "dot segment", path: "dir/./file.txt", reason: "dot-segment" },
    { label: "dot-dot segment", path: "dir/../file.txt", reason: "dot-dot-segment" },
  ];

  for (const entry of cases) {
    const result = await executeSnapshot(tools, assignmentId, [entry.path], peer);
    assert.equal(result.isError, true, entry.label);
    assert.equal(errorOf(result).code, "SLP_SNAPSHOT_PATH_INVALID", entry.label);
    assert.equal((errorOf(result).details as Record<string, unknown>).reason, entry.reason, entry.label);
  }
});

test("a junction or symlink escaping the canonical root is rejected before reading", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const outside = await makeTempWorkspace(t);
  writeBytes(outside, "secret.txt", Buffer.from("outside\n", "utf8"));
  symlinkSync(outside, join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["linked/secret.txt"]);

  const result = await executeSnapshot(tools, assignmentId, ["linked/secret.txt"], agentFor(cwd, "peer"));
  assert.equal(result.isError, true);
  assert.equal(errorOf(result).code, "SLP_SNAPSHOT_PATH_ESCAPES_ROOT");
});

test("nonexistent scoped file produces a controlled file-not-found error", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const tools = await makeTools(t);
  const assignmentId = await createAssignment(tools, cwd, ["missing.txt"]);

  const result = await executeSnapshot(tools, assignmentId, ["missing.txt"], agentFor(cwd, "peer"));
  assert.equal(result.isError, true);
  assert.equal(errorOf(result).code, "SLP_SNAPSHOT_FILE_NOT_FOUND");
});

test("missing assignment produces a controlled assignment-not-found error", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const tools = await makeTools(t);

  const result = await executeSnapshot(tools, "assignment-missing", ["valid.txt"], agentFor(cwd, "peer"));
  assert.equal(result.isError, true);
  assert.equal(errorOf(result).code, "SLP_SNAPSHOT_ASSIGNMENT_NOT_FOUND");
});

test("byte hashing is deterministic for backslashes, spaced paths, CRLF versus LF, and UTF-8 multibyte content", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const fixtures = [
    { path: "backslash.txt", bytes: Buffer.from("back\\slash\n", "utf8") },
    { path: "dir with spaces/file name.txt", bytes: Buffer.from("spaces\r\n", "utf8") },
    { path: "crlf.txt", bytes: Buffer.from("same\r\n", "utf8") },
    { path: "lf.txt", bytes: Buffer.from("same\n", "utf8") },
    { path: "unicode/utf8.txt", bytes: Buffer.from("tiếng việt ✓\r\n", "utf8") },
  ];
  for (const fixture of fixtures) {
    writeBytes(cwd, fixture.path, fixture.bytes);
  }
  const tools = await makeTools(t);
  const scopePaths = fixtures.map((fixture) => fixture.path);
  const assignmentId = await createAssignment(tools, cwd, scopePaths);

  const result = await executeSnapshot(tools, assignmentId, [...scopePaths].reverse(), agentFor(cwd, "peer"));
  assert.equal(result.isError, false, JSON.stringify(structured(result)));
  const files = structured(result).files as Array<Record<string, unknown>>;
  const byPath = new Map(files.map((entry) => [entry.path, entry]));
  for (const fixture of fixtures) {
    const metadata = byPath.get(fixture.path);
    assert.notEqual(metadata, undefined, fixture.path);
    assert.equal(metadata!.bytes, fixture.bytes.length, fixture.path);
    assert.equal(metadata!.sha256, sha256Bytes(fixture.bytes), fixture.path);
  }
  assert.equal(byPath.get("crlf.txt")!.bytes, 6);
  assert.equal(byPath.get("lf.txt")!.bytes, 5);
  assert.notEqual(byPath.get("crlf.txt")!.sha256, byPath.get("lf.txt")!.sha256);
});
