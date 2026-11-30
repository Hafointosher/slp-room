import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AgentToolContext, AgentToolDefinition, PluginHookAgent } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpDeskTools } from "../../server/plugin/agent-tools.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { IntegrationAttemptInputSchema } from "../../shared/desk-schema.ts";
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

function errorOf(result: unknown): Record<string, unknown> {
  const content = structured(result);
  assert.equal(content.ok, false);
  return content.error as Record<string, unknown>;
}

function attemptInput(queueItemId: string, status: "running" | "succeeded" | "failed", error: string | null = null) {
  return {
    queueItemId,
    status,
    gateEvidenceRefs: [evidence(`gate-${status}`, "gate")],
    error,
    // FIX-04 linearization contract: succeeded carries the integration commitSha;
    // error outcomes carry the reason. No ambiguous middle state.
    ...(status === "succeeded" ? { commitSha: "a".repeat(40) } : {}),
  };
}

async function createAcceptedQueue(tools: AgentToolDefinition[], cwd: string) {
  const lead = agentFor(cwd, "lead");
  const peer = agentFor(cwd, "peer");
  const reviewer = agentFor(cwd, "reviewer");
  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  assert.equal(created.isError, false, JSON.stringify(structured(created)));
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
  assert.equal(candidateResult.isError, false, JSON.stringify(structured(candidateResult)));
  const candidate = structured(candidateResult).candidate as Record<string, unknown>;

  const reviewResult = await executeTool(
    tools,
    "slp_review_submit",
    { candidateId: candidate.id, verdict: "approve", findings: [], summary: "Exact candidate inspected" },
    reviewer,
  );
  assert.equal(reviewResult.isError, false, JSON.stringify(structured(reviewResult)));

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
  assert.equal(verdictResult.isError, false, JSON.stringify(structured(verdictResult)));

  const enqueueResult = await executeTool(
    tools,
    "slp_integration_enqueue",
    { candidateId: candidate.id, lane: "main" },
    lead,
  );
  assert.equal(enqueueResult.isError, false, JSON.stringify(structured(enqueueResult)));
  const queueItem = structured(enqueueResult).queueItem as Record<string, unknown>;
  return { assignment, candidate, queueItem, lead };
}

test("required SLP desk tools are present with valid snake_case names and strict input schemas", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  assert.deepEqual(
    tools.map((candidate) => candidate.name),
    [
      "slp_desk_status",
      "slp_assignment_list",
      "slp_assignment_get",
      "slp_assignment_create",
      "slp_assignment_update",
      "slp_peer_assign",
      "slp_dispatch_send",
      "slp_handoff_submit",
      "slp_candidate_register",
      "slp_snapshot_compute",
      "slp_review_submit",
      "slp_verdict_record",
      "slp_integration_enqueue",
      "slp_integration_attempt_record",
      "slp_incident_record",
      "slp_incident_transition",
      "slp_capability_gap_record",
      "slp_human_needed_declare",
      "slp_dependency_declare",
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

  // WS6-03: declaration writes are working-seat authority — the mutation-mapping
  // check uses the lead; oversight-role refusal is pinned in the WS6-03 closure tests.
  const incidentResult = await executeTool(
    tools,
    "slp_incident_record",
    {
      fingerprint: "test incident",
      severity: "warning",
      sourceRefs: [evidence("activity", "activity")],
      quote: "one quoted line",
    },
    lead,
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
    lead,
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

test("slp_integration_attempt_record reuses the shared schema and strictly rejects actor or authority extras", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const attemptTool = tool(tools, "slp_integration_attempt_record");
  const valid = attemptInput("merge-queue-item-001", "running");

  assert.equal(attemptTool.input, IntegrationAttemptInputSchema);
  assert.equal(attemptTool.input.safeParse(valid).success, true);
  assert.equal(attemptTool.input.safeParse({ ...valid, actor: { id: "seat-lead-1", role: "lead" } }).success, false);
  assert.equal(attemptTool.input.safeParse({ ...valid, authority: "lead" }).success, false);
});

test("slp_integration_attempt_record rejects non-lead or untrusted actors without mutation", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);
  const { queueItem } = await createAcceptedQueue(tools, cwd);
  const before = await (await deskRuntime.open(cwd)).getSnapshot();
  const inconsistent = agentFor(cwd, "lead", {
    provider: "slp-codex-lead",
    metadata: {
      "slp/role": "peer",
      "slp/providerFamily": "codex",
      "slp/schemaVersion": 1,
      "slp/seatId": "seat-inconsistent-1",
    } as PluginHookAgent["metadata"],
  });
  const callers = [
    agentFor(cwd, "peer"),
    agentFor(cwd, "reviewer"),
    agentFor(cwd, "supervisor"),
    agentFor(cwd, "watcher"),
    agentFor(cwd, null),
    inconsistent,
  ];

  for (const caller of callers) {
    const result = await executeTool(tools, "slp_integration_attempt_record", attemptInput(queueItem.id as string, "running"), caller);
    assert.equal(result.isError, true, caller.provider);
    assert.equal(errorOf(result).code, "SLP_DESK_AUTHORITY_LEAD_REQUIRED", caller.provider);
  }

  const after = await (await deskRuntime.open(cwd)).getSnapshot();
  assert.equal(after.lastSequence, before.lastSequence);
  assert.equal(Object.keys(after.integrationAttempts).length, 0);
});

test("slp_integration_attempt_record reports a controlled error for a nonexistent queue item", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);

  const result = await executeTool(
    tools,
    "slp_integration_attempt_record",
    attemptInput("merge-queue-item-missing", "failed", "missing queue item"),
    agentFor(cwd, "lead"),
  );
  assert.equal(result.isError, true);
  assert.equal(errorOf(result).code, "SLP_DESK_QUEUE_ITEM_NOT_FOUND");
});

