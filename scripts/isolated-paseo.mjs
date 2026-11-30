import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runPaseoCli } from "./paseo-cli.mjs";
import { tryInvokeSlpPing } from "./paseo-rpc-client.mjs";

export const PRODUCTION_PASEO_PORTS = Object.freeze([6767, 6768]);
export const STATE_FILE_NAME = "isolated-paseo-state.json";
export const TEMP_ROOT_MARKER_NAME = ".slp-room-isolated-paseo";
export const STATE_OWNER = "slp-room-isolated-paseo-v1";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_PLUGIN_ID = "slp-room";
const TEMP_PREFIX = "slp-room-paseo-";

export class HarnessError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "HarnessError";
    this.code = code;
    this.details = details;
  }
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function normalizePathForCompare(value, platform = process.platform) {
  let normalized = path.resolve(value);
  while (normalized.length > path.parse(normalized).root.length && /[\\/]$/u.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function isSamePathOrInside(candidate, parent, platform = process.platform) {
  const child = normalizePathForCompare(candidate, platform);
  const root = normalizePathForCompare(parent, platform);
  return child === root || child.startsWith(`${root}${path.sep}`);
}

export function productionPaseoHome(homeDirectory = homedir()) {
  return path.join(homeDirectory, ".paseo");
}

export function assertNotProductionHome(candidate, options = {}) {
  const platform = options.platform ?? process.platform;
  const productionHome = productionPaseoHome(options.homeDirectory ?? homedir());
  if (isSamePathOrInside(candidate, productionHome, platform)) {
    throw new HarnessError(
      "PRODUCTION_HOME_REFUSED",
      `Refusing to use production Paseo home or a child of it: ${candidate}`,
    );
  }
}

function assertSafeTempRoot(tempRoot, options = {}) {
  const platform = options.platform ?? process.platform;
  const cwd = options.cwd ?? process.cwd();
  const resolved = path.resolve(tempRoot);
  const root = path.parse(resolved).root;
  assertNotProductionHome(resolved, options);
  if (normalizePathForCompare(resolved, platform) === normalizePathForCompare(root, platform)) {
    throw new HarnessError("TEMP_ROOT_UNSAFE", `Refusing to use a filesystem root as a Paseo test temp root: ${resolved}`);
  }
  const userHome = options.homeDirectory ?? homedir();
  if (normalizePathForCompare(resolved, platform) === normalizePathForCompare(userHome, platform)) {
    throw new HarnessError("TEMP_ROOT_UNSAFE", `Refusing to use the user home as a Paseo test temp root: ${resolved}`);
  }
  if (isSamePathOrInside(cwd, resolved, platform)) {
    throw new HarnessError(
      "TEMP_ROOT_UNSAFE",
      `Refusing a temp root that contains the repository working directory: ${resolved}`,
    );
  }
  return resolved;
}

async function pathType(value) {
  try {
    const info = await stat(value);
    if (info.isDirectory()) return "directory";
    if (info.isFile()) return "file";
    return "other";
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return "missing";
    throw error;
  }
}

export async function prepareTempRoot(requestedTempRoot = undefined, options = {}) {
  if (requestedTempRoot === undefined) {
    const tempRoot = await mkdtemp(path.join(tmpdir(), TEMP_PREFIX));
    await writeFile(path.join(tempRoot, TEMP_ROOT_MARKER_NAME), `${STATE_OWNER}\n`, "utf8");
    return { tempRoot, created: true, markerWritten: true };
  }

  const tempRoot = assertSafeTempRoot(requestedTempRoot, options);
  const type = await pathType(tempRoot);
  if (type === "missing") {
    await mkdir(tempRoot, { recursive: true });
    await writeFile(path.join(tempRoot, TEMP_ROOT_MARKER_NAME), `${STATE_OWNER}\n`, "utf8");
    return { tempRoot, created: true, markerWritten: true };
  }
  if (type !== "directory") {
    throw new HarnessError("TEMP_ROOT_NOT_DIRECTORY", `Temp root is not a directory: ${tempRoot}`);
  }

  const markerPath = path.join(tempRoot, TEMP_ROOT_MARKER_NAME);
  if ((await pathType(markerPath)) === "file") {
    return { tempRoot, created: false, markerWritten: false };
  }

  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(tempRoot);
  if (entries.length === 0) {
    await writeFile(markerPath, `${STATE_OWNER}\n`, "utf8");
    return { tempRoot, created: false, markerWritten: true };
  }
  throw new HarnessError(
    "TEMP_ROOT_NOT_OWNED",
    `Refusing to reuse or clean a non-empty directory not marked as a harness temp root: ${tempRoot}`,
  );
}

export function assertSafeLoopbackPort(port, options = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new HarnessError("INVALID_PORT", `Port must be an integer from 1 through 65535: ${String(port)}`);
  }
  const excluded = new Set([...(options.excludedPorts ?? []), ...PRODUCTION_PASEO_PORTS]);
  if (excluded.has(port)) {
    throw new HarnessError("PRODUCTION_PORT_REFUSED", `Refusing Paseo production/reserved port ${port}`);
  }
  return port;
}

export async function defaultProbeLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new HarnessError("PORT_ALLOCATION_FAILED", "Loopback probe did not return a TCP port"));
        return;
      }
      const port = address.port;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

