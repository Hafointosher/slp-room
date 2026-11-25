import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import {
  buildCmdBatchSpawnSpec,
  buildPaseoSpawnSpec,
  buildWindowsCmdBatchCommand,
  quoteCmdBatchArgument,
  redactSecrets,
  runProcessCapture,
  scrubPaseoEnvironment,
} from "../../scripts/paseo-cli.mjs";

async function makeTempDir(t: TestContext, prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test("Windows .cmd command construction quotes a batch path and every argv item", () => {
  const shim = "C:/Users/Hafo Creative/.local/bin/paseo.cmd";
  const home = "C:/Temp Root/paseo-home";
  const command = buildWindowsCmdBatchCommand(shim, [
    "--json",
    "daemon",
    "config",
    "set",
    "daemon.listen",
    "127.0.0.1:45678",
    "--home",
    home,
  ]);

  assert.equal(
    command,
    '""C:/Users/Hafo Creative/.local/bin/paseo.cmd" "--json" "daemon" "config" "set" "daemon.listen" "127.0.0.1:45678" "--home" "C:/Temp Root/paseo-home""',
  );
});

test("Windows .cmd spawn spec uses cmd.exe verbatim argv rather than shell interpolation", () => {
  const spec = buildPaseoSpawnSpec("C:/tools/paseo shim.cmd", ["status", "--json"], { platform: "win32" });

  assert.equal(spec.executable, "cmd.exe");
  assert.equal(spec.shell, false);
  assert.equal(spec.windowsVerbatimArguments, true);
  assert.deepEqual(spec.args.slice(0, 4), ["/d", "/s", "/v:off", "/c"]);
  assert.equal(spec.args.length, 5);
  assert.match(spec.args[4] ?? "", /^""C:\/tools\/paseo shim\.cmd" /u);
});

test("non-.cmd executables are spawned directly with an argv array", () => {
  const spec = buildPaseoSpawnSpec("paseo", ["status", "--json"], { platform: "linux" });

  assert.deepEqual(spec, {
    executable: "paseo",
    args: ["status", "--json"],
    windowsVerbatimArguments: false,
    shell: false,
  });
});

test("cmd batch forwarding conservatively refuses characters cmd cannot faithfully round-trip", () => {
  for (const value of ["has%percent", "has!bang", 'has"quote', "has\nnewline", "has\rcarriage-return", "has\u0000nul"]) {
    assert.throws(() => quoteCmdBatchArgument(value), /unsafe for cmd batch forwarding/u, value);
  }
});

test(
  "a fake .cmd receives spaces and cmd metacharacters as data, not shell syntax",
  { skip: process.platform !== "win32" },
  async (t) => {
    const root = await makeTempDir(t, "slp-room cmd fake-");
    const shim = path.join(root, "fake shim.cmd");
    await writeFile(shim, "@echo off\r\necho 1=%1\r\necho 2=%2\r\necho 3=%3\r\nexit /b 7\r\n", "utf8");

    const result = await runProcessCapture(
      buildCmdBatchSpawnSpec(shim, ["two words", "a&echo INJECTED", "<>&|^"],),
      { timeoutMs: 5_000 },
    );

    assert.equal(result.exitCode, 7);
    assert.equal(result.timedOut, false);
    assert.equal(result.stderr.text, "");
    assert.equal(result.stdout.text, '1="two words"\r\n2="a&echo INJECTED"\r\n3="<>&|^"\r\n');
  },
);

test("secret redaction covers bearer tokens, common API keys and credential assignments", () => {
  const redacted = redactSecrets(
    [
      "Authorization: Bearer abcdef123456789",
      "sk-or-v1-abcdef123456789",
      "OPENAI_API_KEY=supersecret-value",
      "password: 'another-secret'",
      "tcp://user:secret-password@example.test:1234",
    ].join("\n"),
  );

  assert.equal(redacted.includes("abcdef123456789"), false);
  assert.equal(redacted.includes("sk-or-v1-"), false);
  assert.equal(redacted.includes("supersecret-value"), false);
  assert.equal(redacted.includes("another-secret"), false);
  assert.equal(redacted.includes("secret-password"), false);
  assert.match(redacted, /\[redacted\]/u);
});

test("the child environment strips ambient PASEO variables so an explicit home cannot be rerouted", () => {
  const scrubbed = scrubPaseoEnvironment({
    PASEO_HOME: "C:/production-or-other-home",
    PASEO_HOST: "127.0.0.1:6767",
    PASEO_PASSWORD: "secret",
    PATH: "C:/Windows/System32",
    USERPROFILE: "C:/Users/example",
  });

  assert.deepEqual(scrubbed, {
    PATH: "C:/Windows/System32",
    USERPROFILE: "C:/Users/example",
  });
});