test("trusted lead records running then succeeded with structured-only output and integrated assignment", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);
  const { assignment, queueItem, lead } = await createAcceptedQueue(tools, cwd);

  const running = await executeTool(tools, "slp_integration_attempt_record", attemptInput(queueItem.id as string, "running"), lead);
  assert.equal(running.isError, false, JSON.stringify(structured(running)));
  assert.equal((running as { text?: unknown }).text, undefined);
  const runningContent = structured(running);
  assert.equal((runningContent.attempt as Record<string, unknown>).status, "running");
  assert.equal((runningContent.attempt as Record<string, unknown>).finishedAt, null);
  assert.equal((runningContent.queueItem as Record<string, unknown>).status, "running");
  assert.deepEqual(runningContent.actor, { id: "seat-lead-1", role: "lead" });
  assert.equal(runningContent.actorTrust, "slp-metadata");

  const succeeded = await executeTool(tools, "slp_integration_attempt_record", attemptInput(queueItem.id as string, "succeeded"), lead);
  assert.equal(succeeded.isError, false, JSON.stringify(structured(succeeded)));
  assert.equal((succeeded as { text?: unknown }).text, undefined);
  const succeededContent = structured(succeeded);
  assert.equal((succeededContent.attempt as Record<string, unknown>).status, "succeeded");
  assert.equal((succeededContent.attempt as Record<string, unknown>).attemptNumber, 2);
  assert.equal((succeededContent.queueItem as Record<string, unknown>).status, "completed");

  const snapshot = await (await deskRuntime.open(cwd)).getSnapshot();
  assert.equal(snapshot.assignments[assignment.id as string]?.status, "integrated");
});

test("terminal failed integration attempt maps the queue item to failed", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const { queueItem, lead } = await createAcceptedQueue(tools, cwd);

  const result = await executeTool(
    tools,
    "slp_integration_attempt_record",
    attemptInput(queueItem.id as string, "failed", "gate failed"),
    lead,
  );
  assert.equal(result.isError, false, JSON.stringify(structured(result)));
  assert.equal((result as { text?: unknown }).text, undefined);
  const content = structured(result);
  assert.equal((content.attempt as Record<string, unknown>).status, "failed");
  assert.equal((content.attempt as Record<string, unknown>).error, "gate failed");
  assert.equal((content.queueItem as Record<string, unknown>).status, "failed");
});

test("slp_incident_transition is tool-exercisable with provenance; peers are refused (acceptance 4)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");
  const peer = agentFor(cwd, "peer");

  const recorded = await executeTool(
    tools,
    "slp_incident_record",
    {
      fingerprint: "integration-attempt-tool-missing",
      severity: "warning",
      sourceRefs: [evidence("register-entry")],
      quote: "integration attempts could not be recorded before the machinery existed",
    },
    lead,
  );
  assert.equal(recorded.isError, false, JSON.stringify(structured(recorded)));
  const incident = structured(recorded).incident as Record<string, unknown>;
  assert.equal(incident.state, "open");

  // Peer authority is refused — lifecycle transitions are Lead/system truth.
  const forbidden = await executeTool(
    tools,
    "slp_incident_transition",
    { incidentId: incident.id, to: "resolved", reason: "peer attempt", evidenceRefs: [] },
    peer,
  );
  assert.equal(forbidden.isError, true);

  const resolved = await executeTool(
    tools,
    "slp_incident_transition",
    {
      incidentId: incident.id,
      to: "resolved",
      reason: "machinery shipped; closure evidence attached",
      evidenceRefs: [evidence("closure-evidence", "test")],
    },
    lead,
  );
  assert.equal(resolved.isError, false, JSON.stringify(structured(resolved)));
  const transitioned = structured(resolved).incident as Record<string, unknown>;
  assert.equal(transitioned.state, "resolved");

  // Terminal: a post-resolution transition is refused through the tool surface.
  const postTerminal = await executeTool(
    tools,
    "slp_incident_transition",
    { incidentId: incident.id, to: "open", reason: "reopen attempt", evidenceRefs: [] },
    lead,
  );
  assert.equal(postTerminal.isError, true);
});

