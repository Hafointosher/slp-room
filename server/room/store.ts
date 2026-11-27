/**
 * Durable room registry. State lives at <deskDir>/room.json (default
 * <repoRoot>/.paseo-slp/desk/room.json) as one versioned JSON document
 * written atomically (temp file + fsync + rename). Recovery is
 * fail-closed: a missing file is an empty registry, but a corrupt or
 * schema-violating file is quarantined byte-for-byte and the store
 * refuses to open rather than silently resetting state. Paseo agent ids
 * inside the state are opaque references - never proof of liveness - and
 * no credential material is ever written here.
 */
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { z } from "zod";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { writeFileAtomic } from "../util/atomic-write.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { canonicalizePath } from "../util/paths.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomError, RoomErrorCodes } from "./errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { ROOM_SCHEMA_VERSION, RoomRegistrySchema, RoomStateSchema, type RoomRegistry, type RoomState } from "./types.ts";

export { ROOM_SCHEMA_VERSION };

export interface RoomStoreOptions {
  deskDir?: string;
  repoRoot?: string;
  clock?: () => string;
}

export interface RoomStorePaths {
  deskDir: string;
  roomPath: string;
  quarantineDir: string;
}

type RegistryLoadResult =
  | { status: "missing" }
  | { status: "valid"; registry: RoomRegistry }
  | { status: "corrupt"; reason: string; details?: unknown };

const OPENING = Symbol("room-store-opening");
const activeStores = new Map<string, RoomStore | typeof OPENING>();

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function storeKeyFor(deskDir: string): string {
  const canonical = canonicalizePath(deskDir);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function pathsFor(deskDir: string): RoomStorePaths {
  const resolved = resolve(deskDir);
  return {
    deskDir: resolved,
    roomPath: join(resolved, "room.json"),
    quarantineDir: join(resolved, "quarantine"),
  };
}

async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function schemaIssues(error: z.ZodError): Array<{ path: PropertyKey[]; code: string; message: string }> {
  return error.issues.map((issue) => ({ path: issue.path, code: issue.code, message: issue.message }));
}

function parseRoomState(room: unknown, subject: string): RoomState {
  const parsed = RoomStateSchema.safeParse(room);
  if (!parsed.success) {
    throw new RoomError(RoomErrorCodes.SCHEMA_VALIDATION_FAILED, `${subject} failed schema validation`, {
      issues: schemaIssues(parsed.error),
    });
  }
  return parsed.data;
}

function unsafeTimestampPart(value: string): string {
  return value.replace(/[^0-9A-Za-z_-]/g, "-");
}

async function quarantineFile(path: string, quarantineDir: string, clock: () => string): Promise<string> {
  await mkdir(quarantineDir, { recursive: true });
  const backupPath = join(quarantineDir, `${basename(path)}.${unsafeTimestampPart(clock())}.corrupt`);
  await copyFile(path, backupPath);
  return backupPath;
}

async function loadRegistry(path: string): Promise<RegistryLoadResult> {
  const text = await readTextIfExists(path);
  if (text === null) {
    return { status: "missing" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      status: "corrupt",
      reason: "room registry is not valid JSON",
      details: { message: error instanceof Error ? error.message : String(error) },
    };
  }
  const parsed = RoomRegistrySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: "corrupt",
      reason: "room registry failed schema validation",
      details: { issues: schemaIssues(parsed.error) },
    };
  }
  return { status: "valid", registry: parsed.data };
}

function emptyRegistry(): RoomRegistry {
  return { schemaVersion: ROOM_SCHEMA_VERSION, rooms: {} };
}

export class RoomStore {
  readonly paths: RoomStorePaths;
  readonly recoveryActions: Array<{ kind: string; path: string; backupPath?: string }>;

  private registry: RoomRegistry;
  private readonly clock: () => string;
  private readonly key: string;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private closePromise: Promise<void> | null = null;

  private constructor(
    paths: RoomStorePaths,
    registry: RoomRegistry,
    clock: () => string,
    key: string,
    recoveryActions: Array<{ kind: string; path: string; backupPath?: string }>,
  ) {
    this.paths = paths;
    this.registry = registry;
    this.clock = clock;
    this.key = key;
    this.recoveryActions = recoveryActions;
  }

