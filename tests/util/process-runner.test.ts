import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import {
  killProcessTree,
  NodeProcessRunner,
  runProcess,
} from "../../server/util/process-runner.ts";
import { makeTempDir } from "./test-helpers.ts";

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return false;
  }
}

async function waitForProcessExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !processAlive(pid);
}

test("captures stdout and stderr exactly, including mixed CRLF and LF", async () => {
  const result = await runProcess({
    executable: process.execPath,
    args: [
      "-e",
      "process.stdout.write('out-a\\r\\nout-b\\n');process.stderr.write('err-a\\r\\nerr-b\\n');process.exitCode=3",
    ],
    timeoutMs: 5_000,
  });

  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout.text, "out-a\r\nout-b\n");
  assert.equal(result.stderr.text, "err-a\r\nerr-b\n");
  assert.equal(result.stdout.bytes, Buffer.byteLength(result.stdout.text, "utf8"));
  assert.equal(result.stdout.truncated, false);
  assert.equal(result.timedOut, false);
  assert.equal(result.killed, false);
  assert.equal(result.error, undefined);
});

test("input is written to stdin without invoking a shell", async () => {
  const result = await runProcess({
    executable: process.execPath,
    args: ["-e", "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>process.stdout.write(s))"],
    input: "stdin with spaces é\r\nnext",
    timeoutMs: 5_000,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.text, "stdin with spaces é\r\nnext");
});

test("redaction hooks are applied per stream after capture", async () => {
  const seenStreams: string[] = [];
  const result = await runProcess({
    executable: process.execPath,
    args: [
      "-e",
      "process.stdout.write('token=stdout-secret');process.stderr.write('token=stderr-secret')",
    ],
    timeoutMs: 5_000,
    redactors: [
      (text, stream) => {
        seenStreams.push(stream);
        return text.replaceAll(`${stream}-secret`, "[redacted]");
      },
    ],
  });

  assert.equal(result.stdout.text, "token=[redacted]");
  assert.equal(result.stderr.text, "token=[redacted]");
  assert.deepEqual(seenStreams.sort(), ["stderr", "stdout"]);
});

test("maxOutputBytes bounds captured output and marks it truncated", async () => {
  const result = await runProcess({
    executable: process.execPath,
    args: ["-e", "process.stdout.write('0123456789')"],
    timeoutMs: 5_000,
    maxOutputBytes: 4,
  });

  assert.equal(result.stdout.text, "0123");
  assert.equal(result.stdout.bytes, 4);
  assert.equal(result.stdout.truncated, true);
});

test("timeout uses the injectable process-tree killer and reports timeout state", async () => {
  const killedPids: number[] = [];
  const result = await runProcess(
    {
      executable: process.execPath,
      args: ["-e", "setTimeout(()=>{},10_000)"],
      timeoutMs: 40,
    },
    {
      killTree: async (pid) => {
        killedPids.push(pid);
        process.kill(pid, "SIGKILL");
      },
    },
  );

  assert.equal(result.timedOut, true);
  assert.equal(result.killed, true);
  assert.equal(result.exitCode, null);
  assert.equal(killedPids.length, 1);
  assert.equal(killedPids[0], result.pid);
});

test("default timeout terminates the direct child process", async () => {
  const result = await runProcess({
    executable: process.execPath,
    args: ["-e", "setTimeout(()=>{},10_000)"],
    timeoutMs: 50,
  });

  assert.equal(result.timedOut, true);
  assert.equal(result.killed, true);
  assert.ok(result.pid);
  assert.equal(await waitForProcessExit(result.pid), true);
});

test("a hanging taskkill runner does not prevent timeout fallback to direct termination", async (t) => {
  const root = await makeTempDir(t, "slp util hanging taskkill-");
  const pidFile = path.join(root, "child pid.txt");
  const childScript = path.join(root, "child.cjs");
  await writeFile(
    childScript,
    "require('node:fs').writeFileSync(process.argv[2], String(process.pid));setTimeout(()=>{},10_000)",
  );

  let finished = false;
  const running = runProcess(
    {
      executable: process.execPath,
      args: [childScript, pidFile],
      timeoutMs: 40,
    },
    {
      platform: "win32",
      taskkillTimeoutMs: 25,
      taskkillRunner: () => new Promise(() => undefined),
    },
  ).then((result) => {
    finished = true;
    return result;
  });

  try {
    const deadline = Date.now() + 1_000;
    while (!finished && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(finished, true, "runner should not wait forever for taskkill");
    const result = await running;
    assert.equal(result.timedOut, true);
    assert.equal(result.killed, true);
  } finally {
    if (!finished) {
      try {
        const pid = Number.parseInt(await readFile(pidFile, "utf8"), 10);
        if (Number.isInteger(pid)) {
          process.kill(pid, "SIGKILL");
        }
      } catch {
        // Best-effort cleanup for the intentionally hanging red-path implementation.
      }
      await running.catch(() => undefined);
    }
  }
});

test("default timeout terminates a spawned grandchild in the process tree", async (t) => {
  const root = await makeTempDir(t, "slp util tree kill-");
  const parentScript = path.join(root, "parent with spaces.cjs");
  await writeFile(
    parentScript,
    [
      "const { spawn } = require('node:child_process');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });",
      "process.stdout.write(String(child.pid) + '\\n');",
      "setInterval(()=>{},1000);",
    ].join("\n"),
  );

  const result = await runProcess({
    executable: process.execPath,
    args: [parentScript],
    timeoutMs: 150,
  });

  assert.equal(result.timedOut, true);
  assert.equal(result.killed, true);
  const grandchildPid = Number.parseInt(result.stdout.text.trim(), 10);
  assert.ok(Number.isInteger(grandchildPid), `expected grandchild pid in stdout, got ${JSON.stringify(result.stdout.text)}`);
  try {
    assert.equal(await waitForProcessExit(grandchildPid), true, "grandchild should be killed with the tree");
  } finally {
    if (processAlive(grandchildPid)) {
      try {
        process.kill(grandchildPid, "SIGKILL");
      } catch {
        // Best-effort test cleanup only.
      }
    }
  }
});

test("close waits for an in-flight tree killer so termination errors are not lost", async () => {
  const result = await runProcess(
    {
      executable: process.execPath,
      args: ["-e", "setTimeout(()=>{},30)"],
      timeoutMs: 10,
    },
    {
      killTree: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        throw new Error("injected tree-kill failure");
      },
    },
  );

  assert.equal(result.timedOut, true);
  assert.match(result.error ?? "", /tree-kill failure|termination failed/i);
});

test("AbortSignal cancellation kills the process without marking it as a timeout", async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40);
  try {
    const result = await runProcess({
      executable: process.execPath,
      args: ["-e", "setTimeout(()=>{},10_000)"],
      timeoutMs: 5_000,
      signal: controller.signal,
    });

    assert.equal(result.timedOut, false);
    assert.equal(result.killed, true);
    assert.equal(result.exitCode, null);
  } finally {
    clearTimeout(timer);
  }
});