// FIX-05 KI-16h implementable slice: evidence verification hardening under
// honest-but-confused assumptions. Zero-evidence attestation is impossible, and
// a sha256 claim is artifact-BINDING — the artifact must exist inside the
// candidate worktree and hash-match. sha256-less refs remain self-report by
// documented residual (adversarial forgery resistance is parked KI-16e).
test("candidate registration rejects zero evidence refs — zero-verification attestation is impossible (KI-16h)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const assignment = structured(created).assignment as Record<string, unknown>;

  const result = await executeTool(
    tools,
    "slp_candidate_register",
    {
      assignmentId: assignment.id,
      worktree: "worktree with spaces",
      commitSha: TEST_COMMIT_SHA,
      evidenceRefs: [],
    },
    lead,
  );
  assert.equal(result.isError, true, "zero-evidence candidate registration must refuse");
});

test("reviewer authority envelope is enforced at the tool boundary in both directions (FIX-07, KI-16g)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");
  const peer = agentFor(cwd, "peer");
  const reviewer = agentFor(cwd, "reviewer");

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const assignment = structured(created).assignment as Record<string, unknown>;
  const candidateResult = await executeTool(
    tools,
    "slp_candidate_register",
    {
      assignmentId: assignment.id,
      worktree: "worktree",
      commitSha: TEST_COMMIT_SHA,
      evidenceRefs: [evidence("candidate-output")],
    },
    peer,
  );
  const candidate = structured(candidateResult).candidate as Record<string, unknown>;
  const before = await (await deskRuntime.open(cwd)).getSnapshot();

  // POSITIVE direction — non-vacuous: the reviewer actor derived from creation
  // metadata is accepted for review submission on a candidate it did not write.
  const reviewResult = await executeTool(
    tools,
    "slp_review_submit",
    { candidateId: candidate.id, verdict: "approve", findings: [], summary: "Exact candidate inspected" },
    reviewer,
  );
  assert.equal(reviewResult.isError, false, JSON.stringify(structured(reviewResult)));
  const reviewContent = structured(reviewResult);
  assert.deepEqual(reviewContent.actor, { id: "seat-reviewer-1", role: "reviewer" });
  assert.equal(reviewContent.actorTrust, "slp-metadata");

  // NEGATIVE directions — every non-review mutation typed-refused, zero bytes mutated.
  const verdictResult = await executeTool(
    tools,
    "slp_verdict_record",
    {
      candidateId: candidate.id,
      candidateRevision: candidate.revision,
      decision: "accept",
      inspectionEvidenceRefs: [evidence("diff", "diff")],
      unresolvedUncertainty: null,
      summary: "Reviewer overreach attempt",
    },
    reviewer,
  );
  assert.equal(verdictResult.isError, true);
  assert.equal(errorOf(verdictResult).code, "SLP_DESK_AUTHORITY_LEAD_REQUIRED");

  const createResult = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), reviewer);
  assert.equal(createResult.isError, true);
  assert.equal(errorOf(createResult).code, "SLP_DESK_AUTHORITY_LEAD_REQUIRED");

  const implementResult = await executeTool(
    tools,
    "slp_candidate_register",
    {
      assignmentId: assignment.id,
      worktree: "worktree",
      commitSha: TEST_COMMIT_SHA,
      evidenceRefs: [evidence("reviewer-implementation-attempt")],
    },
    reviewer,
  );
  assert.equal(implementResult.isError, true);
  assert.equal(errorOf(implementResult).code, "SLP_DESK_AUTHORITY_OWNER_REQUIRED");

  const handoffResult = await executeTool(
    tools,
    "slp_handoff_submit",
    {
      assignmentId: assignment.id,
      type: "ready",
      candidateId: candidate.id,
      summary: "Reviewer overreach attempt",
      evidenceRefs: [evidence("reviewer-handoff-attempt")],
    },
    reviewer,
  );
  assert.equal(handoffResult.isError, true);
  assert.equal(errorOf(handoffResult).code, "SLP_DESK_AUTHORITY_PEER_REQUIRED");

  const enqueueResult = await executeTool(
    tools,
    "slp_integration_enqueue",
    { candidateId: candidate.id, lane: "main" },
    reviewer,
  );
  assert.equal(enqueueResult.isError, true);
  assert.equal(errorOf(enqueueResult).code, "SLP_DESK_AUTHORITY_LEAD_REQUIRED");

  // Non-vacuity pin: exactly one mutation landed (the review) — the four
  // refusals mutated nothing.
  const after = await (await deskRuntime.open(cwd)).getSnapshot();
  assert.equal(after.lastSequence, (before.lastSequence as number) + 1);
  const status = await deskRuntime.status(cwd);
  assert.equal(status.counts.reviews, 1);
  assert.equal(status.counts.verdicts, 0);
  assert.equal(status.counts.candidates, 1);
});

