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
      // UX-11 declared evolution: the seat-replace operator surface joins the
      // UI-consumed contract registry (same posture as slp_room_start).
      "slp_seat_replace",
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
  assert.equal(slpWorkspaceEnableRpc.input.safeParse({ workspaceCwd: "C:\\Users\\Test User\\demo repo" }).success, true);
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
    // UX-17 A3 declared evolution: resolution failure is typed truth on the
    // wire — required-nullable, null carries no-failure (or no selection
    // requested), never an optional field (strictness unweakened).
    selectionError: null,
    workspaces: [],
  });
  assert.equal(status.ok, true);

  // The wire contract already carries a multi-workspace registry: enabled state and desk
  // status per workspace, with selectedWorkspace as a separate concept. This shape is
  // pinned exactly so the enumeration repair cannot drift the contract.
  const desk = {
    workspaceCwd: "C:\\Users\\Test User\\demo repo",
    workspaceKey: "workspace-v1:" + "0".repeat(64),
    deskDir: "C:\\Users\\Test User\\demo repo\\.paseo-slp\\desk",
    protocolPath: "C:\\Users\\Test User\\demo repo\\.paseo-slp\\workspace-protocol.md",
    deskExists: true,
    protocolExists: true,
    open: true,
    lastSequence: 12,
    counts: {
      assignments: 2,
      candidates: 1,
      reviews: 1,
      verdicts: 1,
      handoffs: 0,
      incidents: 0,
      integrationAttempts: 0,
      mergeQueue: 0,
      capabilityGaps: 0,
    },
    error: null,
  };
  // SLP-UX-02 fixture-shape update: WorkspaceStatusSchema now requires the
  // per-workspace operations truth section; fixtures carry it exactly as the
  // handler projects it. No assertion is weakened - the parse contract pins
  // the extended shape.
  // UX-17 A4 declared evolution: operations transports the desk capability-gap
  // records verbatim (same reuse-the-desk-schema posture as FIX-05). The
  // tri-state status governs reading: ok means the list is genuine (empty is
  // true zero-recorded), absent means no desk exists (true zero), unavailable
  // means unknowable — never a false-negative either way.
  const gapRecord = {
    schemaVersion: 1,
    id: "gap-1",
    family: "host",
    capability: "provider-activation",
    missingPrimitive: "activation module is not registered",
    neededBy: "SLP activation control plane",
    ownerAction: "Register the provider activation module",
    status: "open",
    evidenceRefs: [],
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
  };
  const operationsOk = {
    status: "ok" as const,
    activeAssignment: { id: "assignment-1", status: "in_progress", revision: 2 },
    latestCandidate: { id: "candidate-1", assignmentId: "assignment-1", revision: 1, status: "active", createdAt: "2026-01-01T00:00:00.000Z" },
    latestVerdict: null,
    mergeQueue: { depth: 0, queued: 0, running: 0 },
    notes: [],
    capabilityGaps: [gapRecord],
  };
  const operationsAbsent = {
    status: "absent" as const,
    activeAssignment: null,
    latestCandidate: null,
    latestVerdict: null,
    mergeQueue: { depth: 0, queued: 0, running: 0 },
    notes: [],
    capabilityGaps: [],
  };
  const populated = slpStatusRpc.output.parse({
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: true },
    selectionError: null,
    selectedWorkspace: {
      workspace: { workspaceId: "ws-enabled", cwd: "C:\\Users\\Test User\\demo repo", key: "workspace-v1:" + "0".repeat(64) },
      enabled: true,
      desk,
      operations: operationsOk,
      // UX-10 fixture-shape update: room summary required; the parse contract
      // pins both the populated shape and the honest nullable-unavailable shape.
      room: { requested: true, phase: "running" },
    },
    workspaces: [
      {
        workspace: { workspaceId: "ws-disabled", cwd: "C:\\Users\\Test User\\other repo", key: "workspace-v1:" + "1".repeat(64) },
        enabled: false,
        desk: { ...desk, deskExists: false, open: false, lastSequence: 0 },
        operations: operationsAbsent,
        room: null,
      },
      {
        workspace: { workspaceId: "ws-enabled", cwd: "C:\\Users\\Test User\\demo repo", key: "workspace-v1:" + "0".repeat(64) },
        enabled: true,
        desk,
        operations: operationsOk,
        room: { requested: true, phase: "running" },
      },
    ],
  });
  assert.equal(populated.workspaces.length, 2);
  assert.equal(populated.workspaces[0]?.enabled, false);
  assert.equal(populated.workspaces[1]?.enabled, true);
  assert.equal(populated.selectedWorkspace?.workspace.workspaceId, "ws-enabled");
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

