import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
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
  slpOperatorAttestIntegrationRpc,
  slpPingRpc,
  slpRoomStatusRpc,
  slpStatusRpc,
  slpWorkspaceDisableRpc,
  slpWorkspaceEnableRpc,
} from "../../shared/rpc.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { evidence, makeMsClock, makeTempWorkspace } from "./test-helpers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { assignmentInput, leadActor, peerActor, seedAcceptedQueueItem } from "../desk/test-helpers.ts";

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

// --- SLP-UX-02: operator truth surface ---

async function buildDeskFixture(cwd: string, deskRuntime: DeskRuntime) {
  const store = await deskRuntime.open(cwd);
  const actor = { id: "lead-1", role: "lead" } as never;
  const assignment = await store.createAssignment(actor, {
    title: "fixture assignment",
    goal: "fixture goal",
    acceptance: ["a1"],
    scope: { paths: ["server/x.ts"], worktree: cwd },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  });
  await store.updateAssignment(actor, assignment.id, { status: "in_progress" });
  const candidate = await store.registerCandidate(actor, {
    assignmentId: assignment.id,
    worktree: cwd,
    commitSha: "a".repeat(40),
    snapshotSha: "b".repeat(64),
    evidenceRefs: [{ kind: "command", ref: "npm test" }],
  });
  const verdict = await store.recordVerdict(actor, {
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    decision: "accept",
    inspectionEvidenceRefs: [{ kind: "review", ref: "review-1" }],
    unresolvedUncertainty: null,
    summary: "verified",
  });
  const queueItem = await store.enqueueIntegration(actor, { candidateId: candidate.id, lane: "main" });
  const readback = await store.getSnapshot();
  const finalAssignment = readback.assignments[assignment.id]!;
  const finalCandidate = readback.candidates[candidate.id]!;
  return { store, assignment, candidate, verdict, queueItem, finalAssignment, finalCandidate };
}

test("slp_status exposes desk operations truth per workspace without creating desk state", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true } };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const status = await handlers.status({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpStatusRpc.output.safeParse(status);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  const operations = status.selectedWorkspace?.operations;
  assert.ok(operations !== null && operations !== undefined, "operations section must exist");
  assert.equal(operations.status, "absent", "no desk yet: honest absent");
  assert.equal(operations.activeAssignment, null);
  assert.equal(operations.latestCandidate, null);
  assert.equal(operations.latestVerdict, null);
  assert.equal(operations.mergeQueue.depth, 0);
  try {
    await access(join(cwd, ".paseo-slp"));
    assert.fail("operations read must not create .paseo-slp");
  } catch (error) {
    assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
  }
});

test("operations truth reflects fixture ledger: active assignment, latest candidate and verdict, queue depth", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true } };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);
  const fixture = await buildDeskFixture(cwd, runtime.deskRuntime);

  const status = await handlers.status({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpStatusRpc.output.safeParse(status);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  const operations = status.selectedWorkspace?.operations;
  assert.equal(operations?.status, "ok");
  assert.deepEqual(operations?.activeAssignment, { id: fixture.finalAssignment.id, status: fixture.finalAssignment.status, revision: fixture.finalAssignment.revision });
  assert.equal(operations?.latestCandidate?.id, fixture.candidate.id);
  assert.equal(operations?.latestCandidate?.status, fixture.finalCandidate.status, "projection reflects the desk-lifecycle truth (verdict accept transitions the candidate), never an assumed state");
  assert.equal(operations?.latestVerdict?.id, fixture.verdict.id);
  assert.equal(operations?.latestVerdict?.decision, "accept");
  assert.equal(operations?.mergeQueue.depth, 1, "queued item counts in depth (stale pre-integration items are desired truth)");
  assert.equal(operations?.mergeQueue.queued, 1);
  const registry = status.workspaces.find((entry) => entry.workspace.workspaceId === "workspace-1");
  assert.equal(registry?.operations?.status, "ok", "registry entries carry operations truth too");
});

