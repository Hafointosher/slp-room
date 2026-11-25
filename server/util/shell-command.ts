import { createHash } from "node:crypto";

export const SHELL_KINDS = ["cmd", "powershell", "pwsh", "sh", "bash"] as const;
export type ShellKind = (typeof SHELL_KINDS)[number];

export interface ShellCommandSpec {
  kind: ShellKind;
  executable: string;
  command: string;
  args: string[];
  commandHash: string;
  semanticHash: string;
  hashAlgorithm: "sha256";
}

export interface CreateShellCommandOptions {
  executable?: string;
}

export interface CreateLegacyShellCommandOptions extends CreateShellCommandOptions {
  platform?: NodeJS.Platform;
  kind?: ShellKind;
}

function assertShellKind(kind: ShellKind): void {
  if (!SHELL_KINDS.includes(kind)) {
    throw new Error(`unsupported shell kind: ${String(kind)}`);
  }
}

function assertCommandText(command: string): void {
  if (typeof command !== "string" || command.length === 0) {
    throw new Error("shell command must not be empty");
  }
  if (command.includes("\0")) {
    throw new Error("shell command must not contain a NUL byte");
  }
}

function defaultExecutable(kind: ShellKind): string {
  switch (kind) {
    case "cmd":
      return "cmd.exe";
    case "powershell":
      return "powershell.exe";
    case "pwsh":
      return "pwsh";
    case "sh":
      return "sh";
    case "bash":
      return "bash";
  }
}

function invocationArgs(kind: ShellKind, command: string): string[] {
  switch (kind) {
    case "cmd":
      return ["/d", "/s", "/c", command];
    case "powershell":
    case "pwsh":
      return ["-NoProfile", "-NonInteractive", "-Command", command];
    case "sh":
    case "bash":
      return ["-c", command];
  }
}

export function hashShellCommandText(command: string): string {
  assertCommandText(command);
  return createHash("sha256").update(command, "utf8").digest("hex");
}

export function hashShellCommand(kind: ShellKind, command: string, executable?: string): string {
  assertShellKind(kind);
  assertCommandText(command);
  return createHash("sha256")
    .update(["slp-shell-command-v1", kind, executable ?? defaultExecutable(kind), command].join("\0"), "utf8")
    .digest("hex");
}

export function createShellCommand(
  kind: ShellKind,
  command: string,
  options: CreateShellCommandOptions = {},
): ShellCommandSpec {
  assertShellKind(kind);
  assertCommandText(command);
  const executable = options.executable ?? defaultExecutable(kind);
  return {
    kind,
    executable,
    command,
    args: invocationArgs(kind, command),
    commandHash: hashShellCommandText(command),
    semanticHash: hashShellCommand(kind, command, executable),
    hashAlgorithm: "sha256",
  };
}

export function defaultShellKindForPlatform(platform: NodeJS.Platform = process.platform): ShellKind {
  return platform === "win32" ? "powershell" : "sh";
}

export function createLegacyShellCommand(
  command: string,
  options: CreateLegacyShellCommandOptions = {},
): ShellCommandSpec {
  const kind = options.kind ?? defaultShellKindForPlatform(options.platform ?? process.platform);
  const executableOptions: CreateShellCommandOptions = {};
  if (options.executable !== undefined) {
    executableOptions.executable = options.executable;
  }
  return createShellCommand(kind, command, executableOptions);
}
