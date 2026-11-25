import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";

import {
  GateRunner,
  MemoryGateOutputStore,
  type ProcessRunRequest,
  type ProcessRunResult,
  type ProcessRunner,
} from "../../server/integration/gate-runner.ts";
import { outputCapture } from "./helpers.ts";

class FakeProcessRunner implements ProcessRunner {
  readonly requests: ProcessRunRequest[] = [];
  private readonly respond: (request: ProcessRunRequest) => ProcessRunResult | Promise<ProcessRunResult>;

  constructor(respond: (request: ProcessRunRequest) => ProcessRunResult | Promise<ProcessRunResult>) {
    this.respond = respond;
  }

  async run(request: ProcessRunRequest): Promise<ProcessRunResult> {
    this.requests.push({ ...request, args: [...request.args] });
    return this.respond(request);
  }
}

function successfulResult(stdout = "", stderr = ""): ProcessRunResult {
  return {
    exitCode: 0,
    stdout: outputCapture(stdout),
    stderr: outputCapture(stderr),
    timedOut: false,
    killed: false,
  };
}

test("argv gate evidence records argv, hash, cwd, exit, duration, and redacted output refs", async () => {
  const secret = "sk-or-v1-abcdefghijklmnopqrstuvwxyz1234567890abcd";
  const processRunner = new FakeProcessRunner(() =>
    successfulResult(`ok token=${secret}\n`, "warning: token=ghp_abcdefghijklmnopqrstuvwxyz123456\n"),
  );
  const outputs = new MemoryGateOutputStore();
  const runner = new GateRunner({ processRunner, outputStore: outputs, platform: "win32" });
  const cwd = path.resolve("fixture repo with spaces");

  const evidence = await runner.run({
    itemId: "item-argv",
    artifactPrefix: "item-argv",
    command: { type: "argv", argv: ["node", "scripts/check.mjs", "--flag value"] },
    cwd,
    timeoutMs: 2_500,
  });

  assert.equal(processRunner.requests.length, 1);
  const request = processRunner.requests[0];
  assert.ok(request);
  assert.equal(request.executable, "node");
  assert.deepEqual(request.args, ["scripts/check.mjs", "--flag value"]);
  assert.equal(request.cwd, cwd);
  assert.equal(request.timeoutMs, 2_500);
  assert.equal(request.env, undefined);
  assert.equal(request.maxOutputBytes, 64 * 1024);
  assert.equal(request.signal instanceof AbortSignal, true);
  assert.equal(evidence.outcome, "green");
  assert.equal(evidence.exitCode, 0);
  assert.equal(evidence.cwd, cwd);
  assert.equal(typeof evidence.durationMs, "number");
  assert.ok(evidence.durationMs >= 0);
  assert.deepEqual(evidence.invocation.mode, "argv");
  if (evidence.invocation.mode !== "argv") throw new Error("expected argv invocation");
  assert.deepEqual(evidence.invocation.argv, ["node", "scripts/check.mjs", "--flag value"]);
  assert.equal(
    evidence.invocation.commandHash,
    createHash("sha256").update(JSON.stringify(["node", "scripts/check.mjs", "--flag value"])).digest("hex"),
  );
  assert.equal(evidence.timedOut, false);
  assert.equal(evidence.killed, false);
  assert.ok(evidence.stdout.artifactRef);
  assert.ok(evidence.stderr.artifactRef);
  assert.equal(typeof evidence.stdout.sha256, "string");
  assert.equal(typeof evidence.stderr.sha256, "string");
  assert.ok(!evidence.stdout.excerpt.includes(secret));
  assert.ok(!evidence.stderr.excerpt.includes("ghp_abcdefghijklmnopqrstuvwxyz123456"));
  assert.equal(evidence.stdout.redactions > 0, true);
  assert.equal(evidence.stderr.redactions > 0, true);
  const stdoutArtifact = outputs.read(evidence.stdout.artifactRef);
  const stderrArtifact = outputs.read(evidence.stderr.artifactRef);
  assert.ok(stdoutArtifact);
  assert.ok(stderrArtifact);
  assert.ok(!stdoutArtifact.includes(secret));
  assert.ok(!stderrArtifact.includes("ghp_abcdefghijklmnopqrstuvwxyz123456"));
  assert.match(stdoutArtifact, /\[redacted:/);
  assert.match(stderrArtifact, /\[redacted:/);
});

test("shell fallback uses declared shell, records shell kind and command hash, and omits raw shell text", async () => {
  const command = "Write-Output gate-ok; exit 0";
  const processRunner = new FakeProcessRunner(() => successfulResult("gate-ok"));
  const outputs = new MemoryGateOutputStore();
  const runner = new GateRunner({ processRunner, outputStore: outputs, platform: "win32" });

  const evidence = await runner.run({
    itemId: "item-shell",
    artifactPrefix: "item-shell",
    command: { type: "shell", command, shell: "powershell" },
    cwd: process.cwd(),
    timeoutMs: 1_000,
  });

  assert.equal(processRunner.requests.length, 1);
  const request = processRunner.requests[0];
  assert.ok(request);
  assert.equal(request.executable, "powershell.exe");
  assert.deepEqual(request.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.equal(request.args[3], command);
  assert.equal(evidence.outcome, "green");
  if (evidence.invocation.mode !== "shell") throw new Error("expected shell invocation");
  assert.equal(evidence.invocation.shell, "powershell");
  assert.equal(evidence.invocation.commandHash, createHash("sha256").update(command, "utf8").digest("hex"));
  assert.ok(!JSON.stringify(evidence.invocation).includes(command));
});

test("shell fallback defaults to PowerShell on Windows", async () => {
  const processRunner = new FakeProcessRunner(() => successfulResult());
  const runner = new GateRunner({
    processRunner,
    outputStore: new MemoryGateOutputStore(),
    platform: "win32",
  });

  const evidence = await runner.run({
    itemId: "item-shell-default",
    artifactPrefix: "item-shell-default",
    command: { type: "shell", command: "exit 0" },
    cwd: process.cwd(),
    timeoutMs: 500,
  });

  assert.equal(processRunner.requests[0]?.executable, "powershell.exe");
  if (evidence.invocation.mode !== "shell") throw new Error("expected shell invocation");
  assert.equal(evidence.invocation.shell, "powershell");
});

test("timeout result is timeout evidence with kill status and no green outcome", async () => {
  const processRunner = new FakeProcessRunner(() => ({
    exitCode: null,
    stdout: outputCapture("partial"),
    stderr: outputCapture("still running"),
    timedOut: true,
    killed: true,
    signal: "SIGTERM",
  }));
  const runner = new GateRunner({
    processRunner,
    outputStore: new MemoryGateOutputStore(),
    platform: "win32",
  });

  const evidence = await runner.run({
    itemId: "item-timeout",
    artifactPrefix: "item-timeout",
    command: { type: "argv", argv: ["node", "never-finishes.js"] },
    cwd: process.cwd(),
    timeoutMs: 10,
  });

  assert.equal(evidence.outcome, "timeout");
  assert.equal(evidence.exitCode, null);
  assert.equal(evidence.timedOut, true);
  assert.equal(evidence.killed, true);
  assert.equal(evidence.stdout.excerpt.includes("partial"), true);
  assert.equal(evidence.stderr.excerpt.includes("still running"), true);
});

test("gate runner enforces timeout through the process abort signal", async () => {
  const processRunner = new FakeProcessRunner(
    (request) =>
      new Promise<ProcessRunResult>((resolve) => {
        request.signal?.addEventListener(
          "abort",
          () =>
            resolve({
              exitCode: null,
              stdout: outputCapture("partial"),
              stderr: outputCapture(""),
              timedOut: false,
              killed: true,
            }),
          { once: true },
        );
        setTimeout(() => resolve(successfulResult("late")), 100);
      }),
  );
  const runner = new GateRunner({
    processRunner,
    outputStore: new MemoryGateOutputStore(),
    platform: "win32",
  });

  const evidence = await runner.run({
    itemId: "item-central-timeout",
    artifactPrefix: "item-central-timeout",
    command: { type: "argv", argv: ["node", "slow.js"] },
    cwd: process.cwd(),
    timeoutMs: 5,
  });

  assert.equal(evidence.outcome, "timeout");
  assert.equal(evidence.timedOut, true);
  assert.equal(evidence.killed, true);
  assert.equal(processRunner.requests[0]?.signal?.aborted, true);
});

test("spawn or process-runner error is error evidence rather than a green gate", async () => {
  const processRunner = new FakeProcessRunner(() => ({
    exitCode: null,
    stdout: outputCapture(""),
    stderr: outputCapture(""),
    timedOut: false,
    killed: false,
    error: "spawn node ENOENT",
  }));
  const runner = new GateRunner({
    processRunner,
    outputStore: new MemoryGateOutputStore(),
    platform: "win32",
  });

  const evidence = await runner.run({
    itemId: "item-spawn-error",
    artifactPrefix: "item-spawn-error",
    command: { type: "argv", argv: ["missing-command"] },
    cwd: process.cwd(),
    timeoutMs: 500,
  });

  assert.equal(evidence.outcome, "error");
  assert.equal(evidence.exitCode, null);
  assert.match(evidence.error ?? "", /ENOENT/);
});

test("an aborted gate is cancellation evidence even when the runner reports abort as an error", async () => {
  const processRunner = new FakeProcessRunner(() => ({
    exitCode: null,
    stdout: outputCapture(""),
    stderr: outputCapture(""),
    timedOut: false,
    killed: true,
    error: "aborted before process start",
  }));
  const runner = new GateRunner({
    processRunner,
    outputStore: new MemoryGateOutputStore(),
    platform: "win32",
  });
  const controller = new AbortController();
  controller.abort();

  const evidence = await runner.run({
    itemId: "item-cancelled",
    artifactPrefix: "item-cancelled",
    command: { type: "argv", argv: ["node", "--version"] },
    cwd: process.cwd(),
    timeoutMs: 500,
    signal: controller.signal,
  });

  assert.equal(evidence.outcome, "cancelled");
  assert.equal(evidence.killed, true);
});

test("artifact persistence failure downgrades a zero exit to error evidence", async () => {
  const processRunner = new FakeProcessRunner(() => successfulResult("ok"));
  const outputStore = {
    async write(): Promise<{ artifactRef: string }> {
      throw new Error("disk full");
    },
  };
  const runner = new GateRunner({ processRunner, outputStore, platform: "win32" });

  const evidence = await runner.run({
    itemId: "item-artifact-error",
    artifactPrefix: "item-artifact-error",
    command: { type: "argv", argv: ["node", "--version"] },
    cwd: process.cwd(),
    timeoutMs: 500,
  });

  assert.equal(evidence.outcome, "error");
  assert.equal(evidence.exitCode, 0);
  assert.match(evidence.error ?? "", /evidence|artifact|disk full/i);
  assert.match(evidence.stdout.artifactError ?? "", /disk full/);
});

test("artifact prefixes that sanitize to the same text still receive distinct refs", async () => {
  const outputs = new MemoryGateOutputStore();
  const first = await outputs.write({ artifactPrefix: "a/b", stream: "stdout", text: "first" });
  const second = await outputs.write({ artifactPrefix: "a_b", stream: "stdout", text: "second" });

  assert.notEqual(first.artifactRef, second.artifactRef);
  assert.equal(outputs.read(first.artifactRef), "first");
  assert.equal(outputs.read(second.artifactRef), "second");
});

test("invalid command shapes are rejected before any process starts", async () => {
  const processRunner = new FakeProcessRunner(() => successfulResult());
  const runner = new GateRunner({
    processRunner,
    outputStore: new MemoryGateOutputStore(),
    platform: "win32",
  });

  await assert.rejects(
    () =>
      runner.run({
        itemId: "empty-argv",
        artifactPrefix: "empty-argv",
        command: { type: "argv", argv: [] },
        cwd: process.cwd(),
        timeoutMs: 500,
      }),
    /argv/i,
  );
  await assert.rejects(
    () =>
      runner.run({
        itemId: "empty-shell",
        artifactPrefix: "empty-shell",
        command: { type: "shell", command: "   " },
        cwd: process.cwd(),
        timeoutMs: 500,
      }),
    /command/i,
  );
  assert.equal(processRunner.requests.length, 0);
});