test("slp_attention_list exposes validated semantic attention items from the durable inbox journal", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const deskDir = runtime.deskRuntime.deskDirFor(cwd);
  await mkdir(deskDir, { recursive: true });
  const payload = {
    kind: "urgent-attention",
    items: [{
      disposition: "dispatch-now",
      recipients: ["human-inbox", "supervisor"],
      mode: "watcher-verified",
      verified: true,
      fingerprint: "f".repeat(64),
      item: {
        class: "urgent",
        trigger: "destructive",
        summary: "peer-1 ran git reset --hard outside lease",
        agents: ["peer-1"],
        refs: ["activity:peer-1:turn-3"],
        asOf: "2026-01-01T00:00:07Z",
      },
      evidenceRefs: ["activity:peer-1:turn-3"],
      quotes: [{ ref: "activity:peer-1:turn-3", text: "git reset --hard origin/main" }],
    }],
  };
  const text = ["SLP URGENT ATTENTION (watcher-verified)", "", "---BEGIN-SLP-JSON---", JSON.stringify(payload, null, 2), "---END-SLP-JSON---", ""].join("\n");
  const lines = [
    JSON.stringify({ at: "2026-01-01T00:01:00.000Z", text }),
    "this is not json and must count as a parse error, never fatal",
  ].join("\n") + "\n";
  await writeFile(join(deskDir, "attention-inbox.jsonl"), lines, "utf8");

  const result = await handlers.attentionList({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpAttentionListRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  assert.equal(result.itemsSource.state, "ok");
  assert.equal(result.itemsSource.coverage, "human-inbox-urgent");
  assert.equal(result.itemsSource.parseErrors, 1, "malformed lines counted, never fatal");
  assert.equal(result.items.length, 1);
  const item = result.items[0]!;
  assert.equal(item.trigger, "destructive");
  assert.equal(item.class, "urgent");
  assert.equal(item.asOf, "2026-01-01T00:00:07Z");
  assert.equal(item.summary, "peer-1 ran git reset --hard outside lease");
  assert.deepEqual(item.quotes, [{ ref: "activity:peer-1:turn-3", text: "git reset --hard origin/main" }]);
  assert.equal(item.at, "2026-01-01T00:01:00.000Z");
});

test("slp_attention_list absent inbox journal is honest empty state, never fabricated", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const result = await handlers.attentionList({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpAttentionListRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  assert.equal(result.itemsSource.state, "absent");
  assert.deepEqual(result.items, []);
  assert.equal(result.itemsSource.parseErrors, 0);
});

test("slp_room_status exposes per-seat pending-permission state through the host agent read path", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  // UX-17 A1 wrong-fixture correction: refresh() in production resolves the
  // PaseoAgentRefetchResult ENVELOPE { agent, project } — never the bare agent
  // (verified against @getpaseo/client index.d.ts PaseoAgentHandle). The
  // pre-UX-17 fixture returned the unwrapped shape here, which is exactly why
  // the missing envelope unwrap shipped invisible false-green permission rows.
  const agents = {
    ref(id: string) {
      if (id === "agent-lead") {
        return {
          current: () => null,
          refresh: async () => ({
            agent: {
              id,
              pendingPermissions: [
                { id: "perm-1", provider: "devin", name: "shell", kind: "tool", title: "Run npm test" },
                { id: "perm-2", provider: "devin", name: "write_file", kind: "tool" },
              ],
            },
            project: null,
          }),
        };
      }
      return {
        current: () => null,
        refresh: async () => { throw new Error("agent timeline unreachable"); },
      };
    },
  };
  const paseoWithAgents = { ...paseo, agents };
  const roomRuntime = {
    findRoomForWorkspace: async () => ({
      roomId: "room-1",
      seats: {
        lead: { seatId: "seat-lead", role: "lead", agentId: "agent-lead", status: "live" },
        watcher: { seatId: "seat-watcher", role: "watcher", agentId: "agent-watcher", status: "live" },
      },
    }),
  };
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseoWithAgents));
  const parsed = slpRoomStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  const lead = result.seats.find((seat: { role: string }) => seat.role === "lead");
  assert.equal(lead?.permissions.state, "ok");
  assert.equal(lead?.permissions.pending.length, 2);
  assert.equal(lead?.permissions.pending[0]?.id, "perm-1");
  assert.equal(lead?.permissions.pending[0]?.kind, "tool");
  assert.equal(lead?.permissions.pending[0]?.title, "Run npm test");
  assert.equal(lead?.permissions.pending[1]?.title, null, "missing optional title projects as explicit null");
  const watcher = result.seats.find((seat: { role: string }) => seat.role === "watcher");
  assert.equal(watcher?.permissions.state, "unavailable", "host read failure is explicit, never silent absence");
  assert.deepEqual(watcher?.permissions.pending, []);
  assert.equal(typeof watcher?.permissions.error === "string" && watcher.permissions.error.length > 0, true);
});

test("slp_room_status without a room exposes empty seats honestly", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const roomRuntime = { findRoomForWorkspace: async () => null };
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpRoomStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  assert.deepEqual(result.seats, []);
});

// --- UX-17 A1: refresh outcome distinction — never conflated, never false-green ---

function exposureFixture(agents: unknown) {
  return {
    roomRuntime: {
      findRoomForWorkspace: async () => ({
        roomId: "room-1",
        seats: {
          lead: { seatId: "seat-lead", role: "lead", agentId: "agent-lead", status: "live" },
        },
      }),
    },
    agents,
  };
}

test("UX-17 A1: refresh-null renders explicit unavailable, never conflated with genuine empty", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const { roomRuntime, agents } = exposureFixture({
    ref() {
      return {
        current: () => null,
        refresh: async () => null,
      };
    },
  });
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo({ ...paseo, agents }));
  const lead = result.seats.find((seat: { role: string }) => seat.role === "lead");
  assert.equal(lead?.permissions.state, "unavailable", "refresh-null is unavailable truth, never a green zero");
  assert.deepEqual(lead?.permissions.pending, []);
  assert.match(lead?.permissions.error ?? "", /unavailable|null|snapshot/i, "the error names the refresh-null outcome distinctly");
});

