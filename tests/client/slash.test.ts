import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { parseSlpSlashArgs } from "../../client/slash.ts";

test("empty args open the room panel", () => {
  assert.deepEqual(parseSlpSlashArgs(""), { kind: "panel" });
  assert.deepEqual(parseSlpSlashArgs("   "), { kind: "panel" });
});

test("activate keywords open the activation screen", () => {
  for (const args of ["activate", "Activate now", "kich hoat", "setup"]) {
    assert.deepEqual(parseSlpSlashArgs(args), { kind: "activate" }, args);
  }
});

test("unrelated args still open the panel", () => {
  assert.deepEqual(parseSlpSlashArgs("status"), { kind: "panel" });
});
