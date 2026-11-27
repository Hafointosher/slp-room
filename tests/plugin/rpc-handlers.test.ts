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

interface FakeListOptions {
  pageSize?: number;
  omitList?: boolean;
  listError?: Error;
}

function fakePaseoFor(workspaces: FakeWorkspaceState | FakeWorkspaceState[], listOptions: FakeListOptions = {}) {
  const all = Array.isArray(workspaces) ? workspaces : [workspaces];
  const metadataPatches: Array<Record<string, unknown>> = [];
  const listCalls: Array<{ cursor: string | null; limit: number | null }> = [];
  const list = async (input: unknown) => {
    const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const page = typeof record.page === "object" && record.page !== null ? (record.page as Record<string, unknown>) : {};
    const cursor = typeof page.cursor === "string" ? page.cursor : null;
    const limit = typeof page.limit === "number" ? page.limit : null;
    listCalls.push({ cursor, limit });
    if (listOptions.listError !== undefined) throw listOptions.listError;
    const pageSize = listOptions.pageSize ?? 200;
    const start = cursor === null ? 0 : Number(cursor);
    const slice = all.slice(start, start + pageSize);
    const nextCursor = start + pageSize < all.length ? String(start + pageSize) : null;
    return { requestId: "fake-request", entries: slice, pageInfo: { nextCursor } };
  };
  const paseo = {
    workspaces: {
      ref(id: string) {
        const workspace = all.find((candidate) => candidate.id === id) ?? null;
        return {
          current: () => workspace,
          refresh: async () => workspace,
          setMetadata: async (patch: Record<string, unknown>) => {
            if (workspace === null) throw new Error(`setMetadata for unknown workspace ${id}`);
            metadataPatches.push(structuredClone(patch) as Record<string, unknown>);
            for (const [key, value] of Object.entries(patch)) {
              if (value === null) delete workspace.metadata[key];
              else workspace.metadata[key] = value;
            }
          },
        };
      },
      ...(listOptions.omitList === true ? {} : { list }),
    },
  };
  return { paseo, metadataPatches, listCalls };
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

test("status without selection enumerates the SLP registry with truthful mixed enabled states", async (t) => {
  const enabledCwd = await makeTempWorkspace(t);
  const disabledCwd = await makeTempWorkspace(t);
  const plainCwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const enabledWs: FakeWorkspaceState = { id: "ws-enabled", workspaceDirectory: enabledCwd, metadata: {} };
  const disabledWs: FakeWorkspaceState = { id: "ws-disabled", workspaceDirectory: disabledCwd, metadata: { "slp/enabled": false } };
  const plainWs: FakeWorkspaceState = { id: "ws-plain", workspaceDirectory: plainCwd, metadata: {} };
  const { paseo } = fakePaseoFor([enabledWs, disabledWs, plainWs]);
  const handlers = createRpcHandlers(runtime);

  const enabled = await handlers.workspaceEnable({ workspaceId: "ws-enabled" }, contextWithPaseo(paseo));
  assert.equal(enabled.status, "enabled");

  const status = await handlers.status({}, contextWithPaseo(paseo));
  assert.equal(slpStatusRpc.output.safeParse(status).success, true, JSON.stringify(slpStatusRpc.output.safeParse(status).success ? {} : slpStatusRpc.output.safeParse(status).error?.issues));
  assert.equal(status.selectedWorkspace, null, "no selection input means no selected workspace");

  const ids = status.workspaces.map((entry) => entry.workspace.workspaceId);
  assert.deepEqual(ids, ["ws-disabled", "ws-enabled"], "registry carries exactly the workspaces with slp/enabled metadata, sorted deterministically by workspace id");

  const disabledEntry = status.workspaces[0];
  assert.equal(disabledEntry?.enabled, false, "explicitly disabled workspace is enumerated with enabled false, not dropped or inverted");
  assert.equal(disabledEntry?.desk.deskExists, false);

  const enabledEntry = status.workspaces[1];
  assert.equal(enabledEntry?.enabled, true);
  assert.equal(enabledEntry?.desk.deskExists, true);
  assert.equal(enabledEntry?.desk.error, null);

  assert.equal(ids.includes("ws-plain"), false, "workspace without slp/enabled metadata is not in the registry");
  try {
    await access(join(plainCwd, ".paseo-slp"));
    assert.fail("enumeration must not create .paseo-slp in any workspace");
  } catch (error) {
    assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
  }
  try {
    await access(join(disabledCwd, ".paseo-slp"));
    assert.fail("enumeration must not create .paseo-slp in any workspace");
  } catch (error) {
    assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
  }
});

test("status enumeration paginates through every workspace page", async (t) => {
  const firstCwd = await makeTempWorkspace(t);
  const secondCwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const first: FakeWorkspaceState = { id: "ws-first", workspaceDirectory: firstCwd, metadata: { "slp/enabled": true } };
  const second: FakeWorkspaceState = { id: "ws-second", workspaceDirectory: secondCwd, metadata: { "slp/enabled": true } };
  const { paseo, listCalls } = fakePaseoFor([first, second], { pageSize: 1 });
  const handlers = createRpcHandlers(runtime);

  const status = await handlers.status({}, contextWithPaseo(paseo));
  assert.deepEqual(
    status.workspaces.map((entry) => entry.workspace.workspaceId).sort(),
    ["ws-first", "ws-second"],
  );
  assert.equal(listCalls.length >= 2, true, "enumeration must follow pagination cursors");
  assert.deepEqual(listCalls[0], { cursor: null, limit: 200 });
  assert.equal(listCalls[1]?.cursor, "1", "second page request carries the cursor from the first page");
});

test("status fails honestly instead of returning false-empty data when host enumeration is unavailable or failing", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "ws-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true } };
  const handlers = createRpcHandlers(runtime);

  const missing = fakePaseoFor([workspace], { omitList: true });
  await assert.rejects(
    handlers.status({}, contextWithPaseo(missing.paseo)),
    /enumerate|list/,
    "absent workspaces.list must not silently produce an empty registry",
  );

  const failing = fakePaseoFor([workspace], { listError: new Error("daemon connection lost") });
  await assert.rejects(
    handlers.status({}, contextWithPaseo(failing.paseo)),
    /daemon connection lost/,
    "list failure must propagate rather than masquerade as an empty registry",
  );
});

test("status selection resolution is independent from registry enumeration", async (t) => {
  const enabledCwd = await makeTempWorkspace(t);
  const otherCwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const enabledWs: FakeWorkspaceState = { id: "ws-enabled", workspaceDirectory: enabledCwd, metadata: { "slp/enabled": true } };
  const otherWs: FakeWorkspaceState = { id: "ws-other", workspaceDirectory: otherCwd, metadata: { "slp/enabled": false } };
  const { paseo } = fakePaseoFor([enabledWs, otherWs]);
  const handlers = createRpcHandlers(runtime);

  const status = await handlers.status({ workspaceId: "ws-enabled" }, contextWithPaseo(paseo));
  assert.equal(slpStatusRpc.output.safeParse(status).success, true);
  assert.equal(status.selectedWorkspace?.workspace.workspaceId, "ws-enabled");
  assert.equal(status.selectedWorkspace?.enabled, true);
  assert.deepEqual(
    status.workspaces.map((entry) => entry.workspace.workspaceId),
    ["ws-enabled", "ws-other"],
    "registry enumeration is the full truth even when a selection is resolved",
  );
});
