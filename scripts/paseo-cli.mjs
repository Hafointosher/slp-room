import { spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;
const CMD_FORBIDDEN_PATTERN = /[\u0000-\u001f"%!]/u;

export class PaseoCliArgumentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PaseoCliArgumentError";
    this.code = code;
  }
}

export function defaultPaseoCliPath(env = process.env, platform = process.platform) {
  if (typeof env.PASEO_CLI_PATH === "string" && env.PASEO_CLI_PATH.length > 0) {
    return env.PASEO_CLI_PATH;
  }
  if (platform === "win32") {
    return path.join(homedir(), ".local", "bin", "paseo.cmd");
  }
  return "paseo";
}

export function assertArgv(values, label = "argv") {
  if (!Array.isArray(values)) {
    throw new PaseoCliArgumentError("CLI_ARGUMENT_INVALID", `${label} must be an array`);
  }
  for (const value of values) {
    if (typeof value !== "string") {
      throw new PaseoCliArgumentError("CLI_ARGUMENT_INVALID", `${label} entries must be strings`);
    }
    if (value.includes("\0")) {
      throw new PaseoCliArgumentError("CLI_ARGUMENT_INVALID", `${label} entries must not contain NUL bytes`);
    }
  }
}

export function assertCmdBatchSafe(value, label = "argument") {
  if (typeof value !== "string" || value.length === 0) {
    throw new PaseoCliArgumentError("CLI_ARGUMENT_INVALID", `${label} must be a non-empty string`);
  }
  if (CMD_FORBIDDEN_PATTERN.test(value)) {
    throw new PaseoCliArgumentError(
      "CLI_ARGUMENT_UNSAFE_FOR_CMD",
      `${label} is unsafe for cmd batch forwarding: control characters, quotes, percent signs and exclamation marks are refused`,
    );
  }
}

export function quoteCmdBatchArgument(value) {
  assertCmdBatchSafe(value);
  return `"${value}"`;
}

export function buildWindowsCmdBatchCommand(executable, args) {
  assertCmdBatchSafe(executable, "batch executable");
  assertArgv(args, "batch arguments");
  const inner = [executable, ...args].map((value) => quoteCmdBatchArgument(value)).join(" ");
  return `"${inner}"`;
}

export function buildCmdBatchSpawnSpec(executable, args) {
  return {
    executable: "cmd.exe",
    args: ["/d", "/s", "/v:off", "/c", buildWindowsCmdBatchCommand(executable, args)],
    windowsVerbatimArguments: true,
    shell: false,
  };
}

export function buildPaseoSpawnSpec(cliPath, args, options = {}) {
  const platform = options.platform ?? process.platform;
  assertArgv(args, "paseo arguments");
  if (typeof cliPath !== "string" || cliPath.length === 0) {
    throw new PaseoCliArgumentError("CLI_ARGUMENT_INVALID", "paseo CLI path must be a non-empty string");
  }
  if (platform === "win32" && /\.cmd$/iu.test(cliPath)) {
    return buildCmdBatchSpawnSpec(cliPath, args);
  }
  return {
    executable: cliPath,
    args: [...args],
    windowsVerbatimArguments: false,
    shell: false,
  };
}

export function scrubPaseoEnvironment(env = process.env) {
  const result = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.toUpperCase().startsWith("PASEO_")) continue;
    result[key] = value;
  }
  return result;
}

const SECRET_PATTERNS = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/giu, "$1[redacted]"],
  [/\b(sk-(?:ant-|or-v1-)?[A-Za-z0-9_-]{8,})\b/gu, "[redacted-api-key]"],
  [
    /\b((?:OPENAI|ANTHROPIC|OPENROUTER|ANTHROPIC_AUTH|GitHub|GITHUB|PASEO)?[A-Z0-9_]*(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD))([ \t]*[=:][ \t]*)([^\s,;"']+)/giu,
    "$1$2[redacted]",
  ],
  [/\b(password|token|secret|apiKey|api_key)(["']?\s*[:=]\s*["'])([^"']+)(["'])/giu, "$1$2[redacted]$4"],
  [/\b([A-Za-z][A-Za-z0-9+.-]*:\/\/[^:\s/]+:)([^@\s/]+)(@)/gu, "$1[redacted]$3"],
];

export function redactSecrets(text) {
  let redacted = String(text);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

function createCapture(maxBytes) {
  return {
    chunks: [],
    bytes: 0,
    truncated: false,
    append(chunk) {
      if (chunk.length === 0) return;
      const remaining = maxBytes - this.bytes;
      if (remaining > 0) {
        const accepted = chunk.subarray(0, remaining);
        this.chunks.push(Buffer.from(accepted));
        this.bytes += accepted.length;
      }
      if (chunk.length > Math.max(remaining, 0)) {
        this.truncated = true;
      }
    },
    finish() {
      const text = redactSecrets(Buffer.concat(this.chunks).toString("utf8"));
      return {
        text,
        bytes: Buffer.byteLength(text, "utf8"),
        truncated: this.truncated,
      };
    },
  };
}

async function runTaskkill(pid, timeoutMs, spawnImpl) {
  await new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "ignore", "ignore"],
      });
    } catch {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Best effort only.
      }
    }, timeoutMs);
    timer.unref();
    child.once("error", () => {
      clearTimeout(timer);
      resolve();
    });
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function terminateProcessTree(child, platform, spawnImpl) {
  if (!child || typeof child.pid !== "number" || child.pid <= 0) return;
  if (platform === "win32") {
    await runTaskkill(child.pid, 2_000, spawnImpl);
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Best effort only.
  }
}

