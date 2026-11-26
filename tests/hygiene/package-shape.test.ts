import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

interface PackageShape {
  main?: string;
  private?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function readPackage(): PackageShape {
  return JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as PackageShape;
}

function* sourceFiles(dir: string): Generator<string> {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* sourceFiles(full);
    } else if (/\.(?:ts|tsx|mjs)$/.test(entry)) {
      yield full;
    }
  }
}

function bareSpecifiers(file: string): string[] {
  const content = readFileSync(file, "utf8");
  const found: string[] = [];
  const patterns = [
    /from\s+["']([^"']+)["']/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
    /import\s+["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const spec = match[1]!;
      if (spec.startsWith(".") || spec.startsWith("node:")) continue;
      found.push(spec);
    }
  }
  return found;
}

function packageName(spec: string): string {
  if (spec.startsWith("@")) {
    return spec.split("/").slice(0, 2).join("/");
  }
  return spec.split("/")[0]!;
}

test("package.json private is a boolean and main, if present, exists", () => {
  const pkg = readPackage();
  assert.equal(typeof pkg.private, "boolean", "private must be a boolean, not a string");
  if (pkg.main !== undefined) {
    assert.ok(existsSync(path.join(repoRoot, pkg.main)), `main entry ${pkg.main} must exist`);
  }
});

test("every bare import in plugin and script sources is a declared dependency", () => {
  const pkg = readPackage();
  const declared = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);
  const roots = ["server", "client", "shared", "scripts", "tests"].map((dir) => path.join(repoRoot, dir));
  const offenders = new Map<string, Set<string>>();
  for (const root of roots) {
    for (const file of sourceFiles(root)) {
      for (const spec of bareSpecifiers(file)) {
        const name = packageName(spec);
        if (!declared.has(name)) {
          if (!offenders.has(name)) offenders.set(name, new Set());
          offenders.get(name)!.add(path.relative(repoRoot, file));
        }
      }
    }
  }
  const summary = [...offenders.entries()]
    .map(([name, files]) => `${name} imported by ${[...files].slice(0, 3).join(", ")}`)
    .join("; ");
  assert.equal(offenders.size, 0, `bare imports must be declared in package.json: ${summary}`);
});
