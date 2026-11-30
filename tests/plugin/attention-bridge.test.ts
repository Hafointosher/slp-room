import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionBridge, projectScheduleForVisibility } from "../../server/plugin/attention-bridge.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeIsoClock, makeTempWorkspace } from "./test-helpers.ts";

function makeMsClock(start = 1_000_000) {
  let now = start;
  return {
    clock: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function agentFor(cwd: string, role: string, id = `agent-${role}-1`) {
  return {
    id,
    cwd,
    workspaceId: "ws-1",
    provider: `slp-devin-${role}`,
    metadata: {
      "slp/role": role,
      "slp/providerFamily": "devin",
      "slp/schemaVersion": 1,
      "slp/seatId": role === "peer" ? "peer-seat-1" : role,
    },
  };
}

function roomState(seatOverrides: Record<string, unknown> = {}) {
  return {
    roomId: "room-1",
    workspaceId: "ws-1",
    seats: {
      supervisor: { seatId: "supervisor", agentId: "agent-supervisor-1", status: "live" },
      lead: { seatId: "lead", agentId: "agent-lead-1", status: "live" },
      watcher: { seatId: "watcher", agentId: "agent-watcher-1", status: "live" },
      ...seatOverrides,
    },
  } as never;
}

class FakePaseo {
  readonly sends: { agentId: string; text: string; options?: unknown }[] = [];
  readonly timelineText: string;
  // WS4-01 permission-probe harness: default is healthy production -
  // every agent refetches with a genuine empty pendingPermissions array.
  // permissionCounts overrides per agent; permissionFailures throws;
  // permissionNulls models the not-refetchable null case.
  permissionCounts: Record<string, number> = {};
  permissionFailures = new Set<string>();
  permissionNulls = new Set<string>();
  // WS4-02a scan harness: per-agent timeline entry fixtures for the
  // pickup scan, and per-agent status/activeTurn shapes for recipient
  // classification. Defaults preserve the WS4-01 behavior exactly.
  timelineEntries: Record<string, readonly Record<string, unknown>[]> = {};
  statusByAgent: Record<string, { status: string; activeTurn?: unknown }> = {};
  constructor(timelineText = "") {
    this.timelineText = timelineText;
  }
  readonly agents = {
    ref: (id: string) => ({
      send: async (text: string, options?: unknown) => {
        this.sends.push({ agentId: id, text, options });
      },
      timeline: {
        refetch: async () => {
          if (id in this.timelineEntries) return { entries: this.timelineEntries[id]! };
          return {
            entries: this.timelineText === "" ? [] : [{ item: { type: "assistant_message", text: this.timelineText } }],
          };
        },
      },
      refresh: async () => {
        if (this.permissionFailures.has(id)) throw new Error("refresh failed: connection reset");
        if (this.permissionNulls.has(id)) return null;
        const count = this.permissionCounts[id] ?? 0;
        const statusShape = this.statusByAgent[id];
        return {
          agent: {
            pendingPermissions: Array.from({ length: count }, () => ({})),
            ...(statusShape !== undefined ? { status: statusShape.status, activeTurn: statusShape.activeTurn ?? null } : {}),
          },
        };
      },
    }),
  };
}

function watcherReport(items: Array<Record<string, unknown>>): string {
  return JSON.stringify({
    attention: items,
    evidenceRefs: ["activity:peer-1:turn-7"],
    quote: [{ ref: "activity:peer-1:turn-7", text: "TypeError: boom" }],
    coverage: { windowStart: null, windowEnd: null, agentsObserved: ["agent-peer-1"], truncated: false },
    confidence: "high",
    unknowns: [],
  });
}

async function setup(t: Parameters<typeof makeTempWorkspace>[0], options: { room?: object | null; timelineText?: string } = {}) {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const room = options.room === undefined ? roomState() : options.room;
  const roomRuntime = {
    findRoomForWorkspace: async () => room,
  };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false, heartbeatEnumerator: async () => ({ ok: true as const, heartbeats: [] }),
  });
  const paseo = new FakePaseo(options.timelineText ?? "");
  return { cwd, bridge, paseo, advance, deskRuntime };
}

test("watcher and supervisor doorbells are suppressed to prevent control-plane loops", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  // WS5-01b migration: drain the bootstrap heartbeat first so the control-plane
  // discriminant is exact - heartbeat pulses are correct system behavior.
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const baseline = paseo.sends.length;
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-watcher-1" }, agentFor(cwd, "watcher", "agent-watcher-1"));
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-supervisor-1" }, agentFor(cwd, "supervisor", "agent-supervisor-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.length, baseline, "control-plane doorbells generate zero traffic in either design");
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.suppressedControlPlaneDoorbells, 2);
});

test("Windows 8.3 short paths and long paths resolve to the same bridge entry", { skip: process.platform !== "win32" }, async (t) => {
  const { realpathSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { cwd, bridge } = await setup(t);
  const profileBase = (process.env.USERPROFILE ?? "").split(/[\\/]/).pop() ?? "";
  const shortBase = `${profileBase.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}~1`;
  const escapedBase = profileBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const shortCwd = profileBase.length > 0 ? cwd.replace(new RegExp(escapedBase, "i"), shortBase) : cwd;
  if (!shortCwd.includes(shortBase) || shortBase.length <= 1 || profileBase.replace(/[^A-Za-z0-9]/g, "").length <= 6) {
    t.skip("temp directory is not under an 8.3-shortenable user profile path");
    return;
  }
  const probeDir = join(shortCwd, "eightdot3probe");
  mkdirSync(probeDir, { recursive: true });
  const longDir = realpathSync.native(probeDir);
  if (longDir.toLowerCase() === probeDir.toLowerCase().replaceAll("/", "\\")) {
    t.skip("probe path does not exercise 8.3 aliasing on this machine");
    return;
  }
  const doorbell = { event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1", refs: [] as string[] };
  bridge.enqueueDoorbell(doorbell, { id: "peer-1", cwd: probeDir, workspaceId: "ws-1", metadata: { "slp/role": "peer" } });
  const snapshot = bridge.snapshot(longDir, "ws-1");
  assert.equal(snapshot.pending.doorbells, 1, "the short-path doorbell must be visible through the long-path snapshot");
});

test("snapshot reports the retired watcher truthfully even when the seat is live", async (t) => {
  // WS5-01b migration: the watcher is retired in every room. The RPC contract
  // union is frozen outside scope, so the truthful retirement state rides the
  // capability_gap shape with exact deliberate-retirement text. Never report
  // watcher-verified - nothing is verified.
  const { cwd, bridge, paseo } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.watcher.status, "capability_gap");
  assert.equal(snapshot.watcher.mode, "direct-unverified");
  if (snapshot.watcher.status === "capability_gap") {
    assert.match(snapshot.watcher.missingPrimitive, /watcher retired/);
    assert.match(snapshot.watcher.missingPrimitive, /deliberate/);
  }
  assert.equal(snapshot.journal.length, 0, "the routing journal is retired - empty is truthful");
  assert.equal(snapshot.pending.reportItems, 0, "report batching is retired - zero is truthful");
});

test("no room: doorbells counted as unroutable and snapshot reports capability gap", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t, { room: null });
  bridge.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.length, 0, "nothing sent without a room");
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.watcher.status, "capability_gap");
  assert.equal(snapshot.unroutableDoorbells, 1);
});

