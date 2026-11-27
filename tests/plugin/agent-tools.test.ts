import assert from "node:assert/strict";
import test from "node:test";
import type { AgentToolContext, AgentToolDefinition, PluginHookAgent } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpDeskTools } from "../../server/plugin/agent-tools.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { assignmentInput, evidence, makeIdFactory, makeIsoClock, makeTempWorkspace, TEST_COMMIT_SHA } from "./test-helpers.ts";

function agentFor(cwd: string, role: string | null, overrides: Partial<PluginHookAgent> = {}): PluginHookAgent {
  const family = role === null ? "codex" : role === "reviewer" ? "claude" : "codex";
  const provider = role === null ? "codex" : `slp-${family}-${role}`;
  const metadata: Record<string, unknown> = {};
  if (role !== null) {
    metadata["slp/role"] = role;
    metadata["slp/providerFamily"] = family;
    metadata["slp/schemaVersion"] = 1;
    metadata["slp/seatId"] = `seat-${role}-1`;
  }
  return {
    id: `agent-${role ?? "unknown"}-1`,
    workspaceId: "workspace-1",
    parentAgentId: null,
    provider,
    cwd,
    title: null,
    background: false,
    metadata: metadata as PluginHookAgent["metadata"],
    ...overrides,
  };
}

function contextFor(agent: PluginHookAgent): AgentToolContext {
  return {
    agent,
    paseo: {},
    signal: new AbortController().signal,
  } as unknown as AgentToolContext;
}

function tool(tools: AgentToolDefinition[], name: string): AgentToolDefinition {
  const found = tools.find((candidate) => candidate.name === name);
  assert.notEqual(found, undefined, `missing tool ${name}`);
  return found!;
}

async function executeTool(tools: AgentToolDefinition[], name: string, input: unknown, agent: PluginHookAgent) {
  return await tool(tools, name).execute(input, contextFor(agent));
}

function structured(result: unknown): Record<string, unknown> {
  const value = (result as { structuredContent?: unknown }).structuredContent;
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  return value as Record<string, unknown>;
}

async function makeTools(t: Parameters<typeof makeTempWorkspace>[0], cwd: string) {
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  const tools = createSlpDeskTools({
    deskRuntime,
    workspaceCwdForAgent: async (agent) => agent.cwd,
  });
  return { deskRuntime, tools };
}

test("required SLP desk tools are present with valid snake_case names and strict input schemas", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  assert.deepEqual(
    tools.map((candidate) => candidate.name),
    [
      "slp_desk_status",
      "slp_assignment_list",
      "slp_assignment_create",
      "slp_assignment_update",
      "slp_peer_assign",
      "slp_handoff_submit",
      "slp_candidate_register",
      "slp_snapshot_compute",
      "slp_review_submit",
      "slp_verdict_record",
      "slp_integration_enqueue",
      "slp_incident_record",
      "slp_capability_gap_record",
      "slp_probe_echo",
    ],
  );
  for (const candidate of tools) {
    assert.match(candidate.name, /^[a-z][a-z0-9_]*$/);
    assert.equal(candidate.name.length <= 64, true);
  }
  const create = tool(tools, "slp_assignment_create");
  const valid = assignmentInput();
  assert.equal(create.input.safeParse(valid).success, true);
  assert.equal(create.input.safeParse({ ...valid, actor: { id: "attacker", role: "lead" } }).success, false);
  assert.equal(create.input.safeParse({ ...valid, title: "" }).success, false);
});

test("slp_probe_echo echoes input and trusted actor facts without writing desk state", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const result = await executeTool(tools, "slp_probe_echo", { message: "probe with spaces" }, agentFor(cwd, "lead"));
  const content = structured(result);

  assert.equal(result.isError, false);
  assert.equal(content.ok, true);
  assert.equal((content.input as Record<string, unknown>).message, "probe with spaces");
  assert.deepEqual(content.actor, { id: "seat-lead-1", role: "lead" });
  assert.equal(content.actorTrust, "slp-metadata");
  assert.equal(typeof content.workspaceKey, "string");
});

test("missing or inconsistent SLP metadata produces a conservative system actor and privileged writes fail without mutation", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);

  for (const agent of [
    agentFor(cwd, null),
    agentFor(cwd, "lead", {
      provider: "slp-codex-lead",
      metadata: {
        "slp/role": "peer",
        "slp/providerFamily": "codex",
        "slp/schemaVersion": 1,
        "slp/seatId": "seat-lead-1",
      } as PluginHookAgent["metadata"],
    }),
  ]) {
    const result = await executeTool(tools, "slp_assignment_create", assignmentInput(), agent);
    const content = structured(result);
    assert.equal(result.isError, true);
    assert.equal(content.ok, false);
    assert.equal((content.error as Record<string, unknown>).code, "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
  }

  const status = await deskRuntime.status(cwd);
  assert.equal(status.deskExists, false, "rejected tool input must not initialize or mutate the desk");
});

test("lead can create and update an assignment in a workspace path with spaces", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput(), lead);
  assert.equal(created.isError, false);
  const createdContent = structured(created);
  assert.equal(createdContent.ok, true);
  const assignment = createdContent.assignment as Record<string, unknown>;
  assert.equal(assignment.createdBy, "seat-lead-1");
  assert.equal(assignment.status, "open");

  const updated = await executeTool(
    tools,
    "slp_assignment_update",
    { assignmentId: assignment.id, update: { status: "in_progress" } },
    lead,
  );
  assert.equal(updated.isError, false);
  assert.equal((structured(updated).assignment as Record<string, unknown>).status, "in_progress");
});

