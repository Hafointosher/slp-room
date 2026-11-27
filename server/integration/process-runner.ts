import { spawn } from "node:child_process";

export interface ProcessRunRequest {
  executable: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  env?: Record<string, string> | undefined;
  maxOutputBytes?: number | undefined;
  windowsVerbatimArguments?: boolean | undefined;
}

export interface ProcessOutputCapture {
  text: string;
  bytes: number;
  truncated: boolean;
}

export interface ProcessRunResult {
  exitCode: number | null;
  stdout: ProcessOutputCapture;
  stderr: ProcessOutputCapture;
  timedOut: boolean;
  killed: boolean;
  signal?: string | undefined;
  error?: string | undefined;
}

export interface ProcessRunner {
  run(request: ProcessRunRequest): Promise<ProcessRunResult>;
}

class OutputCapturer {
  private readonly chunks: Buffer[] = [];
  private readonly maxBytes: number;
  private capturedBytes = 0;
  private totalBytes = 0;
  private wasTruncated = false;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  write(chunk: Buffer): void {
    this.totalBytes += chunk.length;
    const remaining = this.maxBytes - this.capturedBytes;
    if (remaining > 0) {
      const kept = chunk.subarray(0, remaining);
      this.chunks.push(kept);
      this.capturedBytes += kept.length;
    }
    if (chunk.length > Math.max(0, remaining)) this.wasTruncated = true;
  }

  capture(): ProcessOutputCapture {
    return {
      text: Buffer.concat(this.chunks).toString("utf8"),
      bytes: this.totalBytes,
      truncated: this.wasTruncated,
    };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function taskkillTree(pid: number, waitMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (): void => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    let killer: ReturnType<typeof spawn>;
    try {
      killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      done();
      return;
    }
    timer = setTimeout(() => {
      try {
        killer.kill();
      } catch {
        // The fallback below still tries to kill the direct child.
      }
      done();
    }, waitMs);
    killer.once("error", done);
    killer.once("close", done);
  });
}

async function terminateProcessTree(child: ReturnType<typeof spawn>, graceMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (pid === undefined) return;

  if (process.platform === "win32") {
    await taskkillTree(pid, Math.max(100, graceMs));
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        // The process may have exited while taskkill was running.
      }
    }
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
  }
  await delay(graceMs);
  if (child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process already exited.
      }
    }
  }
}

/** Runs one local process with bounded captured output and timeout/abort process-tree termination. */
export class LocalProcessRunner implements ProcessRunner {
  private readonly killGraceMs: number;

  constructor(options: { killGraceMs?: number | undefined } = {}) {
    this.killGraceMs = options.killGraceMs ?? 1_000;
  }

  async run(request: ProcessRunRequest): Promise<ProcessRunResult> {
    const maxOutputBytes = request.maxOutputBytes ?? 64 * 1024;
    const empty = { text: "", bytes: 0, truncated: false };
    if (request.signal?.aborted) {
      return {
        exitCode: null,
        stdout: empty,
        stderr: empty,
        timedOut: false,
        killed: true,
        error: "aborted before process start",
      };
    }

    return await new Promise<ProcessRunResult>((resolve) => {
      const stdout = new OutputCapturer(maxOutputBytes);
      const stderr = new OutputCapturer(maxOutputBytes);
      let settled = false;
      let timedOut = false;
      let killed = false;
      let termination: Promise<void> | undefined;
      let child: ReturnType<typeof spawn>;
      let timer: NodeJS.Timeout | undefined;

      const finish = (result: ProcessRunResult): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
        resolve(result);
      };

      const terminate = (): void => {
        killed = true;
        termination ??= terminateProcessTree(child, this.killGraceMs);
      };

      const onAbort = (): void => terminate();

      try {
        child = spawn(request.executable, request.args, {
          cwd: request.cwd,
          env: request.env ?? process.env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          windowsVerbatimArguments: request.windowsVerbatimArguments === true,
          detached: process.platform !== "win32",
        });
      } catch (error) {
        finish({
          exitCode: null,
          stdout: stdout.capture(),
          stderr: stderr.capture(),
          timedOut: false,
          killed: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }

      timer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, Math.max(0, request.timeoutMs));

      request.signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", (chunk: Buffer) => stdout.write(chunk));
      child.stderr?.on("data", (chunk: Buffer) => stderr.write(chunk));
      child.once("error", (error) => {
        finish({
          exitCode: null,
          stdout: stdout.capture(),
          stderr: stderr.capture(),
          timedOut,
          killed,
          error: error.message,
        });
      });
      child.once("close", (code, signal) => {
        void (async () => {
          if (termination) await termination.catch(() => undefined);
          finish({
            exitCode: code,
            stdout: stdout.capture(),
            stderr: stderr.capture(),
            timedOut,
            killed,
            signal: signal ?? undefined,
          });
        })();
      });
    });
  }
}