export async function allocateFreeLoopbackPort(options = {}) {
  const probePort = options.probePort ?? defaultProbeLoopbackPort;
  const maxAttempts = options.maxAttempts ?? 20;
  const excludedPorts = [...new Set([...(options.excludedPorts ?? []), ...PRODUCTION_PASEO_PORTS])];
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const port = await probePort();
    try {
      return assertSafeLoopbackPort(port, { excludedPorts });
    } catch (error) {
      if (!(error instanceof HarnessError) || error.code !== "PRODUCTION_PORT_REFUSED") throw error;
    }
  }
  throw new HarnessError(
    "PORT_ALLOCATION_FAILED",
    `Could not allocate a loopback port outside ${excludedPorts.join(", ")} after ${maxAttempts} attempts`,
  );
}

function validateOptionalString(value, name) {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new HarnessError("STATE_FILE_INVALID", `State field ${name} must be a string when present`);
  }
}

export function parseIsolatedState(text, options = {}) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new HarnessError("STATE_FILE_INVALID", `State file is not valid JSON: ${errorMessage(error)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HarnessError("STATE_FILE_INVALID", "State file must contain an object");
  }
  if (value.version !== 1 || value.owner !== STATE_OWNER) {
    throw new HarnessError("STATE_FILE_INVALID", "State file version or owner is not recognized");
  }
  for (const field of ["tempRoot", "home", "listen", "createdAt", "updatedAt"]) {
    if (typeof value[field] !== "string" || value[field].length === 0) {
      throw new HarnessError("STATE_FILE_INVALID", `State field ${field} must be a non-empty string`);
    }
  }
  if (!Number.isInteger(value.port)) {
    throw new HarnessError("STATE_FILE_INVALID", "State field port must be an integer");
  }
  validateOptionalString(value.pluginId, "pluginId");
  validateOptionalString(value.pluginDir, "pluginDir");
  if (value.daemonPid !== undefined && value.daemonPid !== null && !Number.isInteger(value.daemonPid)) {
    throw new HarnessError("STATE_FILE_INVALID", "State field daemonPid must be an integer when present");
  }
  if (value.workerPid !== undefined && value.workerPid !== null && !Number.isInteger(value.workerPid)) {
    throw new HarnessError("STATE_FILE_INVALID", "State field workerPid must be an integer when present");
  }

  const tempRoot = path.resolve(value.tempRoot);
  const home = path.resolve(value.home);
  assertSafeLoopbackPort(value.port);
  assertNotProductionHome(home, options);
  assertNotProductionHome(tempRoot, options);
  if (!isSamePathOrInside(home, tempRoot, options.platform ?? process.platform)) {
    throw new HarnessError("STATE_FILE_INVALID", "State home must live inside its temp root");
  }
  if (value.listen !== `127.0.0.1:${value.port}`) {
    throw new HarnessError("STATE_FILE_INVALID", "State listen endpoint does not match its loopback port");
  }
  return {
    ...value,
    tempRoot,
    home,
    pluginId: value.pluginId ?? null,
    pluginDir: value.pluginDir ?? null,
    daemonPid: value.daemonPid ?? null,
    workerPid: value.workerPid ?? null,
  };
}

export function stateFilePath(tempRoot) {
  return path.join(path.resolve(tempRoot), STATE_FILE_NAME);
}

export function createIsolatedState(layout) {
  const now = new Date().toISOString();
  return {
    version: 1,
    owner: STATE_OWNER,
    tempRoot: path.resolve(layout.tempRoot),
    home: path.resolve(layout.home),
    listen: layout.listen,
    port: layout.port,
    pluginId: layout.pluginId ?? null,
    pluginDir: layout.pluginDir ?? null,
    daemonPid: layout.daemonPid ?? null,
    workerPid: layout.workerPid ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function writeIsolatedState(state) {
  const validated = parseIsolatedState(JSON.stringify({ ...state, updatedAt: new Date().toISOString() }));
  const file = stateFilePath(validated.tempRoot);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
  await rename(temporary, file);
  return validated;
}

export async function readIsolatedState(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw new HarnessError("STATE_FILE_NOT_FOUND", `Isolated Paseo state file does not exist: ${file}`);
    }
    throw error;
  }
  return parseIsolatedState(text);
}

async function removeOwnedTempRoot(tempRoot) {
  const marker = path.join(tempRoot, TEMP_ROOT_MARKER_NAME);
  if ((await pathType(marker)) !== "file") {
    throw new HarnessError(
      "CLEANUP_REFUSED",
      `Refusing to remove a directory without the harness ownership marker: ${tempRoot}`,
    );
  }
  await rm(tempRoot, { recursive: true, force: true });
}

export function buildIsolatedCliArgs(operation, input) {
  const home = input.home;
  switch (operation) {
    case "config-set":
      return ["--json", "daemon", "config", "set", input.key, input.value, "--home", home];
    case "daemon-start":
      return ["--json", "daemon", "start", "--home", home, "--timeout", String(input.timeoutSeconds)];
    case "status":
      return ["--json", "status", "--home", home];
    case "daemon-stop":
      return [
        "--json",
        "daemon",
        "stop",
        "--home",
        home,
        "--force",
        "--timeout",
        String(input.graceSeconds ?? 2),
        "--kill-timeout",
        String(input.killSeconds ?? 2),
      ];
    case "plugin-install":
      return ["--json", "plugin", "install", input.pluginDir, "--home", home];
    case "plugin-ls":
      return ["--json", "plugin", "ls", ...(input.pluginId ? [input.pluginId] : []), "--home", home];
    case "plugin-logs":
      return ["--json", "plugin", "logs", input.pluginId, "--home", home];
    case "plugin-reload":
      return ["--json", "plugin", "reload", input.pluginId, "--home", home];
    case "daemon-reload":
      return ["--json", "daemon", "reload", "--home", home];
    default:
      throw new HarnessError("UNKNOWN_OPERATION", `Unknown isolated Paseo CLI operation: ${operation}`);
  }
}

function truncate(text, max = 8_000) {
  if (typeof text !== "string") return text;
  return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
}

function parseJsonText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function cliEnvironment(tempRoot) {
  // WS6-02: USERPROFILE is deliberately absent rather than redirected. The
  // spawn environment replaces the whole process environment, so omission is
  // stronger isolation than pass-through — and a redirected USERPROFILE breaks
  // the devin CLI outright ("Error: Failed to determine cache directory";
  // bisected verbatim in tests/activation/permission-spike-evidence.md). HOME
  // redirection alone is evidenced harmless to devin and keeps CLI-side home
  // resolution pointed at the temp root. Every harness CLI step passes an
  // explicit --home, so isolation never depended on this override.
  return {
    HOME: tempRoot,
  };
}

async function runCliStep(name, args, context, options = {}) {
  const startedAt = Date.now();
  const result = await runPaseoCli(args, {
    cliPath: context.cliPath,
    timeoutMs: options.timeoutMs ?? context.timeoutMs,
    env: cliEnvironment(context.tempRoot),
  });
  const step = {
    name,
    ok: result.exitCode === 0 && !result.timedOut && !result.error,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: Date.now() - startedAt,
    stdout: truncate(result.stdout.text),
    stderr: truncate(result.stderr.text),
    error: result.error,
    json: parseJsonText(result.stdout.text),
  };
  context.steps.push(step);
  if (!step.ok && options.allowFailure !== true) {
    throw new HarnessError("PASEO_COMMAND_FAILED", `Paseo CLI step ${name} failed`, {
      step,
      args: redactArgsForDetails(args),
    });
  }
  return step;
}

function redactArgsForDetails(args) {
  const sensitiveFlags = new Set(["--password", "--token", "--api-key", "--secret"]);
  return args.map((arg, index) => (sensitiveFlags.has(args[index - 1]) ? "[redacted]" : arg));
}

function layoutForTempRoot(tempRoot, port, homeOverride = undefined) {
  const home = path.resolve(homeOverride ?? path.join(tempRoot, "paseo-home"));
  assertNotProductionHome(home);
  if (!isSamePathOrInside(home, tempRoot)) {
    throw new HarnessError("HOME_OUTSIDE_TEMP_ROOT", `Isolated home must be inside the temp root: ${home}`);
  }
  assertSafeLoopbackPort(port);
  return {
    tempRoot,
    home,
    port,
    listen: `127.0.0.1:${port}`,
  };
}

export async function startIsolated(options = {}) {
  const prepared = await prepareTempRoot(options.tempRoot);
  options.tempRootObserver?.(prepared.tempRoot);
  if ((await pathType(stateFilePath(prepared.tempRoot))) === "file") {
    throw new HarnessError(
      "STATE_ALREADY_EXISTS",
      `A harness state file already exists in ${prepared.tempRoot}; stop that instance or choose a new temp root`,
    );
  }
  const port = options.port ?? (await allocateFreeLoopbackPort());
  const layout = layoutForTempRoot(prepared.tempRoot, port, options.home);
  const context = {
    tempRoot: prepared.tempRoot,
    cliPath: options.cliPath,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    steps: [],
  };
  let state = createIsolatedState(layout);
  state = await writeIsolatedState(state);
  options.stateObserver?.(state);

  try {
    for (const [key, value] of [
      ["daemon.listen", layout.listen],
      ["daemon.relay.enabled", "false"],
      ["pluginsEnabled", "true"],
      ["features.webUi.enabled", "false"],
      ["features.dictation.enabled", "false"],
      ["features.voiceMode.enabled", "false"],
    ]) {
      await runCliStep(
        `config:${key}`,
        buildIsolatedCliArgs("config-set", { home: layout.home, key, value }),
        context,
      );
    }

    const start = await runCliStep(
      "daemon-start",
      buildIsolatedCliArgs("daemon-start", {
        home: layout.home,
        timeoutSeconds: Math.max(1, Math.ceil(context.timeoutMs / 1000)),
      }),
      context,
      { timeoutMs: context.timeoutMs + 5_000 },
    );
    const launch = start.json && typeof start.json === "object" ? start.json : {};
    state = {
      ...state,
      daemonPid: Number.isInteger(launch.pid) ? launch.pid : null,
      workerPid: Number.isInteger(launch.workerPid) ? launch.workerPid : null,
    };
    state = await writeIsolatedState(state);
    options.stateObserver?.(state);

    await runCliStep("status", buildIsolatedCliArgs("status", { home: layout.home }), context);
    return { state, steps: context.steps, tempRoot: prepared.tempRoot };
  } catch (error) {
    if (error instanceof HarnessError) {
      error.details = { ...(error.details ?? {}), state, tempRoot: prepared.tempRoot };
    }
    throw error;
  }
}

async function loadStateForCommand(options) {
  if (options.stateFile) {
    return await readIsolatedState(path.resolve(options.stateFile));
  }
  if (options.tempRoot) {
    return await readIsolatedState(stateFilePath(options.tempRoot));
  }
  throw new HarnessError(
    "STATE_REQUIRED",
    "Pass --temp-root <path> or --state <file>; the harness never falls back to the user Paseo home",
  );
}

function contextForState(state, options) {
  return {
    tempRoot: state.tempRoot,
    cliPath: options.cliPath,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    steps: [],
  };
}

async function readManifestPluginId(pluginDir) {
  try {
    const manifest = JSON.parse(await readFile(path.join(pluginDir, "paseo-plugin.json"), "utf8"));
    return typeof manifest.id === "string" && manifest.id.length > 0 ? manifest.id : null;
  } catch {
    return null;
  }
}

export async function installPluginIntoState(state, options = {}) {
  const context = contextForState(state, options);
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const pluginDir = path.resolve(options.pluginDir ?? repoRoot);
  const install = await runCliStep(
    "plugin-install",
    buildIsolatedCliArgs("plugin-install", { home: state.home, pluginDir }),
    context,
  );
  const installed = install.json && typeof install.json === "object" ? install.json : {};
  const pluginId =
    (typeof installed.id === "string" && installed.id) || options.pluginId || (await readManifestPluginId(pluginDir)) || DEFAULT_PLUGIN_ID;
  const nextState = await writeIsolatedState({ ...state, pluginId, pluginDir });
  return { state: nextState, install, steps: context.steps };
}

export async function reloadPluginInState(state, options = {}) {
  const pluginId = options.pluginId ?? state.pluginId ?? DEFAULT_PLUGIN_ID;
  const context = contextForState(state, options);
  const reload = await runCliStep(
    "plugin-reload",
    buildIsolatedCliArgs("plugin-reload", { home: state.home, pluginId }),
    context,
  );
  return { state, reload, steps: context.steps };
}

export async function pluginLogsInState(state, options = {}) {
  const pluginId = options.pluginId ?? state.pluginId ?? DEFAULT_PLUGIN_ID;
  const context = contextForState(state, options);
  const logs = await runCliStep(
    "plugin-logs",
    buildIsolatedCliArgs("plugin-logs", { home: state.home, pluginId }),
    context,
    { allowFailure: true },
  );
  return { state, logs, steps: context.steps };
}

export async function statusInState(state, options = {}) {
  const context = contextForState(state, options);
  const status = await runCliStep("status", buildIsolatedCliArgs("status", { home: state.home }), context);
  return { state, status, steps: context.steps };
}

function looksLikeNotRunning(step) {
  const text = `${step.stderr ?? ""}\n${step.stdout ?? ""}`;
  return text.includes("DAEMON_NOT_RUNNING") || /not running/iu.test(text);
}

export async function stopIsolated(state, options = {}) {
  const context = contextForState(state, options);
  const stop = await runCliStep(
    "daemon-stop",
    buildIsolatedCliArgs("daemon-stop", { home: state.home, graceSeconds: 2, killSeconds: 2 }),
    context,
    { allowFailure: true, timeoutMs: Math.min(context.timeoutMs, 10_000) },
  );
  const stopped = stop.ok || looksLikeNotRunning(stop);
  let cleaned = false;
  let cleanupError = null;
  if (stopped && options.keep !== true) {
    try {
      await removeOwnedTempRoot(state.tempRoot);
      cleaned = true;
    } catch (error) {
      cleanupError = errorMessage(error);
    }
  }
  return { state, stop, stopped, cleaned, cleanupError, steps: context.steps };
}

function extractPluginEntries(json) {
  if (Array.isArray(json)) return json;
  if (json && typeof json === "object") return [json];
  return [];
}

async function inspectPlugin(state, pluginId, options) {
  const context = contextForState(state, options);
  return await runCliStep(
    "plugin-ls",
    buildIsolatedCliArgs("plugin-ls", { home: state.home, pluginId }),
    context,
    { allowFailure: true },
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPluginRunning(state, pluginId, options) {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let lastInspect = null;
  while (Date.now() < deadline) {
    lastInspect = await inspectPlugin(state, pluginId, options);
    const entries = extractPluginEntries(lastInspect.json);
    const plugin = entries.find((entry) => entry && typeof entry === "object" && entry.id === pluginId) ?? entries[0];
    if (plugin && typeof plugin === "object" && typeof plugin.status === "string") {
      if (plugin.status === "running") {
        return { inspect: lastInspect, plugin };
      }
      if (plugin.status === "error" || plugin.status === "failed" || plugin.status === "disabled") {
        throw new HarnessError("PLUGIN_NOT_RUNNING", `Plugin ${pluginId} entered status ${plugin.status}`, { plugin });
      }
    }
    await sleep(150);
  }
  throw new HarnessError("PLUGIN_NOT_RUNNING", `Timed out waiting for plugin ${pluginId} to run`, {
    lastInspect: lastInspect
      ? {
          exitCode: lastInspect.exitCode,
          stdout: lastInspect.stdout,
          stderr: lastInspect.stderr,
          json: lastInspect.json,
        }
      : null,
  });
}

function summarizeLogs(logsStep) {
  if (Array.isArray(logsStep.json)) {
    return logsStep.json.slice(-10);
  }
  return logsStep.json ?? truncate(logsStep.stdout, 4_000);
}

function parsePingInput(inputJson) {
  if (inputJson === undefined) return {};
  try {
    const parsed = JSON.parse(inputJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("ping input must be a JSON object");
    }
    return parsed;
  } catch (error) {
    throw new HarnessError("INVALID_PING_INPUT", `--ping-input-json is not a valid JSON object: ${errorMessage(error)}`);
  }
}

export async function smokeIsolated(options = {}) {
  const startedAt = Date.now();
  const steps = [];
  const limitations = [];
  let state = null;
  let failure = null;
  let ping = null;
  let plugin = null;
  let logsSummary = null;
  let cleanup = null;
  let tempRoot = null;

  try {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const smokePluginDir = path.resolve(options.pluginDir ?? repoRoot);
    const serverEntrypoints = ["index.server.ts", "index.server.js", "index.server.mjs"].map((entry) =>
      path.join(smokePluginDir, entry),
    );
    let hasServerEntrypoint = false;
    for (const entrypoint of serverEntrypoints) {
      if ((await pathType(entrypoint)) === "file") {
        hasServerEntrypoint = true;
        break;
      }
    }
    if (!hasServerEntrypoint) {
      throw new HarnessError(
        "PLUGIN_ENTRYPOINT_MISSING",
        `Plugin smoke requires a server entrypoint for slp_ping; none exists in ${smokePluginDir}`,
        { pluginDir: smokePluginDir, expectedOneOf: serverEntrypoints },
      );
    }

    const started = await startIsolated({
      ...options,
      tempRootObserver: (next) => {
        tempRoot = next;
      },
      stateObserver: (next) => {
        state = next;
      },
    });
    state = started.state;
    steps.push(...started.steps);

    const installed = await installPluginIntoState(state, { ...options, pluginDir: smokePluginDir });
    state = installed.state;
    steps.push(...installed.steps);
    const pluginId = state.pluginId ?? DEFAULT_PLUGIN_ID;

    const running = await waitForPluginRunning(state, pluginId, options);
    plugin = running.plugin;
    steps.push(running.inspect);

    const reloaded = await reloadPluginInState(state, { ...options, pluginId });
    steps.push(...reloaded.steps);

    const afterReload = await waitForPluginRunning(state, pluginId, options);
    plugin = afterReload.plugin;
    steps.push(afterReload.inspect);

    const logs = await pluginLogsInState(state, { ...options, pluginId });
    steps.push(...logs.steps);
    logsSummary = summarizeLogs(logs.logs);

    ping = await tryInvokeSlpPing({
      home: state.home,
      host: state.listen,
      pluginId,
      input: parsePingInput(options.pingInputJson),
      timeoutMs: Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 10_000),
    });
    if (ping.status === "HARNESS_LIMITATION") {
      limitations.push(ping);
    } else if (ping.status !== "ok") {
      throw new HarnessError("SLP_PING_FAILED", `slp_ping did not complete: ${ping.message}`, { ping });
    }
  } catch (error) {
    failure = error;
  } finally {
    if (state) {
      try {
        cleanup = await stopIsolated(state, { ...options, keep: true });
      } catch (error) {
        cleanup = {
          stopped: false,
          cleaned: false,
          cleanupError: errorMessage(error),
          steps: [],
        };
      }
      steps.push(...(cleanup?.steps ?? []));
      if (options.keep !== true && cleanup?.stopped === true) {
        try {
          await removeOwnedTempRoot(state.tempRoot);
          cleanup = { ...cleanup, cleaned: true, cleanupError: cleanup?.cleanupError ?? null };
        } catch (error) {
          cleanup = { ...cleanup, cleaned: false, cleanupError: errorMessage(error) };
        }
      } else if (options.keep !== true && cleanup?.stopped !== true && !cleanup?.cleanupError) {
        cleanup = { ...cleanup, cleanupError: "temp root retained because the isolated daemon stop was not confirmed" };
      }
    } else if (tempRoot && options.keep !== true) {
      try {
        await removeOwnedTempRoot(tempRoot);
        cleanup = { stopped: true, cleaned: true, cleanupError: null, steps: [] };
      } catch (error) {
        cleanup = { stopped: true, cleaned: false, cleanupError: errorMessage(error), steps: [] };
      }
    }
  }

  const cleanupFailed = cleanup?.stopped === false || Boolean(cleanup?.cleanupError);
  const limited = limitations.length > 0;
  const ok = !failure && !limited && !cleanupFailed;
  const code = failure
    ? failure instanceof HarnessError
      ? failure.code
      : typeof failure?.code === "string"
        ? failure.code
        : "SMOKE_FAILED"
    : limited
      ? "HARNESS_LIMITATION"
      : cleanupFailed
        ? "CLEANUP_FAILED"
        : "SMOKE_OK";
  return {
    ok,
    code,
    message: failure ? errorMessage(failure) : limited ? "Direct slp_ping verification is unavailable" : code,
    detail: failure instanceof HarnessError ? failure.details : undefined,
    tempRoot: state?.tempRoot,
    home: state?.home,
    listen: state?.listen,
    keep: options.keep === true,
    plugin,
    ping,
    limitations,
    logs: logsSummary,
    cleanup: cleanup
      ? {
          stopped: cleanup.stopped,
          cleaned: options.keep === true ? false : cleanup.cleaned,
          cleanupError: cleanup.cleanupError,
        }
      : null,
    steps,
    durationMs: Date.now() - startedAt,
  };
}

function usage() {
  return `Usage: node scripts/isolated-paseo.mjs <command> [options]

Commands:
  start       Create an isolated home, configure loopback/no-relay/plugins, and start a daemon
  install     Install the current repo (or --plugin-dir) into a started isolated daemon
  reload      Reload the installed plugin in the isolated daemon
  logs        Read installed plugin logs from the isolated daemon
  status      Read isolated daemon status
  stop        Force-stop the isolated daemon; removes its temp root unless --keep
  smoke       Run start + install + reload + plugin status/logs + direct slp_ping verification

Options:
  --temp-root <path>       Use a caller-specified empty/marked temp directory
  --state <file>           Read an existing isolated-paseo-state.json
  --home <path>            Home for start only; must be inside the temp root
  --plugin-dir <path>      Plugin directory (defaults to this repository)
  --plugin-id <id>         Plugin id override
  --port <port>            Explicit loopback port (6767 and 6768 are always refused)
  --cli-path <path>        Paseo CLI shim path
  --timeout-ms <ms>        Command/readiness timeout (default ${DEFAULT_TIMEOUT_MS})
  --ping-input-json <json> JSON object sent to slp_ping during smoke (default {})
  --keep                   Keep the temp root after stop/smoke
  --help                   Show this help

Every Paseo command is invoked with an explicit --home. The user's default ~/.paseo and
production ports 6767/6768 are never selected by this harness. Because Windows batch files
re-expand percent/exclamation syntax, paths or values containing %, ! or double quotes are
refused rather than forwarded unsafely through cmd.exe.
`;
}

function parseOptions(argv) {
  const [command, ...rest] = argv;
  const options = { command, positionals: [] };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--keep") {
      options.keep = true;
    } else if (arg === "--temp-root") {
      options.tempRoot = rest[++index];
    } else if (arg === "--state") {
      options.stateFile = rest[++index];
    } else if (arg === "--home") {
      options.home = rest[++index];
    } else if (arg === "--plugin-dir") {
      options.pluginDir = rest[++index];
    } else if (arg === "--plugin-id") {
      options.pluginId = rest[++index];
    } else if (arg === "--port") {
      options.port = Number(rest[++index]);
    } else if (arg === "--cli-path") {
      options.cliPath = rest[++index];
    } else if (arg === "--timeout-ms") {
      options.timeoutMs = Number(rest[++index]);
    } else if (arg === "--ping-input-json") {
      options.pingInputJson = rest[++index];
    } else if (arg.startsWith("--")) {
      throw new HarnessError("UNKNOWN_OPTION", `Unknown option: ${arg}`);
    } else {
      options.positionals.push(arg);
    }
  }
  if (options.port !== undefined && !Number.isInteger(options.port)) {
    throw new HarnessError("INVALID_PORT", "--port must be an integer");
  }
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new HarnessError("INVALID_TIMEOUT", "--timeout-ms must be a positive number");
  }
  return options;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function commandPayload(command, result) {
  return {
    ok: true,
    code: `${command.toUpperCase()}_OK`,
    ...result,
  };
}

export async function runIsolatedPaseoMain(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseOptions(argv);
  } catch (error) {
    printJson({ ok: false, code: error.code ?? "ARGUMENT_ERROR", message: errorMessage(error) });
    return 2;
  }
  if (!options.command || options.help || options.command === "help" || options.command === "--help" || options.command === "-h") {
    process.stdout.write(usage());
    return options.help || options.command ? 0 : 2;
  }
  const commands = new Set(["start", "install", "reload", "logs", "status", "stop", "smoke"]);
  if (!commands.has(options.command)) {
    printJson({ ok: false, code: "UNKNOWN_COMMAND", message: `Unknown command: ${options.command}` });
    return 2;
  }

  try {
    if (options.command === "start") {
      const result = await startIsolated(options);
      printJson(commandPayload("start", result));
      return 0;
    }

    if (options.command === "smoke") {
      const result = await smokeIsolated(options);
      printJson(result);
      if (result.code === "HARNESS_LIMITATION") return 2;
      return result.ok ? 0 : 1;
    }

    const state = await loadStateForCommand(options);
    if (options.command === "install") {
      const result = await installPluginIntoState(state, {
        ...options,
        pluginDir: options.pluginDir ?? options.positionals[0],
      });
      printJson(commandPayload("install", result));
      return 0;
    }
    if (options.command === "reload") {
      const result = await reloadPluginInState(state, options);
      printJson(commandPayload("reload", result));
      return 0;
    }
    if (options.command === "logs") {
      const result = await pluginLogsInState(state, options);
      printJson(commandPayload("logs", result));
      return result.logs.ok ? 0 : 1;
    }
    if (options.command === "status") {
      const result = await statusInState(state, options);
      printJson(commandPayload("status", result));
      return 0;
    }
    if (options.command === "stop") {
      const result = await stopIsolated(state, options);
      printJson({ ok: result.stopped, code: result.stopped ? "STOP_OK" : "STOP_FAILED", ...result });
      return result.stopped ? 0 : 1;
    }
    printJson({ ok: false, code: "UNKNOWN_COMMAND", message: `Unknown command: ${options.command}` });
    return 2;
  } catch (error) {
    printJson({
      ok: false,
      code: error instanceof HarnessError ? error.code : "HARNESS_ERROR",
      message: errorMessage(error),
      detail: error instanceof HarnessError ? error.details : undefined,
    });
    return 1;
  }
}

const invokedAsScript = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedAsScript) {
  runIsolatedPaseoMain().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      printJson({ ok: false, code: "HARNESS_INTERNAL_ERROR", message: errorMessage(error) });
      process.exitCode = 1;
    },
  );
}