// --- SLP-ATT-01: catalog injection, durable continuity echo, reconcile digest ---

function extractJson(text: string): Record<string, unknown> {
  const begin = text.indexOf("---BEGIN-SLP-JSON---");
  const end = text.indexOf("---END-SLP-JSON---");
  if (begin === -1 || end === -1) throw new Error("message does not contain JSON markers");
  return JSON.parse(text.slice(begin + "---BEGIN-SLP-JSON---".length, end).trim()) as Record<string, unknown>;
}

function sweepReportWithCoverage(coverage: Record<string, unknown>): string {
  return JSON.stringify({
    attention: [],
    evidenceRefs: [],
    quote: [],
    coverage: { windowStart: "activity:peer-1:turn-1", windowEnd: "activity:peer-1:turn-9", agentsObserved: ["agent-peer-1"], truncated: false, ...coverage },
    confidence: "high",
    unknowns: [],
  });
}

async function sweepPayloadFor(cwd: string, bridge: PluginAttentionBridge, paseo: FakePaseo, advance: (ms: number) => void) {
  bridge.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  const sweep = paseo.sends.find((send) => send.agentId === "agent-watcher-1");
  assert.notEqual(sweep, undefined, "sweep delivered to the watcher");
  return extractJson(sweep!.text);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await readFile(target);
    return true;
  } catch {
    return false;
  }
}

test("absent desk: reconcile digest is explicitly absent and reading creates no desk state", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  // WS5-01b migration: the digest no longer travels in sweep payloads
  // (retired); the evidence surface is the read-only gather. Same wiring,
  // same probed content, same non-creation discipline.
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { status: string; incidents: unknown[]; capabilityGaps: unknown[] };
  assert.equal(reconcile.status, "absent", "no persistent desk means explicit absent, never failure or false-empty-ok");
  assert.deepEqual(reconcile.incidents, []);
  assert.deepEqual(reconcile.capabilityGaps, []);
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(cwd);
  assert.equal(entries.includes(".paseo-slp"), false, "reading for the digest must never create desk state");
});

test("reconcile digest content is exact against a fixture ledger", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { makeIdFactory } = await import("./test-helpers.ts");
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  const store = await deskRuntime.open(cwd);
  const actor = { id: "test-lead", role: "lead" as const };
  await store.recordIncident(actor, {
    fingerprint: "fp-permission-loop",
    severity: "warning",
    sourceRefs: [{ kind: "test", ref: "activity:peer-1:turn-3" }],
    quote: "permission requested again",
  });
  await store.recordCapabilityGap(actor, {
    family: "devin",
    capability: "permission lease",
    missingPrimitive: "no scoped lease primitive",
    neededBy: "read-only inventory phases",
    ownerAction: "design lease provenance",
    evidenceRefs: [{ kind: "test", ref: "docs:ki-07" }],
  });
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false, heartbeatEnumerator: async () => ({ ok: true as const, heartbeats: [] }) });
  const paseo = new FakePaseo();
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as {
    status: string;
    incidents: unknown[];
    capabilityGaps: unknown[];
    notes: string[];
  };
  assert.equal(reconcile.status, "ok");
  assert.deepEqual(reconcile.incidents, [
    { id: "incident-001", state: "open", severity: "warning", fingerprint: "fp-permission-loop" },
  ]);
  assert.deepEqual(reconcile.capabilityGaps, [
    { id: "capability-gap-001", status: "open", capability: "permission lease" },
  ]);
  assert.deepEqual(reconcile.notes, []);
});

// ---------------------------------------------------------------------------
// SLP-WS4-01: heartbeat fallback wiring through the existing pump only
// ---------------------------------------------------------------------------

// WS5-01b migration: the heartbeat is a surviving message path - delivered
// to the supervisor at cadence as a mechanical pulse. The observable surface
// is the message text itself; the detail rides verbatim after the prefix.
function heartbeatSends(paseo: FakePaseo): Array<{ agentId: string; text: string }> {
  return paseo.sends.filter((send) => send.agentId === "agent-supervisor-1" && send.text.startsWith("room heartbeat - "));
}

function heartbeatDetailsOf(text: string): string {
  return text.slice("room heartbeat - ".length);
}

test("WS4-01 bootstrap: a room with no signals fires exactly one heartbeat sweep carrying the bootstrap reason", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const beats = heartbeatSends(paseo);
  assert.equal(beats.length, 1, "bootstrap heartbeat produced exactly one cadence pulse");
  assert.equal(beats[0]!.text.includes("bootstrap"), true, "the decision reason rides the pulse verbatim");
});

test("WS4-01 no duplicate storm: repeated pumps inside the interval emit no further heartbeat", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatSends(paseo).length, 1, "bootstrap baseline");
  for (let i = 0; i < 5; i += 1) {
    advance(3_000);
    await bridge.pump(paseo as never);
  }
  assert.equal(heartbeatSends(paseo).length, 1, "no duplicate heartbeat storm across repeated pumps");
});

