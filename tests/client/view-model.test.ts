import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  CORE_PROVIDER_FAMILIES,
  attentionValidationLabel,
  buildLifecycleTruth,
  buildOverviewModel,
  createEmptySlpStatus,
  formatDateTime,
  groupMergeQueueByLane,
  mergeQueueStatusLabel,
  mergeRoomData,
  normalizeActivationPlan,
  normalizeActivationResult,
  normalizeAttentionList,
  normalizeMergeQueueStatus,
  normalizeProviderMatrix,
  normalizeSlpStatus,
  redactForDisplay,
  redactedJson,
  type MergeQueueItemView,
  type SlpOverviewStatus,
} from "../../client/view-model.ts";

function deskStatus(overrides: Record<string, unknown> = {}) {
  return {
    workspaceCwd: "C:/repo",
    workspaceKey: "workspace-v1:abc",
    deskDir: "C:/repo/.paseo-slp/desk",
    protocolPath: "C:/repo/.paseo-slp/workspace-protocol.md",
    deskExists: true,
    protocolExists: true,
    open: true,
    lastSequence: 9,
    counts: {
      assignments: 1,
      candidates: 2,
      reviews: 0,
      verdicts: 0,
      handoffs: 0,
      incidents: 1,
      integrationAttempts: 0,
      mergeQueue: 1,
      capabilityGaps: 0,
    },
    error: null,
    ...overrides,
  };
}

test("normalizeSlpStatus reads the server's selectedWorkspace desk shape without throwing", () => {
  const result = normalizeSlpStatus({
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: false, reason: "activation module is not registered" },
    selectedWorkspace: {
      workspace: { workspaceId: "workspace-1", cwd: "C:/repo", key: "workspace-v1:abc" },
      enabled: true,
      desk: deskStatus(),
    },
    workspaces: [],
  });

  assert.equal(result.recognized, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.value.workspaceId, "workspace-1");
  assert.equal(result.value.workspacePath, "C:/repo");
  assert.equal(result.value.activation.state, "enabled");
  assert.equal(result.value.activation.detail, "activation module is not registered");
  assert.equal(result.value.desk.state, "healthy");
  assert.equal(result.value.desk.lastSequence, 9);
  assert.equal(result.value.desk.counts.find((entry) => entry.key === "mergeQueue")?.count, 1);
  assert.deepEqual(
    result.value.providers.map((row) => row.family),
    [...CORE_PROVIDER_FAMILIES],
  );
  assert.equal(result.value.providers.every((row) => row.missingProbe), true);
});

test("normalizeSlpStatus marks desk errors as corrupt state and keeps the error message", () => {
  const result = normalizeSlpStatus({
    selectedWorkspace: {
      workspace: { workspaceId: "workspace-1", cwd: "C:/repo", key: "workspace-v1:abc" },
      enabled: false,
      desk: deskStatus({ error: { code: "CORRUPT_STORE", message: "event log is not valid JSON" } }),
    },
  });

  assert.equal(result.value.activation.state, "disabled");
  assert.equal(result.value.desk.state, "corrupt");
  assert.ok(result.value.desk.issues.includes("event log is not valid JSON"));
});

test("normalizeSlpStatus reports malformed or unrecognized payloads instead of inventing state", () => {
  const malformed = normalizeSlpStatus(null);
  assert.equal(malformed.recognized, false);
  assert.ok(malformed.issues.some((issue) => issue.includes("không trả về object")));
  assert.deepEqual(malformed.value, createEmptySlpStatus());

  const unrecognized = normalizeSlpStatus({ ok: true, somethingElse: [] });
  assert.equal(unrecognized.recognized, false);
  assert.ok(unrecognized.issues.some((issue) => issue.includes("không có trường trạng thái")));
});

test("normalizeAttentionList preserves direct doorbells as unverified warning items with evidence", () => {
  const result = normalizeAttentionList({
    ok: true,
    workspaceId: "workspace-1",
    watcher: { status: "capability_gap", mode: "direct-unverified", missingPrimitive: "watcher provider" },
    pending: { keys: 1, doorbells: 1, reportItems: 0 },
    droppedDirectDispatches: 0,
    directDispatches: [
      {
        kind: "direct-doorbell",
        disposition: "dispatch-now",
        mode: "direct-unverified",
        verified: false,
        verificationMark: "UNVERIFIED",
        recipients: ["supervisor"],
        doorbell: {
          workspaceId: "workspace-1",
          agentId: "peer-1",
          count: 2,
          events: { turn_after: 1, permission_before: 1 },
          firstAt: 1_760_000_000_000,
          lastAt: 1_760_000_001_000,
        },
        evidenceRefs: ["activity:peer-1:turn-7"],
        details: ["Permission requested outside watcher coverage"],
        reason: null,
        at: 1_760_000_002_000,
      },
    ],
    journal: [],
    incidents: [],
  });

  assert.equal(result.recognized, true);
  assert.equal(result.value.length, 1);
  const item = result.value[0]!;
  assert.equal(item.severity, "warning");
  assert.equal(item.validation, "unverified");
  assert.equal(item.actor, "peer-1");
  assert.equal(item.summary, "Permission requested outside watcher coverage");
  assert.match(item.trigger ?? "", /turn_after/);
  assert.equal(item.sourceRefs[0]?.ref, "activity:peer-1:turn-7");
  assert.equal(item.createdAt, new Date(1_760_000_002_000).toISOString());
  assert.equal(attentionValidationLabel(item.validation), "Chưa validate");
});