test("an already-aborted signal prevents process creation", async () => {
  const controller = new AbortController();
  controller.abort();
  let spawnCalls = 0;
  const countingSpawn = ((executable: string, args: string[], options: object) => {
    spawnCalls += 1;
    return nodeSpawn(executable, args, options);
  }) as typeof nodeSpawn;

  const result = await runProcess(
    {
      executable: process.execPath,
      args: ["-e", "setTimeout(()=>{},10_000)"],
      timeoutMs: 5_000,
      signal: controller.signal,
    },
    { spawnImpl: countingSpawn },
  );

  assert.equal(spawnCalls, 0);
  assert.equal(result.killed, true);
  assert.equal(result.exitCode, null);
  assert.match(result.error ?? "", /abort/i);
});

test("spawn failure is returned as process error evidence rather than throwing", async (t) => {
  const root = await makeTempDir(t, "slp util missing spawn-");
  const missing = path.join(root, "missing executable with spaces.exe");
  const result = await runProcess({
    executable: missing,
    args: [],
    timeoutMs: 1_000,
  });

  assert.equal(result.exitCode, null);
  assert.equal(result.killed, false);
  assert.match(result.error ?? "", /ENOENT|not found/i);
});

test("NodeProcessRunner implements the reusable ProcessRunner interface", async () => {
  const runner = new NodeProcessRunner();
  const result = await runner.run({
    executable: process.execPath,
    args: ["-e", "process.stdout.write('runner-ok')"],
    cwd: process.cwd(),
    timeoutMs: 5_000,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.text, "runner-ok");
});

test("windows process-tree kill invokes taskkill with /T /F through an injectable runner", async () => {
  const calls: Array<{ executable: string; args: string[] }> = [];
  await killProcessTree(4321, {
    platform: "win32",
    taskkillRunner: async (executable, args) => {
      calls.push({ executable, args: [...args] });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0]?.executable ?? "", /taskkill(\.exe)?$/i);
  assert.deepEqual(calls[0]?.args, ["/PID", "4321", "/T", "/F"]);
});

test("posix process-tree kill targets the negative process-group id through injectable kill", async () => {
  const calls: Array<{ pid: number; signal: NodeJS.Signals }> = [];
  await killProcessTree(4321, {
    platform: "linux",
    kill: (pid, signal) => {
      calls.push({ pid, signal: signal ?? "SIGKILL" });
    },
  });

  assert.deepEqual(calls, [{ pid: -4321, signal: "SIGKILL" }]);
});
