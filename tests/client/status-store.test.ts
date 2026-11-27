import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpStatusStore, findWorkspaceSummary, type SlpStatusSnapshot } from "../../client/status-store.ts";

function snapshot(enabled: boolean): SlpStatusSnapshot {
  return {
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: true },
    selectedWorkspace: null,
    workspaces: [
      {
        workspace: { workspaceId: "ws-1", cwd: "C:\\repo", key: "repo" },
        enabled,
        desk: {
          workspaceCwd: "C:\\repo",
          workspaceKey: "repo",
          deskDir: "C:\\repo\\.paseo-slp\\desk",
          protocolPath: "C:\\repo\\.paseo-slp\\workspace-protocol.md",
          deskExists: enabled,
          protocolExists: enabled,
          open: enabled,
          lastSequence: 7,
          counts: {
            assignments: 1,
            candidates: 0,
            reviews: 0,
            verdicts: 1,
            handoffs: 0,
            incidents: 0,
            integrationAttempts: 0,
            mergeQueue: 0,
            capabilityGaps: 0,
          },
          error: null,
        },
      },
    ],
  };
}

test("store fetches once for concurrent subscribers and notifies on completion", async () => {
  let calls = 0;
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return Promise.resolve(snapshot(true));
    },
  });
  const seen: string[] = [];
  store.subscribe(() => seen.push("a"));
  store.subscribe(() => seen.push("b"));
  await store.ensureFresh();
  assert.equal(calls, 1);
  assert.equal(store.getState().status, "ready");
  assert.ok(seen.length >= 2);
  store.dispose();
});

test("store serves fresh data within TTL without refetching", async () => {
  let calls = 0;
  let tick = 0;
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return Promise.resolve(snapshot(true));
    },
    now: () => tick,
    ttlMs: 1_000,
  });
  await store.ensureFresh();
  tick += 500;
  await store.ensureFresh();
  assert.equal(calls, 1);
  tick += 600;
  await store.ensureFresh();
  assert.equal(calls, 2);
  store.dispose();
});

test("store records error state and retries on next ensureFresh", async () => {
  let calls = 0;
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("daemon down")) : Promise.resolve(snapshot(true));
    },
  });
  await store.ensureFresh();
  assert.equal(store.getState().status, "error");
  await store.ensureFresh();
  assert.equal(calls, 2);
  assert.equal(store.getState().status, "ready");
  store.dispose();
});

test("invalidate clears state and refetches", async () => {
  let calls = 0;
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return Promise.resolve(snapshot(true));
    },
  });
  await store.ensureFresh();
  store.invalidate();
  assert.equal(store.getState().status, "loading");
  await store.ensureFresh();
  assert.equal(calls, 2);
  store.dispose();
});

test("subscribeRefresh wires refresh-bus events to invalidate", async () => {
  const captured: { listener: (() => void) | null } = { listener: null };
  let calls = 0;
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return Promise.resolve(snapshot(true));
    },
    subscribeRefresh: (listener) => {
      captured.listener = listener;
      return () => {
        captured.listener = null;
      };
    },
  });
  await store.ensureFresh();
  assert.equal(calls, 1);
  assert.ok(captured.listener);
  captured.listener();
  await store.ensureFresh();
  assert.equal(calls, 2);
  store.dispose();
  assert.equal(captured.listener, null);
});

test("findWorkspaceSummary resolves registry entries by exact workspace id and never conflates selection", () => {
  const base = snapshot(true);
  const selectedOnly: SlpStatusSnapshot = {
    ...base,
    selectedWorkspace: {
      workspace: { workspaceId: "ws-selected", cwd: "C:\\selected", key: "selected" },
      enabled: true,
      desk: base.workspaces[0]!.desk,
    },
  };

  const hit = findWorkspaceSummary(selectedOnly, "ws-1");
  assert.equal(hit?.workspace.workspaceId, "ws-1");
  assert.equal(hit?.enabled, true);

  assert.equal(
    findWorkspaceSummary(selectedOnly, "ws-selected"),
    null,
    "the selected workspace is a distinct concept: absent from the registry means no summary",
  );
  assert.equal(findWorkspaceSummary(selectedOnly, "ws-missing"), null);
  assert.equal(findWorkspaceSummary(selectedOnly, null), null);
  assert.equal(findWorkspaceSummary(selectedOnly, undefined), null);
  assert.equal(findWorkspaceSummary(null, "ws-1"), null);
});