export async function runProcessCapture(spec, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const platform = options.platform ?? process.platform;
  const spawnImpl = options.spawnImpl ?? spawn;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive finite number");
  }
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 0) {
    throw new Error("maxOutputBytes must be a non-negative integer");
  }

  return await new Promise((resolve) => {
    const stdout = createCapture(maxOutputBytes);
    const stderr = createCapture(maxOutputBytes);
    let child;
    let settled = false;
    let timedOut = false;
    let killed = false;
    let spawnError;
    let timer;

    const finish = (fields) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: fields.exitCode ?? null,
        signal: fields.signal ?? null,
        stdout: stdout.finish(),
        stderr: stderr.finish(),
        timedOut,
        killed,
        error: fields.error ? redactSecrets(fields.error) : undefined,
        pid: child && typeof child.pid === "number" ? child.pid : undefined,
      });
    };

    try {
      child = spawnImpl(spec.executable, spec.args, {
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments === true,
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish({ error: error instanceof Error ? error.message : String(error) });
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      killed = true;
      void terminateProcessTree(child, platform, spawnImpl);
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (chunk) => stdout.append(Buffer.from(chunk)));
    child.stderr?.on("data", (chunk) => stderr.append(Buffer.from(chunk)));
    child.once("error", (error) => {
      spawnError = error instanceof Error ? error.message : String(error);
      finish({ error: spawnError });
    });
    child.once("close", (exitCode, signal) => {
      finish({ exitCode, signal, error: spawnError });
    });
  });
}

export async function runPaseoCli(args, options = {}) {
  assertArgv(args, "paseo arguments");
  const cliPath = options.cliPath ?? defaultPaseoCliPath(options.envForDefaults ?? process.env, options.platform);
  const spec = buildPaseoSpawnSpec(cliPath, args, { platform: options.platform });
  const baseEnv = options.scrubPaseoEnvironment === false ? { ...process.env } : scrubPaseoEnvironment(process.env);
  const env = { ...baseEnv, ...(options.env ?? {}) };
  return await runProcessCapture(spec, {
    timeoutMs: options.timeoutMs,
    maxOutputBytes: options.maxOutputBytes,
    cwd: options.cwd,
    env,
    platform: options.platform,
    spawnImpl: options.spawnImpl,
  });
}

function parseCliWrapperArgs(argv) {
  const result = {
    timeoutMs: DEFAULT_TIMEOUT_MS,
    scrubPaseoEnvironment: true,
    cliPath: undefined,
    paseoArgs: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      result.paseoArgs = argv.slice(index + 1);
      return result;
    }
    if (arg === "--timeout-ms") {
      result.timeoutMs = Number(argv[++index]);
      continue;
    }
    if (arg === "--cli-path") {
      result.cliPath = argv[++index];
      continue;
    }
    if (arg === "--no-scrub") {
      result.scrubPaseoEnvironment = false;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      result.help = true;
      return result;
    }
    result.paseoArgs = argv.slice(index);
    return result;
  }
  return result;
}

function wrapperUsage() {
  return [
    "Usage: node scripts/paseo-cli.mjs [--cli-path <path>] [--timeout-ms <ms>] [--no-scrub] -- <paseo args>",
    "Runs the Paseo CLI without a shell on normal executables and through a validated cmd.exe batch bridge for .cmd shims.",
  ].join("\n");
}

export async function runPaseoCliMain(argv = process.argv.slice(2)) {
  const parsed = parseCliWrapperArgs(argv);
  if (parsed.help || parsed.paseoArgs.length === 0) {
    process.stdout.write(`${wrapperUsage()}\n`);
    return parsed.help ? 0 : 2;
  }
  const result = await runPaseoCli(parsed.paseoArgs, {
    cliPath: parsed.cliPath,
    timeoutMs: parsed.timeoutMs,
    scrubPaseoEnvironment: parsed.scrubPaseoEnvironment,
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: result.exitCode === 0 && !result.timedOut && !result.error,
        exitCode: result.exitCode,
        signal: result.signal,
        timedOut: result.timedOut,
        error: result.error,
        stdout: result.stdout.text,
        stderr: result.stderr.text,
      },
      null,
      2,
    )}\n`,
  );
  if (result.timedOut || result.error) return 1;
  return result.exitCode ?? 1;
}

const invokedAsScript = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedAsScript) {
  runPaseoCliMain().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${redactSecrets(error instanceof Error ? error.message : String(error))}\n`);
      process.exitCode = 1;
    },
  );
}
