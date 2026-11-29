import assert from "node:assert/strict";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import contribute from "../../index.server.ts";

function fakeServer() {
  const hooks = new Map<string, Array<(...args: never[]) => unknown>>();
  const rpcs: string[] = [];
  const removals: string[] = [];
  const server = {
    addHook(name: string, handler: (...args: never[]) => unknown) {
      const entries = hooks.get(name) ?? [];
      entries.push(handler);
      hooks.set(name, entries);
      return () => removals.push(name);
    },
    handle(contract: { name: string }) {
      rpcs.push(contract.name);
    },
    registerSettings() {
      throw new Error("settings are not expected in this wiring test");
    },
    registerProvider() {},
    registerUsageSource() {},
    registerWorktreeManager() {
      return () => {};
    },
  };
  return { server: server as unknown as PluginServerContext, hooks, rpcs, removals };
}

test("index.server.ts is a directory-plugin server contribution registering hooks, RPCs, and async cleanup", async () => {
  const { server, hooks, rpcs, removals } = fakeServer();
  const cleanup = contribute(server);

  for (const hook of [
    "agent.create.before",
    "agent.open.before",
    "agent.turn.after",
    "agent.permission.before",
    "agent.permission.after",
    "workspace.create.after",
    "workspace.archive.after",
  ]) {
    assert.equal((hooks.get(hook) ?? []).length, 1, hook);
  }
  // KI-20: completeness pin — the SHOULD-set is every RPC contract definition exported
  // from shared/rpc.ts, discovered structurally, never a hand-maintained count. Both
  // directions are asserted without counts: a missing registration fails the forward
  // direction; an extra registration (or a broken discovery filter, which would vacuously
  // pass forward-only) fails the reverse. Count-based pinning is subsumed and retired.
  const rpcModule = await import("../../shared/rpc.ts");
  // Structural discovery honestly requires unknown typing: the module exports a precise
  // union of schemas and contracts, and the whole point is to discover contract-shaped
  // exports without enumerating them by hand.
  const contracts = Object.values(rpcModule as Record<string, unknown>).filter(
    (value): value is { name: string; input: { safeParse: unknown }; output: { safeParse: unknown } } =>
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      typeof (value as { name?: unknown }).name === "string" &&
      (value as { name: string }).name.startsWith("slp_") &&
      typeof (value as { input?: { safeParse?: unknown } }).input?.safeParse === "function" &&
      typeof (value as { output?: { safeParse?: unknown } }).output?.safeParse === "function",
  );
  for (const contract of contracts) {
    assert.ok(
      rpcs.includes(contract.name),
      `${contract.name} is exported from shared/rpc.ts but never registered in index.server.ts — a dead operator path (KI-16k/FIX-08 shape)`,
    );
  }
  for (const name of rpcs) {
    assert.ok(
      contracts.some((contract) => contract.name === name),
      `${name} is registered but no contract export was discovered for it — discovery vacuity or a contract defined outside shared/rpc.ts`,
    );
  }
  assert.equal(typeof cleanup, "function");

  await cleanup();
  assert.deepEqual([...removals].sort(), [
    "agent.create.before",
    "agent.open.before",
    "agent.permission.after",
    "agent.permission.before",
    "agent.turn.after",
    "workspace.archive.after",
    "workspace.create.after",
  ].sort());
});

test("UX-12: desk-init failure in workspace.create.after is never white-swallowed — console.error fires", async (t) => {
  const { server, hooks } = fakeServer();
  const cleanup = contribute(server);
  t.after(async () => {
    await cleanup();
  });
  const hook = (hooks.get("workspace.create.after") ?? [])[0];
  assert.notEqual(hook, undefined);
  // A cwd inside a file-not-directory path fails desk bootstrap reliably: recursive
  // mkdir cannot create a directory inside a file, so no pollution is possible.
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "slp-ux12-blocker-"));
  const blockerFile = join(dir, "blocker");
  await writeFile(blockerFile, "not a directory");
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const consoleErrors: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => consoleErrors.push(args);
  try {
    await (hook as (event: unknown, context: unknown) => Promise<void>)(
      {
        workspace: {
          id: "ws-fail",
          projectId: "proj-1",
          cwd: join(blockerFile, "repo"),
          name: "repo",
          archivedAt: null,
          metadata: { "slp/enabled": true },
        },
      },
      { paseo: {} },
    );
  } finally {
    console.error = originalError;
  }
  assert.equal(consoleErrors.length >= 1, true, "desk-init failure must surface at minimum through console.error");
  assert.match(consoleErrors.map((args) => String(args[0])).join("\n"), /slp-room/);
});

test("UX-12: post-open hook failure records a typed incident where a desk exists to receive it", async (t) => {
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const cwd = await mkdtemp(join(tmpdir(), "slp-ux12-hook-"));
  t.after(async () => {
    const { rm } = await import("node:fs/promises");
    await rm(cwd, { recursive: true, force: true });
  });
  const { server, hooks } = fakeServer();
  const cleanup = contribute(server);
  t.after(async () => {
    await cleanup();
  });
  const hook = (hooks.get("workspace.create.after") ?? [])[0];
  assert.notEqual(hook, undefined);
  const consoleErrors: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => consoleErrors.push(args);
  try {
    // config.get throws after the desk has been opened — a post-open failure with a live desk.
    await (hook as (event: unknown, context: unknown) => Promise<void>)(
      {
        workspace: {
          id: "ws-postopen",
          projectId: "proj-1",
          cwd,
          name: "repo",
          archivedAt: null,
          metadata: { "slp/enabled": true, "slp/room": true },
        },
      },
      {
        paseo: {
          config: {
            get: async () => {
              throw new Error("config read exploded");
            },
          },
        },
      },
    );
  } finally {
    console.error = originalError;
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(consoleErrors.length >= 1, true, "console.error minimum fires");
  const ledgerPath = join(cwd, ".paseo-slp", "desk", "ledger.json");
  const ledger = JSON.parse(await readFile(ledgerPath, "utf8")) as { incidents?: Record<string, { quote?: string; fingerprint?: string }> };
  const incidents = Object.values(ledger.incidents ?? {});
  assert.equal(incidents.length >= 1, true, "a typed incident is recorded machine-readably where the desk exists");
  assert.match(incidents.map((incident) => incident.quote ?? "").join("\n"), /config read exploded/);
});
