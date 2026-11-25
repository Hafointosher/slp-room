import assert from "node:assert/strict";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomError, RoomErrorCodes } from "../../server/room/errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { ROOM_SCHEMA_VERSION, RoomStore } from "../../server/room/store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { RoomState } from "../../server/room/types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeIsoClock, makeTempDir } from "./test-helpers.ts";

async function openStore(t: test.TestContext, deskDir: string) {
  const store = await RoomStore.open({ deskDir, clock: makeIsoClock() });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return store;
}

function sampleRoom(roomId = "room-1"): RoomState {
  return {
    schemaVersion: ROOM_SCHEMA_VERSION,
    roomId,
    workspaceId: "ws-1",
    cwd: "C:/Users/Hafo Creative/demo repo",
    providerFamily: "devin" as const,
    model: "swe-2-1-medium",
    thinkingOption: "max",
    seats: {},
    incidents: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("opening a missing room.json yields an empty registry without corruption", async (t) => {
  const root = await makeTempDir(t);
  const store = await openStore(t, join(root, "desk"));
  assert.deepEqual(await store.listRooms(), []);
});

test("upsert persists and a reopen recovers the exact room state", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const store1 = await openStore(t, deskDir);
  const room = sampleRoom();
  await store1.upsertRoom(room);
  await store1.close();

  const store2 = await openStore(t, deskDir);
  const recovered = await store2.getRoom("room-1");
  assert.deepEqual(recovered, room);
  assert.deepEqual((await store2.listRooms()).map((entry) => entry.roomId), ["room-1"]);
});

test("registry file lives at <deskDir>/room.json and is valid JSON with a schema version", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const store = await openStore(t, deskDir);
  await store.upsertRoom(sampleRoom());
  const raw = await readFile(join(deskDir, "room.json"), "utf8");
  const parsed = JSON.parse(raw) as { schemaVersion?: unknown };
  assert.equal(parsed.schemaVersion, ROOM_SCHEMA_VERSION);
});

test("corrupt room.json fails closed: typed error, quarantine backup, original preserved, no silent reset", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const store1 = await openStore(t, deskDir);
  await store1.upsertRoom(sampleRoom());
  await store1.close();

  const roomPath = join(deskDir, "room.json");
  const original = await readFile(roomPath, "utf8");
  await writeFile(roomPath, original.slice(0, original.length - 20), "utf8");
  const corruptContent = await readFile(roomPath, "utf8");

  await assert.rejects(RoomStore.open({ deskDir, clock: makeIsoClock() }), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.CORRUPT_ROOM_STATE);
    return true;
  });
  const afterContent = await readFile(roomPath, "utf8");
  assert.equal(afterContent, corruptContent, "corrupt file must not be silently reset or overwritten");
  const quarantineEntries = await readdir(join(deskDir, "quarantine"));
  assert.ok(quarantineEntries.length >= 1, "quarantine backup exists");
  const backup = await readFile(join(deskDir, "quarantine", quarantineEntries[0] as string), "utf8");
  assert.equal(backup, corruptContent, "quarantine preserves the exact corrupt bytes for forensics");
});

test("schema-violating but valid JSON fails closed the same way", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const store1 = await openStore(t, deskDir);
  await store1.upsertRoom(sampleRoom());
  await store1.close();
  await writeFile(join(deskDir, "room.json"), JSON.stringify({ schemaVersion: 999, rooms: [] }), "utf8");
  await assert.rejects(RoomStore.open({ deskDir, clock: makeIsoClock() }), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.CORRUPT_ROOM_STATE);
    return true;
  });
});

test("a room record that fails schema validation is rejected before any write", async (t) => {
  const root = await makeTempDir(t);
  const store = await openStore(t, join(root, "desk"));
  const bad = { ...sampleRoom(), seats: [] };
  await assert.rejects(store.upsertRoom(bad as never), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.SCHEMA_VALIDATION_FAILED);
    return true;
  });
});

test("a second store for the same path cannot open while the first is open", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const first = await openStore(t, deskDir);
  assert.ok(first);
  await assert.rejects(RoomStore.open({ deskDir, clock: makeIsoClock() }), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.STORE_ALREADY_OPEN);
    return true;
  });
});

test("serialized mutations preserve all rooms under concurrent writers", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const store = await openStore(t, deskDir);
  await Promise.all([
    store.upsertRoom(sampleRoom("room-a")),
    store.upsertRoom(sampleRoom("room-b")),
    store.upsertRoom(sampleRoom("room-c")),
  ]);
  const rooms = await store.listRooms();
  assert.deepEqual(
    rooms.map((room) => room.roomId).sort(),
    ["room-a", "room-b", "room-c"],
    "no mutation lost under concurrency",
  );
});

test("no stale atomic-write temp files remain after mutations", async (t) => {
  const root = await makeTempDir(t);
  const deskDir = join(root, "desk");
  const store = await openStore(t, deskDir);
  await store.upsertRoom(sampleRoom());
  const entries = await readdir(deskDir);
  assert.deepEqual(
    entries.filter((entry) => entry.endsWith(".tmp")),
    [],
    "atomic write temps cleaned up",
  );
});

test("mutating through mutateRoom is atomic read-modify-write", async (t) => {
  const root = await makeTempDir(t);
  const store = await openStore(t, join(root, "desk"));
  await store.upsertRoom(sampleRoom());
  const updated = await store.mutateRoom("room-1", (room) => ({
    ...room,
    updatedAt: "2026-01-02T00:00:00.000Z",
  }));
  assert.equal(updated.updatedAt, "2026-01-02T00:00:00.000Z");
  const reloaded = await store.getRoom("room-1");
  assert.equal(reloaded?.updatedAt, "2026-01-02T00:00:00.000Z");
});

test("mutateRoom on a missing room throws ROOM_NOT_FOUND", async (t) => {
  const root = await makeTempDir(t);
  const store = await openStore(t, join(root, "desk"));
  await assert.rejects(store.mutateRoom("nope", (room) => room), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.ROOM_NOT_FOUND);
    return true;
  });
});

test("a closed store rejects further mutations", async (t) => {
  const root = await makeTempDir(t);
  const store = await RoomStore.open({ deskDir: join(root, "desk-closed"), clock: makeIsoClock() });
  await store.close();
  await assert.rejects(store.upsertRoom(sampleRoom()), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.STORE_CLOSED);
    return true;
  });
  await access(join(root, "desk-closed"));
});
