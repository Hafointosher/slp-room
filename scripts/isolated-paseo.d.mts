export const PRODUCTION_PASEO_PORTS: readonly number[];
export const STATE_FILE_NAME: string;
export const TEMP_ROOT_MARKER_NAME: string;
export const STATE_OWNER: string;

export class HarnessError extends Error {
  constructor(code: string, message: string, details?: unknown);
  code: string;
  details?: unknown;
}

export interface PreparedTempRoot {
  tempRoot: string;
  created: boolean;
  markerWritten: boolean;
}

export interface IsolatedPaseoState {
  version: 1;
  owner: string;
  tempRoot: string;
  home: string;
  listen: string;
  port: number;
  pluginId: string | null;
  pluginDir: string | null;
  daemonPid: number | null;
  workerPid: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface HarnessCommandOptions {
  cliPath?: string;
  timeoutMs?: number;
  keep?: boolean;
  pluginDir?: string;
  pluginId?: string;
  pingInputJson?: string;
  tempRoot?: string;
  home?: string;
  port?: number;
  stateFile?: string;
  stateObserver?: (state: IsolatedPaseoState) => void;
  tempRootObserver?: (tempRoot: string) => void;
}

export function isSamePathOrInside(candidate: string, parent: string, platform?: NodeJS.Platform): boolean;
export function productionPaseoHome(homeDirectory?: string): string;
export function assertNotProductionHome(
  candidate: string,
  options?: { platform?: NodeJS.Platform; homeDirectory?: string },
): void;
export function prepareTempRoot(
  requestedTempRoot?: string,
  options?: { platform?: NodeJS.Platform; cwd?: string; homeDirectory?: string },
): Promise<PreparedTempRoot>;
export function assertSafeLoopbackPort(port: number, options?: { excludedPorts?: number[] }): number;
export function defaultProbeLoopbackPort(): Promise<number>;
export function allocateFreeLoopbackPort(options?: {
  probePort?: () => Promise<number>;
  maxAttempts?: number;
  excludedPorts?: number[];
}): Promise<number>;
export function parseIsolatedState(
  text: string,
  options?: { platform?: NodeJS.Platform; homeDirectory?: string },
): IsolatedPaseoState;
export function stateFilePath(tempRoot: string): string;
export function createIsolatedState(layout: {
  tempRoot: string;
  home: string;
  listen: string;
  port: number;
  pluginId?: string | null;
  pluginDir?: string | null;
  daemonPid?: number | null;
  workerPid?: number | null;
}): IsolatedPaseoState;
export function writeIsolatedState(state: IsolatedPaseoState): Promise<IsolatedPaseoState>;
export function readIsolatedState(file: string): Promise<IsolatedPaseoState>;
export function buildIsolatedCliArgs(operation: string, input: Record<string, unknown>): string[];
export function startIsolated(options?: HarnessCommandOptions): Promise<Record<string, unknown>>;
export function installPluginIntoState(
  state: IsolatedPaseoState,
  options?: HarnessCommandOptions,
): Promise<Record<string, unknown>>;
export function reloadPluginInState(
  state: IsolatedPaseoState,
  options?: HarnessCommandOptions,
): Promise<Record<string, unknown>>;
export function pluginLogsInState(
  state: IsolatedPaseoState,
  options?: HarnessCommandOptions,
): Promise<Record<string, unknown>>;
export function statusInState(state: IsolatedPaseoState, options?: HarnessCommandOptions): Promise<Record<string, unknown>>;
export function stopIsolated(state: IsolatedPaseoState, options?: HarnessCommandOptions): Promise<Record<string, unknown>>;
export function smokeIsolated(options?: HarnessCommandOptions): Promise<Record<string, unknown>>;
export function runIsolatedPaseoMain(argv?: string[]): Promise<number>;
