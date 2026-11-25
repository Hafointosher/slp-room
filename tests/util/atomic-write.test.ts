import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import {
  cleanupAtomicWriteTemps,
  listAtomicWriteTemps,
  writeFileAtomic,
} from "../../server/util/atomic-write.ts";
import { makeTempDir, pathExists } from "./test-helpers.ts";

test("atomic write preserves exact CRLF/LF bytes in a Unicode directory and filename with spaces", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const directory = path.join(root, "thư mục có khoảng trắng");
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, "dữ liệu atomic.json");
  const content = "first\r\nsecond\nunicode é \r\n";

  const result = await writeFileAtomic(target, content);

  assert.equal(await readFile(target, "utf8"), content);
  assert.equal(path.dirname(result.temporaryPath), directory);
  assert.equal(await pathExists(result.temporaryPath), false);
  assert.equal(result.bytesWritten, Buffer.byteLength(content, "utf8"));
});

test("atomic write replaces an existing file without exposing the temporary path", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const target = path.join(root, "state file.json");
  await writeFileAtomic(target, "before");
  const result = await writeFileAtomic(target, "after\r\n");

  assert.equal(await readFile(target, "utf8"), "after\r\n");
  assert.equal(await pathExists(result.temporaryPath), false);
  assert.deepEqual((await readdir(root)).filter((name) => name.endsWith(".tmp")), []);
});

test("rename failure removes the new temporary file and leaves the original target intact", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const target = path.join(root, "locked state.json");
  await writeFile(target, "original", "utf8");

  await assert.rejects(
    writeFileAtomic(target, "replacement", {
      renameFile: async () => {
        throw new Error("EPERM: simulated locked target");
      },
    }),
    /EPERM|locked/i,
  );

  assert.equal(await readFile(target, "utf8"), "original");
  assert.equal((await readdir(root)).filter((name) => name.includes("locked state.json") && name.endsWith(".tmp")).length, 0);
});

test("simulated crash leftovers are discoverable and cleanup removes them without completing unknown content", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const target = path.join(root, "crash target.json");
  await writeFile(target, "safe original", "utf8");
  const leftover = path.join(root, ".crash target.json.123.0123456789abcdef0123456789abcdef.tmp");
  await writeFile(leftover, "possibly incomplete", "utf8");

  assert.deepEqual(await listAtomicWriteTemps(target), [leftover]);
  const removed = await cleanupAtomicWriteTemps(target, { staleMs: 0 });

  assert.deepEqual(removed, [leftover]);
  assert.equal(await readFile(target, "utf8"), "safe original");
  assert.equal(await pathExists(leftover), false);
});

test("cleanup never fabricates a missing target from an unverifiable temporary write", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const target = path.join(root, "missing target.json");
  const leftover = path.join(root, ".missing target.json.123.0123456789abcdef0123456789abcdef.tmp");
  await writeFile(leftover, "unknown completeness", "utf8");

  const removed = await cleanupAtomicWriteTemps(target, { staleMs: 0 });

  assert.deepEqual(removed, [leftover]);
  assert.equal(await pathExists(target), false);
});

test("fresh temporary files are retained when staleMs requires age", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const target = path.join(root, "active target.json");
  const activeTemp = path.join(root, ".active target.json.123.0123456789abcdef0123456789abcdef.tmp");
  await writeFile(activeTemp, "writer may still be active", "utf8");

  const removed = await cleanupAtomicWriteTemps(target, { staleMs: 60_000 });

  assert.deepEqual(removed, []);
  assert.deepEqual(await listAtomicWriteTemps(target), [activeTemp]);
});

test("custom random suffixes must match the recoverable lowercase-hex temp contract", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");
  const target = path.join(root, "suffix.json");

  await assert.rejects(
    writeFileAtomic(target, "data", { randomSuffix: () => "ABC123" }),
    /suffix|hex/i,
  );
  assert.equal(await pathExists(target), false);
});

test("temp names are unique for concurrent writes to distinct targets", async (t) => {
  const root = await makeTempDir(t, "slp util atomic-");

  const results = await Promise.all([
    writeFileAtomic(path.join(root, "one.json"), "one"),
    writeFileAtomic(path.join(root, "two.json"), "two"),
    writeFileAtomic(path.join(root, "three.json"), "three"),
  ]);

  assert.equal(new Set(results.map((result) => result.temporaryPath)).size, 3);
});