test("slp/reviewerFor creation metadata is a truthful end-to-end write path: bound peer review accepted, unbound rejected (FIX-07)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");
  const implementingPeer = agentFor(cwd, "peer");

  const createdBound = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const boundAssignment = structured(createdBound).assignment as Record<string, unknown>;
  const createdUnbound = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const unboundAssignment = structured(createdUnbound).assignment as Record<string, unknown>;

  async function registerCandidate(assignmentId: unknown) {
    const result = await executeTool(
      tools,
      "slp_candidate_register",
      {
        assignmentId,
        worktree: "worktree",
        commitSha: TEST_COMMIT_SHA,
        evidenceRefs: [evidence("candidate-output")],
      },
      implementingPeer,
    );
    assert.equal(result.isError, false, JSON.stringify(structured(result)));
    return structured(result).candidate as Record<string, unknown>;
  }
  const boundCandidate = await registerCandidate(boundAssignment.id);
  const unboundCandidate = await registerCandidate(unboundAssignment.id);

  // The write path under test: creation-time metadata carrying the review
  // authority binding, exactly as a deliberate operator spawn supplies it.
  const reviewingPeer = agentFor(cwd, "peer", {
    id: "agent-peer-reviewer-1",
    metadata: {
      "slp/role": "peer",
      "slp/providerFamily": "codex",
      "slp/schemaVersion": 1,
      "slp/seatId": "seat-peer-reviewer-1",
      "slp/reviewerFor": [boundAssignment.id],
    } as PluginHookAgent["metadata"],
  });

  // Bound: accepted — the metadata write flows through deriveDeskActor into
  // real authority at the enforcement boundary.
  const boundReview = await executeTool(
    tools,
    "slp_review_submit",
    { candidateId: boundCandidate.id, verdict: "approve", findings: [], summary: "Bound review" },
    reviewingPeer,
  );
  assert.equal(boundReview.isError, false, JSON.stringify(structured(boundReview)));

  // Unbound: typed refusal — the authority is scoped, not blanket.
  const unboundReview = await executeTool(
    tools,
    "slp_review_submit",
    { candidateId: unboundCandidate.id, verdict: "approve", findings: [], summary: "Unbound overreach" },
    reviewingPeer,
  );
  assert.equal(unboundReview.isError, true);
  assert.equal(errorOf(unboundReview).code, "SLP_DESK_AUTHORITY_REVIEWER_REQUIRED");

  // A peer with NO reviewerFor metadata is refused even for the first candidate —
  // the write path is load-bearing, not decorative. Distinct seat: this peer did
  // not write the candidate, so reviewerFor is the only authority question.
  const plainPeer = agentFor(cwd, "peer", {
    id: "agent-peer-plain-1",
    metadata: {
      "slp/role": "peer",
      "slp/providerFamily": "codex",
      "slp/schemaVersion": 1,
      "slp/seatId": "seat-peer-plain-1",
    } as PluginHookAgent["metadata"],
  });
  const plainAttempt = await executeTool(
    tools,
    "slp_review_submit",
    { candidateId: boundCandidate.id, verdict: "approve", findings: [], summary: "No authority" },
    plainPeer,
  );
  assert.equal(plainAttempt.isError, true);
  assert.equal(errorOf(plainAttempt).code, "SLP_DESK_AUTHORITY_REVIEWER_REQUIRED");

  // Non-vacuity pin: exactly one of three review attempts landed.
  const finalStatus = await deskRuntime.status(cwd);
  assert.equal(finalStatus.counts.reviews, 1);
});