test("WS4-01 activity reset: non-heartbeat doorbells defer the heartbeat; idle rooms fire on the 60-minute cadence", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  // Bootstrap fires on pump one; drain it.
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatSends(paseo).length, 1, "bootstrap baseline");
  // Idle: 59 minutes after the bootstrap heartbeat - still inside the idle interval.
  advance(59 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatSends(paseo).length, 1, "no idle heartbeat before the 60-minute interval");
  // Cross the idle interval: the second heartbeat fires.
  advance(2 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatSends(paseo).length, 2, "idle heartbeat fires after the 60-minute cadence");
});

test("WS4-01 active reset: activity since the last heartbeat selects the 15-minute active interval", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatSends(paseo).length, 1, "bootstrap baseline");
  // Activity after the bootstrap heartbeat: the room is active now.
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  const afterActivity = heartbeatSends(paseo).length;
  // 14 minutes after the activity: inside the active interval, no new heartbeat.
  advance(14 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const fourteenMin = heartbeatSends(paseo).length;
  assert.equal(fourteenMin - afterActivity <= 1, true, "no active heartbeat before 15 minutes elapse");
  // Cross the 15-minute active interval: heartbeat fires well before the idle 60.
  advance(2 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const beats = heartbeatSends(paseo);
  assert.equal(beats.length >= 2, true, "active heartbeat fired on the 15-minute cadence");
  assert.equal(beats[beats.length - 1]!.text.includes("active"), true, "the decision reason names the active state");
});

test("WS4-01 closed bridge: no heartbeat is emitted after close", async (t) => {
  const { cwd, bridge, paseo } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.close();
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.length, 0, "a closed bridge emits nothing");
});

test("WS4-01 reconcile digest carries per-seat pendingPermission counts from live probes - scalar, never invented", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false, heartbeatEnumerator: async () => ({ ok: true as const, heartbeats: [] }) });
  const paseo = new FakePaseo();
  paseo.permissionCounts = { "agent-supervisor-1": 2, "agent-lead-1": 0, "agent-watcher-1": 5 };
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { status: string; pendingPermissions: Array<{ seat: string; agentId: string; count: number | null }>; notes: string[] };
  // WS5-01a in-place update justification: entries gain the additive scalar
  // oldestSince (permission-wait age, R5). Fake entries carry no platform
  // timestamps, so the honest first-open fallback dates waits from when the
  // bridge observed them; count-zero seats carry null. The scalar-count
  // intent is unchanged - age is asserted by shape, never text or payload.
  assert.deepEqual(reconcile.pendingPermissions.map(({ seat, agentId, count }) => ({ seat, agentId, count })), [
    { seat: "lead", agentId: "agent-lead-1", count: 0 },
    { seat: "supervisor", agentId: "agent-supervisor-1", count: 2 },
    { seat: "watcher", agentId: "agent-watcher-1", count: 5 },
  ], "live-probed counts keyed to seats, sorted deterministically, scalar only");
  for (const entry of reconcile.pendingPermissions as unknown as Array<{ seat: string; count: number | null; oldestSince: string | null }>) {
    if (typeof entry.count === "number" && entry.count > 0) {
      assert.equal(typeof entry.oldestSince, "string", `seat ${entry.seat} with an open wait carries age evidence`);
      assert.ok(Number.isFinite(Date.parse(entry.oldestSince as string)), "oldestSince is a valid ISO timestamp");
    } else {
      assert.equal(entry.oldestSince, null, `seat ${entry.seat} with no open wait carries null age`);
    }
  }
});

test("WS4-01 permission probe failure is explicit unavailable, never an invented zero", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false, heartbeatEnumerator: async () => ({ ok: true as const, heartbeats: [] }) });
  const paseo = new FakePaseo();
  paseo.permissionCounts = { "agent-lead-1": 1 };
  paseo.permissionFailures = new Set(["agent-watcher-1"]);
  paseo.permissionNulls = new Set(["agent-supervisor-1"]);
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { pendingPermissions: Array<{ seat: string; count: number | null }>; notes: string[] };
  const watcherEntry = reconcile.pendingPermissions.find((entry) => entry.seat === "watcher");
  assert.equal(watcherEntry?.count, null, "a failed probe is null, never an invented zero");
  const supervisorEntry = reconcile.pendingPermissions.find((entry) => entry.seat === "supervisor");
  assert.equal(supervisorEntry?.count, null, "a null refetch is explicit unavailability, never zero");
  const leadEntry = reconcile.pendingPermissions.find((entry) => entry.seat === "lead");
  assert.equal(leadEntry?.count, 1, "a successful probe keeps its genuine count");
  assert.equal(reconcile.notes.length > 0, true, "unavailability is explained in notes");
  assert.equal(reconcile.notes.some((note) => note.includes("never") && note.includes("zero")), true, "the digest itself explains that null is never an invented zero");
});

test("WS4-01 digest in the delivered sweep carries non-terminal assignments and incomplete merge entries from the desk", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const { makeIdFactory } = await import("./test-helpers.ts");
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock(), idFactory: makeIdFactory() });
  t.after(async () => deskRuntime.closeAll());
  const store = await deskRuntime.open(cwd);
  const actor = { id: "test-lead", role: "lead" as const };
  const assignment = await store.createAssignment(actor, {
    title: "stall candidate",
    goal: "prove reconcile visibility",
    acceptance: ["visible in the digest"],
    scope: { paths: ["src/**"] },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  });
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false, heartbeatEnumerator: async () => ({ ok: true as const, heartbeats: [] }) });
  const paseo = new FakePaseo();
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { assignments: Array<{ id: string; status: string; ownerAgentId: string }> };
  const entry = reconcile.assignments.find((candidate) => candidate.id === assignment.id);
  assert.notEqual(entry, undefined, "the non-terminal assignment is visible in the digest");
  assert.equal(entry?.status, "open");
  assert.equal(entry?.ownerAgentId, "peer-1");
  assert.deepEqual(Object.keys(entry ?? {}).sort(), ["id", "ownerAgentId", "status", "updatedAt"], "assignment entries carry only small scalar fields");
});


// ---------------------------------------------------------------------------
// SLP-WS4-02a: dispatch expectation scanning, escalation and completion
// continuation inside the existing pump
// ---------------------------------------------------------------------------

