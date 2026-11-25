import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  slpActivationApplyRpc,
  slpActivationPlanRpc,
  slpAttentionListRpc,
  slpMergeGateRunRpc,
  slpMergeQueueStatusRpc,
  slpPingRpc,
  slpRoomStartRpc,
  slpRoomStatusRpc,
  slpRpcContracts,
  slpStatusRpc,
  slpWorkspaceDisableRpc,
  slpWorkspaceEnableRpc,
} from "../../shared/rpc.ts";

test("all required RPC contracts are exported with valid Paseo method names", () => {
  assert.deepEqual(
    slpRpcContracts.map((contract) => contract.name),
    [
      "slp_ping",
      "slp_status",
      "slp_workspace_enable",
      "slp_workspace_disable",
      "slp_activation_plan",
      "slp_activation_apply",
      "slp_attention_list",
      "slp_room_start",
      "slp_room_status",
      "slp_merge_queue_status",
      "slp_merge_gate_run",
    ],
  );
  for (const contract of slpRpcContracts) {
    assert.match(contract.name, /^[a-z][a-z0-9._-]*$/);
    assert.equal(typeof contract.input.safeParse, "function");
    assert.equal(typeof contract.output.safeParse, "function");
  }
});

test("workspace selector inputs are strict and require at least one authoritative selector", () => {
  assert.equal(slpWorkspaceEnableRpc.input.safeParse({ workspaceId: "workspace-1" }).success, true);
  assert.equal(slpWorkspaceEnableRpc.input.safeParse({ workspaceCwd: "C:\\Users\\Hafo Creative\\demo repo" }).success, true);
  assert.equal(slpWorkspaceEnableRpc.input.safeParse({}).success, false);
  assert.equal(slpWorkspaceEnableRpc.input.safeParse({ workspaceId: "workspace-1", extra: true }).success, false);
  assert.equal(slpWorkspaceDisableRpc.input.safeParse({ workspaceId: "workspace-1", extra: true }).success, false);
});

test("status and ping outputs parse the documented English runtime shape", () => {
  const ping = slpPingRpc.output.parse({
    ok: true,
    pluginId: "slp-room",
    schemaVersion: 1,
    runtime: "server",
    capabilities: {
      desk: true,
      attention: true,
      activation: false,
      mergeGate: true,
      mergeExecution: false,
    },
    message: "slp-room plugin server is alive",
  });
  assert.equal(ping.ok, true);

  const status = slpStatusRpc.output.parse({
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: false, reason: "activation module is not registered" },
    selectedWorkspace: null,
    workspaces: [],
  });
  assert.equal(status.ok, true);
});

test("activation outputs include typed capability-gap branches", () => {
  for (const contract of [slpActivationPlanRpc, slpActivationApplyRpc]) {
    const parsed = contract.output.safeParse({
      status: "capability_gap",
      capabilityGap: {
        code: "CAPABILITY_GAP",
        family: "host",
        capability: "provider-activation",
        missingPrimitive: "activation module is not registered",
        neededBy: "SLP activation control plane",
        ownerAction: "Register the provider activation module before applying activation",
      },
    });
    assert.equal(parsed.success, true, contract.name);
  }
});

test("attention list output schema accepts direct-unverified plugin signals and desk incidents", () => {
  const parsed = slpAttentionListRpc.output.safeParse({
    ok: true,
    workspaceId: "workspace-1",
    watcher: {
      status: "capability_gap",
      mode: "direct-unverified",
      missingPrimitive: "Watcher model invocation is not implemented in this plugin server slice",
    },
    pending: { keys: 0, doorbells: 0, reportItems: 0 },
    droppedDirectDispatches: 0,
    directDispatches: [],
    journal: [],
    incidents: [],
  });
  assert.equal(parsed.success, true);
});

test("merge queue and gate contracts are strict, bounded, and expose no auto-merge or push claim", () => {
  assert.equal(
    slpMergeQueueStatusRpc.input.safeParse({ workspaceId: "workspace-1", unexpected: true }).success,
    false,
  );
  const gateInput = slpMergeGateRunRpc.input.safeParse({
    workspaceCwd: "C:\\Users\\Hafo Creative\\demo repo",
    command: { type: "shell", command: "npm run check", shell: "powershell" },
    timeoutMs: 60_000,
  });
  assert.equal(gateInput.success, true);
  const completed = slpMergeGateRunRpc.output.safeParse({
    status: "completed",
    workspace: {
      workspaceId: null,
      cwd: "C:\\Users\\Hafo Creative\\demo repo",
      key: "workspace-v1:" + "0".repeat(64),
    },
    commandSource: "explicit-input",
    evidencePath: "C:\\Users\\Hafo Creative\\demo repo\\.paseo-slp\\desk\\integrations\\gate-evidence\\gate.json",
    evidence: {
      schemaVersion: 1,
      outcome: "green",
      invocation: { mode: "argv", argv: ["node", "--version"], commandHash: "a".repeat(64) },
      cwd: "C:\\Users\\Hafo Creative\\demo repo",
      exitCode: 0,
      durationMs: 1,
      stdout: {
        sha256: "b".repeat(64),
        bytes: 1,
        truncated: false,
        redactions: 0,
        excerpt: "x",
        excerptBytes: 1,
        excerptTruncated: false,
      },
      stderr: {
        sha256: "c".repeat(64),
        bytes: 0,
        truncated: false,
        redactions: 0,
        excerpt: "",
        excerptBytes: 0,
        excerptTruncated: false,
      },
      timedOut: false,
      killed: false,
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:01.000Z",
    },
    mergeExecuted: false,
    pushed: false,
    integrationAttemptRecorded: false,
  });
  assert.equal(completed.success, true, JSON.stringify(completed.success ? {} : completed.error.issues));
});