test("candidate registration artifact binding: sha256 claims verify against real worktree files (KI-16h)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput("seat-peer-1"), lead);
  const assignment = structured(created).assignment as Record<string, unknown>;

  // A real artifact inside the worktree (the workspace itself plays the worktree).
  const artifactContent = "gate output: 570/570 passed\n";
  await writeFile(join(cwd, "gate-output.txt"), artifactContent, "utf8");
  const correctSha = createHash("sha256").update(artifactContent, "utf8").digest("hex");

  const base = {
    assignmentId: assignment.id as string,
    worktree: cwd,
    commitSha: TEST_COMMIT_SHA,
  };

  // Correct binding is accepted — verification passes silently when truth matches.
  const honest = await executeTool(
    tools,
    "slp_candidate_register",
    { ...base, evidenceRefs: [{ kind: "test", ref: "gate-output.txt", sha256: correctSha }] },
    lead,
  );
  assert.equal(honest.isError, false, `honest binding must register: ${JSON.stringify(structured(honest))}`);

  // Hash mismatch is the honest-confusion catch: wrong artifact, stale copy,
  // transposed digits — rejected with explanation.
  const mismatch = await executeTool(
    tools,
    "slp_candidate_register",
    { ...base, evidenceRefs: [{ kind: "test", ref: "gate-output.txt", sha256: "0".repeat(64) }] },
    lead,
  );
  assert.equal(mismatch.isError, true, "sha256 mismatch must refuse");

  // Missing artifact: the claim references nothing that exists — rejected.
  const missing = await executeTool(
    tools,
    "slp_candidate_register",
    { ...base, evidenceRefs: [{ kind: "test", ref: "never-existed.txt", sha256: correctSha }] },
    lead,
  );
  assert.equal(missing.isError, true, "sha256 against a missing artifact must refuse");

  // sha256-less refs remain self-report by documented residual — no false
  // rejection of legitimate label-style evidence.
  const selfReport = await executeTool(
    tools,
    "slp_candidate_register",
    { ...base, evidenceRefs: [{ kind: "test", ref: "npm test output tail reviewed inline" }] },
    lead,
  );
  assert.equal(selfReport.isError, false, "sha256-less self-report stays accepted within the documented residual");
});

// ---------------------------------------------------------------------------
// SLP-UX-16 revision: bind-failure compensation pin (verdict-89461914 answer)
// ---------------------------------------------------------------------------

test("UX-16 slp_peer_assign bind failure surfaces typed actionable error — never silent stranding, never false success", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  const launchedSeatId = "peer-seat-bindfail-1";
  const roomRuntime = {
    findRoomForWorkspace: async () => ({ roomId: "room-1" }),
    launchPeer: async () => ({ seatId: launchedSeatId, role: "peer", action: "launched", agentId: "transient-agent-bindfail" }),
  };
  const tools = createSlpDeskTools({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    workspaceCwdForAgent: async (agent) => agent.cwd,
  });
  const lead = agentFor(cwd, "lead");
  // A nonexistent assignment id makes the bind fail AFTER the launch succeeds —
  // exactly the stranded-peer window the compensation exists for.
  const result = await executeTool(tools, "slp_peer_assign", { roomId: "room-1", title: "bind failure probe", assignmentId: "assignment-nonexistent-000" }, lead);
  const content = structured(result);
  assert.equal(result.isError, true, "bind failure is never reported as success");
  assert.equal(content.ok, false);
  const error = content.error as Record<string, unknown>;
  assert.equal(error.code, "SLP_PEER_ASSIGN_BIND_FAILED", "the compensation carries its exact typed code");
  const message = String(error.message ?? "");
  assert.ok(message.includes("transient-agent-bindfail"), "the launched peer agentId survives actionably in the error");
  assert.ok(message.includes(launchedSeatId), "the peer seatId survives actionably");
  assert.ok(message.includes("room-1"), "the roomId survives actionably");
  assert.ok(message.includes("rebind"), "operator guidance rides the error — recovery is named, not abandoned");
});

// ---------------------------------------------------------------------------
// SLP-CW-01: assignment read surface — get + list projection pins
// ---------------------------------------------------------------------------

test("slp_assignment_get returns the exact assignment object, refuses unknown ids typed, and never mutates (CW-01)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");

  // Exactly-once inventory pin: the tool exists and is not duplicated.
  assert.equal(tools.filter((candidate) => candidate.name === "slp_assignment_get").length, 1);

  // Strict input: exactly assignmentId — actor injection and unknown keys schema-refused.
  const getTool = tool(tools, "slp_assignment_get");
  assert.equal(getTool.input.safeParse({ assignmentId: "assignment-x" }).success, true);
  assert.equal(getTool.input.safeParse({}).success, false);
  assert.equal(getTool.input.safeParse({ assignmentId: "" }).success, false);
  assert.equal(getTool.input.safeParse({ assignmentId: "assignment-x", actor: { id: "attacker", role: "lead" } }).success, false);
  assert.equal(getTool.input.safeParse({ assignmentId: "assignment-x", projection: "summary" }).success, false);

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput(), lead);
  assert.equal(created.isError, false);
  const assignment = structured(created).assignment as Record<string, unknown>;
  const sequenceBefore = (await deskRuntime.status(cwd)).lastSequence;

  const found = await executeTool(tools, "slp_assignment_get", { assignmentId: assignment.id as string }, lead);
  assert.equal(found.isError, false, JSON.stringify(structured(found)));
  const foundContent = structured(found);
  assert.equal(foundContent.ok, true);
  assert.deepEqual(foundContent.assignment, assignment, "the returned object is the exact assignment object, not a projection or subset");

  const missing = await executeTool(tools, "slp_assignment_get", { assignmentId: "assignment-does-not-exist" }, lead);
  assert.equal(missing.isError, true);
  const missingContent = structured(missing);
  assert.equal(missingContent.ok, false);
  assert.equal((missingContent.error as Record<string, unknown>).code, "SLP_DESK_ASSIGNMENT_NOT_FOUND");

  // Reads never mutate: sequence unchanged after both the hit and the miss.
  const sequenceAfter = (await deskRuntime.status(cwd)).lastSequence;
  assert.equal(sequenceAfter, sequenceBefore, "a read must never advance the desk sequence");
});

