import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { GateRunner, MemoryGateOutputStore } from "../../server/integration/gate-runner.ts";
import { LocalProcessRunner } from "../../server/integration/process-runner.ts";

// Real-shell proof suite: executes real powershell.exe, cmd.exe, and .cmd shims.
// These tests are the acceptance evidence for KI-16a/c/d — FakeProcessRunner
// coverage cannot prove shell exit-code semantics or quoting truth.
// Platform-gated: win32-only, explicit skip reason elsewhere.

const isWindows = process.platform === "win32";
const win32test = isWindows ? test : test.skip;
const SKIP_REASON = "real-shell gates require win32 shells";

function realRunner(): GateRunner {
  return new GateRunner({
    processRunner: new LocalProcessRunner(),
    outputStore: new MemoryGateOutputStore(),
  });
}

interface TempFixture {
  root: string;
  cleanup: () => void;
}

function makeTempFixture(label: string): TempFixture {
  const root = mkdtempSync(path.join(tmpdir(), `slp-fix02-${label}-`));
  return {
    root,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

void win32test("powershell shell gate: failing native command followed by succeeding statement yields red with true exit code", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("psexit");
  try {
    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "ps-exit-collapse",
      artifactPrefix: "ps-exit-collapse",
      // cmd.exe /c exit 7 is a failing native command; the trailing echo succeeds.
      // PowerShell 5.1 collapse: without exit propagation the shell exits 0 (false green).
      command: { type: "shell", command: "cmd.exe /c exit 7; echo done", shell: "powershell" },
      cwd: fixture.root,
      timeoutMs: 20_000,
    });
    assert.equal(evidence.outcome, "red", `expected red, got ${evidence.outcome} (exit ${String(evidence.exitCode)})`);
    assert.equal(evidence.exitCode, 7);
  } finally {
    fixture.cleanup();
  }
});

void win32test("cmd shell gate: failing native command followed by succeeding statement yields red with true exit code", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("cmdexit");
  try {
    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "cmd-exit-collapse",
      artifactPrefix: "cmd-exit-collapse",
      // Inner failing native command, then a succeeding echo. cmd errorlevel collapse
      // without propagation: the shell exits with echo's 0 (false green).
      command: { type: "shell", command: "cmd.exe /c exit 7 & echo done", shell: "cmd" },
      cwd: fixture.root,
      timeoutMs: 20_000,
    });
    assert.equal(evidence.outcome, "red", `expected red, got ${evidence.outcome} (exit ${String(evidence.exitCode)})`);
    assert.equal(evidence.exitCode, 7);
  } finally {
    fixture.cleanup();
  }
});

void win32test("powershell shell gate: succeeding command stays green with exit 0", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("psgreen");
  try {
    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "ps-green",
      artifactPrefix: "ps-green",
      command: { type: "shell", command: "echo hello", shell: "powershell" },
      cwd: fixture.root,
      timeoutMs: 20_000,
    });
    assert.equal(evidence.outcome, "green");
    assert.equal(evidence.exitCode, 0);
  } finally {
    fixture.cleanup();
  }
});

void win32test("cmd shell gate: command quoting a path-with-spaces executes correctly (verbatim quoting)", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("cmdquote");
  try {
    // Fixture script inside a directory whose name contains spaces.
    const spacedDir = path.join(fixture.root, "dir with spaces");
    mkdirSync(spacedDir, { recursive: true });
    const scriptPath = path.join(spacedDir, "marker-script.cmd");
    writeFileSync(scriptPath, "@echo off\r\necho MARKER-OUTPUT-42\r\nexit /b 0\r\n", "utf8");

    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "cmd-spaced-path",
      artifactPrefix: "cmd-spaced-path",
      // The gate command quotes the spaced path — verbatim quoting machinery must
      // carry it through cmd.exe parsing unmangled.
      command: { type: "shell", command: `"${scriptPath}"`, shell: "cmd" },
      cwd: fixture.root,
      timeoutMs: 20_000,
    });
    assert.equal(evidence.outcome, "green", `expected green, got ${evidence.outcome}: ${evidence.error ?? ""} stderr: ${evidence.stderr.excerpt}`);
    assert.equal(evidence.exitCode, 0);
    assert.ok(evidence.stdout.excerpt.includes("MARKER-OUTPUT-42"), `stdout should carry marker, got: ${evidence.stdout.excerpt}`);
    assert.equal(existsSync(fixture.root), true, "fixture root must still exist before cleanup");
  } finally {
    fixture.cleanup();
  }
  assert.equal(existsSync(fixture.root), false, "fixture cleanup must remove temp directories");
});

void win32test("argv gate: npm .cmd shim resolves and executes on win32 (shell:false)", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("argvnpm");
  try {
    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "argv-npm",
      artifactPrefix: "argv-npm",
      command: { type: "argv", argv: ["npm", "--version"] },
      cwd: fixture.root,
      timeoutMs: 30_000,
    });
    assert.equal(evidence.outcome, "green", `expected green, got ${evidence.outcome}: ${evidence.error ?? ""}`);
    assert.equal(evidence.exitCode, 0);
  } finally {
    fixture.cleanup();
  }
});

void win32test("argv gate: command-not-found is distinguishable from infrastructure failure", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("argv404");
  try {
    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "argv-missing",
      artifactPrefix: "argv-missing",
      command: { type: "argv", argv: ["slp-fix02-definitely-not-a-real-executable-xyz"] },
      cwd: fixture.root,
      timeoutMs: 10_000,
    });
    assert.equal(evidence.outcome, "error");
    assert.equal(evidence.exitCode, null);
    assert.ok(evidence.error, "error evidence must be present");
    assert.match(evidence.error ?? "", /not found/i, "error must name command-not-found, not a bare ENOENT or infra failure");
  } finally {
    fixture.cleanup();
  }
});

void win32test("argv gate: explicit relative executable path with spaces executes through verbatim quoting", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("argvspace");
  try {
    const spacedDir = path.join(fixture.root, "bin with spaces");
    mkdirSync(spacedDir, { recursive: true });
    const scriptPath = path.join(spacedDir, "argv-marker.cmd");
    writeFileSync(scriptPath, "@echo off\r\necho ARGV-MARKER-99\r\nexit /b 0\r\n", "utf8");

    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "argv-spaced",
      artifactPrefix: "argv-spaced",
      command: { type: "argv", argv: [scriptPath] },
      cwd: fixture.root,
      timeoutMs: 20_000,
    });
    assert.equal(evidence.outcome, "green", `expected green, got ${evidence.outcome}: ${evidence.error ?? ""} stderr: ${evidence.stderr.excerpt}`);
    assert.ok(evidence.stdout.excerpt.includes("ARGV-MARKER-99"), `stdout should carry marker, got: ${evidence.stdout.excerpt}`);
  } finally {
    fixture.cleanup();
  }
});

void win32test("powershell shell gate: single failing native command propagates its exact nonzero code", { skip: isWindows ? false : SKIP_REASON }, async () => {
  const fixture = makeTempFixture("psexact");
  try {
    const runner = realRunner();
    const evidence = await runner.run({
      itemId: "ps-exact-code",
      artifactPrefix: "ps-exact-code",
      command: { type: "shell", command: "cmd.exe /c exit 13", shell: "powershell" },
      cwd: fixture.root,
      timeoutMs: 20_000,
    });
    assert.equal(evidence.outcome, "red");
    assert.equal(evidence.exitCode, 13);
  } finally {
    fixture.cleanup();
  }
});
