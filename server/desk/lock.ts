import { open as openFile, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "./errors.ts";

/**
 * Cross-process write exclusion for one physical desk (KI-16f).
 *
 * The in-process single-open guard never sufficed: two OS processes opening the
 * same desk concurrently interleave appends and corrupt the sequence/hash chain.
 * The primitive is an exclusive-create lockfile inside the desk directory —
 * correct cross-platform without native dependencies, because O_EXCL creation is
 * atomic on every supported filesystem.
 *
 * Semantics:
 * - Acquisition happens only at open-for-write; pure read paths never touch it.
 * - Contention fails fast with a distinguishable error carrying the holder's
 *   provenance — never a silent queue.
 * - A lock whose holder process is dead is stale and recovered, with the
 *   recovery provenance (dead holder pid/timestamp) recorded inside the new
 *   lock content. A lock that cannot even be parsed is stale only when old
 *   enough to exclude the publish race of a live acquirer.
 * - Release verifies the ownership token before removal, so a stale-recovered
 *   lock can never be deleted out from under its new rightful holder.
 */

export const DESK_WRITE_LOCK_FILENAME = "write.lock";

/** Locks younger than this with unparseable content are presumed publish-racing, not stale. */
const PUBLISH_RACE_GRACE_MS = 3_000;

export interface DeskLockHolder {
  readonly pid: number;
  readonly token: string;
  readonly acquiredAt: string;
  readonly recoveredFrom?: {
    readonly pid: number | null;
    readonly acquiredAt: string | null;
    readonly recoveredAt: string;
    readonly reason: "dead-holder" | "unparseable-lock";
  } | undefined;
}

export interface DeskWriteLock {
  readonly lockPath: string;
  readonly holder: DeskLockHolder;
  readonly recovered: DeskLockHolder["recoveredFrom"];
  release(): Promise<void>;
}

export interface AcquireDeskWriteLockOptions {
  readonly now?: () => Date;
  readonly pidAlive?: (pid: number) => boolean;
  readonly writeFiles?: boolean;
}

function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM means the process exists but is owned by another user — still alive.
    return code === "EPERM";
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function parseHolder(text: string): DeskLockHolder | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.pid !== "number" || typeof record.token !== "string" || typeof record.acquiredAt !== "string") {
      return null;
    }
    return parsed as DeskLockHolder;
  } catch {
    return null;
  }
}

function lockContentionError(lockPath: string, holder: DeskLockHolder | null): DeskError {
  return new DeskError(
    DeskErrorCodes.STORE_ALREADY_OPEN,
    "desk write lock is held by another process; failing fast rather than queueing silently",
    {
      reason: "write_lock_held",
      crossProcess: true,
      lockPath,
      holder:
        holder === null
          ? null
          : {
              pid: holder.pid,
              acquiredAt: holder.acquiredAt,
              recoveredFrom: holder.recoveredFrom ?? null,
            },
    },
  );
}

/**
 * Acquires the write lock for one desk directory. The directory must already
 * exist — lock acquisition never creates desk structure, and pure read paths
 * never call this at all (never-create-on-read is load-bearing).
 */
