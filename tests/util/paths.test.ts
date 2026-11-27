import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  canonicalizePath,
  isPathWithinWorkspace,
  pathsReferToSameWorkspace,
  workspaceIdentity,
  workspaceKey,
} from "../../server/util/paths.ts";

test("windows workspace keys are insensitive to case, slash direction, dot segments, and trailing separators", () => {
  const cwd = "C:\\Users\\Test User";
  const first = canonicalizePath("demo repo\\..\\Demo Repo", { platform: "win32", cwd });
  const second = canonicalizePath("c:/users/test user/demo repo/", { platform: "win32", cwd });

  assert.equal(first, "C:\\Users\\Test User\\Demo Repo");
  assert.equal(second, "c:\\users\\test user\\demo repo");
  assert.notEqual(first, second, "canonical display paths preserve user-visible casing");
  assert.equal(workspaceKey(first, { platform: "win32" }), workspaceKey(second, { platform: "win32" }));
  assert.equal(pathsReferToSameWorkspace(first, second, { platform: "win32" }), true);
});

test("windows workspace keys normalize Unicode to NFC without requiring the path to exist", () => {
  const cwd = "C:\\Users\\Test User";
  const composed = canonicalizePath("demo repo é", { platform: "win32", cwd });
  const decomposed = canonicalizePath("demo repo e\u0301", { platform: "win32", cwd });
  const missing = canonicalizePath("missing\\..\\missing child é", { platform: "win32", cwd });

  assert.equal(composed, "C:\\Users\\Test User\\demo repo é");
  assert.equal(workspaceKey(composed, { platform: "win32" }), workspaceKey(decomposed, { platform: "win32" }));
  assert.equal(missing, "C:\\Users\\Test User\\missing child é");
});

test("extended-length windows paths canonicalize to their ordinary drive and UNC forms", () => {
  const ordinary = "C:\\Users\\Test User\\Demo Repo";
  const extendedDrive = "\\\\?\\C:\\Users\\Test User\\Demo Repo";
  const ordinaryUnc = "\\\\server\\share\\Demo Repo";
  const extendedUnc = "\\\\?\\UNC\\server\\share\\Demo Repo";

  assert.equal(canonicalizePath(extendedDrive, { platform: "win32" }), ordinary);
  assert.equal(canonicalizePath(extendedUnc, { platform: "win32" }), ordinaryUnc);
  assert.equal(workspaceKey(extendedDrive, { platform: "win32" }), workspaceKey(ordinary, { platform: "win32" }));
  assert.equal(workspaceKey(extendedUnc, { platform: "win32" }), workspaceKey(ordinaryUnc, { platform: "win32" }));
});

test("posix workspace keys remain case-sensitive by default", () => {
  const cwd = "/home/testuser";
  const upper = workspaceKey("Repo With Spaces", { platform: "linux", cwd });
  const lower = workspaceKey("repo with spaces", { platform: "linux", cwd });

  assert.notEqual(upper, lower);
  assert.equal(pathsReferToSameWorkspace("Repo With Spaces", "repo with spaces", { platform: "linux", cwd }), false);
});

test("workspace identity is a stable sha256 key with explicit semantics", () => {
  const identity = workspaceIdentity("Demo Repo", {
    platform: "win32",
    cwd: "C:\\Users\\Test User",
  });

  assert.equal(identity.canonicalPath, "C:\\Users\\Test User\\Demo Repo");
  assert.equal(identity.algorithm, "sha256");
  assert.equal(identity.caseInsensitive, true);
  assert.match(identity.key, /^workspace-v1:[0-9a-f]{64}$/);
  assert.equal(identity.key, workspaceIdentity("c:/users/test user/demo repo", { platform: "win32" }).key);
});

test("paths containing spaces and non-ASCII characters are preserved verbatim in canonical display form", () => {
  const identity = workspaceIdentity("thư mục có khoảng trắng", {
    platform: "win32",
    cwd: "C:\\Users\\Test User",
  });

  assert.equal(identity.canonicalPath, "C:\\Users\\Test User\\thư mục có khoảng trắng");
});