test("UX-17 A1: malformed snapshot (agent record without a pendingPermissions array) is unavailable, never false-green", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const { roomRuntime, agents } = exposureFixture({
    ref() {
      return {
        current: () => null,
        // Envelope present and well-formed, but the agent record itself lacks
        // the required pendingPermissions array — production schema requires it,
        // so absence means a malformed/foreign snapshot, never an empty list.
        refresh: async () => ({ agent: { id: "agent-lead" }, project: null }),
      };
    },
  });
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo({ ...paseo, agents }));
  const lead = result.seats.find((seat: { role: string }) => seat.role === "lead");
  assert.equal(lead?.permissions.state, "unavailable", "a malformed snapshot is unreadable truth, never green");
  assert.deepEqual(lead?.permissions.pending, []);
  assert.match(lead?.permissions.error ?? "", /malformed|shape|pendingPermissions/i, "the error names the malformed outcome distinctly");
});

test("UX-17 A1: genuine-empty is the only green — envelope with an empty pendingPermissions array reads zero-pending truth", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const { roomRuntime, agents } = exposureFixture({
    ref() {
      return {
        current: () => null,
        refresh: async () => ({ agent: { id: "agent-lead", pendingPermissions: [] }, project: null }),
      };
    },
  });
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo({ ...paseo, agents }));
  const lead = result.seats.find((seat: { role: string }) => seat.role === "lead");
  assert.equal(lead?.permissions.state, "ok", "a genuinely read empty array is the only honest green");
  assert.deepEqual(lead?.permissions.pending, []);
  assert.equal(lead?.permissions.error, null);
});

test("UX-17 A1: bare-shape snapshot from the current() fast path unwraps identically — both production shapes read through one semantics", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const { roomRuntime, agents } = exposureFixture({
    ref() {
      return {
        // current() in production returns the BARE PaseoAgent (no envelope) —
        // this is the legitimate unwrapped shape, unlike refresh().
        current: () => ({ id: "agent-lead", pendingPermissions: [{ id: "perm-9", name: "shell", kind: "tool", title: null }] }),
        refresh: async () => { throw new Error("refresh must not be consulted when current() has a snapshot"); },
      };
    },
  });
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo({ ...paseo, agents }));
  const lead = result.seats.find((seat: { role: string }) => seat.role === "lead");
  assert.equal(lead?.permissions.state, "ok");
  assert.equal(lead?.permissions.pending.length, 1);
  assert.equal(lead?.permissions.pending[0]?.id, "perm-9");
});

test("UX-17 A6 ride-along: seat exposure carries seatId so multi-peer rows never collide on a role key", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const roomRuntime = {
    findRoomForWorkspace: async () => ({
      roomId: "room-1",
      seats: {
        lead: { seatId: "seat-lead", role: "lead", agentId: null, status: "live" },
      },
    }),
  };
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpRoomStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  const lead = result.seats.find((seat: { role: string }) => seat.role === "lead") as { seatId?: string } | undefined;
  assert.equal(lead?.seatId, "seat-lead", "the wire exposure carries the seat identity, not just the colliding role");
});

// --- UX-17 A2: lifecycle projection declares its liveness basis honestly ---

test("UX-17 A2: room projection wire carries explicit last-known-write liveness basis — never implied confidence", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const roomRuntime = {
    findRoomForWorkspace: async () => ({
      roomId: "room-1",
      seats: {
        lead: { seatId: "seat-lead", role: "lead", agentId: "agent-lead", status: "live" },
      },
      incidents: [],
    }),
  };
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const result = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpRoomStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  const projection = result.projection as { livenessBasis?: string };
  assert.equal(
    projection.livenessBasis,
    "last-known-write",
    "seat liveness is persisted last-write, never re-validated on read — the wire declares exactly that",
  );
});

// --- UX-17 A3: resolution failure surfaces typed error, never silent null ---

test("UX-17 A3: selected-workspace resolution failure carries typed selectionError instead of silent null", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const result = await handlers.status({ workspaceId: "workspace-never-existed" }, contextWithPaseo(paseo));
  const parsed = slpStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  assert.equal(result.selectedWorkspace, null, "no resolution means no workspace truth — and never another workspace's");
  const shaped = result as { selectionError?: { code: string; message: string } | null };
  assert.equal(typeof shaped.selectionError?.code, "string", "the failure is typed truth on the wire, not a swallowed silent null");
  assert.equal(typeof shaped.selectionError?.message, "string");
});

test("UX-17 A3: successful resolution carries null selectionError — the nullable alone carries unavailability", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const result = await handlers.status({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues));
  const shaped = result as { selectionError?: unknown };
  assert.equal(shaped.selectionError, null, "resolution success is explicit null, never an absent field");
});

// --- UX-17 A4: capability gaps transport through the strict wire ---