test("slp_assignment_list defaults to full projection and supports the exact-key summary projection (CW-01)", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeTools(t, cwd);
  const lead = agentFor(cwd, "lead");

  // Strict input: optional projection enum only — invalid projections schema-refused.
  const listTool = tool(tools, "slp_assignment_list");
  assert.equal(listTool.input.safeParse({}).success, true);
  assert.equal(listTool.input.safeParse({ projection: "full" }).success, true);
  assert.equal(listTool.input.safeParse({ projection: "summary" }).success, true);
  assert.equal(listTool.input.safeParse({ projection: "bogus" }).success, false);
  assert.equal(listTool.input.safeParse({ projection: "FULL" }).success, false);
  assert.equal(listTool.input.safeParse({ actor: { id: "attacker", role: "lead" } }).success, false);
  assert.equal(listTool.input.safeParse({ projection: "full", extra: 1 }).success, false);

  const created = await executeTool(tools, "slp_assignment_create", assignmentInput(), lead);
  assert.equal(created.isError, false);
  const assignment = structured(created).assignment as Record<string, unknown>;

  // Backward compatibility: {} returns the full projection exactly as before.
  const defaulted = await executeTool(tools, "slp_assignment_list", {}, lead);
  assert.equal(defaulted.isError, false, JSON.stringify(structured(defaulted)));
  const fullList = structured(defaulted).assignments as Array<Record<string, unknown>>;
  assert.equal(fullList.length, 1);
  assert.deepEqual(fullList[0], assignment, "default projection is the unchanged full assignment object");
  for (const key of ["goal", "acceptance", "scope", "schemaVersion", "createdBy"]) {
    assert.equal(key in fullList[0]!, true, `full projection keeps ${key}`);
  }

  const explicitFull = await executeTool(tools, "slp_assignment_list", { projection: "full" }, lead);
  assert.equal(explicitFull.isError, false);
  assert.deepEqual((structured(explicitFull).assignments as Array<Record<string, unknown>>)[0], assignment);

  // Summary: exactly the nine contract keys — nothing more, nothing less.
  const summarized = await executeTool(tools, "slp_assignment_list", { projection: "summary" }, lead);
  assert.equal(summarized.isError, false, JSON.stringify(structured(summarized)));
  const summaryList = structured(summarized).assignments as Array<Record<string, unknown>>;
  assert.equal(summaryList.length, 1);
  const entry = summaryList[0]!;
  assert.deepEqual(
    Object.keys(entry).sort(),
    ["candidateRev", "createdAt", "dependencies", "id", "owner", "revision", "status", "title", "updatedAt"],
    "summary projection is exactly the nine contract keys",
  );
  assert.equal(entry.id, assignment.id);
  assert.equal(entry.title, assignment.title);
  assert.equal(entry.status, assignment.status);
  assert.equal(entry.revision, assignment.revision);
  assert.deepEqual(entry.owner, assignment.owner);
  assert.deepEqual(entry.dependencies, assignment.dependencies);
  for (const omitted of ["goal", "acceptance", "scope", "schemaVersion", "createdBy"]) {
    assert.equal(omitted in entry, false, `summary omits ${omitted}`);
  }
});


// ---------------------------------------------------------------------------
// SLP-WS4-02a: slp_dispatch_send - the room-mediated dispatch wrapper tool
// ---------------------------------------------------------------------------

function dispatchRoom(seatOverrides: Record<string, unknown> = {}) {
  return {
    roomId: "room-1",
    workspaceId: "workspace-1",
    seats: {
      "seat-lead-1": { seatId: "seat-lead-1", agentId: "agent-lead-1", status: "live" },
      "seat-supervisor-1": { seatId: "seat-supervisor-1", agentId: "agent-supervisor-1", status: "live" },
      "seat-peer-1": { seatId: "seat-peer-1", agentId: "agent-peer-live-1", status: "live" },
      ...seatOverrides,
    },
  } as never;
}

function fakeDispatchPaseo() {
  const sends: { agentId: string; text: string; options?: unknown }[] = [];
  const paseo = {
    agents: {
      ref: (id: string) => ({
        send: async (text: string, options?: unknown) => {
          sends.push({ agentId: id, text, options });
        },
      }),
    },
  };
  return { sends, paseo };
}

