import { spawn, type ChildProcess } from "node:child_process";

export interface ProcessOutputCapture {
  text: string;
  bytes: number;
  truncated: boolean;
}

export type OutputRedactor = (text: string, stream: "stdout" | "stderr") => string;

export interface ProcessRunRequest {
  executable: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  input?: string | Buffer | Uint8Array;
  redactors?: readonly OutputRedactor[];
  windowsVerbatimArguments?: boolean;
}

export interface ProcessRunResult {
  exitCode: number | null;
  stdout: ProcessOutputCapture;
  stderr: ProcessOutputCapture;
  timedOut: boolean;
  killed: boolean;
  signal?: string | null;
  error?: string;
  pid?: number;
}

export interface ProcessRunner {
  run(request: ProcessRunRequest): Promise<ProcessRunResult>;
}

export interface TaskkillResult {
  exitCode: number | null;
  stdout?: string;
  stderr?: string;
}

export type TaskkillRunner = (executable: string, args: readonly string[]) => Promise<TaskkillResult>;
export type ProcessTreeKillHook = (pid: number) => Promise<void> | void;

export interface NodeProcessRunnerOptions {
  platform?: NodeJS.Platform;
  killTree?: ProcessTreeKillHook;
  redactors?: readonly OutputRedactor[];
  maxOutputBytes?: number;
  windowsVerbatimArguments?: boolean;
  spawnImpl?: typeof spawn;
  taskkillRunner?: TaskkillRunner;
  taskkillPath?: string;
  taskkillTimeoutMs?: number;
}

export interface KillProcessTreeOptions {
  platform?: NodeJS.Platform;
  taskkillPath?: string;
  taskkillRunner?: TaskkillRunner;
  taskkillTimeoutMs?: number;
  kill?: (pid: number, signal?: NodeJS.Signals) => void;
}

const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TASKKILL_TIMEOUT_MS = 2_000;

class CaptureState {
  private readonly chunks: Buffer[] = [];
  private capturedBytes = 0;
  private readonly maxBytes: number;
  truncated = false;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  append(chunk: Buffer): void {
    if (chunk.length === 0) {
      return;
    }
    const remaining = this.maxBytes - this.capturedBytes;
    if (remaining > 0) {
      const accepted = chunk.subarray(0, remaining);
      this.chunks.push(Buffer.from(accepted));
      this.capturedBytes += accepted.length;
    }
    if (chunk.length > Math.max(remaining, 0)) {
      this.truncated = true;
    }
  }

  finish(redactors: readonly OutputRedactor[], stream: "stdout" | "stderr"): ProcessOutputCapture {
    let text = Buffer.concat(this.chunks).toString("utf8");
    for (const redactor of redactors) {
      text = redactor(text, stream);
    }
    return {
      text,
      bytes: Buffer.byteLength(text, "utf8"),
      truncated: this.truncated,
    };
  }
}

