import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  ProcessOutputCapture,
  ProcessRunRequest,
  ProcessRunResult,
  ProcessRunner,
} from "./process-runner.ts";

export type {
  ProcessOutputCapture,
  ProcessRunRequest,
  ProcessRunResult,
  ProcessRunner,
} from "./process-runner.ts";
export { LocalProcessRunner } from "./process-runner.ts";

export type ShellKind = "powershell" | "cmd" | "sh";

export type GateCommand =
  | { type: "argv"; argv: string[] }
  | { type: "shell"; command: string; shell?: ShellKind | undefined };

export type NormalizedGateCommand =
  | { type: "argv"; argv: string[] }
  | { type: "shell"; command: string; shell: ShellKind };

export type GateOutcome = "green" | "red" | "timeout" | "error" | "cancelled";

export interface GateRunInput {
  itemId: string;
  artifactPrefix: string;
  command: GateCommand;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  env?: Record<string, string> | undefined;
}

export interface GateOutputRef {
  artifactRef?: string | undefined;
  artifactError?: string | undefined;
  sha256: string;
  bytes: number;
  truncated: boolean;
  redactions: number;
  excerpt: string;
  excerptBytes: number;
  excerptTruncated: boolean;
}

export type GateInvocationEvidence =
  | { mode: "argv"; argv: string[]; commandHash: string }
  | { mode: "shell"; shell: ShellKind; commandHash: string };

export interface GateEvidence {
  schemaVersion: 1;
  outcome: GateOutcome;
  invocation: GateInvocationEvidence;
  cwd: string;
  exitCode: number | null;
  durationMs: number;
  stdout: GateOutputRef;
  stderr: GateOutputRef;
  timedOut: boolean;
  killed: boolean;
  signal?: string | undefined;
  error?: string | undefined;
  startedAt: string;
  completedAt: string;
}

export interface GateOutputWrite {
  artifactPrefix: string;
  stream: "stdout" | "stderr";
  text: string;
}

export interface GateOutputStore {
  write(input: GateOutputWrite): Promise<{ artifactRef: string }>;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function safeArtifactPrefix(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9._-]/g, "_").replace(/\.{2,}/g, "_").slice(0, 96);
  const base = sanitized.length > 0 ? sanitized : "gate-output";
  return `${base}-${sha256Text(value).slice(0, 16)}`;
}

/** In-memory output store for hermetic tests and embedding harnesses. */
export class MemoryGateOutputStore implements GateOutputStore {
  private readonly artifacts = new Map<string, string>();

  async write(input: GateOutputWrite): Promise<{ artifactRef: string }> {
    const artifactRef = `${safeArtifactPrefix(input.artifactPrefix)}/${input.stream}.log`;
    this.artifacts.set(artifactRef, input.text);
    return { artifactRef };
  }

  read(artifactRef: string | undefined): string | undefined {
    return artifactRef === undefined ? undefined : this.artifacts.get(artifactRef);
  }
}

/** File-backed store for redacted gate output artifacts; refs are relative to its root. */
export class FileGateOutputStore implements GateOutputStore {
  private readonly root: string;

  constructor(root: string) {
    if (typeof root !== "string" || root.trim().length === 0) throw new Error("gate output root is required");
    this.root = path.resolve(root);
  }

