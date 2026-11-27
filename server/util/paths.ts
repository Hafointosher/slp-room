import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";

export interface CanonicalizePathOptions {
  platform?: NodeJS.Platform;
  cwd?: string;
  caseInsensitive?: boolean;
}

export interface WorkspaceIdentity {
  canonicalPath: string;
  key: string;
  algorithm: "sha256";
  platform: NodeJS.Platform;
  caseInsensitive: boolean;
}

function assertUsablePath(value: string, label: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must not be empty`);
  }
  if (value.includes("\0")) {
    throw new Error(`${label} must not contain a NUL byte`);
  }
}

function windowsPathApi(platform: NodeJS.Platform): boolean {
  return platform === "win32";
}

function unwrapExtendedWindowsPath(input: string): string {
  const extendedPrefix = "\\\\?\\";
  const extendedUncPrefix = `${extendedPrefix}UNC\\`;
  if (input.slice(0, extendedUncPrefix.length).toLowerCase() === extendedUncPrefix.toLowerCase()) {
    return `\\\\${input.slice(extendedUncPrefix.length)}`;
  }
  if (input.startsWith(extendedPrefix)) {
    return input.slice(extendedPrefix.length);
  }
  return input;
}

function normalizeWindowsInput(input: string): string {
  return unwrapExtendedWindowsPath(input.normalize("NFC"));
}

/**
 * Best-effort realpath: resolves filesystem aliasing (8.3 short names, symlinks,
 * junctions) for the longest existing prefix of an already-absolute path.
 * Never throws and never creates anything: nonexistent leaves are re-appended
 * verbatim onto the realpath-canonical form of their deepest existing ancestor,
 * and a wholly unresolvable path falls back to its resolved form.
 */
function realpathBestEffort(resolved: string): string {
  try {
    return realpathSync.native(resolved);
  } catch {
    // Fall through to ancestor walk.
  }
  const missing: string[] = [];
  let current = resolved;
  for (let depth = 0; depth < 128; depth += 1) {
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    missing.unshift(path.basename(current));
    current = parent;
    try {
      const realAncestor = realpathSync.native(current);
      return path.join(realAncestor, ...missing);
    } catch {
      // Keep walking up.
    }
  }
  return resolved;
}

export function canonicalizePath(input: string, options: CanonicalizePathOptions = {}): string {
  assertUsablePath(input, "path");
  const platform = options.platform ?? process.platform;
  const api = windowsPathApi(platform) ? path.win32 : path.posix;
  const normalizedInput = windowsPathApi(platform) ? normalizeWindowsInput(input) : input.normalize("NFC");

  let resolved: string;
  if (options.cwd === undefined) {
    resolved = api.resolve(normalizedInput);
  } else {
    assertUsablePath(options.cwd, "cwd");
    const normalizedCwd = windowsPathApi(platform) ? normalizeWindowsInput(options.cwd) : options.cwd.normalize("NFC");
    resolved = api.resolve(normalizedCwd, normalizedInput);
  }

  // Filesystem-aware canonicalization applies only to host-default usage: an
  // explicit platform injection selects cross-platform shape semantics and
  // stays pure-string, machine-independent, and free of filesystem probes.
  if (options.platform === undefined) {
    const real = realpathBestEffort(resolved);
    resolved = windowsPathApi(platform) ? unwrapExtendedWindowsPath(real) : real;
  }
  return resolved.normalize("NFC");
}

function defaultCaseInsensitive(platform: NodeJS.Platform): boolean {
  return platform === "win32";
}

function workspaceKeyMaterial(canonicalPath: string, platform: NodeJS.Platform, caseInsensitive: boolean): string {
  let keyPath = canonicalPath.normalize("NFC");
  if (windowsPathApi(platform)) {
    keyPath = keyPath.replaceAll("/", "\\");
  }
  if (caseInsensitive) {
    keyPath = keyPath.toLowerCase();
  }
  return [
    "slp-workspace-key-v1",
    windowsPathApi(platform) ? "windows" : "posix",
    caseInsensitive ? "case-insensitive" : "case-sensitive",
    keyPath,
  ].join("\0");
}

export function workspaceIdentity(input: string, options: CanonicalizePathOptions = {}): WorkspaceIdentity {
  const platform = options.platform ?? process.platform;
  const caseInsensitive = options.caseInsensitive ?? defaultCaseInsensitive(platform);
  // Options pass through verbatim: an explicit caller platform injection must
  // reach canonicalizePath intact, because it selects pure-string cross-platform
  // shape semantics there, while host-default usage stays filesystem-aware.
  const canonicalPath = canonicalizePath(input, options);
  const material = workspaceKeyMaterial(canonicalPath, platform, caseInsensitive);
  const digest = createHash("sha256").update(material, "utf8").digest("hex");
  return {
    canonicalPath,
    key: `workspace-v1:${digest}`,
    algorithm: "sha256",
    platform,
    caseInsensitive,
  };
}

export function workspaceKey(input: string, options: CanonicalizePathOptions = {}): string {
  return workspaceIdentity(input, options).key;
}

export function pathsReferToSameWorkspace(
  first: string,
  second: string,
  options: CanonicalizePathOptions = {},
): boolean {
  return workspaceIdentity(first, options).key === workspaceIdentity(second, options).key;
}

function comparisonPath(canonicalPath: string, platform: NodeJS.Platform, caseInsensitive: boolean): string {
  let value = canonicalPath.normalize("NFC");
  if (windowsPathApi(platform)) {
    value = value.replaceAll("/", "\\");
  }
  return caseInsensitive ? value.toLowerCase() : value;
}

export function isPathWithinWorkspace(
  workspaceRoot: string,
  candidatePath: string,
  options: CanonicalizePathOptions = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const caseInsensitive = options.caseInsensitive ?? defaultCaseInsensitive(platform);
  const root = comparisonPath(canonicalizePath(workspaceRoot, options), platform, caseInsensitive);
  const candidate = comparisonPath(canonicalizePath(candidatePath, options), platform, caseInsensitive);
  if (candidate === root) {
    return true;
  }
  const separator = windowsPathApi(platform) ? "\\" : "/";
  const rootPrefix = root.endsWith(separator) ? root : `${root}${separator}`;
  return candidate.startsWith(rootPrefix);
}