  static async open(options: RoomStoreOptions): Promise<RoomStore> {
    if (options.deskDir === undefined && options.repoRoot === undefined) {
      throw new RoomError(RoomErrorCodes.SCHEMA_VALIDATION_FAILED, "RoomStore.open requires deskDir or repoRoot");
    }
    const paths = pathsFor(options.deskDir ?? join(options.repoRoot as string, ".paseo-slp", "desk"));
    const key = storeKeyFor(paths.deskDir);
    if (activeStores.has(key)) {
      throw new RoomError(RoomErrorCodes.STORE_ALREADY_OPEN, "a room store for this path is already open in this process", {
        deskDir: paths.deskDir,
      });
    }
    activeStores.set(key, OPENING);
    try {
      const store = await RoomStore.openUncached(paths, key, options);
      activeStores.set(key, store);
      return store;
    } catch (error) {
      activeStores.delete(key);
      throw error;
    }
  }

  private static async openUncached(paths: RoomStorePaths, key: string, options: RoomStoreOptions): Promise<RoomStore> {
    const clock = options.clock ?? (() => new Date().toISOString());
    const recoveryActions: Array<{ kind: string; path: string; backupPath?: string }> = [];
    await mkdir(paths.deskDir, { recursive: true });
    const loaded = await loadRegistry(paths.roomPath);
    if (loaded.status === "corrupt") {
      const backupPath = await quarantineFile(paths.roomPath, paths.quarantineDir, clock);
      throw new RoomError(RoomErrorCodes.CORRUPT_ROOM_STATE, "room registry is corrupt; refusing to open or reset it", {
        reason: loaded.reason,
        details: loaded.details,
        backupPath,
      });
    }
    const registry = loaded.status === "valid" ? loaded.registry : emptyRegistry();
    if (loaded.status === "missing") {
      try {
        await writeFileAtomic(paths.roomPath, `${JSON.stringify(registry, null, 2)}\n`);
      } catch (error) {
        throw new RoomError(RoomErrorCodes.WRITE_FAILED, "failed to initialize the room registry", {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return new RoomStore(paths, registry, clock, key, recoveryActions);
  }

  async close(): Promise<void> {
    if (this.closePromise !== null) {
      return this.closePromise;
    }
    const closing = this.tail.then(async () => {
      this.closed = true;
      if (activeStores.get(this.key) === this) {
        activeStores.delete(this.key);
      }
    });
    this.tail = closing.then(
      () => undefined,
      () => undefined,
    );
    this.closePromise = closing;
    return closing;
  }

  private enqueue<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.closed) {
        throw new RoomError(RoomErrorCodes.STORE_CLOSED, "room store is closed");
      }
      return operation();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async persist(): Promise<void> {
    try {
      await writeFileAtomic(this.paths.roomPath, `${JSON.stringify(this.registry, null, 2)}\n`);
    } catch (error) {
      throw new RoomError(RoomErrorCodes.WRITE_FAILED, "failed to durably write the room registry", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async listRooms(): Promise<RoomState[]> {
    return this.enqueue(() =>
      Object.values(this.registry.rooms)
        .sort((left, right) => (left.roomId < right.roomId ? -1 : left.roomId > right.roomId ? 1 : 0))
        .map((room) => structuredClone(room) as RoomState),
    );
  }

  async getRoom(roomId: string): Promise<RoomState | null> {
    return this.enqueue(() => {
      const room = this.registry.rooms[roomId];
      return room === undefined ? null : (structuredClone(room) as RoomState);
    });
  }

  async upsertRoom(room: RoomState): Promise<RoomState> {
    const validated = parseRoomState(room, "room state");
    return this.enqueue(async () => {
      this.registry = {
        ...this.registry,
        rooms: { ...this.registry.rooms, [validated.roomId]: validated },
      };
      await this.persist();
      return structuredClone(validated) as RoomState;
    });
  }

  async mutateRoom(roomId: string, mutate: (room: RoomState) => RoomState): Promise<RoomState> {
    return this.enqueue(async () => {
      const existing = this.registry.rooms[roomId];
      if (existing === undefined) {
        throw new RoomError(RoomErrorCodes.ROOM_NOT_FOUND, "room does not exist", { roomId });
      }
      const updated = parseRoomState(mutate(structuredClone(existing) as RoomState), "mutated room state");
      if (updated.roomId !== roomId) {
        throw new RoomError(RoomErrorCodes.SCHEMA_VALIDATION_FAILED, "mutation must not change the room id", {
          roomId,
          mutatedRoomId: updated.roomId,
        });
      }
      this.registry = {
        ...this.registry,
        rooms: { ...this.registry.rooms, [roomId]: updated },
      };
      await this.persist();
      return structuredClone(updated) as RoomState;
    });
  }
}
