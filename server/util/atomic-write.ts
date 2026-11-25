import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";

export interface AtomicWriteOptions {
  encoding?: BufferEncoding;
  fsyncFile?: boolean;
  fsyncDirectory?: boolean;
  renameFile?: (source: string, target: string) => Promise<void>;
  randomSuffix?: () => string;
}

export interface AtomicWriteResult {
  targetPath: string;
  temporaryPath: string;
  bytesWritten: number;
}

export interface CleanupAtomicWriteTempsOptions {
  staleMs?: number;
  now?: () => number;
  removeFile?: (path: string) => Promise<void>;
}

function assertFilePath(filePath: string): void {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new Error("target path must not be empty");
  }
  if (filePath.includes("\0")) {
    throw new Error("target path must not contain a NUL byte");
  }
}

function tempPathFor(targetPath: string, suffix: string): string {
  if (!/^[0-9a-f]{32}$/.test(suffix)) {
    throw new Error("atomic write random suffix must be exactly 32 lowercase hexadecimal characters");
  }
  const directory = path.dirname(targetPath);
  const base = path.basename(targetPath);
  return path.join(directory, `.${base}.${process.pid}.${suffix}.tmp`);
}

async function fsyncDirectoryBestEffort(directory: string): Promise<void> {
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Directory fsync is not portable on Windows; file sync plus rename is the durable baseline.
  }
}

export async function writeFileAtomic(
  target: string,
  data: string | Buffer | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<AtomicWriteResult> {
  assertFilePath(target);
  const targetPath = path.resolve(target);
  const directory = path.dirname(targetPath);
  await mkdir(directory, { recursive: true });

  const encoding = options.encoding ?? "utf8";
  const bytes = typeof data === "string" ? Buffer.from(data, encoding) : Buffer.from(data);
  const temporaryPath = tempPathFor(targetPath, options.randomSuffix?.() ?? randomBytes(16).toString("hex"));
  const renameFile = options.renameFile ?? rename;

  try {
    const handle = await open(temporaryPath, "wx");
    try {
      await handle.writeFile(bytes);
      if (options.fsyncFile !== false) {
        await handle.sync();
      }
    } finally {
      await handle.close();
    }

    await renameFile(temporaryPath, targetPath);
    if (options.fsyncDirectory ?? process.platform !== "win32") {
      await fsyncDirectoryBestEffort(directory);
    }
    return {
      targetPath,
      temporaryPath,
      bytesWritten: bytes.length,
    };
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function atomicTempNamePattern(targetPath: string): RegExp {
  const base = path.basename(targetPath);
  return new RegExp(`^\\.${escapeRegExp(base)}\\.\\d+\\.[0-9a-f]{32}\\.tmp$`);
}

export async function listAtomicWriteTemps(target: string): Promise<string[]> {
  assertFilePath(target);
  const targetPath = path.resolve(target);
  const directory = path.dirname(targetPath);
  const pattern = atomicTempNamePattern(targetPath);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
  return entries
    .filter((entry) => pattern.test(entry))
    .sort()
    .map((entry) => path.join(directory, entry));
}

export async function cleanupAtomicWriteTemps(
  target: string,
  options: CleanupAtomicWriteTempsOptions = {},
): Promise<string[]> {
  const staleMs = options.staleMs ?? 5 * 60_000;
  if (!Number.isFinite(staleMs) || staleMs < 0) {
    throw new Error("staleMs must be a non-negative finite number");
  }
  const now = options.now ?? Date.now;
  const removeFile = options.removeFile ?? unlink;
  const temporaryPaths = await listAtomicWriteTemps(target);
  const removed: string[] = [];

  for (const temporaryPath of temporaryPaths) {
    if (staleMs > 0) {
      const details = await stat(temporaryPath);
      if (details.mtimeMs > now() - staleMs) {
        continue;
      }
    }
    await removeFile(temporaryPath);
    removed.push(temporaryPath);
  }
  return removed;
}
