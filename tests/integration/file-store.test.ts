import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { IntegrationMergeRequest, IntegrationMergeResult } from "../../server/integration/integration-git-runner.ts";
import { FileMergeQueueStore, MergeQueue } from "../../server/integration/merge-queue.ts";
import { gateEvidence, storedItem } from "./helpers.ts";

test("file queue store persists replacement writes and reopening recovers running items", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "slp-room-integration-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const filePath = path.join(directory, "merge-queue.json");
  const store = new FileMergeQueueStore(filePath);

  await store.save({ schemaVersion: 1, nextSequence: 1, items: [] });
  await store.save({
    schemaVersion: 1,
    nextSequence: 2,
    items: [storedItem({ id: "crashed-running", status: "merge_running", sequence: 1 })],
  });

  const reopened = await MergeQueue.open({
    store: new FileMergeQueueStore(filePath),
    autoStart: false,
    gateRunner: {
      async run() {
        return gateEvidence("green", 0);
      },
    },
    mergeRunner: {
      async merge(request: IntegrationMergeRequest): Promise<IntegrationMergeResult> {
        return {
          outcome: "merged",
          beforeRevision: "before",
          afterRevision: "after",
          message: `merged ${request.sourceBranch}`,
        };
      },
    },
  });

  const recovered = reopened.getItem("crashed-running");
  assert.equal(recovered?.status, "interrupted");
  assert.equal(recovered?.interruption?.previousStatus, "merge_running");
  assert.notEqual(recovered?.status, "merged");
});