  async write(input: GateOutputWrite): Promise<{ artifactRef: string }> {
    const prefix = safeArtifactPrefix(input.artifactPrefix);
    const directory = path.join(this.root, prefix);
    const filePath = path.join(directory, `${input.stream}.log`);
    const relative = path.relative(this.root, filePath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("gate output path escapes its root");
    await mkdir(directory, { recursive: true });
    await writeFile(filePath, input.text, "utf8");
    return { artifactRef: `${prefix}/${input.stream}.log` };
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function normalizeGateCommand(command: GateCommand, platform: string = process.platform): NormalizedGateCommand {
  if (!command || typeof command !== "object") throw new Error("gate command is required");
  if (command.type === "argv") {
    if (!Array.isArray(command.argv) || command.argv.length === 0) throw new Error("gate argv must be a non-empty array");
    const argv = command.argv.map((part) => {
      if (!nonEmptyString(part)) throw new Error("gate argv entries must be non-empty strings");
      if (part.includes("\0")) throw new Error("gate argv entries must not contain NUL");
      return part;
    });
    return { type: "argv", argv };
  }
  if (command.type === "shell") {
    if (!nonEmptyString(command.command)) throw new Error("gate shell command must be a non-empty string");
    if (command.command.includes("\0")) throw new Error("gate shell command must not contain NUL");
    const shell = command.shell ?? (platform === "win32" ? "powershell" : "sh");
    if (!["powershell", "cmd", "sh"].includes(shell)) throw new Error(`unsupported gate shell: ${shell}`);
    return { type: "shell", command: command.command, shell };
  }
  throw new Error("gate command type must be argv or shell");
}

export function gateCommandHash(command: NormalizedGateCommand): string {
  return sha256Text(command.type === "argv" ? JSON.stringify(command.argv) : command.command);
}

function processInvocation(command: NormalizedGateCommand): { executable: string; args: string[] } {
  if (command.type === "argv") {
    const [executable, ...args] = command.argv;
    if (!executable) throw new Error("gate argv executable is required");
    return { executable, args };
  }
  if (command.shell === "powershell") {
    return { executable: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", command.command] };
  }
  if (command.shell === "cmd") {
    return { executable: "cmd.exe", args: ["/d", "/s", "/c", command.command] };
  }
  return { executable: "sh", args: ["-c", command.command] };
}

function redactOutput(text: string): { text: string; redactions: number } {
  let redactions = 0;
  let redacted = text;

  redacted = redacted.replace(
    /((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)\s*[=:]\s*["']?)[^\s"']+/gi,
    (_match, prefix: string) => {
      redactions += 1;
      return `${prefix}[redacted:secret-value]`;
    },
  );
  redacted = redacted.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, (_match, prefix: string) => {
    redactions += 1;
    return `${prefix}[redacted:bearer-token]`;
  });
  redacted = redacted.replace(/sk-or-v1-[A-Za-z0-9_-]{16,}/g, () => {
    redactions += 1;
    return "[redacted:openrouter-key]";
  });
  redacted = redacted.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, () => {
    redactions += 1;
    return "[redacted:api-key]";
  });
  redacted = redacted.replace(/\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, () => {
    redactions += 1;
    return "[redacted:github-token]";
  });
  redacted = redacted.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, () => {
    redactions += 1;
    return "[redacted:slack-token]";
  });
  redacted = redacted.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, () => {
    redactions += 1;
    return "[redacted:jwt]";
  });

  return { text: redacted, redactions };
}

function tailExcerpt(text: string, maxChars: number): { excerpt: string; truncated: boolean } {
  if (text.length <= maxChars) return { excerpt: text, truncated: false };
  return { excerpt: text.slice(text.length - maxChars), truncated: true };
}

/** Executes a declared gate command and returns evidence only; it has no acceptance or verdict authority. */
export class GateRunner {
  private readonly processRunner: ProcessRunner;
  private readonly outputStore: GateOutputStore;
  private readonly platform: string;
  private readonly maxOutputBytes: number;
  private readonly maxExcerptChars: number;

  constructor(options: {
    processRunner: ProcessRunner;
    outputStore: GateOutputStore;
    platform?: string | undefined;
    maxOutputBytes?: number | undefined;
    maxExcerptChars?: number | undefined;
  }) {
    this.processRunner = options.processRunner;
    this.outputStore = options.outputStore;
    this.platform = options.platform ?? process.platform;
    this.maxOutputBytes = options.maxOutputBytes ?? 64 * 1024;
    this.maxExcerptChars = options.maxExcerptChars ?? 4_000;
  }

  async run(input: GateRunInput): Promise<GateEvidence> {
    if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) throw new Error("gate timeoutMs must be positive");
    if (!nonEmptyString(input.cwd)) throw new Error("gate cwd is required");
    const command = normalizeGateCommand(input.command, this.platform);
    const invocation = processInvocation(command);
    const cwd = path.resolve(input.cwd);
    const startedAt = new Date();
    const started = performance.now();
    const abortController = new AbortController();
    let timeoutFired = false;
    const timeout = setTimeout(() => {
      timeoutFired = true;
      abortController.abort();
    }, input.timeoutMs);
    const forwardAbort = (): void => abortController.abort();
    if (input.signal?.aborted) abortController.abort();
    else input.signal?.addEventListener("abort", forwardAbort, { once: true });

    let result: ProcessRunResult;
    try {
      const request: ProcessRunRequest = {
        executable: invocation.executable,
        args: invocation.args,
        cwd,
        timeoutMs: input.timeoutMs,
        signal: abortController.signal,
        env: input.env,
        maxOutputBytes: this.maxOutputBytes,
      };
      result = await this.processRunner.run(request);
    } finally {
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", forwardAbort);
    }
    const completed = performance.now();
    const completedAt = new Date();
    const timedOut = result.timedOut || timeoutFired;
    const killed = result.killed || (abortController.signal.aborted && result.exitCode === null);
    const [stdout, stderr] = await Promise.all([
      this.outputRef(result.stdout, "stdout", input.artifactPrefix),
      this.outputRef(result.stderr, "stderr", input.artifactPrefix),
    ]);

    let outcome: GateOutcome;
    if (timedOut) outcome = "timeout";
    else if (abortController.signal.aborted) outcome = "cancelled";
    else if (result.error) outcome = "error";
    else if (result.exitCode === 0) outcome = "green";
    else outcome = "red";

    const artifactErrors = [stdout.artifactError, stderr.artifactError].filter(
      (message): message is string => typeof message === "string" && message.length > 0,
    );
    if (outcome === "green" && artifactErrors.length > 0) outcome = "error";
    const errors = [result.error, ...artifactErrors].filter(
      (message): message is string => typeof message === "string" && message.length > 0,
    );

    const invocationEvidence: GateInvocationEvidence =
      command.type === "argv"
        ? { mode: "argv", argv: [...command.argv], commandHash: gateCommandHash(command) }
        : { mode: "shell", shell: command.shell, commandHash: gateCommandHash(command) };
    const evidence: GateEvidence = {
      schemaVersion: 1,
      outcome,
      invocation: invocationEvidence,
      cwd,
      exitCode: result.exitCode,
      durationMs: Math.max(0, Math.round(completed - started)),
      stdout,
      stderr,
      timedOut,
      killed,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
    };
    if (result.signal !== undefined) evidence.signal = result.signal;
    if (errors.length > 0) evidence.error = errors.join("; ");
    return evidence;
  }

  private async outputRef(
    capture: ProcessOutputCapture,
    stream: "stdout" | "stderr",
    artifactPrefix: string,
  ): Promise<GateOutputRef> {
    const redacted = redactOutput(capture.text);
    const excerpt = tailExcerpt(redacted.text, this.maxExcerptChars);
    const ref: GateOutputRef = {
      sha256: sha256Text(redacted.text),
      bytes: Buffer.byteLength(redacted.text, "utf8"),
      truncated: capture.truncated,
      redactions: redacted.redactions,
      excerpt: excerpt.excerpt,
      excerptBytes: Buffer.byteLength(excerpt.excerpt, "utf8"),
      excerptTruncated: excerpt.truncated,
    };
    try {
      const written = await this.outputStore.write({
        artifactPrefix: safeArtifactPrefix(artifactPrefix),
        stream,
        text: redacted.text,
      });
      if (!nonEmptyString(written.artifactRef)) throw new Error("gate output store returned an empty artifact ref");
      ref.artifactRef = written.artifactRef;
    } catch (error) {
      ref.artifactError = error instanceof Error ? error.message : String(error);
    }
    return ref;
  }
}
