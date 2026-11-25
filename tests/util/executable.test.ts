import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import {
  createSpawnSpec,
  resolveExecutable,
} from "../../server/util/executable.ts";
import { makeTempDir } from "./test-helpers.ts";

test("windows resolution uses PATH and PATHEXT order, including paths with spaces and Unicode", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const bin = path.join(root, "bin with spaces é");
  await mkdir(bin, { recursive: true });
  const exe = path.join(bin, "tool.exe");
  const cmd = path.join(bin, "tool.cmd");
  await writeFile(exe, "not really a binary");
  await writeFile(cmd, "@echo off\r\n");

  const resolved = resolveExecutable("tool", {
    platform: "win32",
    cwd: root,
    env: { Path: bin, PATHEXT: ".CMD;.EXE" },
    includeCurrentDirectory: false,
  });

  assert.ok(resolved);
  assert.equal(resolved.resolvedPath, cmd);
  assert.equal(resolved.extension, ".cmd");
  assert.equal(resolved.source, "path");
  assert.equal(resolved.requiresShellHost, true);
  assert.equal(resolved.shellHost, "cmd");
});

test("windows resolution preserves the discovered file casing when PATHEXT casing differs", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  const actual = path.join(bin, "ToOl.CmD");
  await writeFile(actual, "@echo off\r\n");

  const resolved = resolveExecutable("tool", {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".CMD" },
    includeCurrentDirectory: false,
  });

  assert.equal(resolved?.resolvedPath, actual);
});

test("windows resolution recognizes .ps1 through default or configured PATHEXT semantics", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const bin = path.join(root, "scripts with spaces");
  await mkdir(bin, { recursive: true });
  const script = path.join(bin, "deploy.ps1");
  await writeFile(script, "Write-Output ok\r\n");

  const configured = resolveExecutable("deploy", {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".PS1;.EXE" },
    includeCurrentDirectory: false,
  });
  const fallback = resolveExecutable("deploy", {
    platform: "win32",
    cwd: root,
    env: { PATH: bin },
    includeCurrentDirectory: false,
  });

  assert.equal(configured?.resolvedPath, script);
  assert.equal(configured?.extension, ".ps1");
  assert.equal(configured?.shellHost, "powershell");
  assert.equal(fallback?.resolvedPath, script);
});

test("an explicit relative executable path does not search PATH", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const localDir = path.join(root, "local tools");
  const pathDir = path.join(root, "path tools");
  await mkdir(localDir, { recursive: true });
  await mkdir(pathDir, { recursive: true });
  const localTool = path.join(localDir, "tool.cmd");
  const pathTool = path.join(pathDir, "tool.cmd");
  await writeFile(localTool, "@echo off\r\n");
  await writeFile(pathTool, "@echo off\r\n");

  const resolved = resolveExecutable("./local tools/tool.cmd", {
    platform: "win32",
    cwd: root,
    env: { PATH: pathDir, PATHEXT: ".CMD" },
  });

  assert.equal(resolved?.resolvedPath, localTool);
  assert.equal(resolved?.source, "explicit");
});

test("posix resolution consults injectable existence and executable checks without PATHEXT", () => {
  const executableChecks: string[] = [];
  const resolved = resolveExecutable("tool", {
    platform: "linux",
    cwd: "/work",
    env: { PATH: "/missing:/opt/tools" },
    fileExists: (candidate) => candidate === "/opt/tools/tool",
    isExecutable: (candidate) => {
      executableChecks.push(candidate);
      return candidate === "/opt/tools/tool";
    },
  });

  assert.equal(resolved?.resolvedPath, "/opt/tools/tool");
  assert.equal(resolved?.requiresShellHost, false);
  assert.deepEqual(executableChecks, ["/opt/tools/tool"]);
});

test("posix resolution rejects files that exist but are not executable", () => {
  const resolved = resolveExecutable("tool", {
    platform: "linux",
    cwd: "/work",
    env: { PATH: "/opt/tools" },
    fileExists: () => true,
    isExecutable: () => false,
  });

  assert.equal(resolved, null);
});

test("createSpawnSpec launches resolved executables directly with argv and no shell", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const bin = path.join(root, "bin with spaces");
  await mkdir(bin, { recursive: true });
  const exe = path.join(bin, "tool.exe");
  await writeFile(exe, "binary placeholder");

  const spec = createSpawnSpec("tool", ["arg with spaces", "plain"], {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".EXE" },
    includeCurrentDirectory: false,
  });

  assert.equal(spec.shell, false);
  assert.equal(spec.executable, exe);
  assert.deepEqual(spec.args, ["arg with spaces", "plain"]);
  assert.equal(spec.resolution.resolvedPath, exe);
  assert.equal(spec.shellCommand, undefined);
});

