import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { GateEvidence, GateRunInput } from "../../server/integration/gate-runner.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { MergeIntegrationAdapter, readDeclaredGateCommand } from "../../server/plugin/merge-adapter.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeTempWorkspace } from "./test-helpers.ts";
import { writeFile } from "node:fs/promises";

function outputRef(stream: "stdout" | "stderr") {
  return {
    artifactRef: `artifact/${stream}.log`,
    sha256: "f".repeat(64),
    bytes: 3,
    truncated: false,
    redactions: 0,
    excerpt: stream === "stdout" ? "ok\n" : "",
    excerptBytes: stream === "stdout" ? 3 : 0,
    excerptTruncated: false,
  };
}

function fakeEvidence(input: GateRunInput, outcome: GateEvidence["outcome"] = "green"): GateEvidence {
  return {
    schemaVersion: 1,
    outcome,
    invocation: input.command.type === "argv"
      ? { mode: "argv", argv: [...input.command.argv], commandHash: "a".repeat(64) }
      : { mode: "shell", shell: input.command.shell ?? "powershell", commandHash: "b".repeat(64) },
    cwd: input.cwd,
    exitCode: outcome === "green" ? 0 : 1,
    durationMs: 12,
    stdout: outputRef("stdout"),
    stderr: outputRef("stderr"),
    timedOut: false,
    killed: false,
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
  };
}

function makeRunner(calls: GateRunInput[], outcome: GateEvidence["outcome"] = "green") {
  return {
    async run(input: GateRunInput): Promise<GateEvidence> {
      calls.push(structuredClone(input) as GateRunInput);
      return fakeEvidence(input, outcome);
    },
  };
}

test("readDeclaredGateCommand accepts an explicit protocol line and treats placeholders as undeclared", () => {
  assert.deepEqual(readDeclaredGateCommand("# Protocol\r\n\r\n- Gate command: npm run check\r\n"), {
    type: "shell",
    command: "npm run check",
  });
  assert.equal(readDeclaredGateCommand("- Gate command: not declared\n"), null);
  assert.equal(readDeclaredGateCommand("- Gate command:\n"), null);
  assert.equal(readDeclaredGateCommand("# no gate here\n"), null);
});

test("merge status is read-only and empty for a workspace whose integration store does not exist", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime();
  t.after(async () => deskRuntime.closeAll());
  const calls: GateRunInput[] = [];
  const adapter = new MergeIntegrationAdapter({ deskRuntime, gateRunner: makeRunner(calls) });

  const status = await adapter.status(cwd);
  assert.equal(status.integrationStore.exists, false);
  assert.deepEqual(status.integrationStore.items, []);
  assert.deepEqual(status.deskItems, []);
  assert.equal(calls.length, 0);
  const deskStatus = await deskRuntime.status(cwd);
  assert.equal(deskStatus.deskExists, false, "read-only merge status must not initialize the desk");
});

test("runGate uses an explicit argv command, records evidence inside the desk, and never merges or pushes", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime();
  t.after(async () => deskRuntime.closeAll());
  const calls: GateRunInput[] = [];
  const adapter = new MergeIntegrationAdapter({ deskRuntime, gateRunner: makeRunner(calls) });

  const result = await adapter.runGate({
    workspaceCwd: cwd,
    command: { type: "argv", argv: ["node", "-e", "process.exit(0)"] },
    timeoutMs: 5_000,
  });

  assert.equal(result.status, "completed");
  if (result.status !== "completed") return;
  assert.equal(result.evidence.outcome, "green");
  assert.equal(result.mergeExecuted, false);
  assert.equal(result.pushed, false);
  assert.equal(result.integrationAttemptRecorded, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.cwd, deskRuntime.identityFor(cwd).canonicalPath);
  assert.deepEqual(calls[0]?.command, { type: "argv", argv: ["node", "-e", "process.exit(0)"] });
  const evidenceText = await readFile(result.evidencePath, "utf8");
  const stored = JSON.parse(evidenceText) as { mergeExecuted?: boolean; evidence?: { outcome?: string } };
  assert.equal(stored.mergeExecuted, false);
  assert.equal(stored.evidence?.outcome, "green");
  assert.equal(result.evidencePath.includes(join(".paseo-slp", "desk")), true);
});

test("runGate falls back to the workspace protocol command and preserves shell semantics", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime();
  t.after(async () => deskRuntime.closeAll());
  const protocol = await deskRuntime.ensureWorkspaceProtocol(cwd, "demo project");
  await writeFile(protocol.path, "# Protocol\n\n- Gate command: npm run check\n", "utf8");
  const calls: GateRunInput[] = [];
  const adapter = new MergeIntegrationAdapter({ deskRuntime, gateRunner: makeRunner(calls) });

  const result = await adapter.runGate({ workspaceCwd: cwd, timeoutMs: 5_000 });

  assert.equal(result.status, "completed");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.command, { type: "shell", command: "npm run check" });
});

test("runGate returns a typed capability gap when no command is declared and does not start a process", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime();
  t.after(async () => deskRuntime.closeAll());
  const calls: GateRunInput[] = [];
  const adapter = new MergeIntegrationAdapter({ deskRuntime, gateRunner: makeRunner(calls) });

  const result = await adapter.runGate({ workspaceCwd: cwd, timeoutMs: 5_000 });

  assert.equal(result.status, "capability_gap");
  if (result.status !== "capability_gap") return;
  assert.equal(result.capabilityGap.code, "CAPABILITY_GAP");
  assert.equal(result.capabilityGap.capability, "merge-gate-execution");
  assert.equal(calls.length, 0);
});

test("runner failures are typed errors with evidence of the failing command, never fake success", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime();
  t.after(async () => deskRuntime.closeAll());
  const adapter = new MergeIntegrationAdapter({
    deskRuntime,
    gateRunner: {
      async run(): Promise<GateEvidence> {
        throw new Error("spawn exploded");
      },
    },
  });

  const result = await adapter.runGate({
    workspaceCwd: cwd,
    command: { type: "shell", command: "npm test" },
    timeoutMs: 5_000,
  });
  assert.equal(result.status, "error");
  if (result.status !== "error") return;
  assert.match(result.error.message, /spawn exploded/);
  assert.equal(result.mergeExecuted, false);
});
