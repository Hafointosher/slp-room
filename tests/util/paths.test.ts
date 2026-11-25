import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalizePath,
  isPathWithinWorkspace,
  pathsReferToSameWorkspace,
  workspaceIdentity,
  workspaceKey,
} from "../../server/util/paths.ts";

test("windows workspace keys are insensitive to case, slash direction, dot segments, and trailing separators", () => {
  const cwd = "C:\\Users\\Hafo Creative";
  const first = canonicalizePath("demo repo\\..\\Demo Repo", { platform: "win32", cwd });
  const second = canonicalizePath("c:/users/hafo creative/demo repo/", { platform: "win32", cwd });

  assert.equal(first, "C:\\Users\\Hafo Creative\\Demo Repo");
  assert.equal(second, "c:\\users\\hafo creative\\demo repo");
  assert.notEqual(first, second, "canonical display paths preserve user-visible casing");
  assert.equal(workspaceKey(first, { platform: "win32" }), workspaceKey(second, { platform: "win32" }));
  assert.equal(pathsReferToSameWorkspace(first, second, { platform: "win32" }), true);
});

test("windows workspace keys normalize Unicode to NFC without requiring the path to exist", () => {
  const cwd = "C:\\Users\\Hafo Creative";
  const composed = canonicalizePath("demo repo é", { platform: "win32", cwd });
  const decomposed = canonicalizePath("demo repo e\u0301", { platform: "win32", cwd });
  const missing = canonicalizePath("missing\\..\\missing child é", { platform: "win32", cwd });

  assert.equal(composed, "C:\\Users\\Hafo Creative\\demo repo é");
  assert.equal(workspaceKey(composed, { platform: "win32" }), workspaceKey(decomposed, { platform: "win32" }));
  assert.equal(missing, "C:\\Users\\Hafo Creative\\missing child é");
});

test("extended-length windows paths canonicalize to their ordinary drive and UNC forms", () => {
  const ordinary = "C:\\Users\\Hafo Creative\\Demo Repo";
  const extendedDrive = "\\\\?\\C:\\Users\\Hafo Creative\\Demo Repo";
  const ordinaryUnc = "\\\\server\\share\\Demo Repo";
  const extendedUnc = "\\\\?\\UNC\\server\\share\\Demo Repo";

  assert.equal(canonicalizePath(extendedDrive, { platform: "win32" }), ordinary);
  assert.equal(canonicalizePath(extendedUnc, { platform: "win32" }), ordinaryUnc);
  assert.equal(workspaceKey(extendedDrive, { platform: "win32" }), workspaceKey(ordinary, { platform: "win32" }));
  assert.equal(workspaceKey(extendedUnc, { platform: "win32" }), workspaceKey(ordinaryUnc, { platform: "win32" }));
});

test("posix workspace keys remain case-sensitive by default", () => {
  const cwd = "/home/hafocreative";
  const upper = workspaceKey("Repo With Spaces", { platform: "linux", cwd });
  const lower = workspaceKey("repo with spaces", { platform: "linux", cwd });

  assert.notEqual(upper, lower);
  assert.equal(pathsReferToSameWorkspace("Repo With Spaces", "repo with spaces", { platform: "linux", cwd }), false);
});

test("workspace identity is a stable sha256 key with explicit semantics", () => {
  const identity = workspaceIdentity("Demo Repo", {
    platform: "win32",
    cwd: "C:\\Users\\Hafo Creative",
  });

  assert.equal(identity.canonicalPath, "C:\\Users\\Hafo Creative\\Demo Repo");
  assert.equal(identity.algorithm, "sha256");
  assert.equal(identity.caseInsensitive, true);
  assert.match(identity.key, /^workspace-v1:[0-9a-f]{64}$/);
  assert.equal(identity.key, workspaceIdentity("c:/users/hafo creative/demo repo", { platform: "win32" }).key);
});

test("paths containing spaces and non-ASCII characters are preserved verbatim in canonical display form", () => {
  const identity = workspaceIdentity("thư mục có khoảng trắng", {
    platform: "win32",
    cwd: "C:\\Users\\Hafo Creative",
  });

  assert.equal(identity.canonicalPath, "C:\\Users\\Hafo Creative\\thư mục có khoảng trắng");
});

test("workspace containment uses canonical case-insensitive path boundaries on Windows", () => {
  const options = { platform: "win32" as const, cwd: "C:\\Users\\Hafo Creative" };

  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/hafo creative/demo repo", options), true);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/hafo creative/demo repo/child file.txt", options), true);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/hafo creative/demo repo/../demo repo/nested", options), true);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/hafo creative/demo repo-other", options), false);
  assert.equal(isPathWithinWorkspace("Demo Repo", "c:/users/hafo creative/other", options), false);
});

test("workspace containment remains case-sensitive on posix unless overridden", () => {
  const options = { platform: "linux" as const, cwd: "/home/hafocreative" };

  assert.equal(isPathWithinWorkspace("Repo", "/home/hafocreative/Repo/child", options), true);
  assert.equal(isPathWithinWorkspace("Repo", "/home/hafocreative/repo/child", options), false);
  assert.equal(
    isPathWithinWorkspace("Repo", "/home/hafocreative/repo/child", { ...options, caseInsensitive: true }),
    true,
  );
});

test("empty paths and NUL bytes are rejected instead of being silently canonicalized", () => {
  assert.throws(() => canonicalizePath("", { platform: "win32", cwd: "C:\\" }), /empty/i);
  assert.throws(() => canonicalizePath("C:\\bad\0path", { platform: "win32" }), /NUL/i);
});