async function makeDispatchTools(t: Parameters<typeof makeTempWorkspace>[0], cwd: string, room: unknown) {
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => room };
  const tools = createSlpDeskTools({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    workspaceCwdForAgent: async (agent) => agent.cwd,
  });
  return { deskRuntime, tools };
}

async function executeDispatch(tools: AgentToolDefinition[], input: unknown, agent: PluginHookAgent, paseo: unknown) {
  const context = { agent, paseo, signal: new AbortController().signal } as unknown as AgentToolContext;
  return await tool(tools, "slp_dispatch_send").execute(input, context);
}

async function expectationFileExists(deskRuntime: DeskRuntime, cwd: string): Promise<boolean> {
  try {
    await (await import("node:fs/promises")).readFile(join(deskRuntime.deskDirFor(cwd), "dispatch-expectations.json"));
    return true;
  } catch {
    return false;
  }
}

test("WS4-02a slp_dispatch_send strict schema: exactly recipient seat, text and bounded metadata - never caller messageId, behavior or steer", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeDispatchTools(t, cwd, dispatchRoom());
  const dispatchTool = tool(tools, "slp_dispatch_send");
  const valid = { recipientSeat: "seat-peer-1", text: "implement x" };
  assert.equal(dispatchTool.input.safeParse(valid).success, true);
  assert.equal(dispatchTool.input.safeParse({ ...valid, metadata: { trace: "t-1" } }).success, true);
  for (const forbidden of [
    { ...valid, messageId: "caller-controlled" },
    { ...valid, activeTurnBehavior: "steer" },
    { ...valid, steer: true },
    { ...valid, actor: { id: "seat-lead-1", role: "lead" } },
    { ...valid, text: "" },
    { ...valid, metadata: { a: "1", b: "2", c: "3", d: "4", e: "5", f: "6", g: "7", h: "8", i: "9" } },
  ]) {
    assert.equal(dispatchTool.input.safeParse(forbidden).success, false, JSON.stringify(forbidden).slice(0, 120));
  }
});

test("WS4-02a dispatch authority: lead and supervisor only - every other actor typed-refuses with zero side effects", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { deskRuntime, tools } = await makeDispatchTools(t, cwd, dispatchRoom());
  const { sends, paseo } = fakeDispatchPaseo();
  const input = { recipientSeat: "seat-peer-1", text: "implement x" };
  for (const caller of [agentFor(cwd, "peer"), agentFor(cwd, "watcher"), agentFor(cwd, "reviewer"), agentFor(cwd, null)]) {
    const result = await executeDispatch(tools, input, caller, paseo);
    assert.equal(result.isError, true, caller.provider);
    assert.equal(errorOf(result).code, "SLP_DISPATCH_AUTHORITY_LEAD_OR_SUPERVISOR_REQUIRED", caller.provider);
  }
  assert.equal(sends.length, 0, "no send for refused actors");
  assert.equal(await expectationFileExists(deskRuntime, cwd), false, "no expectation record for refused actors - zero side effects");
});

test("WS4-02a dispatch admission: wrapper-generated messageId, live seat resolution, exact queue semantics, admission-only result language", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { deskRuntime, tools } = await makeDispatchTools(t, cwd, dispatchRoom());
  const { sends, paseo } = fakeDispatchPaseo();
  const result = await executeDispatch(tools, { recipientSeat: "seat-peer-1", text: "implement x", metadata: { trace: "t-1" } }, agentFor(cwd, "lead"), paseo);
  assert.equal(result.isError, false, JSON.stringify(structured(result)));
  const content = structured(result);
  assert.equal(content.ok, true);
  assert.equal(content.admissionOnly, true, "the result is explicitly admission-only");
  assert.equal(typeof content.messageId, "string");
  assert.equal(typeof content.expectationId, "string");
  assert.equal(content.recipientSeat, "seat-peer-1");
  assert.equal(content.recipientAgentId, "agent-peer-live-1", "recipient resolved through durable room state to the live platform agent");
  assert.match(result.text ?? "", /admission only, never delivery or pickup/);
  assert.equal(sends.length, 1, "exactly one send");
  assert.equal(sends[0]!.agentId, "agent-peer-live-1");
  assert.deepEqual(
    sends[0]!.options,
    { sourceAgentId: "agent-lead-1", messageId: content.messageId, activeTurnBehavior: "queue" },
    "send carries the wrapper-generated messageId, the live sender agent as source and explicit queue semantics",
  );
  const expectationText = await (await import("node:fs/promises")).readFile(join(deskRuntime.deskDirFor(cwd), "dispatch-expectations.json"), "utf8");
  const file = JSON.parse(expectationText) as { expectations: Array<Record<string, unknown>> };
  assert.equal(file.expectations.length, 1);
  assert.equal(file.expectations[0]!.state, "admitted");
  assert.equal(file.expectations[0]!.messageId, content.messageId);
  assert.deepEqual(file.expectations[0]!.metadata, { trace: "t-1" });
});

