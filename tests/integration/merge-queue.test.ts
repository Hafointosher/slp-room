import assert from "node:assert/strict";
import test from "node:test";

import type { GateEvidence, GateRunInput } from "../../server/integration/gate-runner.ts";
import {
  MemoryMergeQueueStore,
  MergeQueue,
  type EnqueueMergeRequest,
  type MergeQueueItem,
} from "../../server/integration/merge-queue.ts";
import type { IntegrationMergeRequest, IntegrationMergeResult } from "../../server/integration/integration-git-runner.ts";
import { enqueueRequest, gateEvidence, storedItem } from "./helpers.ts";

function mergedResult(request: IntegrationMergeRequest): IntegrationMergeResult {
  return {
    outcome: "merged",
    beforeRevision: "before-sha",
    afterRevision: "after-sha",
    message: `merged ${request.sourceBranch}`,
  };
}

function conflictResult(conflicts: string[]): IntegrationMergeResult {
  return {
    outcome: "conflict",
    conflicts,
    message: "automatic merge failed",
  };
}

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function requestFor(index: number, overrides: Partial<EnqueueMergeRequest> = {}): EnqueueMergeRequest {
  const id = `item-${String(index).padStart(2, "0")}`;
  return enqueueRequest({
    id,
    candidateId: `candidate-${id}`,
    sourceBranch: `candidate/${id}`,
    ...overrides,
  });
}

test("concurrent enqueue preserves deterministic FIFO and one active item per lane", async () => {
  const starts: string[] = [];
  const mergeCalls: string[] = [];
  let activeInLane = 0;
  let maxActiveInLane = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const gateRunner = {
    async run(input: GateRunInput) {
      starts.push(input.itemId);
      activeInLane += 1;
      maxActiveInLane = Math.max(maxActiveInLane, activeInLane);
      try {
        if (input.itemId === "item-00") await firstGate;
        await new Promise((resolve) => setTimeout(resolve, 1));
        return gateEvidence("green", 0);
      } finally {
        activeInLane -= 1;
      }
    },
  };
  const mergeRunner = {
    async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
      mergeCalls.push(request.itemId);
      return mergedResult(request);
    },
  };
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    gateRunner,
    mergeRunner,
  });

  const enqueuePromises: Promise<MergeQueueItem>[] = [];
  for (let index = 0; index < 12; index += 1) {
    enqueuePromises.push(queue.enqueue(requestFor(index)));
  }
  const enqueued = await Promise.all(enqueuePromises);
  releaseFirst();
  await queue.whenIdle();

  const expected = Array.from({ length: 12 }, (_, index) => `item-${String(index).padStart(2, "0")}`);
  assert.deepEqual(enqueued.map((item) => item.id), expected);
  assert.deepEqual(enqueued.map((item) => item.sequence), Array.from({ length: 12 }, (_, index) => index));
  assert.deepEqual(starts, expected);
  assert.deepEqual(mergeCalls, expected);
  assert.equal(maxActiveInLane, 1);
  const items = queue.listItems({ repoId: "repo-1", lane: "main" });
  assert.deepEqual(items.map((item) => item.status), expected.map(() => "merged"));
});