const DISPATCH_CLOCK_START = 1_000_000;

async function seedExpectation(cwd: string, deskRuntime: DeskRuntime, overrides: Record<string, unknown> = {}) {
  const { DispatchExpectationStore } = await import("../../server/plugin/dispatch.ts");
  const filePath = join(deskRuntime.deskDirFor(cwd), "dispatch-expectations.json");
  const store = new DispatchExpectationStore({ filePath, clock: () => DISPATCH_CLOCK_START });
  const base = {
    id: "exp-seed-1",
    messageId: "msg-seed-1",
    workspaceId: "ws-1",
    senderSeat: "lead",
    senderAgentId: "agent-lead-1",
    recipientSeat: "peer-seat-1",
    recipientAgentId: "agent-peer-1",
    admittedAt: new Date(DISPATCH_CLOCK_START).toISOString(),
    state: "admitted",
    stateAt: new Date(DISPATCH_CLOCK_START).toISOString(),
    pickupRef: null,
    escalatedAt: null,
    completionNotifiedAt: null,
    evidence: ["admitted"],
  };
  await store.admit({ ...base, ...overrides } as never);
  return { filePath };
}

async function readSeededExpectations(filePath: string) {
  const content = await readFile(filePath, "utf8");
  return (JSON.parse(content) as { expectations: Array<Record<string, unknown>> }).expectations;
}

function pickupFixtureEntries(messageId: string, turnId = "turn-7") {
  return [
    { item: { type: "user_message", text: "the dispatched payload" }, turnId },
    { item: { type: "tool_call", callId: "paseo-agent-message:" + messageId, name: "agent_message" }, turnId },
  ];
}

// WS5-01b migration: dispatch escalations surface as mechanical escalation
// messages to the supervisor, carrying the scan's classification detail
// verbatim from durable evidence. Never watcher-feed doorbell text.
function dispatchEscalationTexts(paseo: FakePaseo): string[] {
  return paseo.sends
    .filter((send) => send.agentId === "agent-supervisor-1" && send.text.includes("expectation-escalated"))
    .map((send) => send.text);
}

test("WS4-02a pickup scan: exact timeline evidence transitions the expectation to picked-up with the evidence ref", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  paseo.timelineEntries = { "agent-peer-1": pickupFixtureEntries("msg-seed-1") };
  await bridge.pump(paseo as never);
  const expectations = await readSeededExpectations(filePath);
  assert.equal(expectations.length, 1);
  assert.equal(expectations[0]!.state, "picked-up");
  assert.equal(expectations[0]!.pickupRef, "paseo-agent-message:msg-seed-1;turn:turn-7", "evidence ref is exact - never timeline text");
});

test("WS4-02a absence is never loss: a young admitted expectation with no evidence stays admitted and silent", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  advance(3_000);
  await bridge.pump(paseo as never);
  const expectations = await readSeededExpectations(filePath);
  assert.equal(expectations[0]!.state, "admitted", "absence of evidence changes nothing while young");
  assert.equal(dispatchEscalationTexts(paseo).length, 0, "no escalation while the admission is young");
  assert.equal(paseo.sends.some((send) => send.agentId === "agent-lead-1"), false, "no completion traffic either");
});

test("WS4-02a idle-aging escalation: aged admission escalates exactly once through the attention pipeline with honest unknown-language", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const aged = new Date(DISPATCH_CLOCK_START - 12 * 60 * 1000).toISOString();
  const { filePath } = await seedExpectation(cwd, deskRuntime, { admittedAt: aged, stateAt: aged });
  paseo.statusByAgent = { "agent-peer-1": { status: "idle", activeTurn: null } };
  await bridge.pump(paseo as never);
  let expectations = await readSeededExpectations(filePath);
  assert.equal(expectations[0]!.state, "escalated");
  advance(5_000);
  await bridge.pump(paseo as never);
  assert.equal(typeof expectations[0]!.escalatedAt, "string");
  const firstPassDetails = dispatchEscalationTexts(paseo);
  assert.equal(firstPassDetails.length, 1, "exactly one mechanical escalation");
  assert.match(firstPassDetails[0]!, /idle/);
  assert.match(firstPassDetails[0]!, /never proof of loss/);
  assert.doesNotMatch(firstPassDetails[0]!, /\blost\b|\bdropped\b/i);
  for (let i = 0; i < 3; i += 1) {
    advance(5_000);
    await bridge.pump(paseo as never);
  }
  expectations = await readSeededExpectations(filePath);
  assert.equal(expectations[0]!.state, "escalated");
  const allDetails = dispatchEscalationTexts(paseo);
  assert.equal(allDetails.length, 1, "still exactly one escalation across repeated pumps - no dup storm");
});

test("WS4-02a busy classification: a running recipient escalates with queue-wait-may-be-legitimate language", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const aged = new Date(DISPATCH_CLOCK_START - 12 * 60 * 1000).toISOString();
  await seedExpectation(cwd, deskRuntime, { admittedAt: aged, stateAt: aged });
  paseo.statusByAgent = { "agent-peer-1": { status: "running", activeTurn: { turnId: "turn-live", startedAt: null } } };
  await bridge.pump(paseo as never);
  advance(5_000);
  await bridge.pump(paseo as never);
  const details = dispatchEscalationTexts(paseo);
  assert.equal(details.length, 1);
  assert.match(details[0]!, /busy/);
  assert.match(details[0]!, /queue wait may be legitimate/);
  assert.doesNotMatch(details[0]!, /\blost\b|\bdropped\b/i);
});

test("WS4-02a expiry: beyond the terminal window the expectation expires unknown, never declared lost", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const aged = new Date(DISPATCH_CLOCK_START - 61 * 60 * 1000).toISOString();
  const { filePath } = await seedExpectation(cwd, deskRuntime, { admittedAt: aged, stateAt: aged });
  paseo.statusByAgent = { "agent-peer-1": { status: "idle", activeTurn: null } };
  await bridge.pump(paseo as never);
  advance(5_000);
  await bridge.pump(paseo as never);
  const expectations = await readSeededExpectations(filePath);
  assert.equal(expectations[0]!.state, "expired-unknown");
  // WS5-01b migration: the doorbell surfacing this pin asserted was pure
  // watcher feed and dies with the retirement. The anomaly already surfaced
  // mechanically at the aging threshold; expiry is terminal finalization.
  // What survives unweakened: the transition happens exactly once and the
  // durable record carries the terminal-unknown honesty verbatim.
  const evidence = (expectations[0]!.evidence as string[]).join("\n");
  assert.match(evidence, /expired-unknown/, "the terminal transition is recorded exactly");
  assert.match(evidence, /never proof of loss/, "the durable record keeps the honest unknown-language");
});