test("attention list output schema accepts all watcher states, deliveries and desk incidents", () => {
  for (const watcher of [
    { status: "active", mode: "watcher-verified", agentId: "agent-watcher-1" },
    { status: "degraded", mode: "direct-unverified", reason: "watcher seat is absent or not live" },
    { status: "capability_gap", mode: "direct-unverified", missingPrimitive: "No SLP room exists for this workspace" },
  ]) {
    const parsed = slpAttentionListRpc.output.safeParse({
      ok: true,
      workspaceId: "workspace-1",
      watcher,
      pending: { keys: 0, doorbells: 0, reportItems: 0, outboundSends: 0 },
      deliveries: [
        { at: 1, kind: "watcher-sweep", role: "watcher", agentId: "agent-watcher-1", outcome: "sent", error: null },
      ],
      sendErrors: [{ at: 1, target: "supervisor", error: "example" }],
      suppressedControlPlaneDoorbells: 0,
      unroutableDoorbells: 0,
      journal: [],
      incidents: [],
      // SLP-UX-02 fixture-shape update: the output now requires semantic
      // attention items plus explicit source truth. No assertion weakened.
      items: [],
      itemsSource: { state: "absent", coverage: "human-inbox-urgent", parseErrors: 0, notes: [] },
    });
    assert.equal(parsed.success, true, `${watcher.status}: ${JSON.stringify(parsed.success ? {} : parsed.error?.issues)}`);
  }
  const invalid = slpAttentionListRpc.output.safeParse({
    ok: true,
    workspaceId: null,
    watcher: { status: "active", mode: "direct-unverified", agentId: "x" },
    pending: { keys: 0, doorbells: 0, reportItems: 0, outboundSends: 0 },
    deliveries: [],
    sendErrors: [],
    suppressedControlPlaneDoorbells: 0,
    unroutableDoorbells: 0,
    journal: [],
    incidents: [],
    items: [],
    itemsSource: { state: "absent", coverage: "human-inbox-urgent", parseErrors: 0, notes: [] },
  });
  assert.equal(invalid.success, false, "active status requires watcher-verified mode");
});