test("separate lanes may overlap while each lane remains serialized", async () => {
  const starts: string[] = [];
  const activeByLane = new Map<string, number>();
  const maxActiveByLane = new Map<string, number>();
  const laneByItem = new Map<string, string>();
  let releaseA!: () => void;
  let releaseB!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const gateB = new Promise<void>((resolve) => {
    releaseB = resolve;
  });

  const gateRunner = {
    async run(input: GateRunInput) {
      const lane = laneByItem.get(input.itemId) ?? "unknown";
      starts.push(input.itemId);
      const active = (activeByLane.get(lane) ?? 0) + 1;
      activeByLane.set(lane, active);
      maxActiveByLane.set(lane, Math.max(maxActiveByLane.get(lane) ?? 0, active));
      try {
        if (input.itemId === "a-first") await gateA;
        if (input.itemId === "b-first") await gateB;
        return gateEvidence("green", 0);
      } finally {
        activeByLane.set(lane, (activeByLane.get(lane) ?? 1) - 1);
      }
    },
  };
  const mergeRunner = {
    async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
      return mergedResult(request);
    },
  };
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    gateRunner,
    mergeRunner,
  });

  for (const [id, lane] of [
    ["a-first", "lane-a"],
    ["a-second", "lane-a"],
    ["b-first", "lane-b"],
    ["b-second", "lane-b"],
  ] as const) {
    laneByItem.set(id, lane);
  }
  await Promise.all([
    queue.enqueue(requestFor(0, { id: "a-first", lane: "lane-a" })),
    queue.enqueue(requestFor(1, { id: "a-second", lane: "lane-a" })),
    queue.enqueue(requestFor(2, { id: "b-first", lane: "lane-b" })),
    queue.enqueue(requestFor(3, { id: "b-second", lane: "lane-b" })),
  ]);
  await waitFor(() => starts.includes("a-first") && starts.includes("b-first"), "both lane heads to start");
  assert.equal(starts.indexOf("a-second"), -1);
  assert.equal(starts.indexOf("b-second"), -1);
  releaseA();
  releaseB();
  await queue.whenIdle();

  assert.equal(maxActiveByLane.get("lane-a"), 1);
  assert.equal(maxActiveByLane.get("lane-b"), 1);
  assert.ok(starts.indexOf("a-second") > starts.indexOf("a-first"));
  assert.ok(starts.indexOf("b-second") > starts.indexOf("b-first"));
});

test("cancellation rejects non-Lead/non-Human authority and a cancelled queued item never runs", async () => {
  const gateStarts: string[] = [];
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    autoStart: false,
    gateRunner: {
      async run(input: GateRunInput) {
        gateStarts.push(input.itemId);
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        return mergedResult(request);
      },
    },
  });
  const item = await queue.enqueue(requestFor(0));

  await assert.rejects(
    () => queue.cancel(item.id, { kind: "peer", actorId: "peer-1" } as never),
    /UNAUTHORIZED_CANCELLATION/,
  );
  await assert.rejects(
    () => queue.cancel(item.id, { kind: "system", actorId: "system" } as never),
    /UNAUTHORIZED_CANCELLATION/,
  );

  const cancelled = await queue.cancel(item.id, { kind: "human", actorId: "human-1", reason: "stop" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.cancellation?.authority.kind, "human");
  queue.start();
  await queue.whenIdle();
  assert.deepEqual(gateStarts, []);
  assert.equal(queue.getItem(item.id)?.status, "cancelled");
});

test("Lead cancellation aborts an active gate before merge and the next queued item then runs", async () => {
  const starts: string[] = [];
  const signals = new Map<string, AbortSignal | undefined>();
  const mergeCalls: string[] = [];
  const gateRunner = {
    run(input: GateRunInput): Promise<GateEvidence> {
      starts.push(input.itemId);
      signals.set(input.itemId, input.signal);
      if (input.itemId === "first") {
        return new Promise<GateEvidence>((resolve) => {
          input.signal?.addEventListener("abort", () => resolve(gateEvidence("cancelled", null)), { once: true });
        });
      }
      return Promise.resolve(gateEvidence("green", 0));
    },
  };
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    gateRunner,
    mergeRunner: {
      async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        mergeCalls.push(request.itemId);
        return mergedResult(request);
      },
    },
  });

  await queue.enqueue(requestFor(0, { id: "first" }));
  await queue.enqueue(requestFor(1, { id: "second" }));
  await waitFor(() => starts.includes("first"), "first gate to start");
  const cancelling = await queue.cancel("first", { kind: "lead", actorId: "lead-1", reason: "withdrawn" });
  assert.equal(cancelling.cancellation?.authority.kind, "lead");
  await queue.whenIdle();

  assert.equal(signals.get("first")?.aborted, true);
  assert.equal(queue.getItem("first")?.status, "cancelled");
  assert.equal(queue.getItem("first")?.mergeRecord, undefined);
  assert.deepEqual(starts, ["first", "second"]);
  assert.deepEqual(mergeCalls, ["second"]);
});

