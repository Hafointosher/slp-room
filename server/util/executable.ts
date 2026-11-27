import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { createShellCommand, type ShellCommandSpec } from "./shell-command.ts";

export type ExecutableSource = "explicit" | "path" | "current-directory";
export type ExecutableShellHost = "cmd" | "powershell";

export interface ExecutableResolution {
  requested: string;
  resolvedPath: string;
  extension: string;
  source: ExecutableSource;
  requiresShellHost: boolean;
  shellHost?: ExecutableShellHost;
}

export interface ResolveExecutableOptions {
  platform?: NodeJS.Platform;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  includeCurrentDirectory?: boolean;
  fileExists?: (candidate: string) => boolean;
  isExecutable?: (candidate: string) => boolean;
}

export interface PreparedSpawn {
  executable: string;
  args: string[];
  shell: false;
  resolution: ExecutableResolution;
  windowsVerbatimArguments?: boolean;
  shellCommand?: ShellCommandSpec;
}

export interface CreateSpawnSpecOptions extends ResolveExecutableOptions {
  cmdExecutable?: string;
  powershellExecutable?: string;
}

function usesWindowsSemantics(platform: NodeJS.Platform): boolean {
  return platform === "win32";
}

function assertCommand(command: string): void {
  if (typeof command !== "string" || command.length === 0) {
    throw new Error("executable command must not be empty");
  }
  if (command.includes("\0")) {
    throw new Error("executable command must not contain a NUL byte");
  }
}

function environmentValue(env: NodeJS.ProcessEnv, key: string, windows: boolean): string | undefined {
  const direct = env[key];
  if (direct !== undefined || !windows) {
    return direct;
  }
  const lowered = key.toLowerCase();
  for (const [name, value] of Object.entries(env)) {
    if (name.toLowerCase() === lowered) {
      return value;
    }
  }
  return undefined;
}

function defaultFileExists(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function defaultIsExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return existsSync(candidate);
  } catch {
    return false;
  }
}

function parsePathExt(value: string | undefined): string[] {
  const raw = value === undefined || value.length === 0 ? [".COM", ".EXE", ".CMD", ".BAT", ".PS1"] : value.split(";");
  const extensions: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    const extension = (trimmed.startsWith(".") ? trimmed : `.${trimmed}`).toLowerCase();
    if (!extensions.includes(extension)) {
      extensions.push(extension);
    }
  }
  return extensions;
}

function hasPathSeparator(command: string, windows: boolean): boolean {
  return windows ? /[\\/]/.test(command) : command.includes("/");
}

function candidateNames(command: string, windows: boolean, pathExtensions: string[]): string[] {
  if (!windows || path.win32.extname(command).length > 0) {
    return [command];
  }
  // win32 resolution order: PATHEXT-extension candidates before the bare
  // extensionless name. An extensionless file (for example the posix shell
  // script npm ships beside npm.cmd) is not CreateProcess-executable, and
  // cmd.exe resolves through PATHEXT first; preferring the bare name shadows
  // the executable shim and fails spawn with ENOENT.
  return [...pathExtensions.map((extension) => `${command}${extension}`), command];
}

function shellHostForExtension(extension: string, windows: boolean): ExecutableShellHost | undefined {
  if (!windows) {
    return undefined;
  }
  if (extension === ".cmd" || extension === ".bat") {
    return "cmd";
  }
  if (extension === ".ps1") {
    return "powershell";
  }
  return undefined;
}

function preserveExistingFileCasing(candidate: string, windows: boolean): string {
  if (!windows) {
    return candidate;
  }
  try {
    const directory = path.win32.dirname(candidate);
    const basename = path.win32.basename(candidate);
    const entries = readdirSync(directory);
    const actual = entries.find((entry) => entry.toLowerCase() === basename.toLowerCase());
    return actual === undefined ? candidate : path.win32.join(directory, actual);
  } catch {
    return candidate;
  }
}

function makeResolution(
  requested: string,
  resolvedPath: string,
  source: ExecutableSource,
  windows: boolean,
): ExecutableResolution {
  const extension = (windows ? path.win32 : path.posix).extname(resolvedPath).toLowerCase();
  const shellHost = shellHostForExtension(extension, windows);
  const resolution: ExecutableResolution = {
    requested,
    resolvedPath,
    extension,
    source,
    requiresShellHost: shellHost !== undefined,
  };
  if (shellHost !== undefined) {
    resolution.shellHost = shellHost;
  }
  return resolution;
}