test("UX-17 A4: desk-recorded capability gaps transport through operations — never a false-negative empty state", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  const store = await runtime.deskRuntime.open(cwd);
  await store.recordCapabilityGap(leadActor, {
    family: "host",
    capability: "provider-activation",
    missingPrimitive: "activation module is not registered",
    neededBy: "SLP activation control plane",
    ownerAction: "Register the provider activation module before applying activation",
    evidenceRefs: [],
  });

  const result = await handlers.status({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, `strict output schema must accept the transported gaps: ${JSON.stringify(parsed.success ? {} : parsed.error?.issues)}`);
  const selected = result.selectedWorkspace as { operations?: { capabilityGaps?: Array<Record<string, unknown>> } } | null;
  const gaps = selected?.operations?.capabilityGaps;
  assert.equal(Array.isArray(gaps), true, "operations carries the gap list — the desk truth reaches the wire");
  assert.equal(gaps?.length, 1, "the recorded gap is no longer structurally starved");
  assert.equal(gaps?.[0]?.capability, "provider-activation");
  assert.equal(gaps?.[0]?.missingPrimitive, "activation module is not registered");
});

test("merge queue status exposes integration truth fields through the strict output schema (FIX-05, KI-12 finding 5)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  // Seed real integration truth: one witnessed attempt carrying commitSha and one
  // reconstruction attestation. The FIX-04 proof was that these fields broke the
  // strict output schema; the FIX-05 contract is that they flow through it.
  const store = await runtime.deskRuntime.open(cwd);
  const { assignment, candidate, queueItem } = await seedAcceptedQueueItem(store);
  await store.recordIntegrationAttempt(leadActor, {
    queueItemId: queueItem.id,
    status: "failed",
    gateEvidenceRefs: [],
    error: "gate red: typecheck exit 2",
  });
  const attestation = await store.attestIntegration(leadActor, {
    queueItemId: null,
    assignmentId: assignment.id,
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    lane: "main",
    commitSha: "a".repeat(40),
    integratedAt: "2026-11-25T09:30:00.000Z",
    evidenceRefs: [{ kind: "command", ref: "operator-git-show" }],
    note: null,
  });

  const result = await handlers.mergeQueueStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpMergeQueueStatusRpc.output.safeParse(result);
  assert.equal(parsed.success, true, `strict output schema must accept truth exposure: ${JSON.stringify(parsed.success ? {} : parsed.error?.issues)}`);

  const attempts = (result as { deskAttempts?: Array<Record<string, unknown>> }).deskAttempts;
  assert.equal(Array.isArray(attempts), true, "deskAttempts must be present in the wire shape");
  assert.equal(attempts?.length, 1);
  assert.equal(attempts?.[0]?.status, "failed");
  assert.equal(typeof attempts?.[0]?.startedAt, "string");

  const attestations = (result as { deskAttestations?: Array<Record<string, unknown>> }).deskAttestations;
  assert.equal(attestations?.length, 1);
  assert.equal(attestations?.[0]?.id, attestation.id);
  assert.equal(attestations?.[0]?.commitSha, "a".repeat(40));
  assert.equal(attestations?.[0]?.provenance, "reconstructed-historical");
  assert.equal(attestations?.[0]?.integratedAt, "2026-11-25T09:30:00.000Z");
});