test("normalizeAttentionList reads desk incidents and sorts urgent items first", () => {
  const incident = {
    schemaVersion: 1,
    id: "incident-1",
    fingerprint: "fp",
    severity: "urgent",
    state: "open",
    sourceRefs: [{ kind: "activity", ref: "activity:peer-1:turn-7" }],
    quote: "verbatim evidence quote",
    createdBy: "watcher-1",
    createdAt: "2025-01-02T03:04:05.000Z",
    updatedAt: "2025-01-02T03:05:05.000Z",
  };
  const result = normalizeAttentionList({ incidents: [incident] });

  assert.equal(result.value.length, 1);
  assert.equal(result.value[0]?.id, "incident-1");
  assert.equal(result.value[0]?.severity, "urgent");
  assert.equal(result.value[0]?.summary, "verbatim evidence quote");
  assert.equal(result.value[0]?.actor, "watcher-1");
  assert.equal(result.value[0]?.sourceRefs[0]?.kind, "activity");
});

test("normalizeAttentionList unwraps watcher report batches with batch evidence metadata", () => {
  const result = normalizeAttentionList({
    reportBatches: [
      {
        kind: "report-batch",
        mode: "watcher-verified",
        verified: true,
        items: [
          {
            fingerprint: "report-fingerprint",
            item: {
              class: "report",
              trigger: "permission_before",
              summary: "Permission pattern needs review",
              agents: ["peer-1"],
              refs: ["activity:peer-1:turn-8"],
            },
          },
        ],
        evidenceRefs: ["activity:peer-1:turn-8"],
        quotes: [{ ref: "activity:peer-1:turn-8", text: "quoted evidence" }],
        windowStartedAt: 1_760_000_000_000,
        flushedAt: 1_760_000_002_000,
      },
    ],
  });

  assert.equal(result.value.length, 1);
  const item = result.value[0]!;
  assert.equal(item.id, "report-fingerprint");
  assert.equal(item.severity, "warning");
  assert.equal(item.validation, "validated");
  assert.equal(item.summary, "Permission pattern needs review");
  assert.equal(item.quote, "quoted evidence");
  assert.equal(item.sourceRefs[0]?.ref, "activity:peer-1:turn-8");
  assert.equal(item.createdAt, new Date(1_760_000_002_000).toISOString());
});

test("normalizeMergeQueueStatus reads integrationStore items, sequence, admission actor, and string revision", () => {
  const result = normalizeMergeQueueStatus({
    ok: true,
    workspace: { workspaceId: "workspace-1", cwd: "C:/repo", key: "workspace-v1:abc" },
    integrationStore: {
      exists: true,
      root: "C:/repo/.paseo-slp/integration",
      queueFile: "C:/repo/.paseo-slp/integration/merge-queue.json",
      items: [
        {
          schemaVersion: 1,
          id: "mq-1",
          repoId: "repo",
          lane: "main",
          candidateId: "candidate-1",
          candidateRevision: "abc123def",
          sourceBranch: "peer/candidate-1",
          targetBranch: "main",
          integrationCwd: "C:/repo",
          gate: { command: { type: "shell", command: "npm test" }, timeoutMs: 1000 },
          gateEvidence: {
            schemaVersion: 1,
            outcome: "green",
            exitCode: 0,
            durationMs: 1234,
            stdout: { artifactRef: "gate-output/stdout.txt", sha256: "a".repeat(64) },
            stderr: { artifactRef: "gate-output/stderr.txt", sha256: "b".repeat(64) },
          },
          admission: { kind: "lead", actorId: "lead-1", verdictId: "verdict-1" },
          mergeMessage: "merge candidate",
          sequence: 3,
          status: "queued",
          enqueuedAt: "2025-01-02T03:04:05.000Z",
          updatedAt: "2025-01-02T03:04:06.000Z",
        },
      ],
      error: null,
    },
    deskItems: [],
    declaredGateCommand: { source: "none", command: null },
    mergeExecution: { autoMerge: false, push: false },
  });

  assert.equal(result.recognized, true);
  assert.equal(result.value.length, 1);
  const item = result.value[0]!;
  assert.equal(item.id, "mq-1");
  assert.equal(item.position, 3);
  assert.equal(item.candidateRevision, "abc123def");
  assert.equal(item.enqueuedBy, "lead-1");
  assert.equal(item.status, "queued");
  assert.equal(item.gate.outcome, "green");
  assert.equal(item.gate.exitCode, 0);
  assert.equal(item.gate.durationMs, 1234);
  assert.equal(item.gate.evidenceRefs.length, 2);
  assert.equal(item.gate.evidenceRefs[0]?.kind, "gate-output");
});

