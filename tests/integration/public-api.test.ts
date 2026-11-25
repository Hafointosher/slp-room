import assert from "node:assert/strict";
import test from "node:test";

import { MergeQueue, MemoryMergeQueueStore } from "../../server/integration/queue.ts";
import {
  FileGateOutputStore,
  FileMergeQueueStore,
  GateRunner,
  GitCliMergeRunner,
  LocalProcessRunner,
  MemoryGateOutputStore,
} from "../../server/integration/index.ts";

test("integration public API is available without Paseo imports", () => {
  assert.equal(typeof MergeQueue.open, "function");
  assert.equal(typeof MemoryMergeQueueStore, "function");
  assert.equal(typeof FileMergeQueueStore, "function");
  assert.equal(typeof GateRunner, "function");
  assert.equal(typeof MemoryGateOutputStore, "function");
  assert.equal(typeof FileGateOutputStore, "function");
  assert.equal(typeof GitCliMergeRunner, "function");
  assert.equal(typeof LocalProcessRunner, "function");
});