export function resolveExecutable(command: string, options: ResolveExecutableOptions = {}): ExecutableResolution | null {
  assertCommand(command);
  const platform = options.platform ?? process.platform;
  const windows = usesWindowsSemantics(platform);
  const api = windows ? path.win32 : path.posix;
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const pathValue = environmentValue(env, "PATH", windows) ?? "";
  const pathExtValue = environmentValue(env, "PATHEXT", windows);
  const pathExtensions = parsePathExt(pathExtValue);
  const fileExists = options.fileExists ?? defaultFileExists;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const names = candidateNames(command, windows, pathExtensions);

  const tryCandidate = (candidate: string, source: ExecutableSource): ExecutableResolution | null => {
    if (!fileExists(candidate)) {
      return null;
    }
    if (!windows && !isExecutable(candidate)) {
      return null;
    }
    return makeResolution(command, preserveExistingFileCasing(candidate, windows), source, windows);
  };

  if (api.isAbsolute(command) || hasPathSeparator(command, windows)) {
    for (const name of names) {
      const candidate = api.resolve(cwd, name);
      const resolved = tryCandidate(candidate, "explicit");
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }

  const includeCurrentDirectory = options.includeCurrentDirectory ?? windows;
  const directories: Array<{ directory: string; source: ExecutableSource }> = [];
  if (includeCurrentDirectory) {
    directories.push({ directory: cwd, source: "current-directory" });
  }
  for (const entry of pathValue.split(windows ? ";" : ":")) {
    directories.push({ directory: entry.length === 0 ? cwd : entry, source: "path" });
  }

  for (const location of directories) {
    for (const name of names) {
      const candidate = api.resolve(location.directory, name);
      const resolved = tryCandidate(candidate, location.source);
      if (resolved) {
        return resolved;
      }
    }
  }
  return null;
}

function assertArgv(args: readonly string[]): void {
  for (const arg of args) {
    if (typeof arg !== "string") {
      throw new Error("argv entries must be strings");
    }
    if (arg.includes("\0")) {
      throw new Error("argv entries must not contain NUL bytes");
    }
  }
}

function quoteCmdArgument(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error("cmd.exe argv entries must not contain CR, LF, or NUL control characters");
  }
  let escaped = "";
  for (const character of value) {
    escaped += "%^&|<>()".includes(character) ? `^${character}` : character;
  }
  return `"${escaped}"`;
}

function quoteCmdExecutablePath(executablePath: string): string {
  if (/[\r\n\0"]/.test(executablePath)) {
    throw new Error("cmd.exe executable paths must not contain CR, LF, NUL, or quote characters");
  }
  return `"${executablePath}"`;
}

function buildCmdCommandLine(executablePath: string, args: readonly string[]): string {
  const invocation = [quoteCmdExecutablePath(executablePath), ...args.map(quoteCmdArgument)].join(" ");
  return `"${invocation}"`;
}

export function createSpawnSpec(
  command: string,
  args: readonly string[] = [],
  options: CreateSpawnSpecOptions = {},
): PreparedSpawn {
  assertCommand(command);
  assertArgv(args);
  const platform = options.platform ?? process.platform;
  const resolution = resolveExecutable(command, { ...options, platform });
  if (resolution === null) {
    throw new Error(`executable not found: ${command}`);
  }

  if (platform === "win32" && resolution.shellHost === "cmd") {
    const commandLine = buildCmdCommandLine(resolution.resolvedPath, args);
    const shellOptions = options.cmdExecutable === undefined ? {} : { executable: options.cmdExecutable };
    const shellCommand = createShellCommand("cmd", commandLine, shellOptions);
    return {
      executable: shellCommand.executable,
      args: shellCommand.args,
      shell: false,
      resolution,
      windowsVerbatimArguments: true,
      shellCommand,
    };
  }

  if (platform === "win32" && resolution.shellHost === "powershell") {
    return {
      executable: options.powershellExecutable ?? "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolution.resolvedPath,
        ...args,
      ],
      shell: false,
      resolution,
    };
  }

  return {
    executable: resolution.resolvedPath,
    args: [...args],
    shell: false,
    resolution,
  };
}