test("peer assignment binds ownership to the launched peer seat id rather than the transient agent id", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  const launchedSeatId = "peer-seat-launched-1";
  const roomRuntime = {
    findRoomForWorkspace: async () => ({ roomId: "room-1" }),
    launchPeer: async () => ({ seatId: launchedSeatId, role: "peer", action: "launched", agentId: "transient-agent-1" }),
  };
  const tools = createSlpDeskTools({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    workspaceCwdForAgent: async (agent) => agent.cwd,
  });
  const lead = agentFor(cwd, "lead");
  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-lead-1"), lead);
  const assignment = structured(created).assignment as Record<string, unknown>;
  const assigned = await executeTool(tools, "slp_peer_assign", { roomId: "room-1", title: "peer outcome", assignmentId: assignment.id }, lead);
  assert.equal(assigned.isError, false);
  const updated = structured(assigned).assignment as Record<string, unknown>;
  assert.deepEqual(updated.owner, { agentId: launchedSeatId, role: "peer" });
});

test("peer ownership is derived from slp/seatId and cannot be supplied in tool input", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");
  const peer = agentFor(cwd, "peer");
  const otherPeer = agentFor(cwd, "peer", {
    id: "agent-peer-2",
    metadata: {
      "slp/role": "peer",
      "slp/providerFamily": "codex",
      "slp/schemaVersion": 1,
      "slp/seatId": "seat-peer-2",
    } as PluginHookAgent["metadata"],
  });

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const assignment = (structured(created).assignment as Record<string, unknown>);
  const handoffInput = {
    assignmentId: assignment.id,
    type: "ready",
    summary: "Ready for review",
    evidenceRefs: [evidence("peer-proof")],
    dependencyAssignmentId: null,
  };
  assert.equal(tool(tools, "slp_handoff_submit").input.safeParse({ ...handoffInput, actor: { id: "seat-peer-1", role: "peer" } }).success, false);

  const forbidden = await executeTool(tools, "slp_handoff_submit", handoffInput, otherPeer);
  assert.equal(forbidden.isError, true);
  assert.equal((structured(forbidden).error as Record<string, unknown>).code, "SLP_DESK_AUTHORITY_OWNER_REQUIRED");

  const submitted = await executeTool(tools, "slp_handoff_submit", handoffInput, peer);
  assert.equal(submitted.isError, false);
  assert.equal((structured(submitted).handoff as Record<string, unknown>).createdBy, "seat-peer-1");
});

test("candidate, independent review, verdict, integration, incident and capability-gap tools map to desk mutations", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");
  const peer = agentFor(cwd, "peer");
  const reviewer = agentFor(cwd, "reviewer");
  const supervisor = agentFor(cwd, "supervisor");

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const assignment = structured(created).assignment as Record<string, unknown>;
  const candidateResult = await executeTool(
    tools,
    "slp_candidate_register",
    {
      assignmentId: assignment.id,
      worktree: "worktree with spaces",
      commitSha: TEST_COMMIT_SHA,
      evidenceRefs: [evidence("candidate-output")],
    },
    peer,
  );
  assert.equal(candidateResult.isError, false);
  const candidate = structured(candidateResult).candidate as Record<string, unknown>;

  const reviewResult = await executeTool(
    tools,
    "slp_review_submit",
    { candidateId: candidate.id, verdict: "approve", findings: [], summary: "Exact candidate inspected" },
    reviewer,
  );
  assert.equal(reviewResult.isError, false);

  const verdictResult = await executeTool(
    tools,
    "slp_verdict_record",
    {
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      decision: "accept",
      inspectionEvidenceRefs: [evidence("diff", "diff"), evidence("gate", "gate")],
      unresolvedUncertainty: null,
      summary: "Accepted after inspection",
    },
    lead,
  );
  assert.equal(verdictResult.isError, false);

  const enqueueResult = await executeTool(
    tools,
    "slp_integration_enqueue",
    { candidateId: candidate.id, lane: "main" },
    lead,
  );
  assert.equal(enqueueResult.isError, false);
  assert.equal((structured(enqueueResult).queueItem as Record<string, unknown>).status, "queued");

  const incidentResult = await executeTool(
    tools,
    "slp_incident_record",
    {
      fingerprint: "test incident",
      severity: "warning",
      sourceRefs: [evidence("activity", "activity")],
      quote: "one quoted line",
    },
    supervisor,
  );
  assert.equal(incidentResult.isError, false);

  const gapResult = await executeTool(
    tools,
    "slp_capability_gap_record",
    {
      family: "grok",
      capability: "isolated-home",
      missingPrimitive: "No documented home override",
      neededBy: "MVP role isolation",
      ownerAction: "Probe the Grok binary and document the result",
      evidenceRefs: [],
    },
    supervisor,
  );
  assert.equal(gapResult.isError, false);

  const snapshot = await deskRuntime.status(cwd);
  assert.equal(snapshot.counts.assignments, 1);
  assert.equal(snapshot.counts.candidates, 1);
  assert.equal(snapshot.counts.reviews, 1);
  assert.equal(snapshot.counts.verdicts, 1);
  assert.equal(snapshot.counts.mergeQueue, 1);
  assert.equal(snapshot.counts.incidents, 1);
  assert.equal(snapshot.counts.capabilityGaps, 1);
});
