import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpStatusStore, findWorkspaceSummary, type SlpStatusSnapshot } from "../../client/status-store.ts";

function snapshot(enabled: boolean): SlpStatusSnapshot {
  // SLP-UX-02 fixture-shape update: WorkspaceStatusSchema requires the
  // operations truth section; the fixture carries the honest absent shape.
  const operations = {
    status: "absent" as const,
    activeAssignment: null,
    latestCandidate: null,
    latestVerdict: null,
    mergeQueue: { depth: 0, queued: 0, running: 0 },
    notes: [],
    // UX-17 fixture-shape update: operations now transports capability gaps;
    // the honest absent shape carries none.
    capabilityGaps: [],
  };
  return {
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: true },
    selectedWorkspace: null,
    // UX-17 fixture-shape update: selectionError required-nullable.
    selectionError: null,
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
        operations,
        // UX-10 fixture-shape update: room summary required; null carries
        // honest unavailability — the fixture does not model room state.
        room: null,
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
      // SLP-UX-02 fixture-shape update: operations truth section required.
      operations: base.workspaces[0]!.operations,
      room: null,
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

// --- SLP-UX-02 / KI-04: timer-driven revalidation ---

interface FakeTimerHarness {
  callbacks: Array<() => void>;
  cleared: unknown[];
  intervalMs: number | null;
}

function fakeTimers(): {
  harness: FakeTimerHarness;
  setIntervalFn: (cb: () => void, ms: number) => { fake: true };
  clearIntervalFn: (handle: unknown) => void;
} {
  const harness: FakeTimerHarness = { callbacks: [], cleared: [], intervalMs: null };
  return {
    harness,
    setIntervalFn: (cb, ms) => {
      harness.callbacks.push(cb);
      harness.intervalMs = ms;
      return { fake: true };
    },
    clearIntervalFn: (handle) => {
      harness.cleared.push(handle);
    },
  };
}

test("store revalidates on timer while watched, without any manual invalidate", async () => {
  let calls = 0;
  let tick = 0;
  const timers = fakeTimers();
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return Promise.resolve(snapshot(true));
    },
    now: () => tick,
    ttlMs: 1_000,
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  const unsubscribe = store.subscribe(() => undefined);
  await store.ensureFresh();
  assert.equal(calls, 1);
  assert.equal(timers.harness.callbacks.length, 1, "timer starts when the first subscriber arrives");
  tick += 2_000;
  timers.harness.callbacks[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2, "stale data revalidates on the timer with zero manual invalidation");
  unsubscribe();
  store.dispose();
});

test("timer does not refetch while data is fresh, and stops when the last subscriber leaves", async () => {
  let calls = 0;
  let tick = 0;
  const timers = fakeTimers();
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return Promise.resolve(snapshot(true));
    },
    now: () => tick,
    ttlMs: 1_000,
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  const unsubscribe = store.subscribe(() => undefined);
  await store.ensureFresh();
  assert.equal(calls, 1);
  timers.harness.callbacks[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1, "fresh data is not refetched - TTL still gates the timer");
  unsubscribe();
  assert.equal(timers.harness.cleared.length >= 1, true, "timer is released when nobody watches");
  tick += 5_000;
  assert.equal(calls, 1, "no timer-driven fetch happens after the last subscriber leaves");
  store.dispose();
});

test("timer revalidation dedups overlapping fetches through the inflight guard", async () => {
  let calls = 0;
  let tick = 0;
  let release: ((value: SlpStatusSnapshot) => void) | null = null;
  const timers = fakeTimers();
  const store = createSlpStatusStore({
    fetch: () => {
      calls += 1;
      return new Promise<SlpStatusSnapshot>((resolve) => {
        release = resolve;
      });
    },
    now: () => tick,
    ttlMs: 1_000,
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  store.subscribe(() => undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1, "initial fetch in flight");
  tick += 2_000;
  timers.harness.callbacks[0]!();
  timers.harness.callbacks[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1, "timer ticks during an inflight fetch never overlap a second fetch");
  release!(snapshot(true));
  await new Promise((resolve) => setImmediate(resolve));
  tick += 2_000;
  timers.harness.callbacks[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2, "once settled and stale again, the next timer tick revalidates normally");
  store.dispose();
});
