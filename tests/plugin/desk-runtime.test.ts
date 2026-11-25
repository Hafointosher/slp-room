import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime, workspaceProtocolTemplate } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { assignmentInput, makeIdFactory, makeIsoClock, makeTempWorkspace } from "./test-helpers.ts";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("workspace identity canonicalization is stable for case, slash direction, dot segments and paths with spaces", async (t) => {
  const root = await makeTempWorkspace(t);
  const nested = join(root, "repo root with spaces");
  const runtime = new DeskRuntime();

  const identity = runtime.identityFor(nested);
  const variant = runtime.identityFor(join(nested, ".", "subdir", ".."));

  assert.equal(identity.key, variant.key);
  assert.equal(identity.algorithm, "sha256");
  assert.match(identity.key, /^workspace-v1:[0-9a-f]{64}$/);
  assert.equal(identity.canonicalPath.includes("repo root with spaces"), true);
});

test("status is passive for a missing desk and does not create .paseo-slp state", async (t) => {
  const root = await makeTempWorkspace(t);
  const runtime = new DeskRuntime();
  t.after(async () => runtime.closeAll());

  const status = await runtime.status(root);

  assert.equal(status.deskExists, false);
  assert.equal(status.open, false);
  assert.equal(status.lastSequence, 0);
  assert.equal(status.counts.assignments, 0);
  assert.equal(await exists(join(root, ".paseo-slp")), false, "read-only status must not write runtime state");
});

test("open creates the exact desk root lazily, dedupes canonical variants, and closeAll permits reopening", async (t) => {
  const root = await makeTempWorkspace(t);
  const runtime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => runtime.closeAll());

  const first = await runtime.open(root);
  const variantRoot = join(root, ".");
  const second = await runtime.open(variantRoot);
  assert.equal(second, first, "canonical workspace variants share one store");
  assert.equal(runtime.isOpen(root), true);
  assert.equal(first.paths.deskDir, runtime.deskDirFor(root));
  assert.equal(first.paths.deskDir.endsWith(join(".paseo-slp", "desk")), true);
  assert.equal(await exists(join(first.paths.deskDir, "ledger.json")), true);
  assert.equal(await exists(join(first.paths.deskDir, ".gitignore")), true);

  await runtime.closeAll();
  assert.equal(runtime.isOpen(root), false);
  const reopened = await runtime.open(root);
  assert.notEqual(reopened, first);
});

test("concurrent open calls for one canonical workspace share a single opening", async (t) => {
  const root = await makeTempWorkspace(t);
  const runtime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => runtime.closeAll());

  const [left, right] = await Promise.all([runtime.open(root), runtime.open(join(root, ".") )]);
  assert.equal(left, right);
});

test("workspace protocol template is written only by explicit initialization and is never overwritten", async (t) => {
  const root = await makeTempWorkspace(t);
  const runtime = new DeskRuntime();
  t.after(async () => runtime.closeAll());

  const first = await runtime.ensureWorkspaceProtocol(root, "demo project");
  assert.equal(first.created, true);
  assert.equal(first.path, join(root, ".paseo-slp", "workspace-protocol.md"));
  const template = await readFile(first.path, "utf8");
  assert.match(template, /# Workspace Protocol — demo project/);
  assert.match(template, /Gate command:/);
  assert.match(template, /External effects/);
  assert.equal(/[ắầấđềệơườư]/i.test(template), false, "runtime template must be English-only");

  await writeFile(first.path, "# Custom protocol\n\n- Gate command: npm run check\n", "utf8");
  const second = await runtime.ensureWorkspaceProtocol(root, "demo project");
  assert.equal(second.created, false);
  assert.equal(await readFile(first.path, "utf8"), "# Custom protocol\n\n- Gate command: npm run check\n");
});

test("workspaceProtocolTemplate is safe markdown with a declared empty gate placeholder", () => {
  const template = workspaceProtocolTemplate("demo project");
  assert.match(template, /Human-reserved decisions:/);
  assert.match(template, /- Gate command: not declared/);
  assert.match(template, /Every handback must include exact candidate\/base/);
});