test("crash recovery marks running and unknown items interrupted, never merged or auto-passed", async () => {
  const unknownBase = storedItem({ id: "unknown", status: "queued", sequence: 3 });
  const unknown = { ...unknownBase, status: "unexpected-status" } as unknown as MergeQueueItem;
  const store = new MemoryMergeQueueStore({
    schemaVersion: 1,
    nextSequence: 5,
    items: [
      storedItem({ id: "gate-running", status: "gate_running", sequence: 1 }),
      storedItem({ id: "merge-running", status: "merge_running", sequence: 2 }),
      unknown,
      storedItem({ id: "already-merged", status: "merged", sequence: 4 }),
      storedItem({ id: "still-queued", status: "queued", sequence: 5 }),
    ],
  });
  const gateStarts: string[] = [];
  const queue = await MergeQueue.open({
    store,
    autoStart: false,
    gateRunner: {
      async run(input: GateRunInput) {
        gateStarts.push(input.itemId);
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        return mergedResult(request);
      },
    },
  });

  for (const id of ["gate-running", "merge-running", "unknown"]) {
    const item = queue.getItem(id);
    assert.equal(item?.status, "interrupted");
    assert.notEqual(item?.status, "merged");
    assert.ok(item?.interruption);
  }
  assert.equal(queue.getItem("gate-running")?.interruption?.previousStatus, "gate_running");
  assert.equal(queue.getItem("merge-running")?.interruption?.previousStatus, "merge_running");
  assert.equal(queue.getItem("unknown")?.interruption?.previousStatus, "unexpected-status");
  assert.equal(queue.getItem("already-merged")?.status, "merged");
  assert.equal(queue.getItem("still-queued")?.status, "queued");

  queue.start();
  await queue.whenIdle();
  assert.deepEqual(gateStarts, ["still-queued"]);
  assert.equal(queue.getItem("still-queued")?.status, "merged");
  assert.equal(queue.getItem("gate-running")?.status, "interrupted");
  assert.equal(queue.getItem("unknown")?.status, "interrupted");
});

test("red, timeout, and error gates are terminal evidence and never reach merge", async (t) => {
  const cases = [
    ["red", "gate_red", 1],
    ["timeout", "gate_timeout", null],
    ["error", "gate_error", null],
  ] as const;
  for (const [outcome, expectedStatus, exitCode] of cases) {
    await t.test(`${outcome} gate`, async () => {
      const mergeCalls: string[] = [];
      const queue = await MergeQueue.open({
        store: new MemoryMergeQueueStore(),
        gateRunner: {
          async run() {
            const evidence = gateEvidence(outcome, exitCode);
            if (outcome === "timeout") return { ...evidence, timedOut: true, killed: true };
            return evidence;
          },
        },
        mergeRunner: {
          async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
            mergeCalls.push(request.itemId);
            return mergedResult(request);
          },
        },
      });
      const item = await queue.enqueue(requestFor(0));
      await queue.whenIdle();
      const finished = queue.getItem(item.id);
      assert.equal(finished?.status, expectedStatus);
      assert.equal(finished?.gateEvidence?.outcome, outcome);
      assert.equal(finished?.mergeRecord, undefined);
      assert.deepEqual(mergeCalls, []);
    });
  }
});

test("merge conflict and merge failure become distinct states with incidents", async (t) => {
  const cases = [
    ["conflict", "merge_conflict", conflictResult(["src/a.ts", "src/b.ts"]), "merge_conflict"],
    [
      "failure",
      "merge_failed",
      { outcome: "failed", message: "git merge exited 128" } as IntegrationMergeResult,
      "merge_failed",
    ],
  ] as const;
  for (const [name, expectedStatus, result, incidentKind] of cases) {
    await t.test(name, async () => {
      const queue = await MergeQueue.open({
        store: new MemoryMergeQueueStore(),
        gateRunner: {
          async run() {
            return gateEvidence("green", 0);
          },
        },
        mergeRunner: {
          async merge(): Promise<IntegrationMergeResult> {
            return result;
          },
        },
      });
      const item = await queue.enqueue(requestFor(0));
      await queue.whenIdle();
      const finished = queue.getItem(item.id);
      assert.equal(finished?.status, expectedStatus);
      assert.equal(finished?.mergeRecord?.outcome, result.outcome);
      assert.equal(finished?.incidents?.some((incident) => incident.kind === incidentKind), true);
      if (result.outcome === "conflict") assert.deepEqual(finished?.mergeRecord?.conflicts, result.conflicts);
    });
  }
});

