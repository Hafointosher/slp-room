import { mkdir, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  SLP_PROVIDER_FAMILIES,
  SLP_ROLES,
  type SlpProviderFamily,
  type SlpRole,
} from "../../shared/roles.ts";

export type IsolationConfidence = "documented-env" | "degraded";
export type IsolationLevel = "provider-env" | "partial";

export interface HomeCapabilityGap {
  code: string;
  family: SlpProviderFamily;
  capability: "isolated-home";
  status: "capability_gap";
  summary: string;
  requiredEvidence: string;
}

export interface IsolatedHomeIsolation {
  confidence: IsolationConfidence;
  level: IsolationLevel;
  needsValidation: true;
  capabilityGaps: HomeCapabilityGap[];
}

export interface IsolatedHomePlan {
  family: SlpProviderFamily;
  role: SlpRole;
  root: string;
  homePath: string;
  env: Record<string, string>;
  auth: {
    mode: "per-role-login";
    copiedCredentials: false;
    credentialFilesCreated: string[];
  };
  isolation: IsolatedHomeIsolation;
}

export interface IsolatedHomeInput {
  family: SlpProviderFamily;
  role: SlpRole;
  root?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}

function pathApi(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

function assertFamily(family: string): asserts family is SlpProviderFamily {
  if (!SLP_PROVIDER_FAMILIES.includes(family as SlpProviderFamily)) {
    throw new Error(`Unknown SLP provider family: ${family}`);
  }
}

function assertRole(role: string): asserts role is SlpRole {
  if (!SLP_ROLES.includes(role as SlpRole)) {
    throw new Error(`Unknown SLP role: ${role}`);
  }
}

export function defaultProviderHomeRoot(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const home = platform === "win32" ? env.USERPROFILE || homedir() : env.HOME || homedir();
  return pathApi(platform).join(home, ".paseo-slp", "provider-homes");
}

function capabilityGap(
  family: SlpProviderFamily,
  code: string,
  summary: string,
  requiredEvidence: string,
): HomeCapabilityGap {
  return {
    code,
    family,
    capability: "isolated-home",
    status: "capability_gap",
    summary,
    requiredEvidence,
  };
}

function isolationFor(
  family: SlpProviderFamily,
  platform: NodeJS.Platform,
): IsolatedHomeIsolation {
  if (family === "grok") {
    return {
      confidence: "degraded",
      level: "partial",
      needsValidation: true,
      capabilityGaps: [
        capabilityGap(
          family,
          "grok-home-canonical-write-risk",
          "GROK_HOME is injected, but a local probe saw Grok write to its canonical home; isolated-home behavior is degraded and needs validation.",
          "Run a non-credential Grok probe with GROK_HOME set and record whether any canonical home file changes.",
        ),
      ],
    };
  }
  if (family === "devin") {
    return {
      confidence: "degraded",
      level: "partial",
      needsValidation: true,
      capabilityGaps: [
        capabilityGap(
          family,
          "devin-home-isolation-partial",
          "Devin session storage cannot be redirected: the CLI resolves its canonical per-user store inconsistently when DEVIN_SESSIONS_DIR or APPDATA are overridden, and sessions created in the canonical store become invisible to resume. Seats share the machine-global devin session store and rely on per-session keying instead.",
          "Re-probe store resolution whenever the devin CLI version changes; revisit isolation only if the vendor documents a supported sessions-dir override.",
        ),
      ],
    };
  }
  return {
    confidence: "documented-env",
    level: "provider-env",
    needsValidation: true,
    capabilityGaps: [],
  };
}

export function buildIsolatedHomePlan(input: IsolatedHomeInput): IsolatedHomePlan {
  assertFamily(input.family);
  assertRole(input.role);
  const platform = input.platform ?? process.platform;
  const root = input.root ?? defaultProviderHomeRoot(input.env ?? process.env, platform);
  const paths = pathApi(platform);
  const homePath = paths.join(root, input.family, input.role);
  const env: Record<string, string> = {};

  if (input.family === "codex") {
    env.CODEX_HOME = homePath;
  } else if (input.family === "claude") {
    env.CLAUDE_CONFIG_DIR = homePath;
  } else if (input.family === "grok") {
    env.GROK_HOME = homePath;
  }

  return {
    family: input.family,
    role: input.role,
    root,
    homePath,
    env,
    auth: {
      mode: "per-role-login",
      copiedCredentials: false,
      credentialFilesCreated: [],
    },
    isolation: isolationFor(input.family, platform),
  };
}

async function ensureRealDirectory(directory: string): Promise<void> {
  try {
    const before = await lstat(directory);
    if (before.isSymbolicLink()) {
      throw new Error(`Refusing to use symlinked provider home: ${directory}`);
    }
    if (!before.isDirectory()) {
      throw new Error(`Provider home path exists but is not a directory: ${directory}`);
    }
    return;
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") {
      throw error;
    }
  }
  await mkdir(directory, { recursive: true });
  const after = await lstat(directory);
  if (after.isSymbolicLink() || !after.isDirectory()) {
    throw new Error(`Provider home was not created as a real directory: ${directory}`);
  }
}

export async function prepareIsolatedProviderHome(
  input: IsolatedHomeInput,
): Promise<IsolatedHomePlan> {
  const plan = buildIsolatedHomePlan(input);
  await ensureRealDirectory(plan.root);
  await ensureRealDirectory(path.join(plan.root, plan.family));
  await ensureRealDirectory(plan.homePath);
  if (plan.env.APPDATA) await ensureRealDirectory(plan.env.APPDATA);
  if (plan.env.DEVIN_SESSIONS_DIR) await ensureRealDirectory(plan.env.DEVIN_SESSIONS_DIR);
  return plan;
}
