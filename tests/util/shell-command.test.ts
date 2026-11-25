import assert from "node:assert/strict";
import test from "node:test";

import { createHash } from "node:crypto";

import {
  createLegacyShellCommand,
  createShellCommand,
  defaultShellKindForPlatform,
  hashShellCommand,
  hashShellCommandText,
} from "../../server/util/shell-command.ts";

test("default legacy shell is PowerShell on Windows and sh elsewhere", () => {
  assert.equal(defaultShellKindForPlatform("win32"), "powershell");
  assert.equal(defaultShellKindForPlatform("linux"), "sh");
  assert.equal(defaultShellKindForPlatform("darwin"), "sh");
});

test("PowerShell shell representation records exact command, kind, executable, and invocation args", () => {
  const command = "Write-Output \"line one`r`nline two\"";
  const shell = createShellCommand("powershell", command);

  assert.equal(shell.kind, "powershell");
  assert.equal(shell.executable, "powershell.exe");
  assert.equal(shell.command, command);
  assert.deepEqual(shell.args, ["-NoProfile", "-NonInteractive", "-Command", command]);
  assert.equal(shell.hashAlgorithm, "sha256");
  assert.equal(shell.commandHash, createHash("sha256").update(command, "utf8").digest("hex"));
  assert.match(shell.semanticHash, /^[0-9a-f]{64}$/);
});

test("cmd shell representation uses explicit cmd /c semantics", () => {
  const command = "echo hello";
  const shell = createShellCommand("cmd", command);

  assert.equal(shell.kind, "cmd");
  assert.equal(shell.executable, "cmd.exe");
  assert.deepEqual(shell.args, ["/d", "/s", "/c", command]);
});

test("legacy shell strings are explicit about the selected shell instead of ambient shell lookup", () => {
  const windows = createLegacyShellCommand("exit 0", { platform: "win32" });
  const posix = createLegacyShellCommand("exit 0", { platform: "linux" });
  const custom = createLegacyShellCommand("exit 0", {
    platform: "win32",
    kind: "cmd",
    executable: "C:\\Windows\\System32\\cmd.exe",
  });

  assert.equal(windows.kind, "powershell");
  assert.equal(posix.kind, "sh");
  assert.equal(custom.kind, "cmd");
  assert.equal(custom.executable, "C:\\Windows\\System32\\cmd.exe");
});

test("shell command text hash is exact: CRLF and LF forms hash differently", () => {
  const lf = hashShellCommandText("echo one\necho two");
  const crlf = hashShellCommandText("echo one\r\necho two");

  assert.notEqual(lf, crlf);
  assert.equal(lf, hashShellCommandText("echo one\necho two"));
  assert.equal(lf, createHash("sha256").update("echo one\necho two", "utf8").digest("hex"));
});

test("semantic shell hash includes shell kind so equal text in different shells is distinct", () => {
  assert.notEqual(hashShellCommand("cmd", "echo hi"), hashShellCommand("powershell", "echo hi"));
});

test("shell command validation rejects empty commands and NUL bytes", () => {
  assert.throws(() => createShellCommand("powershell", ""), /empty/i);
  assert.throws(() => createShellCommand("cmd", "echo bad\0"), /NUL/i);
});