test("WS4-02a completion: exact turn completion notifies the sender exactly once with control-plane attribution", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  paseo.timelineEntries = { "agent-peer-1": pickupFixtureEntries("msg-seed-1", "turn-7") };
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal((await readSeededExpectations(filePath))[0]!.state, "picked-up");
  // The recipient's processing turn completes - the hook-plane signal carries the exact turn ref.
  bridge.enqueueDoorbell(
    { event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1", refs: ["agent:agent-peer-1", "turn:turn-7"] },
    agentFor(cwd, "peer", "agent-peer-1"),
  );
  advance(3_000);
  await bridge.pump(paseo as never);
  const notifications = paseo.sends.filter((send) => send.agentId === "agent-lead-1" && send.text.includes("room completion notice"));
  assert.equal(notifications.length, 1, "exactly one completion notification to the sender");
  assert.match(notifications[0]!.text, /exp-seed-1/);
  assert.match(notifications[0]!.text, /not a recipient-authored reply/);
  assert.equal((notifications[0]!.options as { sourceAgentId?: unknown }).sourceAgentId, "agent-peer-1", "truthful attribution - the completion fact originates with the recipient seat");
  assert.equal((notifications[0]!.options as { activeTurnBehavior?: unknown }).activeTurnBehavior, "queue");
  const expectations = await readSeededExpectations(filePath);
  assert.equal(expectations[0]!.state, "completed");
  assert.equal(typeof expectations[0]!.completionNotifiedAt, "string");
  // Repeated pumps never duplicate.
  for (let i = 0; i < 3; i += 1) {
    advance(3_000);
    await bridge.pump(paseo as never);
  }
  assert.equal(paseo.sends.filter((send) => send.agentId === "agent-lead-1" && send.text.includes("room completion notice")).length, 1, "exactly once - no dup storm");
});

test("WS4-02a no notification for never-picked-up expectations even when some turn completes", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await seedExpectation(cwd, deskRuntime, {});
  bridge.enqueueDoorbell(
    { event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1", refs: ["agent:agent-peer-1", "turn:turn-7"] },
    agentFor(cwd, "peer", "agent-peer-1"),
  );
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.some((send) => send.agentId === "agent-lead-1"), false, "never-picked-up expectations escalate later - they never complete-notify");
});

test("WS4-02a wrong-turn completion never satisfies exact correlation", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  paseo.timelineEntries = { "agent-peer-1": pickupFixtureEntries("msg-seed-1", "turn-7") };
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal((await readSeededExpectations(filePath))[0]!.state, "picked-up");
  bridge.enqueueDoorbell(
    { event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1", refs: ["agent:agent-peer-1", "turn:turn-99"] },
    agentFor(cwd, "peer", "agent-peer-1"),
  );
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.some((send) => send.agentId === "agent-lead-1" && send.text.includes("room completion notice")), false, "an unrelated turn of the same recipient never completes the dispatch");
  assert.equal((await readSeededExpectations(filePath))[0]!.state, "picked-up");
});

test("WS4-02a restart survival: durable dedup anchors survive bridge reinstantiation - no duplicate notification", async (t) => {
  const { cwd, bridge, paseo, deskRuntime, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  paseo.timelineEntries = { "agent-peer-1": pickupFixtureEntries("msg-seed-1", "turn-7") };
  advance(3_000);
  await bridge.pump(paseo as never);
  bridge.enqueueDoorbell(
    { event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1", refs: ["agent:agent-peer-1", "turn:turn-7"] },
    agentFor(cwd, "peer", "agent-peer-1"),
  );
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.filter((send) => send.agentId === "agent-lead-1" && send.text.includes("room completion notice")).length, 1, "first bridge notified exactly once");
  assert.equal((await readSeededExpectations(filePath))[0]!.state, "completed");
  await bridge.close();

  // Reinstantiation: a fresh bridge over the same workspace re-observes the
  // same completion. The durable completionNotifiedAt must suppress any dupe.
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock } = makeMsClock();
  const freshBridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false, heartbeatEnumerator: async () => ({ ok: true as const, heartbeats: [] }) });
  t.after(async () => freshBridge.close());
  freshBridge.enqueueDoorbell(
    { event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1", refs: ["agent:agent-peer-1", "turn:turn-7"] },
    agentFor(cwd, "peer", "agent-peer-1"),
  );
  await freshBridge.pump(paseo as never);
  assert.equal(
    paseo.sends.filter((send) => send.agentId === "agent-lead-1" && send.text.includes("room completion notice")).length,
    1,
    "the durable dedup anchor survives reinstantiation - still exactly one notification",
  );
});


// ---------------------------------------------------------------------------
// SLP-WS4-02b: heartbeat urgency refinement - cached expectation/desk-work
// signals drive the active cadence with exact signal-class reason labeling
// ---------------------------------------------------------------------------

// WS5-01b migration: the cadence discriminant is heartbeat pulse messages
// to the supervisor, never raw send count - mechanical escalations are
// correct system traffic that must not confound the heartbeat measurement.
function heartbeatCount(paseo: FakePaseo): number {
  return heartbeatSends(paseo).length;
}

function lastHeartbeatDetails(paseo: FakePaseo): string[] {
  const beats = heartbeatSends(paseo);
  if (beats.length === 0) return [];
  return [heartbeatDetailsOf(beats[beats.length - 1]!.text)];
}

