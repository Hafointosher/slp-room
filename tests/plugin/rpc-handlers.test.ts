import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { GateEvidence, GateRunInput } from "../../server/integration/gate-runner.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionBridge } from "../../server/plugin/attention-bridge.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { MergeIntegrationAdapter } from "../../server/plugin/merge-adapter.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createRpcHandlers } from "../../server/plugin/rpc-handlers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  slpActivationPlanRpc,
  slpAttentionListRpc,
  slpMergeGateRunRpc,
  slpMergeQueueStatusRpc,
  slpPingRpc,
  slpStatusRpc,
  slpWorkspaceDisableRpc,
  slpWorkspaceEnableRpc,
} from "../../shared/rpc.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { evidence, makeMsClock, makeTempWorkspace } from "./test-helpers.ts";

interface FakeWorkspaceState {
  id: string;
  workspaceDirectory: string;
  metadata: Record<string, unknown>;
}

function fakePaseoFor(workspace: FakeWorkspaceState) {
  const metadataPatches: Array<Record<string, unknown>> = [];
  const paseo = {
    workspaces: {
      ref(id: string) {
        assert.equal(id, workspace.id);
        return {
          current: () => workspace,
          refresh: async () => workspace,
          setMetadata: async (patch: Record<string, unknown>) => {
            metadataPatches.push(structuredClone(patch) as Record<string, unknown>);
            for (const [key, value] of Object.entries(patch)) {
              if (value === null) delete workspace.metadata[key];
              else workspace.metadata[key] = value;
            }
          },
        };
      },
    },
  };
  return { paseo, metadataPatches };
}

function contextWithPaseo(paseo: unknown): PluginHandlerContext {
  return { paseo } as unknown as PluginHandlerContext;
}

function outputRef() {
  return {
    sha256: "f".repeat(64),
    bytes: 0,
    truncated: false,
    redactions: 0,
    excerpt: "",
    excerptBytes: 0,
    excerptTruncated: false,
  };
}

function runnerEvidence(input: GateRunInput): GateEvidence {
  return {
    schemaVersion: 1,
    outcome: "green",
    invocation: input.command.type === "argv"
      ? { mode: "argv", argv: [...input.command.argv], commandHash: "a".repeat(64) }
      : { mode: "shell", shell: input.command.shell ?? "powershell", commandHash: "b".repeat(64) },
    cwd: input.cwd,
    exitCode: 0,
    durationMs: 4,
    stdout: outputRef(),
    stderr: outputRef(),
    timedOut: false,
    killed: false,
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
  };
}

async function makeRuntime(t: Parameters<typeof makeTempWorkspace>[0], gateCalls?: GateRunInput[]) {
  const deskRuntime = new DeskRuntime();
  const attention = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: { findRoomForWorkspace: async () => null } as never,
    clock: makeMsClock().clock,
    autoStart: false,
  });
  t.after(() => attention.close());
  t.after(async () => deskRuntime.closeAll());
  const mergeAdapter = new MergeIntegrationAdapter({
    deskRuntime,
    gateRunner: {
      async run(input: GateRunInput): Promise<GateEvidence> {
        gateCalls?.push(structuredClone(input) as GateRunInput);
        return runnerEvidence(input);
      },
    },
  });
  return { deskRuntime, attention, mergeAdapter };
}