test("workspace containment uses canonical case-insensitive path boundaries on Windows", () => {
  const options = { platform: "win32" as const, cwd: "C:\\Users\\Test User" };

  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/test user/demo repo", options), true);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/test user/demo repo/child file.txt", options), true);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/test user/demo repo/../demo repo/nested", options), true);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/test user/demo repo-other", options), false);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/test user/other", options), false);
});

test("workspace containment remains case-sensitive on posix unless overridden", () => {
  const options = { platform: "linux" as const, cwd: "/home/testuser" };

  assert.equal(isPathWithinWorkspace("Repo", "/home/testuser/Repo/child", options), true);
  assert.equal(isPathWithinWorkspace("Repo", "/home/testuser/repo/child", options), false);
  assert.equal(
    isPathWithinWorkspace("Repo", "/home/testuser/repo/child", { ...options, caseInsensitive: true }),
    true,
  );
});

test("empty paths and NUL bytes are rejected instead of being silently canonicalized", () => {
  assert.throws(() => canonicalizePath("", { platform: "win32", cwd: "C:\\" }), /empty/i);
  assert.throws(() => canonicalizePath("C:\\bad\0path", { platform: "win32" }), /NUL/i);
});

// --- KI-16b canonicalization unification: realpath-native semantics ---

test("canonicalizePath unifies 8.3-aliased and long-form paths on win32", () => {
  if (process.platform !== "win32") return;
  const shortForm = tmpdir();
  const longForm = realpathSync.native(shortForm);
  const canonicalShort = canonicalizePath(shortForm);
  const canonicalLong = canonicalizePath(longForm);
  assert.equal(canonicalShort, canonicalLong, "aliased and long-form must canonicalize identically");
  assert.equal(workspaceKey(shortForm), workspaceKey(longForm), "workspace keys must unify");
  assert.equal(canonicalShort.includes("~"), false, "canonical form must not retain 8.3 tilde aliases");
});

test("canonicalizePath never throws for nonexistent paths and never creates them", () => {
  if (process.platform !== "win32") return;
  const base = mkdtempSync(join(tmpdir(), "slp-fix02-paths-"));
  try {
    const missing = join(base, "does-not-exist", "deeper leaf");
    const canonical = canonicalizePath(missing);
    assert.equal(typeof canonical, "string");
    assert.ok(canonical.length > 0);
    assert.equal(existsSync(missing), false, "canonicalization must never create directories");
    assert.equal(existsSync(join(base, "does-not-exist")), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("canonicalizePath canonicalizes the existing ancestor of a nonexistent leaf", () => {
  if (process.platform !== "win32") return;
  const shortForm = tmpdir();
  const longForm = realpathSync.native(shortForm);
  if (shortForm === longForm) return; // no aliasing on this machine — vacuous
  const leafName = "slp-fix02-missing-leaf-" + String(process.pid);
  const viaShort = canonicalizePath(join(shortForm, leafName));
  const viaLong = canonicalizePath(join(longForm, leafName));
  assert.equal(viaShort, viaLong, "nonexistent leaf under aliased ancestor must unify");
  assert.equal(viaShort.includes("~"), false, "ancestor must be realpath-canonical even when leaf is missing");
});

test("canonicalizePath strips extended-length prefixes from realpath results", () => {
  if (process.platform !== "win32") return;
  const canonical = canonicalizePath(tmpdir());
  assert.equal(canonical.startsWith("\\\\?\\"), false, "realpath extended prefix must be unwrapped");
});

test("workspace keys for a spaced long-name directory equal its realpath-canonical form", () => {
  if (process.platform !== "win32") return;
  const base = mkdtempSync(join(tmpdir(), "slp fix02 spaced dir "));
  try {
    const canonical = realpathSync.native(base)
      .replace(/^\\\\\?\\UNC\\/, "\\\\")
      .replace(/^\\\\\?\\/, "");
    assert.equal(workspaceKey(base), workspaceKey(canonical));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
