import type { spawn } from "node:child_process";

export class PaseoCliArgumentError extends Error {
  constructor(code: string, message: string);
  code: string;
}

export interface PaseoSpawnSpec {
  executable: string;
  args: string[];
  windowsVerbatimArguments: boolean;
  shell: false;
}

export interface OutputCapture {
  text: string;
  bytes: number;
  truncated: boolean;
}

export interface ProcessCaptureResult {
  exitCode: number | null;
  signal: NodeJS.Signals | string | null;
  stdout: OutputCapture;
  stderr: OutputCapture;
  timedOut: boolean;
  killed: boolean;
  error?: string;
  pid?: number;
}

export interface RunProcessCaptureOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  spawnImpl?: typeof spawn;
}

export interface RunPaseoCliOptions extends RunProcessCaptureOptions {
  cliPath?: string;
  scrubPaseoEnvironment?: boolean;
  envForDefaults?: NodeJS.ProcessEnv;
}

export function defaultPaseoCliPath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
export function assertArgv(values: unknown, label?: string): void;
export function assertCmdBatchSafe(value: unknown, label?: string): void;
export function quoteCmdBatchArgument(value: string): string;
export function buildWindowsCmdBatchCommand(executable: string, args: string[]): string;
export function buildCmdBatchSpawnSpec(executable: string, args: string[]): PaseoSpawnSpec;
export function buildPaseoSpawnSpec(
  cliPath: string,
  args: string[],
  options?: { platform?: NodeJS.Platform },
): PaseoSpawnSpec;
export function scrubPaseoEnvironment(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function redactSecrets(text: string): string;
export function runProcessCapture(spec: PaseoSpawnSpec, options?: RunProcessCaptureOptions): Promise<ProcessCaptureResult>;
export function runPaseoCli(args: string[], options?: RunPaseoCliOptions): Promise<ProcessCaptureResult>;
export function runPaseoCliMain(argv?: string[]): Promise<number>;