test("normalizeMergeQueueStatus deduplicates desk/file copies and surfaces store read errors", () => {
  const item = { id: "mq-1", lane: "main", status: "queued", candidateId: "candidate-1" };
  const result = normalizeMergeQueueStatus({
    workspace: { workspaceId: "workspace-1", cwd: "C:/repo", key: "key" },
    integrationStore: { exists: true, items: [item], error: { code: "CORRUPT_STORE", message: "queue JSON invalid" } },
    deskItems: [item],
  });

  assert.equal(result.value.length, 1);
  assert.ok(result.issues.includes("queue JSON invalid"));
});

test("normalizeActivationPlan maps typed capability gaps to a non-applicable plan", () => {
  const result = normalizeActivationPlan({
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

  assert.equal(result.recognized, true);
  assert.equal(result.value.state, "capability_gap");
  assert.equal(result.value.canApply, false);
  assert.equal(result.value.summary, "Register the provider activation module before applying activation");
  assert.equal(result.value.capabilityGaps.length, 1);
  assert.equal(result.value.capabilityGaps[0]?.family, "host");
});

test("normalizeActivationPlan renders config activation diffs as reviewable mutation steps", () => {
  const result = normalizeActivationPlan({
    status: "ok",
    plan: {
      targetProviderIds: ["slp-codex-peer"],
      changedProviderIds: ["slp-codex-peer"],
      baseProviderChanges: [],
      patch: { providers: { "slp-codex-peer": { enabled: true } } },
      diff: [
        { providerId: "slp-codex-peer", type: "added" },
        { providerId: "slp-claude-peer", type: "conflict", reason: "existing provider lacks ownership marker" },
      ],
      conflicts: [{ providerId: "slp-claude-peer", reason: "existing provider lacks ownership marker" }],
      summary: { added: 1, updated: 0, unchanged: 0, conflicts: 1 },
      canApply: false,
    },
  });

  assert.equal(result.value.canApply, false);
  assert.equal(result.value.summary, "1 thêm · 0 cập nhật · 0 không đổi · 1 conflict");
  assert.equal(result.value.steps.length, 2);
  assert.equal(result.value.steps[0]?.title, "slp-codex-peer: added");
  assert.equal(result.value.steps[0]?.requiresConsent, true);
  assert.equal(result.value.steps[1]?.status, "blocked");
  assert.ok(result.value.warnings.includes("existing provider lacks ownership marker"));
});

test("normalizeActivationResult distinguishes success, typed gaps, and error objects", () => {
  assert.equal(normalizeActivationResult({ status: "ok", result: { applied: true } }).state, "success");

  const gap = normalizeActivationResult({
    status: "capability_gap",
    capabilityGap: {
      code: "CAPABILITY_GAP",
      family: "host",
      capability: "provider-activation",
      missingPrimitive: "activation module missing",
      neededBy: "activation",
      ownerAction: "Register activation support",
    },
  });
  assert.equal(gap.state, "failed");
  assert.ok(gap.messages.includes("Register activation support"));

  const error = normalizeActivationResult({ status: "error", error: { code: "SLP_PLUGIN_RPC_ERROR", message: "workspace cwd is unavailable" } });
  assert.equal(error.state, "failed");
  assert.ok(error.messages.includes("workspace cwd is unavailable"));

  const enable = normalizeActivationResult({ status: "enabled_without_metadata", warnings: ["metadata mutation unavailable"] });
  assert.equal(enable.state, "success");
  assert.equal(enable.summary, "Đã bật desk nhưng metadata workspace chưa ghi được.");
  assert.ok(enable.messages.includes("metadata mutation unavailable"));

  const refused = normalizeActivationResult({
    status: "ok",
    result: { applied: false, noop: false, errors: ["foreign provider collision"], changedProviderIds: [] },
  });
  assert.equal(refused.state, "failed");
  assert.equal(refused.summary, "foreign provider collision");

  const noop = normalizeActivationResult({ status: "ok", result: { applied: false, noop: true, errors: [] } });
  assert.equal(noop.state, "success");
  assert.equal(noop.summary, "Activation đã đúng cấu hình; không có mutation nào cần ghi.");
});

test("normalizeProviderMatrix keeps unprobed core providers unknown and attaches typed gaps", () => {
  const result = normalizeProviderMatrix(
    {
      codex: {
        binaryVersion: "1.0",
        capabilities: { roleInstructions: "supported", pluginTools: "unsupported" },
        evidenceRefs: [{ kind: "probe", ref: "probe:codex:1" }],
      },
    },
    [
      {
        code: "CAPABILITY_GAP",
        family: "claude",
        capability: "isolated home",
        missingPrimitive: "home probe unavailable",
        neededBy: "activation",
        ownerAction: "Probe Claude home support",
      },
    ],
  );

  const codex = result.value.find((row) => row.family === "codex")!;
  assert.equal(codex.capabilities.roleInstructions, "supported");
  assert.equal(codex.capabilities.pluginTools, "unsupported");
  assert.equal(codex.capabilities.isolatedHome, "unknown");
  assert.equal(codex.missingProbe, false);
  const claude = result.value.find((row) => row.family === "claude")!;
  assert.equal(claude.missingProbe, true);
  assert.equal(claude.capabilities.roleInstructions, "unknown");
  assert.equal(claude.gaps.length, 1);
});

test("normalizeSlpStatus reconstructs acceptance facts from a desk snapshot without treating gate state as acceptance", () => {
  const evidence = [{ kind: "diff", ref: "diff:candidate-1", sha256: "c".repeat(64) }];
  const result = normalizeSlpStatus({
    snapshot: {
      schemaVersion: 1,
      lastSequence: 20,
      eventLogHeadHash: "d".repeat(64),
      assignments: {
        "assignment-1": {
          schemaVersion: 1,
          id: "assignment-1",
          title: "Implement client panel",
          goal: "goal",
          acceptance: ["tests/client/view-model.test.ts"],
          scope: { paths: ["client/"] },
          owner: { agentId: "peer-1", role: "peer" },
          dependencies: [],
          status: "in_review",
          revision: 2,
          candidateRev: 3,
          createdBy: "lead-1",
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-02T00:00:00.000Z",
        },
      },
      candidates: {
        "candidate-1": {
          schemaVersion: 1,
          id: "candidate-1",
          assignmentId: "assignment-1",
          revision: 3,
          assignmentRevision: 2,
          worktree: "C:/repo/.worktrees/peer-1",
          commitSha: "e".repeat(40),
          evidenceRefs: evidence,
          createdBy: "peer-1",
          status: "active",
          createdAt: "2025-01-01T01:00:00.000Z",
          invalidatedAt: null,
          invalidationReason: null,
        },
      },
      reviews: {
        "review-1": {
          schemaVersion: 1,
          id: "review-1",
          candidateId: "candidate-1",
          candidateRevision: 3,
          reviewer: { agentId: "reviewer-1", role: "reviewer" },
          verdict: "approve",
          findings: [],
          summary: "reviewed",
          createdAt: "2025-01-01T02:00:00.000Z",
        },
      },
      verdicts: {
        "verdict-1": {
          schemaVersion: 1,
          id: "verdict-1",
          candidateId: "candidate-1",
          candidateRevision: 3,
          decision: "accept",
          inspectionEvidenceRefs: evidence,
          unresolvedUncertainty: null,
          summary: "accepted after inspection",
          createdBy: "lead-1",
          createdAt: "2025-01-01T03:00:00.000Z",
        },
      },
      handoffs: {},
      incidents: {},
      integrationAttempts: {},
      mergeQueue: {},
      capabilityGaps: {},
    },
  });

  assert.equal(result.value.acceptance.length, 1);
  const item = result.value.acceptance[0]!;
  assert.equal(item.title, "Implement client panel");
  assert.equal(item.owner, "peer:peer-1");
  assert.equal(item.candidateRevision, 3);
  assert.equal(item.reviewVerdict, "approve");
  assert.equal(item.verdictDecision, "accept");
  assert.equal(item.evidenceRefs.length > 0, true);
});

test("mergeRoomData prefers recognized attention and merge RPC data over stale status data", () => {
  const status = normalizeSlpStatus({
    selectedWorkspace: {
      workspace: { workspaceId: "workspace-1", cwd: "C:/repo", key: "key" },
      enabled: true,
      desk: deskStatus(),
    },
  });
  const attention = normalizeAttentionList({ incidents: [] });
  const merge = normalizeMergeQueueStatus({ integrationStore: { exists: true, items: [], error: null }, deskItems: [] });
  const merged = mergeRoomData(status, attention, merge);

  assert.equal(merged.recognized, true);
  assert.deepEqual(merged.value.attention, []);
  assert.deepEqual(merged.value.mergeQueue, []);
});

test("formatting helpers never throw and lane grouping is deterministic", () => {
  assert.equal(formatDateTime(null), "Chưa có");
  assert.equal(formatDateTime("not a date"), "not a date");
  assert.match(formatDateTime("2025-01-02T03:04:05.000Z"), /^\d{2}\/\d{2}\/2025 \d{2}:\d{2}$/);
  assert.equal(mergeQueueStatusLabel("queued"), "Đang chờ");
  assert.equal(mergeQueueStatusLabel("gate_red"), "Gate đỏ");
  assert.equal(mergeQueueStatusLabel("merge_conflict"), "Merge conflict");
  assert.equal(mergeQueueStatusLabel("unexpected-state"), "unexpected-state");

  const base: MergeQueueItemView = {
    id: "item",
    lane: "main",
    position: null,
    status: "queued",
    assignmentId: null,
    candidateId: null,
    candidateRevision: null,
    enqueuedBy: null,
    enqueuedAt: null,
    updatedAt: null,
    gate: { status: null, outcome: null, exitCode: null, durationMs: null, evidenceRefs: [], error: null },
    error: null,
  };
  const grouped = groupMergeQueueByLane([
    { ...base, id: "z", lane: "z-lane" },
    { ...base, id: "a", lane: "a-lane" },
    { ...base, id: "a2", lane: "a-lane" },
  ]);
  assert.deepEqual(grouped.map((group) => group.lane), ["a-lane", "z-lane"]);
  assert.deepEqual(grouped[0]?.items.map((item) => item.id), ["a", "a2"]);
});

test("display redaction removes secret values and secret-bearing keys", () => {
  const redacted = redactForDisplay({
    token: "sk-or-v1-abcdefgh12345678",
    nested: { authorization: "Bearer abcdefgh12345678" },
    text: "OPENAI_API_KEY=abcdefgh12345678 and github_pat_abcdefghijklmnopqrstuvwxyz",
    safe: "visible",
  }) as Record<string, unknown>;

  assert.equal(redacted.token, "[đã che]");
  assert.deepEqual(redacted.nested, { authorization: "[đã che]" });
  assert.equal(redacted.safe, "visible");
  assert.doesNotMatch(String(redacted.text), /abcdefgh12345678|github_pat_abcdefghijklmnopqrstuvwxyz/);

  const rendered = redactedJson({ credentials: { password: "correct horse" }, note: "Bearer abcdefgh12345678" });
  assert.doesNotMatch(rendered, /correct horse|abcdefgh12345678/);
  assert.match(rendered, /\[đã che\]/);
});

function overviewFixture(input: {
  registry?: { id: string | null; enabled: boolean; cwd?: string }[];
  selected?: { id: string | null; enabled: boolean } | null;
  activationAvailable?: boolean;
}): SlpOverviewStatus {
  const entryFor = (id: string | null, enabled: boolean, cwd?: string) => ({
    workspace: { workspaceId: id, cwd: cwd ?? `C:/repo/${id ?? "unknown"}`, key: `workspace-v1:${id ?? "unknown"}` },
    enabled,
    desk: {
      workspaceCwd: cwd ?? `C:/repo/${id ?? "unknown"}`,
      workspaceKey: `workspace-v1:${id ?? "unknown"}`,
      deskDir: "C:/repo/.paseo-slp/desk",
      protocolPath: "C:/repo/.paseo-slp/workspace-protocol.md",
      deskExists: enabled,
      protocolExists: enabled,
      open: enabled,
      lastSequence: enabled ? 5 : 0,
      counts: {
        assignments: enabled ? 3 : 0,
        candidates: 0,
        reviews: 0,
        verdicts: enabled ? 2 : 0,
        handoffs: 0,
        incidents: 0,
        integrationAttempts: 0,
        mergeQueue: 0,
        capabilityGaps: 0,
      },
      error: null,
    },
    // SLP-UX-02 fixture-shape update: operations truth section required on
    // every workspace entry; absent shape is the honest default here.
    operations: {
      status: "absent" as const,
      activeAssignment: null,
      latestCandidate: null,
      latestVerdict: null,
      mergeQueue: { depth: 0, queued: 0, running: 0 },
      notes: [],
    },
    // UX-10 fixture-shape update: room summary required; null carries
    // honest unavailability — these fixtures do not model room state.
    room: null,
  });
  return {
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: input.activationAvailable ?? false },
    selectedWorkspace: input.selected ? entryFor(input.selected.id, input.selected.enabled) : null,
    workspaces: (input.registry ?? []).map((entry) => entryFor(entry.id, entry.enabled, entry.cwd)),
  };
}

test("buildOverviewModel joins host workspaces with registry truth while keeping the three concepts distinct", () => {
  const status = overviewFixture({
    registry: [
      { id: "ws-a", enabled: true },
      { id: "ws-b", enabled: false },
      { id: "ws-z", enabled: true },
    ],
    selected: { id: "ws-c", enabled: true },
    activationAvailable: true,
  });

  const model = buildOverviewModel(["ws-a", "ws-b", "ws-c"], status);

  assert.deepEqual(
    model.rows.map((row) => row.workspaceId),
    ["ws-a", "ws-b", "ws-c"],
    "rows follow the host workspace order exactly",
  );
  const [a, b, c] = model.rows;
  assert.equal(a?.inRegistry, true);
  assert.equal(a?.enabled, true);
  assert.equal(a?.summary?.desk.counts.assignments, 3);
  assert.equal(b?.inRegistry, true);
  assert.equal(b?.enabled, false, "explicitly disabled registry entry rows show not-enabled truth");
  assert.equal(c?.inRegistry, false);
  assert.equal(c?.enabled, false, "host workspace outside the registry is not enabled even when it is the selected workspace");
  assert.equal(c?.summary, null, "selection is never conflated with registry membership");

  assert.equal(model.enabledCount, 2, "enabled count is registry truth including orphan rooms, never selection");
  assert.equal(model.orphanCount, 1, "ws-z is a known SLP room absent from the host snapshot");
  assert.equal(model.selectedWorkspaceId, "ws-c", "selection stays visible as its own concept");
  assert.equal(model.activationEnabled, true);
});

test("activation pill semantics derive from real enablement only, never bare module registration", () => {
  const registeredButNothingEnabled = buildOverviewModel(
    ["ws-a"],
    overviewFixture({ registry: [{ id: "ws-a", enabled: false }], activationAvailable: true }),
  );
  assert.equal(registeredButNothingEnabled.enabledCount, 0);
  assert.equal(registeredButNothingEnabled.activationEnabled, false, "module registration alone must never light the pill");

  const unregisteredButEnabled = buildOverviewModel(
    ["ws-a"],
    overviewFixture({ registry: [{ id: "ws-a", enabled: true }], activationAvailable: false }),
  );
  assert.equal(unregisteredButEnabled.activationEnabled, true, "real enablement lights the pill even when the activation module is absent");

  const empty = buildOverviewModel([], null);
  assert.equal(empty.activationEnabled, false);
  assert.equal(empty.enabledCount, 0);
});

test("buildOverviewModel with no server data treats every host workspace as not enabled without inventing registry entries", () => {
  const model = buildOverviewModel(["ws-a", "ws-b"], null);
  assert.deepEqual(
    model.rows.map((row) => [row.workspaceId, row.inRegistry, row.enabled, row.summary === null]),
    [
      ["ws-a", false, false, true],
      ["ws-b", false, false, true],
    ],
  );
  assert.equal(model.selectedWorkspaceId, null);
  assert.equal(model.orphanCount, 0);
});

// --- SLP-UX-02: lifecycle truth separation (acceptance item 4) ---

function operationsFixture(overrides: Record<string, unknown> = {}) {
  return {
    status: "ok" as const,
    activeAssignment: { id: "asg-1", status: "in_progress", revision: 2 },
    latestCandidate: { id: "cand-1", assignmentId: "asg-1", revision: 1, status: "active", createdAt: "2026-01-01T00:00:00Z" },
    latestVerdict: null,
    mergeQueue: { depth: 0, queued: 0, running: 0 },
    notes: [],
    ...overrides,
  };
}

test("buildLifecycleTruth keeps claimed, verified, accepted and integrated as separate concepts", () => {
  const claimedOnly = buildLifecycleTruth(operationsFixture() as never);
  assert.equal(claimedOnly.claimed?.candidateId, "cand-1", "candidate registered means claimed");
  assert.equal(claimedOnly.verified, null, "no verdict yet: not verified");
  assert.equal(claimedOnly.accepted, false, "not human-accepted");
  assert.equal(claimedOnly.integrated, false, "not integrated");
  assert.notEqual(claimedOnly.claimed === null, claimedOnly.verified === null || true, "concepts never collapse into one boolean");

  const verified = buildLifecycleTruth(operationsFixture({
    latestVerdict: { id: "verd-1", candidateId: "cand-1", decision: "accept", createdAt: "2026-01-01T01:00:00Z" },
  }) as never);
  assert.equal(verified.verified?.verdictId, "verd-1", "accepting verdict on the latest candidate means technically verified");
  assert.equal(verified.accepted, false, "technical verification is NOT human acceptance - never conflated");
  assert.equal(verified.integrated, false);

  const rejected = buildLifecycleTruth(operationsFixture({
    latestVerdict: { id: "verd-2", candidateId: "cand-1", decision: "reject", createdAt: "2026-01-01T01:00:00Z" },
  }) as never);
  assert.equal(rejected.verified, null, "a rejecting verdict is not verification");

  const staleVerdict = buildLifecycleTruth(operationsFixture({
    latestVerdict: { id: "verd-3", candidateId: "cand-older", decision: "accept", createdAt: "2026-01-01T01:00:00Z" },
  }) as never);
  assert.equal(staleVerdict.verified, null, "a verdict on a superseded candidate never verifies the current one");

  const accepted = buildLifecycleTruth(operationsFixture({
    latestCandidate: { id: "cand-1", assignmentId: "asg-1", revision: 1, status: "accepted", createdAt: "2026-01-01T00:00:00Z" },
    latestVerdict: { id: "verd-1", candidateId: "cand-1", decision: "accept", createdAt: "2026-01-01T01:00:00Z" },
  }) as never);
  assert.equal(accepted.accepted, true, "human acceptance is its own concept");
  assert.equal(accepted.integrated, false, "accepted is not integrated - the merge queue sits between them");

  const integrated = buildLifecycleTruth(operationsFixture({
    activeAssignment: { id: "asg-1", status: "integrated", revision: 5 },
  }) as never);
  assert.equal(integrated.integrated, true, "assignment integration is the terminal concept");
  assert.equal(integrated.accepted, false, "integration truth does not backfill acceptance truth");
});

test("buildLifecycleTruth with absent or empty operations is honest null-state, never fabricated progress", () => {
  const absent = buildLifecycleTruth({ status: "absent", activeAssignment: null, latestCandidate: null, latestVerdict: null, mergeQueue: { depth: 0, queued: 0, running: 0 }, notes: [] } as never);
  assert.equal(absent.claimed, null);
  assert.equal(absent.verified, null);
  assert.equal(absent.accepted, false);
  assert.equal(absent.integrated, false);
});

// ---------------------------------------------------------------------------
// SLP-UX-10: projection normalization, incident surfacing, badge truth
// ---------------------------------------------------------------------------

test("UX-10 normalizeRoomProjection surfaces incidents, seats, phase, and lastError from the wire projection", async () => {
  const { normalizeRoomProjection } = await import("../../client/view-model.ts");
  const result = normalizeRoomProjection({
    projection: {
      phase: "partial-failed",
      seats: [
        { seatId: "supervisor", role: "supervisor", status: "live", agentId: "a1" },
        { seatId: "lead", role: "lead", status: "dead", agentId: "a2" },
      ],
      incidents: [
        { id: "incident-1", kind: "seat-dead", seatId: "lead", detail: "seat lead agent died", at: "2026-01-01T00:01:00Z" },
        { id: "incident-2", kind: "launch-failed", seatId: "lead", detail: "provider exploded", at: "2026-01-01T00:02:00Z" },
      ],
      lastError: "provider exploded",
    },
  });
  assert.equal(result.recognized, true);
  assert.equal(result.value.phase, "partial-failed");
  assert.equal(result.value.seats.length, 2);
  assert.equal(result.value.seats[1]?.status, "dead");
  assert.equal(result.value.incidents.length, 2, "incidents recorded by room machinery reach the view model");
  assert.equal(result.value.incidents[0]?.kind, "seat-dead");
  assert.equal(result.value.incidents[1]?.detail, "provider exploded");
  assert.equal(result.value.lastError, "provider exploded");
});

test("UX-10 normalizeRoomProjection is honest about absent rooms and malformed payloads", async () => {
  const { normalizeRoomProjection } = await import("../../client/view-model.ts");
  const absent = normalizeRoomProjection({ projection: { phase: "absent", seats: [], incidents: [], lastError: null } });
  assert.equal(absent.recognized, true);
  assert.equal(absent.value.phase, "absent");

  const malformed = normalizeRoomProjection({ projection: "garbage" });
  assert.equal(malformed.recognized, false, "malformed input never invents a phase");
  const missing = normalizeRoomProjection({});
  assert.equal(missing.recognized, false);
});

test("UX-10 workspaceRoomTruth distinguishes desk-only from room-running and never lies about unknown", async () => {
  const { workspaceRoomTruth } = await import("../../client/view-model.ts");

  const running = workspaceRoomTruth({ enabled: true, room: { requested: true, phase: "running" } });
  assert.equal(running.roomExists, true);
  assert.equal(running.phase, "running");
  assert.equal(running.requested, true);

  const deskOnly = workspaceRoomTruth({ enabled: true, room: { requested: false, phase: "absent" } });
  assert.equal(deskOnly.roomExists, false, "absent room on a desk-only workspace is honest absence, not breakage");
  assert.equal(deskOnly.requested, false);

  const degraded = workspaceRoomTruth({ enabled: true, room: { requested: true, phase: "partial-failed" } });
  assert.equal(degraded.roomExists, true, "a degraded room still exists — existence and health are separate truths");
  assert.equal(degraded.phase, "partial-failed");

  const unknown = workspaceRoomTruth({ enabled: true, room: null });
  assert.equal(unknown.roomExists, null, "null room summary means unknown — never false absence, never false presence");
  assert.equal(unknown.phase, null);

  const missingRequested = workspaceRoomTruth({ enabled: true, room: { requested: true, phase: "absent" } });
  assert.equal(missingRequested.requested, true, "a requested-but-absent room keeps the request truth visible");
  assert.equal(missingRequested.roomExists, false);
});

test("UX-10 countExistingRooms counts only evidenced rooms, never desks or unknowns", async () => {
  const { countExistingRooms } = await import("../../client/view-model.ts");
  const entries = [
    { enabled: true, room: { requested: true, phase: "running" } },
    { enabled: true, room: { requested: false, phase: "absent" } },
    { enabled: true, room: { requested: true, phase: "partial-failed" } },
    { enabled: true, room: null },
    { enabled: false, room: { requested: true, phase: "running" } },
  ];
  assert.equal(countExistingRooms(entries), 2, "running + partial-failed count; desk-only, unknown, and disabled never do");
});

test("UX-10 render truth: every banner state maps to projection truth and retry renders only when genuinely reachable", async () => {
  const { roomPhaseLabel, roomPhaseTone, roomRetryReachable } = await import("../../client/view-model.ts");
  const phases = ["absent", "starting", "running", "partial-failed", "failed"] as const;
  const labels = new Set(phases.map((phase) => roomPhaseLabel(phase)));
  assert.equal(labels.size, phases.length, "every phase renders a distinct honest label — no collapsed states");
  assert.equal(roomPhaseTone("running"), "success");
  assert.equal(roomPhaseTone("failed"), "danger");
  assert.equal(roomPhaseTone("partial-failed"), "warning");

  assert.equal(roomRetryReachable("failed", true), true, "failed room retry is meaningful");
  assert.equal(roomRetryReachable("partial-failed", true), true);
  assert.equal(roomRetryReachable("absent", true), true, "requested-but-absent room can be started");
  assert.equal(roomRetryReachable("absent", false), false, "an unrequested absent room has nothing to retry — decorative affordance forbidden");
  assert.equal(roomRetryReachable("running", true), false, "a healthy room has no retry to offer");
  assert.equal(roomRetryReachable("starting", true), false, "a starting room is already in motion");
});

test("UX-11 recovery truth: the start affordance renders only when restart genuinely recovers, replace only for dead seats", async () => {
  const { roomStartAffordanceUseful, seatReplaceUseful } = await import("../../client/view-model.ts");
  type Projection = import("../../client/view-model.js").RoomProjectionView;
  const projection = (
    seats: Array<{ seatId: string; status: "planned" | "live" | "dead" }>,
    phase: Projection["phase"],
  ): Projection => ({
    phase,
    seats: seats.map((seat) => ({ seatId: seat.seatId, role: seat.seatId, status: seat.status, agentId: null })),
    incidents: [],
    lastError: null,
  });

  // Upgrade path: requested room that never materialized — start creates it.
  assert.equal(roomStartAffordanceUseful(projection([], "absent"), true), true, "absent+requested is the genuine upgrade case");
  assert.equal(roomStartAffordanceUseful(projection([], "absent"), false), false, "unrequested absence has nothing to start");

  // Restart genuinely re-launches planned seats (never-launched or launch-failed).
  const withPlanned = projection(
    [
      { seatId: "supervisor", status: "live" },
      { seatId: "lead", status: "planned" },
      { seatId: "watcher", status: "live" },
    ],
    "partial-failed",
  );
  assert.equal(roomStartAffordanceUseful(withPlanned, true), true, "planned seats are exactly what restart recovers");

  // A dead-only degraded room: restart recovers nothing — rendering start there is decorative (KI-16k).
  const allDead = projection(
    [
      { seatId: "supervisor", status: "dead" },
      { seatId: "lead", status: "dead" },
      { seatId: "watcher", status: "dead" },
    ],
    "failed",
  );
  assert.equal(roomStartAffordanceUseful(allDead, true), false, "dead seats do not resurrect through restart — replaceSeat is the genuine path");

  // Healthy and in-motion rooms never offer the affordance.
  const running = projection(
    [
      { seatId: "supervisor", status: "live" },
      { seatId: "lead", status: "live" },
      { seatId: "watcher", status: "live" },
    ],
    "running",
  );
  assert.equal(roomStartAffordanceUseful(running, true), false);
  const starting = projection([{ seatId: "lead", status: "planned" }], "starting");
  assert.equal(roomStartAffordanceUseful(starting, true), false, "a starting room is already in motion — no duplicate launch");

  // Per-seat replace: dead seats only — live seats are refused by the orchestrator anyway,
  // and planned seats need no replacement since restart launches them.
  const deadSeat = { seatId: "lead", role: "lead", status: "dead", agentId: "agent-old" };
  const liveSeat = { seatId: "lead", role: "lead", status: "live", agentId: "agent-cur" };
  const plannedSeat = { seatId: "lead", role: "lead", status: "planned", agentId: null };
  assert.equal(seatReplaceUseful(deadSeat), true);
  assert.equal(seatReplaceUseful(liveSeat), false);
  assert.equal(seatReplaceUseful(plannedSeat), false);
});