export async function acquireDeskWriteLock(
  deskDir: string,
  options: AcquireDeskWriteLockOptions = {},
): Promise<DeskWriteLock> {
  const now = options.now ?? (() => new Date());
  const pidAlive = options.pidAlive ?? defaultPidAlive;
  const lockPath = join(deskDir, DESK_WRITE_LOCK_FILENAME);
  const token = randomUUID();

  const attemptCreate = async (holder: DeskLockHolder): Promise<boolean> => {
    // Exclusive create is the atomic acquisition; the holder record is written
    // straight into the won handle. A reader racing the write window observes an
    // empty/unparseable lock younger than the publish grace and treats it as
    // held — never as stale.
    let handle: Awaited<ReturnType<typeof openFile>>;
    try {
      handle = await openFile(lockPath, "wx");
    } catch (error) {
      if (isNodeError(error) && error.code === "EEXIST") return false;
      throw error;
    }
    try {
      await handle.writeFile(`${JSON.stringify(holder)}\n`, "utf8");
    } finally {
      await handle.close();
    }
    return true;
  };

  const makeHolder = (recoveredFrom?: DeskLockHolder["recoveredFrom"]): DeskLockHolder => {
    const holder: DeskLockHolder = { pid: process.pid, token, acquiredAt: now().toISOString() };
    if (recoveredFrom !== undefined) {
      (holder as { recoveredFrom?: DeskLockHolder["recoveredFrom"] }).recoveredFrom = recoveredFrom;
    }
    return holder;
  };

  if (await attemptCreate(makeHolder())) {
    return buildLock(lockPath, token, undefined);
  }

  // Contention path: inspect the existing holder.
  let existingText = "";
  try {
    existingText = await readFile(lockPath, "utf8");
  } catch {
    // Lock vanished between create-failure and read — retry acquisition once.
    if (await attemptCreate(makeHolder())) {
      return buildLock(lockPath, token, undefined);
    }
    throw lockContentionError(lockPath, null);
  }
  const existing = parseHolder(existingText);
  if (existing !== null && pidAlive(existing.pid)) {
    throw lockContentionError(lockPath, existing);
  }
  if (existing === null) {
    // Unparseable content: young files are publish-racing live acquirers.
    try {
      const details = await stat(lockPath);
      if (now().getTime() - details.mtimeMs < PUBLISH_RACE_GRACE_MS) {
        throw lockContentionError(lockPath, null);
      }
    } catch (error) {
      if (error instanceof DeskError) throw error;
      // stat failure with unparseable content — treat as stale below.
    }
  }

  // Stale lock: recover with provenance. TOCTOU mitigation — re-read and
  // re-validate immediately before removal: if the content no longer matches
  // the exact record staleness was decided on, another actor has intervened
  // (a sibling recoverer may already have re-granted the lock to a live
  // holder) and recovery aborts as fail-fast contention rather than deleting
  // a rightfully-held lock.
  //
  // Residual race, honestly bounded: validation and removal cannot be atomic
  // with pure file primitives — two recoverers can still interleave inside the
  // validate-then-rm window, and industry-standard lockfile libraries carry
  // the same theoretical race. This revalidation shrinks that window by orders
  // of magnitude at trivial cost. The worst-case consequence chain is bounded
  // and never silent: interleaved writers corrupt the sequence/hash chain,
  // corruption is detected fail-closed at open, and the explicit-operator
  // repair tooling exists for exactly that class.
  const recoveredFrom: NonNullable<DeskLockHolder["recoveredFrom"]> = {
    pid: existing?.pid ?? null,
    acquiredAt: existing?.acquiredAt ?? null,
    recoveredAt: now().toISOString(),
    reason: existing === null ? "unparseable-lock" : "dead-holder",
  };
  let revalidation = "";
  try {
    revalidation = await readFile(lockPath, "utf8");
  } catch {
    // Vanished between decision and revalidation — another actor intervened;
    // acquisition is attempted once below and fails fast otherwise.
    if (await attemptCreate(makeHolder(recoveredFrom))) {
      return buildLock(lockPath, token, recoveredFrom);
    }
    throw lockContentionError(lockPath, null);
  }
  if (revalidation !== existingText) {
    throw lockContentionError(lockPath, parseHolder(revalidation));
  }
  await rm(lockPath, { force: true }).catch(() => undefined);
  if (await attemptCreate(makeHolder(recoveredFrom))) {
    return buildLock(lockPath, token, recoveredFrom);
  }
  throw lockContentionError(lockPath, null);
}

function buildLock(
  lockPath: string,
  token: string,
  recovered: DeskLockHolder["recoveredFrom"],
): DeskWriteLock {
  let released = false;
  const holder: DeskLockHolder = { pid: process.pid, token, acquiredAt: new Date().toISOString() };
  if (recovered !== undefined) {
    (holder as { recoveredFrom?: DeskLockHolder["recoveredFrom"] }).recoveredFrom = recovered;
  }
  return {
    lockPath,
    holder,
    recovered,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      // Token-verified release: never remove a lock that stale-recovery has
      // since granted to another process.
      try {
        const text = await readFile(lockPath, "utf8");
        const current = parseHolder(text);
        if (current !== null && current.token !== token) return;
      } catch {
        // Unreadable or missing — removal below is a no-op or best-effort.
      }
      await rm(lockPath, { force: true }).catch(() => undefined);
    },
  };
}
