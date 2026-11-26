import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const CONTENT_ALLOWLIST = new Set([
  "AGENTS.md",
  "tests/hygiene/repo-hygiene.test.ts",
]);

function isContentAllowlisted(file: string): boolean {
  return CONTENT_ALLOWLIST.has(file) || file.startsWith("docs/plans/");
}

function trackedFiles(): string[] {
  const output = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" });
  return output.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

const FORBIDDEN_CONTENT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "operator user profile path", pattern: /Hafo Creative/i },
  { label: "operator 8.3 profile alias", pattern: /HAFOCR~1/i },
];

const FORBIDDEN_TRACKED_NAMES = new Set([
  "auth.json",
  "daemon-keypair.json",
  "push-tokens.json",
  "server-id",
  "cli-client-id",
]);

test("no tracked file is a private-state artifact", () => {
  const offenders = trackedFiles().filter((file) => FORBIDDEN_TRACKED_NAMES.has(path.basename(file)));
  assert.deepEqual(offenders, [], `private-state artifacts must never be tracked: ${offenders.join(", ")}`);
});

test("no tracked file leaks operator machine paths", () => {
  const offenders: string[] = [];
  for (const file of trackedFiles()) {
    if (isContentAllowlisted(file)) continue;
    let content: string;
    try {
      content = readFileSync(path.join(repoRoot, file), "utf8");
    } catch {
      continue;
    }
    for (const { label, pattern } of FORBIDDEN_CONTENT_PATTERNS) {
      if (pattern.test(content)) {
        offenders.push(`${file} (${label})`);
      }
    }
  }
  assert.deepEqual(offenders, [], `tracked files must not contain operator machine paths: ${offenders.join(", ")}`);
});

test("no generated probe or smoke output is tracked", () => {
  const generated = /(?:^|\/)(?:roomprobe|smoke-output|probe-output).*\.(?:json|err|log)$/i;
  const offenders = trackedFiles().filter((file) => generated.test(file));
  assert.deepEqual(offenders, [], `generated probe output must not be tracked: ${offenders.join(", ")}`);
});