test("operator attestation RPC succeeds against a live daemon-held desk — the exact endgame scenario (FIX-08, KI-19)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: {} };
  const { paseo } = fakePaseoFor(workspace);
  const handlers = createRpcHandlers(runtime);

  // The desk is open in the daemon runtime — the exact production condition
  // under which direct-open operator scripts refuse exit 2 (KI-19).
  const store = await runtime.deskRuntime.open(cwd);
  const assignment = await store.createAssignment(leadActor, assignmentInput());
  await store.submitHandoff(peerActor, {
    assignmentId: assignment.id,
    type: "ready",
    summary: "ready",
    evidenceRefs: [evidence("seed-handoff")],
    dependencyAssignmentId: null,
  });
  const candidate = await store.registerCandidate(peerActor, {
    assignmentId: assignment.id,
    worktree: cwd,
    commitSha: "a".repeat(40),
    evidenceRefs: [evidence("seed-candidate")],
  });

  const attestationInput = {
    workspaceId: "workspace-1",
    queueItemId: null,
    assignmentId: assignment.id,
    candidateId: candidate.id,
    candidateRevision: candidate.revision,
    lane: "main",
    commitSha: "b".repeat(40),
    integratedAt: "2026-11-25T09:30:00.000Z",
    evidenceRefs: [{ kind: "command" as const, ref: "operator-git-show" }],
    note: null,
  };

  // POSITIVE direction: the daemon-mediated operator write succeeds against the
  // live desk — the exact scenario that refused exit 2 in the endgame.
  const result = await handlers.operatorAttestIntegration(attestationInput, contextWithPaseo(paseo));
  const parsed = slpOperatorAttestIntegrationRpc.output.safeParse(result);
  assert.equal(parsed.success, true, `wire contract: ${JSON.stringify(parsed.success ? {} : parsed.error?.issues)}`);
  assert.equal(result.status, "ok", JSON.stringify(result));
  if (result.status !== "ok") throw new Error("unreachable");
  assert.equal(result.converged, false);
  assert.equal(result.attestation.commitSha, "b".repeat(40));
  assert.equal(result.attestation.provenance, "reconstructed-historical");
  assert.equal(result.attestation.createdBy, "operator:daemon-rpc");

  // The mutation landed through the daemon's own store — same write path.
  const attestations = Object.values((await store.getSnapshot()).integrationAttestations);
  assert.equal(attestations.length, 1);

  // IDEMPOTENCY: exact retry converges without a second mutation — retry safety
  // for operator precision writes (content-addressed, mirroring the
  // idempotency-key convergence machinery semantics).
  const before = (await store.getSnapshot()).lastSequence;
  const retry = await handlers.operatorAttestIntegration(attestationInput, contextWithPaseo(paseo));
  assert.equal(retry.status, "ok");
  if (retry.status !== "ok") throw new Error("unreachable");
  assert.equal(retry.converged, true);
  assert.equal(retry.attestation.id, result.attestation.id);
  assert.equal((await store.getSnapshot()).lastSequence, before, "converged retry must not mutate");

  // CONFLICTING content for the same assignment is never an overwrite: typed refusal.
  const conflict = await handlers.operatorAttestIntegration(
    { ...attestationInput, commitSha: "c".repeat(40) },
    contextWithPaseo(paseo),
  );
  assert.equal(conflict.status, "error");
  if (conflict.status === "error") {
    assert.match(conflict.error.code, /SCHEMA_VALIDATION_FAILED|ATTEST/);
  }
  assert.equal((await store.getSnapshot()).lastSequence, before, "conflict must not mutate");

  // Evidence-less reconstruction is synthetic history — refused at input level.
  const noEvidence = await handlers.operatorAttestIntegration(
    { ...attestationInput, assignmentId: "assignment-never", evidenceRefs: [] },
    contextWithPaseo(paseo),
  );
  assert.equal(noEvidence.status, "error");
});

test("direct-open write against a live daemon-held desk stays correctly refused (FIX-08 negative direction)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  // The daemon runtime holds the desk — lock discipline is production-shaped.
  await runtime.deskRuntime.open(cwd);

  // A direct-open second writer — the pre-FIX-08 operator-script shape — must
  // still be refused: the mediated path is an addition, never a weakening.
  // In-process the refusal is the same-process guard; cross-process it is the
  // write lock (pinned in tests/desk/cross-process.test.ts). Both layers are
  // the correct fail-closed discipline — what matters here is refusal itself.
  const { DeskStore } = await import("../../server/desk/store.ts");
  const deskDir = join(cwd, ".paseo-slp", "desk");
  await assert.rejects(
    () => DeskStore.open({ deskDir }),
    (error: unknown) => {
      assert.match((error as Error).message, /already open in this process|lock/i);
      return true;
    },
    "direct-open against the live daemon-held desk must stay refused",
  );
});

test("merge queue status strict schema still rejects unknown keys — strictness unweakened by exposure evolution", () => {
  const validEmpty = {
    ok: true,
    workspace: { workspaceId: "workspace-1", cwd: "x", key: "k" },
    integrationStore: { exists: false, root: "r", queueFile: "q", items: [], error: null },
    deskItems: [],
    deskAttempts: [],
    deskAttestations: [],
    declaredGateCommand: null,
    mergeExecution: { autoMerge: false, push: false },
  };
  assert.equal(slpMergeQueueStatusRpc.output.safeParse(validEmpty).success, true, "the evolved contract accepts the exposure shape");
  assert.equal(
    slpMergeQueueStatusRpc.output.safeParse({ ...validEmpty, unknownSmuggledField: true }).success,
    false,
    "unknown keys remain rejected — evolution declared the new fields, it did not weaken strictness",
  );
  assert.equal(
    slpMergeQueueStatusRpc.output.safeParse({ ...validEmpty, deskItems: undefined }).success,
    false,
    "pre-existing required fields remain required — existing consumers are unbroken",
  );
});

// ---------------------------------------------------------------------------
// SLP-UX-10: room lifecycle projection + badge truth
// ---------------------------------------------------------------------------