test("WS4-02a supervisor may dispatch as well", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeDispatchTools(t, cwd, dispatchRoom());
  const { sends, paseo } = fakeDispatchPaseo();
  const result = await executeDispatch(tools, { recipientSeat: "seat-peer-1", text: "verify the sweep" }, agentFor(cwd, "supervisor"), paseo);
  assert.equal(result.isError, false, JSON.stringify(structured(result)));
  assert.equal(sends.length, 1);
  assert.equal((sends[0]!.options as { sourceAgentId?: unknown }).sourceAgentId, "agent-supervisor-1");
});

test("WS4-02a dispatch typed-refuses non-live or unknown recipient seats before any send", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deadRoom = dispatchRoom({ "seat-peer-1": { seatId: "seat-peer-1", agentId: "agent-peer-live-1", status: "dead" } });
  const { deskRuntime, tools } = await makeDispatchTools(t, cwd, deadRoom);
  const { sends, paseo } = fakeDispatchPaseo();
  const dead = await executeDispatch(tools, { recipientSeat: "seat-peer-1", text: "x" }, agentFor(cwd, "lead"), paseo);
  assert.equal(dead.isError, true);
  assert.equal(errorOf(dead).code, "SLP_DISPATCH_RECIPIENT_SEAT_UNAVAILABLE");
  const unknown = await executeDispatch(tools, { recipientSeat: "seat-ghost-9", text: "x" }, agentFor(cwd, "lead"), paseo);
  assert.equal(unknown.isError, true);
  assert.equal(errorOf(unknown).code, "SLP_DISPATCH_RECIPIENT_SEAT_UNAVAILABLE");
  assert.equal(sends.length, 0, "zero sends when resolution fails");
  assert.equal(await expectationFileExists(deskRuntime, cwd), false, "zero expectation records when resolution fails");
});

test("WS4-02a dispatch refuses when no room exists for the workspace", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools } = await makeDispatchTools(t, cwd, null);
  const { sends, paseo } = fakeDispatchPaseo();
  const result = await executeDispatch(tools, { recipientSeat: "seat-peer-1", text: "x" }, agentFor(cwd, "lead"), paseo);
  assert.equal(result.isError, true);
  assert.equal(errorOf(result).code, "SLP_ROOM_NOT_FOUND");
  assert.equal(sends.length, 0);
});

const WS603_DECLARATION_WRITES: ReadonlyArray<{ name: string; input: () => Record<string, unknown> }> = [
  {
    name: "slp_incident_record",
    input: () => ({ fingerprint: "fp-ws603-negative", severity: "warning", sourceRefs: [evidence("ref-incident")], quote: "verbatim evidence quote" }),
  },
  {
    name: "slp_capability_gap_record",
    input: () => ({
      family: "codex",
      capability: "missing capability",
      missingPrimitive: "missing primitive",
      neededBy: "the room",
      ownerAction: "owner action",
      evidenceRefs: [evidence("ref-gap")],
    }),
  },
  {
    name: "slp_human_needed_declare",
    input: () => ({ summary: "human needed summary", evidenceRefs: [evidence("ref-human")] }),
  },
  {
    name: "slp_dependency_declare",
    input: () => ({ summary: "dependency summary", evidenceRefs: [evidence("ref-dep")], dependencyAssignmentId: null }),
  },
];

test("WS6-03 authority closure: oversight and reviewer roles are typed-refused from declaration writes without mutation", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { tools, deskRuntime } = await makeTools(t, cwd);

  for (const role of ["watcher", "supervisor", "reviewer"]) {
    for (const write of WS603_DECLARATION_WRITES) {
      const result = await executeTool(tools, write.name, write.input(), agentFor(cwd, role));
      const content = structured(result);
      assert.equal(result.isError, true, `${role} must be refused from ${write.name}`);
      assert.equal(
        (content.error as Record<string, unknown>).code,
        "SLP_DESK_AUTHORITY_WORKING_SEAT_REQUIRED",
        `${role} ${write.name} refusal is typed`,
      );
    }
  }

  const status = await deskRuntime.status(cwd);
  assert.equal(status.deskExists, false, "refused declaration writes must not initialize or mutate the desk");
});

test("WS6-03 authority closure: lead and peer working seats can record declarations", async (t) => {
  for (const role of ["lead", "peer"]) {
    const cwd = await makeTempWorkspace(t);
    const { tools } = await makeTools(t, cwd);
    for (const write of WS603_DECLARATION_WRITES) {
      const result = await executeTool(tools, write.name, write.input(), agentFor(cwd, role));
      assert.equal(result.isError, false, `${role} may invoke ${write.name}: ${JSON.stringify(structured(result))}`);
    }
  }
});