test("merge queue and gate contracts are strict, bounded, and expose no auto-merge or push claim", () => {
  assert.equal(
    slpMergeQueueStatusRpc.input.safeParse({ workspaceId: "workspace-1", unexpected: true }).success,
    false,
  );
  const gateInput = slpMergeGateRunRpc.input.safeParse({
    workspaceCwd: "C:\\Users\\Test User\\demo repo",
    command: { type: "shell", command: "npm run check", shell: "powershell" },
    timeoutMs: 60_000,
  });
  assert.equal(gateInput.success, true);
  const completed = slpMergeGateRunRpc.output.safeParse({
    status: "completed",
    workspace: {
      workspaceId: null,
      cwd: "C:\\Users\\Test User\\demo repo",
      key: "workspace-v1:" + "0".repeat(64),
    },
    commandSource: "explicit-input",
    evidencePath: "C:\\Users\\Test User\\demo repo\\.paseo-slp\\desk\\integrations\\gate-evidence\\gate.json",
    evidence: {
      schemaVersion: 1,
      outcome: "green",
      invocation: { mode: "argv", argv: ["node", "--version"], commandHash: "a".repeat(64) },
      cwd: "C:\\Users\\Test User\\demo repo",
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

test("UX-11 slp_seat_replace wire contract: strict input, discriminated output, typed error codes carried", async () => {
  const { slpSeatReplaceRpc } = await import("../../shared/rpc.ts");
  const identity = { workspaceId: "ws-1", cwd: "C:\\repo", key: "workspace-v1:" + "0".repeat(64) };

  // Input: seatId required, selector strict — smuggled keys rejected.
  assert.equal(slpSeatReplaceRpc.input.safeParse({ workspaceId: "ws-1", seatId: "lead" }).success, true);
  assert.equal(slpSeatReplaceRpc.input.safeParse({ workspaceId: "ws-1" }).success, false, "seatId is required — replacement is always explicit");
  assert.equal(slpSeatReplaceRpc.input.safeParse({ workspaceId: "ws-1", seatId: "lead", smuggled: true }).success, false);

  // Output ok branch: replacement truth — action, new agent identity, no synthetic padding.
  const ok = slpSeatReplaceRpc.output.safeParse({
    status: "ok",
    workspace: identity,
    seatId: "lead",
    role: "lead",
    action: "replaced",
    agentId: "agent-new",
  });
  assert.equal(ok.success, true, JSON.stringify(ok.success ? {} : ok.error.issues));

  // Output error branch: typed refusal codes ride ErrorShape — still-live is
  // a first-class honest outcome, never collapsed into a generic failure.
  const refusal = slpSeatReplaceRpc.output.safeParse({
    status: "error",
    workspace: identity,
    error: { code: "SLP_ROOM_SEAT_STILL_LIVE", message: "refusing to replace a seat whose agent is still alive" },
  });
  assert.equal(refusal.success, true, JSON.stringify(refusal.success ? {} : refusal.error.issues));

  // Strictness: unknown keys rejected in both branches — evolution declared, never weakened.
  assert.equal(
    slpSeatReplaceRpc.output.safeParse({
      status: "ok",
      workspace: identity,
      seatId: "lead",
      role: "lead",
      action: "replaced",
      agentId: "agent-new",
      extra: true,
    }).success,
    false,
  );
  // The action literal is exact — a misspelled or synthetic action cannot pass as replacement truth.
  assert.equal(
    slpSeatReplaceRpc.output.safeParse({
      status: "ok",
      workspace: identity,
      seatId: "lead",
      role: "lead",
      action: "restarted",
      agentId: "agent-new",
    }).success,
    false,
  );
});

test("UX-11 slpRpcContracts registry includes the UI-consumed seat replace contract", async () => {
  const { slpRpcContracts } = await import("../../shared/rpc.ts");
  const names = slpRpcContracts.map((contract) => contract.name);
  assert.equal(names.includes("slp_seat_replace"), true, "the panel invocation surface is a registered client contract like room start");
});

test("UX-17 A2: room projection wire REQUIRES the liveness-basis declaration — strict evolution, never optional", () => {
  const base = {
    ok: true,
    workspace: { workspaceId: "ws-1", cwd: "C:\\repo", key: "workspace-v1:" + "0".repeat(64) },
    room: null,
    seats: [],
    projection: {
      phase: "running",
      seats: [{ seatId: "seat-lead", role: "lead", status: "live", agentId: "agent-1" }],
      incidents: [],
      lastError: null,
      livenessBasis: "last-known-write",
    },
  };
  assert.equal(slpRoomStatusRpc.output.safeParse(base).success, true, "the declared basis passes the strict contract");
  const missing = { ...base, projection: { ...(base.projection as Record<string, unknown>) } as never };
  delete (missing.projection as Record<string, unknown>).livenessBasis;
  assert.equal(
    slpRoomStatusRpc.output.safeParse(missing).success,
    false,
    "basis is required — a projection without its honesty declaration is not wire truth",
  );
  const foreign = { ...base, projection: { ...base.projection, livenessBasis: "continuously-monitored" } };
  assert.equal(
    slpRoomStatusRpc.output.safeParse(foreign).success,
    false,
    "a basis the architecture cannot evidence is rejected — confidence can never be smuggled",
  );
});

test("UX-17 A6: seat exposure wire REQUIRES seatId — role alone collides across peers", () => {
  const seat = {
    role: "peer",
    seatId: "peer-seat-abc",
    agentId: "agent-1",
    permissions: { state: "ok", pending: [], error: null },
  };
  const base = {
    ok: true,
    workspace: { workspaceId: "ws-1", cwd: "C:\\repo", key: "workspace-v1:" + "0".repeat(64) },
    room: null,
    seats: [seat],
    projection: { phase: "running", seats: [], incidents: [], lastError: null, livenessBasis: "last-known-write" },
  };
  assert.equal(slpRoomStatusRpc.output.safeParse(base).success, true);
  const missing = { ...base, seats: [{ role: "peer", agentId: "agent-1", permissions: { state: "ok", pending: [], error: null } }] };
  assert.equal(slpRoomStatusRpc.output.safeParse(missing).success, false, "seatId is required — collision-safe identity is wire truth");
});

test("UX-17 A3/A4: status output strictness unweakened — smuggled keys rejected alongside the declared evolution", () => {
  const valid = {
    ok: true,
    plugin: { id: "slp-room", deskSchemaVersion: 1, deskEventSchemaVersion: 1 },
    activation: { available: true },
    selectedWorkspace: null,
    selectionError: null,
    workspaces: [],
  };
  assert.equal(slpStatusRpc.output.safeParse(valid).success, true);
  assert.equal(
    slpStatusRpc.output.safeParse({ ...valid, unknownSmuggledField: true }).success,
    false,
    "unknown keys remain rejected — the evolution declared new fields, it did not weaken strictness",
  );
  // selectionError required: omitting it entirely is not wire truth.
  const omitted: Record<string, unknown> = { ...valid };
  delete omitted.selectionError;
  assert.equal(slpStatusRpc.output.safeParse(omitted).success, false, "required-nullable carries unavailability — never optional");
  // Typed failure shape passes.
  assert.equal(
    slpStatusRpc.output.safeParse({ ...valid, selectionError: { code: "SLP_PLUGIN_RPC_ERROR", message: "resolution failed" } }).success,
    true,
    "the typed resolution failure is first-class wire truth",
  );
});
