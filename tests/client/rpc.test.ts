import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { describeRpcError, isLikelyMissingRpc } from "../../client/rpc.ts";

test("isLikelyMissingRpc recognizes absent server handlers without treating data as empty", () => {
  assert.equal(isLikelyMissingRpc(new Error("unknown method: slp_status")), true);
  assert.equal(isLikelyMissingRpc(new Error("RPC slp_status not found")), true);
  assert.equal(isLikelyMissingRpc(new Error("workspace cwd is unavailable")), false);
  assert.equal(isLikelyMissingRpc("not implemented"), true);
});

test("describeRpcError redacts secrets and adds a capability-gap hint only for missing methods", () => {
  const missing = describeRpcError(new Error("unknown method: slp_status bearer abcdefgh12345678"), "slp_status");
  assert.equal(missing.missing, true);
  assert.match(missing.hint ?? "", /capability gap/);
  assert.doesNotMatch(missing.message, /abcdefgh12345678/);

  const ordinary = describeRpcError(new Error("permission denied"), "slp_status");
  assert.equal(ordinary.missing, false);
  assert.equal(ordinary.hint, null);
  assert.equal(ordinary.message, "permission denied");
});