function assertRunRequest(request: ProcessRunRequest): void {
  if (typeof request.executable !== "string" || request.executable.length === 0) {
    throw new Error("process executable must not be empty");
  }
  if (request.executable.includes("\0")) {
    throw new Error("process executable must not contain a NUL byte");
  }
  if (!Array.isArray(request.args)) {
    throw new Error("process args must be an array");
  }
  for (const arg of request.args) {
    if (typeof arg !== "string") {
      throw new Error("process argv entries must be strings");
    }
    if (arg.includes("\0")) {
      throw new Error("process argv entries must not contain NUL bytes");
    }
  }
  if (request.timeoutMs !== undefined && (!Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0)) {
    throw new Error("timeoutMs must be a positive finite number");
  }
  if (
    request.maxOutputBytes !== undefined &&
    (!Number.isInteger(request.maxOutputBytes) || request.maxOutputBytes < 0)
  ) {
    throw new Error("maxOutputBytes must be a non-negative integer");
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function defaultTaskkillRunner(
  executable: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<TaskkillResult> {
  return await new Promise<TaskkillResult>((resolve, reject) => {
    const child = spawn(executable, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let finished = false;
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The timeout rejection below is the useful error.
      }
      if (!finished) {
        finished = true;
        reject(new Error(`taskkill timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);
    timer.unref();
    const finishResolve = (result: TaskkillResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };
    const finishReject = (error: Error): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(error);
    };
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", finishReject);
    child.once("close", (exitCode) => {
      finishResolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      timer.unref();
      operation.then(resolve, reject);
    });
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function killProcessTree(pid: number, options: KillProcessTreeOptions = {}): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("pid must be a positive integer");
  }
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    const timeoutMs = options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("taskkillTimeoutMs must be a positive finite number");
    }
    const runner =
      options.taskkillRunner ??
      ((executable: string, args: readonly string[]) => defaultTaskkillRunner(executable, args, timeoutMs));
    const executable = options.taskkillPath ?? "taskkill.exe";
    const args = ["/PID", String(pid), "/T", "/F"];
    const result = await withTimeout(
      runner(executable, args),
      timeoutMs,
      `taskkill timed out after ${timeoutMs}ms`,
    );
    if (result.exitCode !== 0) {
      const detail = result.stderr ?? result.stdout ?? "";
      throw new Error(`taskkill failed for pid ${pid} with exit ${String(result.exitCode)}: ${detail}`);
    }
    return;
  }

  const kill = options.kill ?? process.kill.bind(process);
  try {
    kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
    try {
      kill(pid, "SIGKILL");
    } catch (directError) {
      if ((directError as NodeJS.ErrnoException).code !== "ESRCH") {
        throw directError;
      }
    }
  }
}

export class NodeProcessRunner implements ProcessRunner {
  private readonly options: NodeProcessRunnerOptions;

  constructor(options: NodeProcessRunnerOptions = {}) {
    this.options = { ...options };
  }

  async run(request: ProcessRunRequest): Promise<ProcessRunResult> {
    assertRunRequest(request);
    const platform = this.options.platform ?? process.platform;
    const maxOutputBytes = request.maxOutputBytes ?? this.options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 0) {
      throw new Error("maxOutputBytes must be a non-negative integer");
    }
    const redactors = [...(this.options.redactors ?? []), ...(request.redactors ?? [])];
    const spawnImpl = this.options.spawnImpl ?? spawn;

    if (request.signal?.aborted) {
      const empty: ProcessOutputCapture = { text: "", bytes: 0, truncated: false };
      return {
        exitCode: null,
        stdout: empty,
        stderr: { ...empty },
        timedOut: false,
        killed: true,
        error: "aborted before process start",
      };
    }

    return await new Promise<ProcessRunResult>((resolve, reject) => {
      const stdoutCapture = new CaptureState(maxOutputBytes);
      const stderrCapture = new CaptureState(maxOutputBytes);
      let didSpawn = false;
      let settled = false;
      let timedOut = false;
      let terminationRequested = false;
      let processError: Error | undefined;
      let terminationError: unknown;
      let terminationPromise: Promise<void> | undefined;
      let timeout: NodeJS.Timeout | undefined;
      let abortListener: (() => void) | undefined;

      const spawnOptions: Parameters<typeof spawn>[2] = {
        shell: false,
        detached: platform !== "win32",
        windowsHide: platform === "win32",
        windowsVerbatimArguments: request.windowsVerbatimArguments ?? this.options.windowsVerbatimArguments ?? false,
        stdio: ["pipe", "pipe", "pipe"],
      };
      if (request.cwd !== undefined) {
        spawnOptions.cwd = request.cwd;
      }
      if (request.env !== undefined) {
        spawnOptions.env = request.env;
      }

      let child: ChildProcess;
      try {
        child = spawnImpl(request.executable, [...request.args], spawnOptions);
      } catch (error) {
        reject(error);
        return;
      }

      const finish = (exitCode: number | null, closeSignal: string | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeout !== undefined) {
          clearTimeout(timeout);
        }
        if (request.signal !== undefined && abortListener !== undefined) {
          request.signal.removeEventListener("abort", abortListener);
        }
        try {
          const result: ProcessRunResult = {
            exitCode: terminationRequested ? null : exitCode,
            stdout: stdoutCapture.finish(redactors, "stdout"),
            stderr: stderrCapture.finish(redactors, "stderr"),
            timedOut,
            killed: terminationRequested,
          };
          const logicalSignal = closeSignal ?? (terminationRequested ? "SIGKILL" : null);
          if (logicalSignal !== null) {
            result.signal = logicalSignal;
          }
          if (child.pid !== undefined) {
            result.pid = child.pid;
          }
          const errors: string[] = [];
          if (processError !== undefined) {
            errors.push(errorMessage(processError));
          }
          if (terminationError !== undefined) {
            errors.push(`process-tree termination failed: ${errorMessage(terminationError)}`);
          }
          if (errors.length > 0) {
            result.error = errors.join("; ");
          }
          resolve(result);
        } catch (error) {
          reject(error);
        }
      };

      const terminate = (): void => {
        if (terminationRequested || child.pid === undefined) {
          return;
        }
        terminationRequested = true;
        const pid = child.pid;
        terminationPromise = (async () => {
          const killTree =
            this.options.killTree ??
            ((treePid: number) =>
              killProcessTree(treePid, {
                platform,
                ...(this.options.taskkillRunner === undefined ? {} : { taskkillRunner: this.options.taskkillRunner }),
                ...(this.options.taskkillPath === undefined ? {} : { taskkillPath: this.options.taskkillPath }),
                ...(this.options.taskkillTimeoutMs === undefined
                  ? {}
                  : { taskkillTimeoutMs: this.options.taskkillTimeoutMs }),
              }));
          try {
            await killTree(pid);
          } catch (error) {
            terminationError = error;
          }
          try {
            child.kill("SIGKILL");
          } catch {
            // The tree killer may already have ended the process.
          }
        })();
      };

      child.once("spawn", () => {
        didSpawn = true;
      });
      child.once("error", (error) => {
        processError = error;
        if (!didSpawn) {
          finish(null, null);
        }
      });
      child.stdout?.on("data", (chunk: Buffer) => stdoutCapture.append(chunk));
      child.stderr?.on("data", (chunk: Buffer) => stderrCapture.append(chunk));
      child.once("close", (exitCode, closeSignal) => {
        void (async () => {
          if (terminationPromise !== undefined) {
            await terminationPromise.catch(() => undefined);
          }
          finish(exitCode, closeSignal);
        })();
      });

      if (child.stdin !== null) {
        child.stdin.on("error", () => undefined);
        if (request.input === undefined) {
          child.stdin.end();
        } else {
          child.stdin.end(request.input);
        }
      }

      if (request.timeoutMs !== undefined) {
        timeout = setTimeout(() => {
          timedOut = true;
          terminate();
        }, request.timeoutMs);
        timeout.unref();
      }

      if (request.signal !== undefined) {
        abortListener = () => terminate();
        if (request.signal.aborted) {
          terminate();
        } else {
          request.signal.addEventListener("abort", abortListener, { once: true });
        }
      }
    });
  }
}

export async function runProcess(
  request: ProcessRunRequest,
  options: NodeProcessRunnerOptions = {},
): Promise<ProcessRunResult> {
  return await new NodeProcessRunner(options).run(request);
}