function roomStateInput(overrides: {
  seats?: Record<string, { status: string; agentId?: string | null }>;
  incidents?: Array<{ kind: string; seatId: string | null; detail: string; at: string }>;
}): Record<string, unknown> {
  const seats: Record<string, unknown> = {};
  let index = 0;
  for (const [seatId, seat] of Object.entries(overrides.seats ?? {})) {
    seats[seatId] = {
      seatId,
      role: seatId,
      providerFamily: "devin",
      providerId: `slp-devin-${seatId}`,
      model: "m",
      thinkingOption: "t",
      agentId: seat.agentId === undefined ? (seat.status === "live" ? `agent-${index}` : null) : seat.agentId,
      status: seat.status,
      incarnation: 1,
      priorAgentIds: [],
      parentLeadAgentId: null,
      launchedAt: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    index += 1;
  }
  const incidents = (overrides.incidents ?? []).map((incident, i) => ({
    id: `incident-${i}`,
    kind: incident.kind,
    seatId: incident.seatId,
    detail: incident.detail,
    at: incident.at,
  }));
  return {
    schemaVersion: 1,
    roomId: "room-1",
    workspaceId: "workspace-1",
    cwd: "C:\\repo",
    providerFamily: "devin",
    model: "m",
    thinkingOption: "t",
    seats,
    incidents,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("UX-10 projectRoomLifecycle derives honest phases from room state evidence", async () => {
  const { projectRoomLifecycle } = await import("../../server/plugin/rpc-handlers.ts");

  const absent = projectRoomLifecycle(null);
  assert.equal(absent.phase, "absent");
  assert.deepEqual(absent.seats, []);
  assert.deepEqual(absent.incidents, []);
  assert.equal(absent.lastError, null);

  const starting = projectRoomLifecycle(roomStateInput({
    seats: { supervisor: { status: "planned" }, lead: { status: "planned" }, watcher: { status: "planned" } },
  }));
  assert.equal(starting.phase, "starting");

  const running = projectRoomLifecycle(roomStateInput({
    seats: { supervisor: { status: "live" }, lead: { status: "live" }, watcher: { status: "live" } },
  }));
  assert.equal(running.phase, "running");
  assert.equal(running.seats.length, 3);
  assert.equal(running.seats.every((seat) => seat.status === "live"), true);

  const partial = projectRoomLifecycle(roomStateInput({
    seats: { supervisor: { status: "live" }, lead: { status: "dead" }, watcher: { status: "live" } },
    incidents: [{ kind: "seat-dead", seatId: "lead", detail: "seat lead agent died", at: "2026-01-01T00:01:00.000Z" }],
  }));
  assert.equal(partial.phase, "partial-failed");
  assert.equal(partial.lastError, "seat lead agent died");
  assert.equal(partial.incidents.length, 1);
  assert.equal(partial.incidents[0]?.kind, "seat-dead");

  const launchFailure = projectRoomLifecycle(roomStateInput({
    seats: { supervisor: { status: "live" }, lead: { status: "planned" }, watcher: { status: "live" } },
    incidents: [{ kind: "launch-failed", seatId: "lead", detail: "provider exploded", at: "2026-01-01T00:02:00.000Z" }],
  }));
  assert.equal(launchFailure.phase, "partial-failed", "a launch-failed incident with live seats is partial failure, never silent starting");

  const failed = projectRoomLifecycle(roomStateInput({
    seats: { supervisor: { status: "dead" }, lead: { status: "dead" }, watcher: { status: "dead" } },
    incidents: [{ kind: "seat-dead", seatId: "lead", detail: "all gone", at: "2026-01-01T00:03:00.000Z" }],
  }));
  assert.equal(failed.phase, "failed", "no live seats with failure evidence is failed, not starting");

  const launchFailedAll = projectRoomLifecycle(roomStateInput({
    seats: { supervisor: { status: "planned" }, lead: { status: "planned" }, watcher: { status: "planned" } },
    incidents: [
      { kind: "launch-failed", seatId: "supervisor", detail: "no provider", at: "2026-01-01T00:04:00.000Z" },
      { kind: "launch-failed", seatId: "lead", detail: "no provider either", at: "2026-01-01T00:05:00.000Z" },
    ],
  }));
  assert.equal(launchFailedAll.phase, "failed", "all seats still planned because every launch failed is failed, not starting");
  assert.equal(launchFailedAll.lastError, "no provider either", "lastError is the latest incident detail");
});

test("UX-10 roomStatus output carries the typed projection and validates against the evolved wire schema", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true, "slp/room": true } };
  const { paseo } = fakePaseoFor(workspace);
  const room = roomStateInput({
    seats: { supervisor: { status: "live" }, lead: { status: "dead" }, watcher: { status: "live" } },
    incidents: [{ kind: "seat-dead", seatId: "lead", detail: "seat lead agent died", at: "2026-01-01T00:01:00.000Z" }],
  });
  const roomRuntime = { findRoomForWorkspace: async () => room };
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const status = await handlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  const parsed = slpRoomStatusRpc.output.safeParse(status);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? {} : parsed.error?.issues).slice(0, 600));
  const projection = (status as { projection?: { phase: string; seats: unknown[]; incidents: unknown[]; lastError: string | null } }).projection;
  assert.notEqual(projection, undefined, "projection is present on the wire");
  assert.equal(projection?.phase, "partial-failed");
  assert.equal(projection?.lastError, "seat lead agent died");
  assert.equal(projection?.seats.length, 3);

  const absentHandlers = createRpcHandlers({ ...runtime, roomRuntime: { findRoomForWorkspace: async () => null } as never });
  const absentStatus = await absentHandlers.roomStatus({ workspaceId: "workspace-1" }, contextWithPaseo(paseo));
  assert.equal(slpRoomStatusRpc.output.safeParse(absentStatus).success, true);
  assert.equal((absentStatus as { projection?: { phase: string } }).projection?.phase, "absent");
});