test("WS4-02b urgency: an open admitted/escalated expectation drives the active cadence with zero activity, reason names expectation-open exactly", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await seedExpectation(cwd, deskRuntime, {});
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "bootstrap baseline");
  advance(14 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "inside the active interval no new heartbeat fires");
  advance(2 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 2, "urgency-active heartbeat fired on the 15-minute cadence - idle would wait 60");
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
  assert.notEqual(detail, undefined, "the decision detail carries the signal-class label");
  assert.match(detail!, /^active-signals: expectation-open \| /, "the driving class is named exactly");
  assert.equal(detail!.includes("activity"), false, "zero doorbell activity means no activity driver");
  assert.equal(detail!.includes("desk-work-open"), false, "no desk work in this fixture");
});

test("WS4-02b urgency: an escalated expectation still drives urgency - the open classes are exactly admitted and escalated", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const aged = new Date(DISPATCH_CLOCK_START - 12 * 60 * 1000).toISOString();
  await seedExpectation(cwd, deskRuntime, { admittedAt: aged, stateAt: aged });
  paseo.statusByAgent = { "agent-peer-1": { status: "idle", activeTurn: null } };
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo) >= 2, true, "escalated expectation keeps the room urgency-active on the active cadence");
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
  assert.notEqual(detail, undefined);
  assert.match(detail!, /^active-signals: expectation-open \| /, "escalated is an urgency-driving class");
});

test("WS4-02b urgency: a picked-up expectation never drives urgency - exact class boundary", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await seedExpectation(cwd, deskRuntime, {});
  paseo.timelineEntries = { "agent-peer-1": pickupFixtureEntries("msg-seed-1") };
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "bootstrap baseline only");
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "picked-up is verifiably in-flight work - no urgency, the room stays on the idle cadence");
});

test("WS4-02b urgency: expired-unknown is terminal and never urgency-active", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const aged = new Date(DISPATCH_CLOCK_START - 61 * 60 * 1000).toISOString();
  await seedExpectation(cwd, deskRuntime, { admittedAt: aged, stateAt: aged });
  paseo.statusByAgent = { "agent-peer-1": { status: "idle", activeTurn: null } };
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("active-signals: expectation-open"));
  assert.equal(detail, undefined, "a terminal expired-unknown expectation never drives urgency");
});

test("WS4-02b no urgency: a zero-expectation zero-desk-work room stays on the idle cadence with no urgency labels", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "bootstrap baseline");
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "no urgency means no active cadence - 16 minutes is inside the idle interval");
  advance(45 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 2, "the idle heartbeat fires only after the 60-minute cadence");
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("idle"));
  assert.notEqual(detail, undefined, "the firing is an idle-cadence decision");
  assert.equal(lastHeartbeatDetails(paseo).some((candidate) => candidate.includes("active-signals:")), false, "no active determination means no signal-class label");
});

test("WS4-02b desk work: a non-terminal assignment drives the active cadence with zero activity, reason names desk-work-open exactly", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  const store = await deskRuntime.open(cwd);
  await store.createAssignment({ id: "test-lead", role: "lead" } as never, {
    title: "urgency fixture",
    goal: "prove desk-work urgency",
    acceptance: ["visible"],
    scope: { paths: ["src/**"] },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  } as never);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "bootstrap baseline");
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 2, "non-terminal desk work drives the active cadence with zero doorbell activity");
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
  assert.notEqual(detail, undefined);
  assert.match(detail!, /^active-signals: desk-work-open \| /, "the driving class is named exactly");
});

test("WS4-02b activity unchanged: doorbell activity still drives the active cadence and labels the activity class exactly", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "bootstrap baseline");
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
  assert.notEqual(detail, undefined, "activity-driven firing carries the signal-class label");
  assert.match(detail!, /^active-signals: activity \| /, "activity is the exactly-named sole driver - demotion of activity-only rooms is out of scope and behavior is unchanged");
});

test("WS4-02b combined drivers: activity plus an open expectation names every driving class deterministically", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await seedExpectation(cwd, deskRuntime, {});
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const detail = lastHeartbeatDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
  assert.notEqual(detail, undefined);
  assert.match(detail!, /^active-signals: activity\+expectation-open \| /, "every true driver is named in deterministic order");
});

test("WS4-02b no duplicate storm with urgency: repeated pumps inside the active interval emit no further heartbeat", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await seedExpectation(cwd, deskRuntime, {});
  await bridge.pump(paseo as never);
  advance(3_000);
  for (let i = 0; i < 6; i += 1) {
    await bridge.pump(paseo as never);
    advance(1_000);
  }
  await bridge.pump(paseo as never);
  assert.equal(heartbeatCount(paseo), 1, "urgency never amplifies into a heartbeat storm");
});

test("WS4-02b closed bridge: no heartbeat is emitted after close even with urgency open", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await seedExpectation(cwd, deskRuntime, {});
  await bridge.close();
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.length, 0, "a closed bridge emits nothing - urgency never resurrects it");
});

// ---------------------------------------------------------------------------
// SLP-WS4-02b: reconcile digest expectation counts in the delivered sweep
// ---------------------------------------------------------------------------

test("WS4-02b digest: the delivered sweep carries exact per-state-class expectation counts from the durable store", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await seedExpectation(cwd, deskRuntime, {});
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { dispatchExpectations?: unknown };
  assert.deepEqual(reconcile.dispatchExpectations, { admitted: 1, escalated: 0, pickedUp: 0 }, "exact scalar counts per state class, read from the durable store");
});

test("WS4-02b digest: an absent expectation store reads as truthful zero counts, never null", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { dispatchExpectations?: { admitted: unknown } };
  assert.deepEqual(reconcile.dispatchExpectations, { admitted: 0, escalated: 0, pickedUp: 0 }, "absent file means zero expectations exist - a true zero, distinct from unavailable null");
});

test("WS4-02b digest: a corrupt expectation store yields explicit null counts plus notes, never invented zeroes", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  const { writeFile } = await import("node:fs/promises");
  await writeFile(filePath, "this is not valid json", "utf8");
  const reconcile = (await bridge.gatherReconcileEvidence(cwd, "ws-1", paseo as never)) as unknown as { dispatchExpectations?: { admitted: unknown }; notes?: string[] };
  assert.deepEqual(reconcile.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "corruption is explicit null - zero would invent an all-clear");
  assert.equal((reconcile.notes ?? []).some((note) => note.includes("never") && note.includes("zero")), true, "the digest explains that null is never an invented zero");
});