test("slp_ping and slp_status validate against their wire contracts without creating desk state", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const ping = await handlers.ping({}, contextWithPaseo(paseo));
  assert.equal(slpPingRpc.output.safeParse(ping).success, true);

  const status = await handlers.status({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  assert.equal(slpStatusRpc.output.safeParse(status).success, true, JSON.stringify(slpStatusRpc.output.safeParse(status).success ? {} : slpStatusRpc.output.safeParse(status).error?.issues));
  assert.equal(status.selectedWorkspace?.desk.deskExists, false);
  try {
    await access(join(cwd, ".paseo-slp"));
    assert.fail("status must not create .paseo-slp");
  } catch (error) {
    assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
  }
});

test("slp_workspace_enable explicitly creates the protocol and desk, writes metadata, and preserves existing protocol content", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = {
    id: "workspace-1",
    workspaceDirectory: cwd,
    metadata: { "unrelated/value": { preserved: true } },
  };
  const { paseo, metadataPatches } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const enabled = await handlers.workspaceEnable({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  assert.equal(slpWorkspaceEnableRpc.output.safeParse(enabled).success, true, JSON.stringify(slpWorkspaceEnableRpc.output.safeParse(enabled).success ? {} : slpWorkspaceEnableRpc.output.safeParse(enabled).error?.issues));
  assert.equal(enabled.status, "enabled");
  assert.equal(enabled.metadataWritten, true);
  assert.equal(enabled.created.protocolTemplate, true);
  assert.equal(enabled.workspace.cwd.includes("slp plugin workspace-"), true);
  assert.deepEqual(metadataPatches[0], { "slp/enabled": true, "slp/schemaVersion": 1 });
  assert.deepEqual(workspace.metadata["unrelated/value"], { preserved: true });

  const protocolText = await readFile(enabled.paths.protocolPath, "utf8");
  assert.match(protocolText, /Workspace Protocol/);
  const second = await handlers.workspaceEnable({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  assert.equal(second.created.protocolTemplate, false);
  assert.equal(await readFile(enabled.paths.protocolPath, "utf8"), protocolText);

  const disabled = await handlers.workspaceDisable({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  assert.equal(slpWorkspaceDisableRpc.output.safeParse(disabled).success, true);
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.metadataWritten, true);
  assert.equal(workspace.metadata["slp/enabled"], false);
  assert.equal(runtime.deskRuntime.isOpen(cwd), false, "disable closes the runtime store without deleting state");
});

test("cwd-only enable is honest when workspace metadata cannot be written", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const enabled = await handlers.workspaceEnable({ workspaceCwd: cwd }, contextWithPaseo(paseo));
  assert.equal(enabled.status, "enabled_without_metadata");
  assert.equal(enabled.metadataWritten, false);
  assert.equal(enabled.warnings.length > 0, true);
  assert.equal(slpWorkspaceEnableRpc.output.safeParse(enabled).success, true);
});

test("activation plan delegates to an injected module and absent activation returns CAPABILITY_GAP", async (t) => {
  const runtime = await makeRuntime(t);
  const workspaceCwd = await makeTempWorkspace(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: workspaceCwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const context = contextWithPaseo(paseo);

  const absent = createRpcHandlers(runtime);
  const gap = await absent.activationPlan({ workspaceId: "workspace-1" }, context);
  assert.equal(gap.status, "capability_gap");
  assert.equal(slpActivationPlanRpc.output.safeParse(gap).success, true);

  const calls: unknown[] = [];
  const delegated = createRpcHandlers({
    ...runtime,
    activation: {
      async plan(input) {
        calls.push(input);
        return {
          targetProviderIds: [],
          changedProviderIds: [],
          baseProviderChanges: [],
          patch: { providers: {} },
          diff: [],
          conflicts: [],
          summary: { added: 0, updated: 0, unchanged: 0, conflicts: 0 },
          canApply: true,
          resetProviderIds: [],
          activationScope: "paseo-config-provider-overrides",
          providerHomeRoot: "C:	mp\homes",
          providerHomes: [],
          credentialsCopied: false,
          consentToggles: { writeRoutingConfig: true, createHomes: false, enableProviders: false },
          planHash: "0".repeat(64),
          warnings: ["passthrough-marker"],
        };
      },
      async apply() {
        return { applied: false, reason: "not used in this test" };
      },
    },
  });
  const planned = await delegated.activationPlan({ workspaceId: "workspace-1", options: { probeHomes: true } }, context);
  assert.equal(planned.status, "ok");
  if (planned.status === "ok") assert.deepEqual(planned.plan.warnings, ["passthrough-marker"]);
  assert.equal(calls.length, 1);
});

test("attention list exposes direct signals and desk incidents through the wire schema", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  runtime.attention.enqueueDoorbell(
    { event: "agent.turn.failed", workspaceId: "workspace-1", agentId: "agent-1", refs: ["agent:agent-1"] },
    { id: "agent-1", cwd, workspaceId: "workspace-1", metadata: { "slp/role": "peer" } },
  );
  const store = await runtime.deskRuntime.open(cwd);
  await store.recordIncident(
    { id: "supervisor-1", role: "supervisor" },
    {
      fingerprint: "incident with spaces",
      severity: "urgent",
      sourceRefs: [evidence("activity", "activity")],
      quote: "one line",
    },
  );

  const listed = await handlers.attentionList({ workspaceId: "workspace-1", limit: 20 }, contextWithPaseo(paseo));
  assert.equal(slpAttentionListRpc.output.safeParse(listed).success, true, JSON.stringify(slpAttentionListRpc.output.safeParse(listed).success ? {} : slpAttentionListRpc.output.safeParse(listed).error?.issues));
  assert.equal(listed.pending.doorbells, 1);
  assert.equal(listed.incidents.length, 1);
  assert.equal(listed.incidents[0]?.fingerprint, "incident with spaces");
});

test("merge queue status is read-only and merge gate execution records evidence without merge or push", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const gateCalls: GateRunInput[] = [];
  const runtime = await makeRuntime(t, gateCalls);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const empty = await handlers.mergeQueueStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  assert.equal(slpMergeQueueStatusRpc.output.safeParse(empty).success, true);
  assert.equal(empty.integrationStore.exists, false);
  assert.equal(gateCalls.length, 0);

  const gate = await handlers.mergeGateRun(
    {
      workspaceId: "workspace-1",
      command: { type: "argv", argv: ["node", "--version"] },
      timeoutMs: 10_000,
    },
    contextWithPaseo(paseo),
  );
  assert.equal(slpMergeGateRunRpc.output.safeParse(gate).success, true, JSON.stringify(slpMergeGateRunRpc.output.safeParse(gate).success ? {} : slpMergeGateRunRpc.output.safeParse(gate).error?.issues));
  assert.equal(gate.status, "completed");
  if (gate.status === "completed") {
    assert.equal(gate.mergeExecuted, false);
    assert.equal(gate.pushed, false);
    assert.equal(gate.integrationAttemptRecorded, false);
    const stored = JSON.parse(await readFile(gate.evidencePath, "utf8")) as { pushed?: boolean; mergeExecuted?: boolean };
    assert.equal(stored.mergeExecuted, false);
    assert.equal(stored.pushed, false);
  }
  assert.equal(gateCalls.length, 1);
});