test("UX-10 status registry entries carry room truth — requested metadata plus existence phase", async (t) => {
  const roomCwd = await makeTempWorkspace(t);
  const deskCwd = await makeTempWorkspace(t);
  const roomWs: FakeWorkspaceState = { id: "ws-room", workspaceDirectory: roomCwd, metadata: { "slp/enabled": true, "slp/room": true } };
  const deskWs: FakeWorkspaceState = { id: "ws-desk", workspaceDirectory: deskCwd, metadata: { "slp/enabled": true } };
  const { paseo } = fakePaseoFor([roomWs, deskWs]);
  const runtime = await makeRuntime(t);
  const liveRoom = roomStateInput({
    seats: { supervisor: { status: "live" }, lead: { status: "live" }, watcher: { status: "live" } },
  });
  const roomRuntime = {
    findRoomForWorkspace: async (cwd: string) => (cwd === roomCwd ? liveRoom : null),
  };
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });

  const status = await handlers.status({}, contextWithPaseo(paseo));
  assert.equal(slpStatusRpc.output.safeParse(status).success, true, JSON.stringify(slpStatusRpc.output.safeParse(status).success ? {} : slpStatusRpc.output.safeParse(status).error?.issues).slice(0, 600));
  const rows = status.workspaces as Array<{ workspace: { workspaceId: string | null }; room?: { requested: boolean; phase: string | null } | null }>;
  const roomRow = rows.find((row) => row.workspace.workspaceId === "ws-room");
  const deskRow = rows.find((row) => row.workspace.workspaceId === "ws-desk");
  assert.notEqual(roomRow, undefined);
  assert.notEqual(deskRow, undefined);
  assert.equal(roomRow?.room?.requested, true);
  assert.equal(roomRow?.room?.phase, "running", "existing healthy room evidences running");
  assert.equal(deskRow?.room?.requested, false, "desk-only workspace never requested a room");
  assert.equal(deskRow?.room?.phase, "absent", "desk-only workspace has no room — not a broken room, an absent one");
});

test("UX-10 status registry room summary is honestly null when the room runtime is unavailable", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true, "slp/room": true } };
  const { paseo } = fakePaseoFor(workspace);
  const runtime = await makeRuntime(t);
  const handlers = createRpcHandlers(runtime);
  const status = await handlers.status({}, contextWithPaseo(paseo));
  assert.equal(slpStatusRpc.output.safeParse(status).success, true);
  const row = status.workspaces.find((entry) => entry.workspace.workspaceId === "workspace-1");
  assert.equal((row as { room?: unknown } | undefined)?.room, null, "no room runtime means unknown, never false absence");
});

test("UX-10 room status strict schema rejects unknown keys and requires projection — evolution declared, never weakened", () => {
  const valid = {
    ok: true,
    workspace: { workspaceId: "workspace-1", cwd: "x", key: "k" },
    room: null,
    seats: [],
    projection: { phase: "absent", seats: [], incidents: [], lastError: null, livenessBasis: "last-known-write" },
  };
  assert.equal(slpRoomStatusRpc.output.safeParse(valid).success, true, "the evolved contract accepts the projection shape");
  assert.equal(
    slpRoomStatusRpc.output.safeParse({ ...valid, smuggled: true }).success,
    false,
    "unknown keys remain rejected",
  );
  const withoutProjection = { ok: true, workspace: { workspaceId: "workspace-1", cwd: "x", key: "k" }, room: null, seats: [] };
  assert.equal(
    slpRoomStatusRpc.output.safeParse(withoutProjection).success,
    false,
    "projection is required — a silent omission can never pass as truth",
  );
});

// ---------------------------------------------------------------------------
// SLP-UX-11: recovery paths — replaceSeat operator surface
// ---------------------------------------------------------------------------

/**
 * Agent-capable fake paseo: workspaces.ref gains agents.create (the launch
 * path) and agents.ref gains refresh (the liveness path) so the REAL
 * PluginRoomRuntime → RoomOrchestrator chain can run end-to-end in-process.
 */
function fakePaseoWithAgents(workspace: FakeWorkspaceState) {
  const base = fakePaseoFor(workspace);
  const createdAgents: Array<{ id: string; options: unknown }> = [];
  const deadAgents = new Set<string>();
  let counter = 0;
  const paseo = {
    workspaces: {
      ...base.paseo.workspaces,
      ref(id: string) {
        const inner = base.paseo.workspaces.ref(id) as Record<string, unknown>;
        return {
          ...inner,
          agents: {
            create: async (options: unknown) => {
              counter += 1;
              const agentId = `fake-agent-${counter}`;
              createdAgents.push({ id: agentId, options });
              return { id: agentId };
            },
          },
        };
      },
    },
    agents: {
      ref(agentId: string) {
        return {
          refresh: async () => ({
            agent: deadAgents.has(agentId)
              ? { id: agentId, status: "archived", archivedAt: "2026-01-01T00:00:00.000Z" }
              : { id: agentId, status: "running", archivedAt: null },
          }),
        };
      },
    },
  };
  return { paseo, createdAgents, deadAgents };
}