// ---------------------------------------------------------------------------
// A1-phase-2b: heartbeat visibility pump integration - the fail-safe and the
// projection rewrite exercised end-to-end through the pump.
// ---------------------------------------------------------------------------

test("heartbeat fail-safe: enumeration failure consumes the last-known durable projection, never a fabricated empty", async (t) => {
  // Controllable enumerator: null means enumeration failure.
  let mode: "fail" | "empty" = "fail";
  const enumerator = async () =>
    mode === "fail" ? { ok: false as const, message: "injected enumeration failure" } : { ok: true as const, heartbeats: [] };
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false,
    heartbeatEnumerator: enumerator as never,
  });
  t.after(async () => bridge.close());
  const paseo = new FakePaseo("");
  const deskDir = deskRuntime.deskDirFor(cwd);
  await mkdir(deskDir, { recursive: true });
  // Pre-seed the durable projection: an unbounded heartbeat observed last pump.
  await writeFile(
    join(deskDir, "heartbeats.json"),
    JSON.stringify({
      version: 2,
      enumeratedAt: 5_000,
      heartbeats: [
        {
          name: "hb-stale-1",
          targetRole: "peer",
          cadence: "cron:*/15 * * * *",
          maxRuns: null,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          status: "active",
          lastRunAt: null,
        },
      ],
      lastEnumerationError: null,
    }),
    "utf8",
  );
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const ledgerRaw = await readFile(join(deskDir, "escalations.json"), "utf8");
  const ledger = JSON.parse(ledgerRaw);
  const record = ledger.records.find((r: { key: string; open?: boolean }) => r.key === "heartbeat-anomaly:unbounded:hb-stale-1");
  assert.ok(record, "enumeration failure must still detect from the last-known projection");
  assert.equal(record.open, true);
  // The failed enumeration never rewrote the projection: the file stands.
  const projectionAfterFail = JSON.parse(await readFile(join(deskDir, "heartbeats.json"), "utf8"));
  assert.equal(projectionAfterFail.heartbeats.length, 1, "failed read never rewrites evidence");
  assert.equal(projectionAfterFail.enumeratedAt, 5_000, "stale timestamp honest - the projection is not refreshed");
  // Recovery: enumeration succeeds with zero heartbeats - projection rewrites
  // wholesale and the condition closes by absence.
  mode = "empty";
  await bridge.pump(paseo as never);
  const projectionAfterRecovery = JSON.parse(await readFile(join(deskDir, "heartbeats.json"), "utf8"));
  assert.equal(projectionAfterRecovery.heartbeats.length, 0, "successful enumeration rewrites wholesale");
  const ledgerAfter = JSON.parse(await readFile(join(deskDir, "escalations.json"), "utf8"));
  const recordAfter = ledgerAfter.records.find((r: { key: string; open?: boolean }) => r.key === "heartbeat-anomaly:unbounded:hb-stale-1");
  assert.equal(recordAfter?.open, false, "the condition closes by absence once the heartbeat is genuinely gone");
});

test("heartbeat visibility: a live unbounded heartbeat in the enumeration surfaces as an escalation in one pump", async (t) => {
  const enumerator = async () => ({
    ok: true as const,
    heartbeats: [
      {
        name: "hb-live-1",
        targetRole: "peer",
        cadence: "cron:*/15 * * * *",
        maxRuns: null,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        status: "active",
        lastRunAt: null,
      },
    ],
  });
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false,
    heartbeatEnumerator: enumerator as never,
  });
  t.after(async () => bridge.close());
  const paseo = new FakePaseo("");
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const deskDir = deskRuntime.deskDirFor(cwd);
  const projection = JSON.parse(await readFile(join(deskDir, "heartbeats.json"), "utf8"));
  assert.equal(projection.heartbeats[0]?.name, "hb-live-1", "the projection ledger is the enumeration verbatim");
  const ledger = JSON.parse(await readFile(join(deskDir, "escalations.json"), "utf8"));
  const record = ledger.records.find((r: { key: string; open?: boolean }) => r.key === "heartbeat-anomaly:unbounded:hb-live-1");
  assert.ok(record, "the unbounded heartbeat surfaces as a mechanical escalation");
  assert.equal(record.open, true);
});

// ---------------------------------------------------------------------------
// FIX-heartbeat-projection R5: verbatim platform shapes, liveness window,
// error-carrying bounded path, v1->v2 transition, absent-desk invariant.
// ---------------------------------------------------------------------------

test("R5 extraction: the verbatim production metronome record projects exactly - object cadence, nested target, absent createdBy", () => {
  // Verbatim capture from the production diagnostic (diag-heartbeat-enumeration.md).
  const verbatim = {
    id: "9c57f22f",
    name: "overnight-metronome",
    prompt: "OVERNIGHT METRONOME wake",
    cadence: { type: "cron", expression: "23 * * * *" },
    target: { type: "agent", agentId: "d7bbd201-1336-4a85-b7cf-09c2dac452b7" },
    status: "active",
    createdAt: "2026-11-30T15:31:02.947Z",
    updatedAt: "2026-11-30T19:25:22.204Z",
    nextRunAt: "2026-11-30T20:23:00.000Z",
    lastRunAt: "2026-11-30T19:25:22.204Z",
    pausedAt: null,
    expiresAt: "2026-12-01T02:31:02.939Z",
    maxRuns: 10,
  };
  const seats = new Map([["supervisor", "d7bbd201-1336-4a85-b7cf-09c2dac452b7"]]);
  const projection = projectScheduleForVisibility(verbatim, seats);
  assert.ok(projection, "a room-targeting schedule projects");
  assert.equal(projection?.name, "overnight-metronome");
  assert.equal(projection?.targetRole, "supervisor");
  assert.equal(projection?.cadence, "cron:23 * * * *", "object cadence renders type:expression verbatim");
  assert.equal(projection?.maxRuns, 10);
  assert.equal(projection?.expiresAt, "2026-12-01T02:31:02.939Z");
  assert.equal(projection?.status, "active", "platform run state projects truthfully");
  assert.equal(projection?.lastRunAt, "2026-11-30T19:25:22.204Z", "lastRunAt is the verbatim firing evidence");
  assert.equal("runsConsumed" in (projection as object), false, "unmeasurable run counts never fabricate");
  assert.equal("armedBy" in (projection as object), false, "absent arming identity never fabricates");
  // Non-room target excludes, never guesses.
  const foreign = projectScheduleForVisibility({ ...verbatim, target: { type: "agent", agentId: "00000000-0000-0000-0000-000000000000" } }, seats);
  assert.equal(foreign, null, "a schedule targeting a non-room agent is not room-visible");
});