test("createSpawnSpec wraps .cmd in an explicit cmd host and records exact shell command evidence", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const bin = path.join(root, "bin with spaces");
  await mkdir(bin, { recursive: true });
  const cmd = path.join(bin, "tool.cmd");
  await writeFile(cmd, "@echo off\r\n");

  const spec = createSpawnSpec("tool", ["arg with spaces"], {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".CMD" },
    includeCurrentDirectory: false,
  });

  assert.equal(spec.shell, false);
  assert.match(spec.executable, /cmd(\.exe)?$/i);
  assert.deepEqual(spec.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(spec.windowsVerbatimArguments, true);
  assert.equal(spec.shellCommand?.kind, "cmd");
  assert.match(spec.shellCommand?.commandHash ?? "", /^[0-9a-f]{64}$/);
  assert.ok(spec.shellCommand?.command.includes(cmd));
  assert.ok(spec.shellCommand?.command.includes('"arg with spaces"'));
});

test("createSpawnSpec invokes .ps1 through PowerShell with -File while preserving argv entries", async (t) => {
  const root = await makeTempDir(t, "slp util exec-");
  const bin = path.join(root, "scripts");
  await mkdir(bin, { recursive: true });
  const script = path.join(bin, "tool.ps1");
  await writeFile(script, "param([string]$Value) Write-Output $Value\r\n");

  const spec = createSpawnSpec("tool", ["value with spaces"], {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".PS1" },
    includeCurrentDirectory: false,
  });

  assert.equal(spec.shell, false);
  assert.match(spec.executable, /powershell(\.exe)?$/i);
  assert.deepEqual(spec.args, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    "value with spaces",
  ]);
  assert.equal(spec.shellCommand, undefined);
});

test("a resolved .cmd with a spaced path can execute and receive a spaced argv entry", async (t) => {
  if (process.platform !== "win32") {
    t.skip("requires cmd.exe on Windows");
    return;
  }
  const root = await makeTempDir(t, "slp util exec real-");
  const bin = path.join(root, "bin with spaces é");
  await mkdir(bin, { recursive: true });
  const cmd = path.join(bin, "tool.cmd");
  await writeFile(cmd, "@echo off\r\necho [%~1]\r\n");

  const spec = createSpawnSpec("tool", ["hello world"], {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".CMD" },
    includeCurrentDirectory: false,
  });
  const result = spawnSync(spec.executable, spec.args, {
    encoding: "utf8",
    shell: spec.shell,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[hello world\]\r?\n/);
});

test("a resolved .cmd executes when its own path contains ampersands, carets, parentheses, and Unicode", async (t) => {
  if (process.platform !== "win32") {
    t.skip("requires cmd.exe on Windows");
    return;
  }
  const root = await makeTempDir(t, "slp util exec path escaping-");
  const bin = path.join(root, "bin & path (é) ^");
  await mkdir(bin, { recursive: true });
  const cmd = path.join(bin, "tool.cmd");
  await writeFile(cmd, "@echo off\r\necho path-ok [%~1]\r\n");

  const spec = createSpawnSpec("tool", ["value"], {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".CMD" },
    includeCurrentDirectory: false,
  });
  const result = spawnSync(spec.executable, spec.args, {
    encoding: "utf8",
    shell: spec.shell,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /path-ok \[value\]\r?\n/);
});

test("a resolved .cmd preserves metacharacters, percent signs, carets, quotes, and spaces inside argv entries", async (t) => {
  if (process.platform !== "win32") {
    t.skip("requires cmd.exe on Windows");
    return;
  }
  const root = await makeTempDir(t, "slp util exec escaping-");
  const bin = path.join(root, "bin with spaces");
  await mkdir(bin, { recursive: true });
  const cmd = path.join(bin, "tool.cmd");
  await writeFile(cmd, "@echo off\r\necho 1=[%~1]\r\necho 2=[%~2]\r\necho 3=[%~3]\r\necho 4=[%~4]\r\n");

  const args = ["a&echo bad", "%COMPUTERNAME%", "a^b", "quote \"inside\" and spaces"];
  const spec = createSpawnSpec("tool", args, {
    platform: "win32",
    cwd: root,
    env: { PATH: bin, PATHEXT: ".CMD" },
    includeCurrentDirectory: false,
  });
  const result = spawnSync(spec.executable, spec.args, {
    encoding: "utf8",
    shell: spec.shell,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });

  assert.equal(result.status, 0, result.stderr);
  for (const [index, arg] of args.entries()) {
    assert.match(result.stdout, new RegExp(`${index + 1}=\\[${arg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\r?\\n`));
  }
});

test("createSpawnSpec reports missing executables instead of falling through to a shell", () => {
  assert.throws(
    () =>
      createSpawnSpec("definitely-missing-slp-tool", [], {
        platform: "win32",
        cwd: "C:\\work",
        env: { PATH: "C:\\missing", PATHEXT: ".EXE;.CMD;.BAT;.PS1" },
        includeCurrentDirectory: false,
      }),
    /not found|missing/i,
  );
});