test("UX-11 seatReplace reaches the real orchestrator end-to-end — genuine seat replacement, never a shim", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const { PluginRoomRuntime } = await import("../../server/plugin/room-runtime.ts");
  const roomRuntime = new PluginRoomRuntime({ deskRuntime: runtime.deskRuntime });
  t.after(async () => {
    await roomRuntime.closeAll();
  });
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true, "slp/room": true } };
  const { paseo, createdAgents, deadAgents } = fakePaseoWithAgents(workspace);
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });
  const context = contextWithPaseo(paseo);

  const started = (await handlers.roomStart({ workspaceId: "workspace-1" }, context)) as { status: string };
  assert.equal(started.status, "ok", "room start through the real chain succeeds");
  const before = await roomRuntime.findRoomForWorkspace(cwd, "workspace-1", paseo as never);
  assert.notEqual(before, null);
  const leadBefore = before?.seats.lead;
  assert.equal(leadBefore?.status, "live");
  const oldAgentId = leadBefore?.agentId ?? null;
  assert.notEqual(oldAgentId, null);
  deadAgents.add(oldAgentId as string);

  const result = (await handlers.seatReplace({ workspaceId: "workspace-1", seatId: "lead" }, context)) as {
    status: string;
    action?: string;
    agentId?: string;
    error?: { code?: string };
  };
  assert.equal(result.status, "ok", JSON.stringify(result.error ?? {}));
  assert.equal(result.action, "replaced");
  assert.notEqual(result.agentId, oldAgentId, "a genuinely new agent replaces the dead one");
  assert.equal(
    createdAgents.some((agent) => agent.id === result.agentId),
    true,
    "the replacement agent was really launched through the host workspace path — invocation reaches the orchestrator implementation",
  );

  const after = await roomRuntime.findRoomForWorkspace(cwd, "workspace-1", paseo as never);
  const leadAfter = after?.seats.lead;
  assert.equal(leadAfter?.status, "live");
  assert.equal(leadAfter?.incarnation, 2, "replacement bumps the seat incarnation");
  assert.deepEqual(leadAfter?.priorAgentIds, [oldAgentId], "the dead agent id is preserved for forensics");
  assert.equal(leadAfter?.agentId, result.agentId);
});

test("UX-11 seatReplace refuses a still-live seat with the typed code carried, never collapsed", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const { PluginRoomRuntime } = await import("../../server/plugin/room-runtime.ts");
  const roomRuntime = new PluginRoomRuntime({ deskRuntime: runtime.deskRuntime });
  t.after(async () => {
    await roomRuntime.closeAll();
  });
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true, "slp/room": true } };
  const { paseo, createdAgents } = fakePaseoWithAgents(workspace);
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });
  const context = contextWithPaseo(paseo);
  await handlers.roomStart({ workspaceId: "workspace-1" }, context);
  const launchesBefore = createdAgents.length;

  const result = (await handlers.seatReplace({ workspaceId: "workspace-1", seatId: "lead" }, context)) as {
    status: string;
    error?: { code?: string; message?: string };
  };
  assert.equal(result.status, "error", "a live seat is never casually replaced — recovery-only semantics");
  assert.equal(result.error?.code, "SLP_ROOM_SEAT_STILL_LIVE", "the typed refusal code survives the wire traversal");
  assert.equal(createdAgents.length, launchesBefore, "no replacement launch happens on refusal");
});

test("UX-11 seatReplace on a workspace with no room fails honestly, and unknown seats carry SEAT_NOT_FOUND", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const runtime = await makeRuntime(t);
  const { PluginRoomRuntime } = await import("../../server/plugin/room-runtime.ts");
  const roomRuntime = new PluginRoomRuntime({ deskRuntime: runtime.deskRuntime });
  t.after(async () => {
    await roomRuntime.closeAll();
  });
  const workspace: FakeWorkspaceState = { id: "workspace-1", workspaceDirectory: cwd, metadata: { "slp/enabled": true, "slp/room": true } };
  const { paseo } = fakePaseoWithAgents(workspace);
  const handlers = createRpcHandlers({ ...runtime, roomRuntime: roomRuntime as never });
  const context = contextWithPaseo(paseo);

  const noRoom = (await handlers.seatReplace({ workspaceId: "workspace-1", seatId: "lead" }, context)) as {
    status: string;
    error?: { code?: string };
  };
  assert.equal(noRoom.status, "error");
  assert.equal(noRoom.error?.code, "SLP_ROOM_ROOM_NOT_FOUND", "absent room is an honest typed failure, never a synthetic success");

  await handlers.roomStart({ workspaceId: "workspace-1" }, context);
  const noSeat = (await handlers.seatReplace({ workspaceId: "workspace-1", seatId: "nonexistent-seat" }, context)) as {
    status: string;
    error?: { code?: string };
  };
  assert.equal(noSeat.status, "error");
  assert.equal(noSeat.error?.code, "SLP_ROOM_SEAT_NOT_FOUND");
});