test("R5 liveness window: unchanged content skips rewrite inside the window and refreshes enumeratedAt after it", async (t) => {
  const heartbeat = {
    name: "hb-live-1",
    targetRole: "peer",
    cadence: "cron:23 * * * *",
    maxRuns: 4,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: "active",
    lastRunAt: null,
  };
  const enumerator = async () => ({ ok: true as const, heartbeats: [heartbeat] });
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false,
    heartbeatEnumerator: enumerator as never,
  });
  t.after(async () => bridge.close());
  const paseo = new FakePaseo("");
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const deskDir = deskRuntime.deskDirFor(cwd);
  const firstBytes = await readFile(join(deskDir, "heartbeats.json"), "utf8");
  const first = JSON.parse(firstBytes);
  assert.equal(first.version, 2);
  // Inside the window: content-identical pump is a no-op, byte-for-byte.
  advance(100_000);
  await bridge.pump(paseo as never);
  const insideBytes = await readFile(join(deskDir, "heartbeats.json"), "utf8");
  assert.equal(insideBytes, firstBytes, "unchanged content inside the window never rewrites - no write amplification");
  // Past the window: the liveness refresh rewrites with a fresh enumeratedAt.
  advance(250_000);
  await bridge.pump(paseo as never);
  const refreshed = JSON.parse(await readFile(join(deskDir, "heartbeats.json"), "utf8"));
  assert.ok(refreshed.enumeratedAt > first.enumeratedAt, "staleness beyond the window refreshes the liveness timestamp");
  assert.equal(
    JSON.stringify({ ...refreshed, enumeratedAt: 0 }),
    JSON.stringify({ ...first, enumeratedAt: 0 }),
    "the refresh changes only the timestamp - content stands verbatim",
  );
});

test("R5 error-carrying: a repeated failure inside the window never amplifies writes; recovery clears the error", async (t) => {
  let mode: "fail" | "ok" = "fail";
  const enumerator = async () =>
    mode === "fail" ? { ok: false as const, message: "injected enumeration failure" } : { ok: true as const, heartbeats: [] };
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false,
    heartbeatEnumerator: enumerator as never,
  });
  t.after(async () => bridge.close());
  const paseo = new FakePaseo("");
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const deskDir = deskRuntime.deskDirFor(cwd);
  // Failure with no prior projection DOES create the error-carrying file:
  // visible failure, the exact inversion of silent failure.
  const failBytes = await readFile(join(deskDir, "heartbeats.json"), "utf8");
  const failLedger = JSON.parse(failBytes);
  assert.equal(failLedger.lastEnumerationError?.message, "injected enumeration failure");
  assert.equal(failLedger.enumeratedAt, 0, "never-succeeded is honest zero, not a fabricated success time");
  // Same failure again within the window: no rewrite.
  advance(100_000);
  await bridge.pump(paseo as never);
  assert.equal(await readFile(join(deskDir, "heartbeats.json"), "utf8"), failBytes, "repeated identical failure inside the window never amplifies");
  // Recovery: success clears the error in the written projection.
  mode = "ok";
  await bridge.pump(paseo as never);
  const recovered = JSON.parse(await readFile(join(deskDir, "heartbeats.json"), "utf8"));
  assert.equal(recovered.lastEnumerationError, null, "recovery clears the error evidence");
  assert.ok(recovered.enumeratedAt > 0, "success time honest after recovery");
});

test("R5 v1 transition: a pre-existing v1 projection is not read as valid and rewrites wholesale to v2 on success", async (t) => {
  const heartbeat = {
    name: "hb-live-1",
    targetRole: "peer",
    cadence: "cron:23 * * * *",
    maxRuns: 4,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: "active",
    lastRunAt: null,
  };
  const enumerator = async () => ({ ok: true as const, heartbeats: [heartbeat] });
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false,
    heartbeatEnumerator: enumerator as never,
  });
  t.after(async () => bridge.close());
  const paseo = new FakePaseo("");
  const deskDir = deskRuntime.deskDirFor(cwd);
  await mkdir(deskDir, { recursive: true });
  // The exact v1 production shape, from the integrated diagnostic evidence.
  await writeFile(
    join(deskDir, "heartbeats.json"),
    JSON.stringify({
      version: 1,
      enumeratedAt: 1796061361305,
      heartbeats: [
        {
          name: "overnight-metronome",
          targetRole: "supervisor",
          cadence: "unknown",
          maxRuns: 10,
          runsConsumed: 0,
          expiresAt: "2026-12-01T02:31:02.939Z",
          armedBy: "unknown",
        },
      ],
    }),
    "utf8",
  );
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const rewritten = JSON.parse(await readFile(join(deskDir, "heartbeats.json"), "utf8"));
  assert.equal(rewritten.version, 2, "the v1 file rewrites wholesale to v2 on the first successful enumeration");
  assert.equal(rewritten.heartbeats[0]?.name, "hb-live-1", "v1 content never contaminates the v2 projection");
  assert.equal(rewritten.lastEnumerationError, null);
});

test("R5 absent-desk invariant: empty successful enumeration over an absent file creates no projection state", async (t) => {
  const enumerator = async () => ({ ok: true as const, heartbeats: [] });
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock } = makeMsClock();
  const bridge = new PluginAttentionBridge({
    deskRuntime,
    roomRuntime: roomRuntime as never,
    clock,
    autoStart: false,
    heartbeatEnumerator: enumerator as never,
  });
  t.after(async () => bridge.close());
  const paseo = new FakePaseo("");
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  const deskDir = deskRuntime.deskDirFor(cwd);
  const exists = await readFile(join(deskDir, "heartbeats.json"), "utf8").then(() => true, () => false);
  assert.equal(exists, false, "zero heartbeats over absent file is semantically identical to the absent file - never created");
});
