import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import {
  HarnessError,
  STATE_OWNER,
  TEMP_ROOT_MARKER_NAME,
  allocateFreeLoopbackPort,
  assertNotProductionHome,
  assertSafeLoopbackPort,
  buildIsolatedCliArgs,
  createIsolatedState,
  parseIsolatedState,
  prepareTempRoot,
  productionPaseoHome,
  readIsolatedState,
  smokeIsolated,
  stateFilePath,
  writeIsolatedState,
} from "../../scripts/isolated-paseo.mjs";

async function makeTempDir(t: TestContext, prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function harnessErrorWithCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof HarnessError && error.code === code;
}

test("loopback port allocation retries production ports 6767 and 6768", async () => {
  const offered = [6767, 6768, 49_152];
  const probed: number[] = [];
  const port = await allocateFreeLoopbackPort({
    probePort: async () => {
      const next = offered[probed.length] ?? 49_152;
      probed.push(next);
      return next;
    },
  });

  assert.equal(port, 49_152);
  assert.deepEqual(probed, [6767, 6768, 49_152]);
});

test("loopback port allocation fails rather than accepting a production port", async () => {
  await assert.rejects(
    allocateFreeLoopbackPort({ probePort: async () => 6767, maxAttempts: 3 }),
    harnessErrorWithCode("PORT_ALLOCATION_FAILED"),
  );
  assert.throws(() => assertSafeLoopbackPort(6767), harnessErrorWithCode("PRODUCTION_PORT_REFUSED"));
  assert.throws(() => assertSafeLoopbackPort(6768), harnessErrorWithCode("PRODUCTION_PORT_REFUSED"));
});

test("a real loopback probe returns a safe ephemeral port without opening a daemon", async () => {
  const port = await allocateFreeLoopbackPort();
  assert.equal(assertSafeLoopbackPort(port), port);
  assert.notEqual(port, 6767);
  assert.notEqual(port, 6768);
});

test("isolated CLI operations always carry --json and an explicit --home; stop is forced", () => {
  const home = "C:/Temp Root/paseo-home";
  const cases = [
    ["config-set", { home, key: "pluginsEnabled", value: "true" }],
    ["daemon-start", { home, timeoutSeconds: 30 }],
    ["status", { home }],
    ["daemon-stop", { home, graceSeconds: 2, killSeconds: 2 }],
    ["plugin-install", { home, pluginDir: "C:/repo with spaces" }],
    ["plugin-ls", { home, pluginId: "slp-room" }],
    ["plugin-logs", { home, pluginId: "slp-room" }],
    ["plugin-reload", { home, pluginId: "slp-room" }],
    ["daemon-reload", { home }],
  ] as const;

  for (const [operation, input] of cases) {
    const args = buildIsolatedCliArgs(operation, input);
    assert.equal(args[0], "--json", operation);
    const homeIndex = args.indexOf("--home");
    assert.notEqual(homeIndex, -1, `${operation} must pass --home`);
    assert.equal(args[homeIndex + 1], home, operation);
    assert.equal(args.includes("restart"), false, `${operation} must never use restart`);
  }

  const stop = buildIsolatedCliArgs("daemon-stop", { home, graceSeconds: 2, killSeconds: 2 });
  assert.deepEqual(stop.slice(1, 4), ["daemon", "stop", "--home"]);
  assert.ok(stop.includes("--force"));
});

test("production ~/.paseo and its children are refused as isolated homes", () => {
  const production = productionPaseoHome(homedir());
  assert.throws(() => assertNotProductionHome(production), harnessErrorWithCode("PRODUCTION_HOME_REFUSED"));
  assert.throws(
    () => assertNotProductionHome(path.join(production, "child")),
    harnessErrorWithCode("PRODUCTION_HOME_REFUSED"),
  );
});

test("a non-empty caller temp root without the ownership marker is refused", async (t) => {
  const root = await makeTempDir(t, "slp-room harness state-");
  const candidate = path.join(root, "candidate");
  await mkdir(candidate);
  await writeFile(path.join(candidate, "unrelated.txt"), "do not delete", "utf8");

  await assert.rejects(prepareTempRoot(candidate), harnessErrorWithCode("TEMP_ROOT_NOT_OWNED"));
  assert.equal(await readFile(path.join(candidate, "unrelated.txt"), "utf8"), "do not delete");
});

test("an empty caller temp root is marked before use", async (t) => {
  const root = await makeTempDir(t, "slp-room harness state-");
  const candidate = path.join(root, "empty candidate");
  await mkdir(candidate);

  const prepared = await prepareTempRoot(candidate);
  assert.equal(prepared.tempRoot, candidate);
  assert.equal((await readFile(path.join(candidate, TEMP_ROOT_MARKER_NAME), "utf8")).trim(), STATE_OWNER);
});

test("state files round-trip and can be updated atomically", async (t) => {
  const root = await makeTempDir(t, "slp-room harness state-");
  const home = path.join(root, "paseo-home");
  const initial = createIsolatedState({
    tempRoot: root,
    home,
    listen: "127.0.0.1:49153",
    port: 49_153,
  });

  const written = await writeIsolatedState(initial);
  const read = await readIsolatedState(stateFilePath(root));
  assert.deepEqual(read, written);

  const updated = await writeIsolatedState({ ...written, pluginId: "slp-room", pluginDir: "C:/repo" });
  const reread = await readIsolatedState(stateFilePath(root));
  assert.equal(reread.pluginId, "slp-room");
  assert.equal(reread.pluginDir, "C:/repo");
});

test("state parsing rejects malformed JSON, foreign homes and homes outside the temp root", async (t) => {
  const root = await makeTempDir(t, "slp-room harness state-");
  assert.throws(() => parseIsolatedState("{"), harnessErrorWithCode("STATE_FILE_INVALID"));

  const base = createIsolatedState({
    tempRoot: root,
    home: path.join(root, "paseo-home"),
    listen: "127.0.0.1:49154",
    port: 49_154,
  });
  const foreignHome = path.join(homedir(), ".paseo");
  assert.throws(
    () => parseIsolatedState(JSON.stringify({ ...base, home: foreignHome })),
    harnessErrorWithCode("PRODUCTION_HOME_REFUSED"),
  );

  const outside = path.join(path.dirname(root), "outside-home");
  assert.throws(
    () => parseIsolatedState(JSON.stringify({ ...base, home: outside })),
    harnessErrorWithCode("STATE_FILE_INVALID"),
  );

  assert.throws(
    () => parseIsolatedState(JSON.stringify({ ...base, listen: "127.0.0.1:49155" })),
    harnessErrorWithCode("STATE_FILE_INVALID"),
  );
});

test("missing state files fail explicitly instead of falling back to a user home", async (t) => {
  const root = await makeTempDir(t, "slp-room harness state-");
  await assert.rejects(readIsolatedState(path.join(root, "missing-state.json")), harnessErrorWithCode("STATE_FILE_NOT_FOUND"));
});

test("smoke preflight reports a missing server entrypoint before starting any daemon", async (t) => {
  const root = await makeTempDir(t, "slp-room harness smoke-");
  const emptyPlugin = path.join(root, "empty-plugin");
  await mkdir(emptyPlugin);

  const result = await smokeIsolated({ pluginDir: emptyPlugin, timeoutMs: 500 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "PLUGIN_ENTRYPOINT_MISSING");
  assert.deepEqual(result.steps, []);
  assert.equal(result.cleanup, null);
});