test("merge conflict incidents are emitted through the injected sink", async () => {
  const emitted: Array<{ kind: string; itemId: string }> = [];
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    incidentSink: {
      async emit(incident) {
        emitted.push({ kind: incident.kind, itemId: incident.itemId });
      },
    },
    gateRunner: {
      async run() {
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      async merge(): Promise<IntegrationMergeResult> {
        return conflictResult(["src/conflicted.ts"]);
      },
    },
  });
  const item = await queue.enqueue(requestFor(0));
  await queue.whenIdle();

  assert.equal(queue.getItem(item.id)?.status, "merge_conflict");
  assert.deepEqual(emitted, [{ kind: "merge_conflict", itemId: item.id }]);
});

test("a green gate is evidence only: no accept/approve/verdict mutation API exists", async () => {
  const prototypeNames = Object.getOwnPropertyNames(MergeQueue.prototype);
  assert.deepEqual(
    prototypeNames.filter((name) => /accept|approve|verdict/i.test(name)),
    [],
  );
  const staticNames = Object.getOwnPropertyNames(MergeQueue);
  assert.deepEqual(
    staticNames.filter((name) => /accept|approve|verdict/i.test(name)),
    [],
  );

  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    gateRunner: {
      async run() {
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        return mergedResult(request);
      },
    },
  });
  const item = await queue.enqueue(requestFor(0));
  await queue.whenIdle();
  const finished = queue.getItem(item.id);
  assert.equal(finished?.gateEvidence?.outcome, "green");
  assert.equal(finished?.status, "merged");
  const finishedAsRecord = finished as unknown as Record<string, unknown>;
  assert.equal(finishedAsRecord.accepted, undefined);
  assert.equal(finishedAsRecord.approved, undefined);
  assert.equal(finishedAsRecord.verdict, undefined);
});

test("queue admission itself is limited to Lead or Human authority", async () => {
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    autoStart: false,
    gateRunner: {
      async run() {
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        return mergedResult(request);
      },
    },
  });

  await assert.rejects(
    () =>
      queue.enqueue(
        requestFor(0, {
          admission: { kind: "peer", actorId: "peer-1", verdictId: "verdict-x" } as never,
        }),
      ),
    /admission/i,
  );
});

test("cancellation during merge is conservative interruption because repository state is unknown", async () => {
  let mergeStarted!: () => void;
  const mergeStartedPromise = new Promise<void>((resolve) => {
    mergeStarted = resolve;
  });
  let finishMerge!: (result: IntegrationMergeResult) => void;
  const mergePromise = new Promise<IntegrationMergeResult>((resolve) => {
    finishMerge = resolve;
  });
  const signals: Array<AbortSignal | undefined> = [];
  const queue = await MergeQueue.open({
    store: new MemoryMergeQueueStore(),
    gateRunner: {
      async run() {
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        signals.push(request.signal);
        mergeStarted();
        return mergePromise;
      },
    },
  });
  const item = await queue.enqueue(requestFor(0));
  await waitFor(() => signals.length === 1, "merge to start");
  await queue.cancel(item.id, { kind: "lead", actorId: "lead-1", reason: "stop integration" });
  assert.equal(signals[0]?.aborted, true);
  finishMerge({ outcome: "cancelled", message: "merge aborted" });
  await queue.whenIdle();
  const finished = queue.getItem(item.id);
  assert.equal(finished?.status, "interrupted");
  assert.match(finished?.interruption?.reason ?? "", /cancelled|unknown/i);
  await mergeStartedPromise;
});
