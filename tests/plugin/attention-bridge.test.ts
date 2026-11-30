import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionBridge } from "../../server/plugin/attention-bridge.ts";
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
    autoStart: false,
  });
  const paseo = new FakePaseo(options.timelineText ?? "");
  return { cwd, bridge, paseo, advance, deskRuntime };
}

test("peer doorbell pumps a sweep request to the live watcher seat", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  bridge.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  const sweep = paseo.sends.find((send) => send.agentId === "agent-watcher-1");
  assert.notEqual(sweep, undefined, "sweep delivered to the watcher seat");
  assert.match(sweep?.text ?? "", /SLP ATTENTION SWEEP REQUEST/);
});

test("watcher and supervisor doorbells are suppressed to prevent control-plane loops", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-watcher-1" }, agentFor(cwd, "watcher", "agent-watcher-1"));
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-supervisor-1" }, agentFor(cwd, "supervisor", "agent-supervisor-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.length, 0, "no sweeps for control-plane doorbells");
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.suppressedControlPlaneDoorbells, 2);
});

test("watcher turn completion ingests validated output and routes urgent to supervisor plus human inbox file", async (t) => {
  // SLP-ATT-01 in-place update justification: attention items gain the required
  // asOf key. Fixtures gain a valid ISO value; routing assertions are unchanged.
  const report = watcherReport([
    { class: "urgent", trigger: "destructive", summary: "peer ran git reset --hard", agents: ["agent-peer-1"], refs: ["activity:peer-1:turn-7"], asOf: "2026-01-01T00:00:07.000Z" },
  ]);
  const { cwd, bridge, paseo, deskRuntime } = await setup(t, { timelineText: report });
  await bridge.handleWatcherTurnAfter(agentFor(cwd, "watcher", "agent-watcher-1"), { kind: "completed" }, paseo as never);
  await bridge.pump(paseo as never);
  const urgent = paseo.sends.find((send) => send.agentId === "agent-supervisor-1");
  assert.notEqual(urgent, undefined, "validated urgent reached the supervisor");
  assert.match(urgent?.text ?? "", /URGENT ATTENTION/);
  const inboxPath = join(deskRuntime.deskDirFor(cwd), "attention-inbox.jsonl");
  const inboxText = await readFile(inboxPath, "utf8");
  assert.match(inboxText, /URGENT ATTENTION/, "human inbox file received the urgent attention");
});

test("malformed watcher output never routes and produces validation diagnostics in the snapshot journal", async (t) => {
  const { cwd, bridge, paseo } = await setup(t, { timelineText: "sorry, here is my analysis: not json" });
  await bridge.handleWatcherTurnAfter(agentFor(cwd, "watcher", "agent-watcher-1"), { kind: "completed" }, paseo as never);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.length, 0, "nothing routed to anyone");
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.journal.some((entry) => entry.kind === "validation-diagnostic"), true);
});

test("dead watcher seat falls back to direct-unverified delivery to the supervisor", async (t) => {
  const deadRoom = roomState({
    supervisor: { seatId: "supervisor", agentId: "agent-supervisor-1", status: "live" },
    lead: { seatId: "lead", agentId: "agent-lead-1", status: "live" },
    watcher: { seatId: "watcher", agentId: "agent-watcher-1", status: "dead" },
  });
  const { cwd, bridge, paseo, advance } = await setup(t, { room: deadRoom });
  bridge.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  const direct = paseo.sends.find((send) => send.agentId === "agent-supervisor-1");
  assert.notEqual(direct, undefined, "direct fallback reached the supervisor");
  assert.match(direct?.text ?? "", /UNVERIFIED/);
  assert.equal(paseo.sends.some((send) => send.agentId === "agent-watcher-1"), false, "dead watcher is never messaged");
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

test("snapshot reports active watcher mode when the watcher seat is live", async (t) => {
  const { cwd, bridge, paseo } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.watcher.status, "active");
  assert.equal(snapshot.watcher.mode, "watcher-verified");
  if (snapshot.watcher.status === "active") {
    assert.equal(snapshot.watcher.agentId, "agent-watcher-1");
  }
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

test("delivered sweep request observably contains the trigger catalog, continuity echo and reconcile digest", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  assert.equal(payload.kind, "sweep-request");
  const catalog = payload.triggerCatalog as Array<{ trigger: string }> | undefined;
  assert.ok(Array.isArray(catalog), "delivered payload carries triggerCatalog");
  assert.equal(catalog!.some((entry) => entry.trigger === "acceptance-gap"), true, "catalog contains acceptance-gap");
  assert.equal(catalog!.some((entry) => entry.trigger === "permission-blocked"), true, "catalog contains permission-blocked");
  const continuity = payload.continuity as { status: string } | undefined;
  assert.ok(continuity !== undefined && typeof continuity.status === "string", "delivered payload carries continuity echo");
  const reconcile = payload.reconcile as { status: string } | undefined;
  assert.ok(reconcile !== undefined && typeof reconcile.status === "string", "delivered payload carries reconcile digest");
});

test("continuity survives watcher compaction: a fresh bridge echoes the persisted prior sweep state", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t, { timelineText: sweepReportWithCoverage({}) });
  await bridge.handleWatcherTurnAfter(agentFor(cwd, "watcher", "agent-watcher-1"), { kind: "completed" }, paseo as never);
  const statePath = join(deskRuntime.deskDirFor(cwd), "attention-sweep-state.json");
  assert.equal(await pathExists(statePath), true, "validated output persists sweep state to disk");
  const persisted = JSON.parse(await readFile(statePath, "utf8")) as { sweepSequence: number; coverage: { windowEnd: string } };
  assert.equal(persisted.sweepSequence, 1);
  assert.equal(persisted.coverage.windowEnd, "activity:peer-1:turn-9");

  // Compaction simulation: a brand-new bridge (fresh service, zero process memory)
  // reads only the persisted file. Continuity must survive by construction.
  const { clock, advance } = makeMsClock();
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const freshBridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  const freshPaseo = new FakePaseo();
  const payload = await sweepPayloadFor(cwd, freshBridge, freshPaseo, advance);
  const continuity = payload.continuity as { status: string; prior: { sweepSequence: number; coverage: { windowEnd: string } } | null };
  assert.equal(continuity.status, "ok", "persisted state echoed as available continuity");
  assert.equal(continuity.prior?.sweepSequence, 1);
  assert.equal(continuity.prior?.coverage.windowEnd, "activity:peer-1:turn-9", "fresh watcher resumes from the persisted window");
});

test("malformed watcher output never advances continuity state", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t, { timelineText: "sorry, here is my analysis: not json" });
  await bridge.handleWatcherTurnAfter(agentFor(cwd, "watcher", "agent-watcher-1"), { kind: "completed" }, paseo as never);
  const statePath = join(deskRuntime.deskDirFor(cwd), "attention-sweep-state.json");
  assert.equal(await pathExists(statePath), false, "malformed output writes no state");
});

test("truncated coverage never advances continuity state - no progress past unread evidence", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t, { timelineText: sweepReportWithCoverage({ truncated: true }) });
  await bridge.handleWatcherTurnAfter(agentFor(cwd, "watcher", "agent-watcher-1"), { kind: "completed" }, paseo as never);
  const statePath = join(deskRuntime.deskDirFor(cwd), "attention-sweep-state.json");
  assert.equal(await pathExists(statePath), false, "truncated coverage writes no state");
});

test("absent desk: reconcile digest is explicitly absent and reading creates no desk state", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { status: string; incidents: unknown[]; capabilityGaps: unknown[] };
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
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  const paseo = new FakePaseo();
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as {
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

function heartbeatEvents(payload: Record<string, unknown>): number {
  const doorbells = (payload.doorbells ?? []) as Array<{ events?: Record<string, number>; details?: string[] }>;
  return doorbells.reduce((total, batch) => total + (batch.events?.heartbeat ?? 0), 0);
}

function heartbeatDetails(payload: Record<string, unknown>): string[] {
  const doorbells = (payload.doorbells ?? []) as Array<{ details?: string[] }>;
  return doorbells.flatMap((batch) => batch.details ?? []);
}

test("WS4-01 bootstrap: a room with no signals fires exactly one heartbeat sweep carrying the bootstrap reason", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const sweep = paseo.sends.find((send) => send.agentId === "agent-watcher-1");
  assert.notEqual(sweep, undefined, "bootstrap heartbeat produced a watcher sweep");
  const payload = extractJson(sweep!.text);
  assert.equal(heartbeatEvents(payload), 1, "exactly one heartbeat doorbell in the sweep batch");
  assert.equal(heartbeatDetails(payload).some((detail) => detail.includes("bootstrap")), true, "the decision reason rides the doorbell detail");
});

test("WS4-01 no duplicate storm: repeated pumps inside the interval emit no further heartbeat", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const sweepsAfterBootstrap = paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length;
  assert.equal(sweepsAfterBootstrap, 1);
  for (let i = 0; i < 5; i += 1) {
    advance(3_000);
    await bridge.pump(paseo as never);
  }
  const totalSweeps = paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length;
  assert.equal(totalSweeps, 1, "no duplicate heartbeat storm across repeated pumps");
});

test("WS4-01 activity reset: non-heartbeat doorbells defer the heartbeat; idle rooms fire on the 60-minute cadence", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  // Bootstrap fires on pump one; drain it.
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const bootstrapCount = paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length;
  assert.equal(bootstrapCount, 1);
  // Idle: 59 minutes after the bootstrap heartbeat — still inside the idle interval.
  advance(59 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length, 1, "no idle heartbeat before the 60-minute interval");
  // Cross the idle interval: the second heartbeat fires.
  advance(2 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const sweeps = paseo.sends.filter((send) => send.agentId === "agent-watcher-1");
  assert.equal(sweeps.length, 2, "idle heartbeat fires after the 60-minute cadence");
});

test("WS4-01 active reset: activity since the last heartbeat selects the 15-minute active interval", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length, 1, "bootstrap baseline");
  // Activity after the bootstrap heartbeat: the room is active now.
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  const afterActivity = paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length;
  // 14 minutes after the activity: inside the active interval, no new heartbeat.
  advance(14 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const fourteenMin = paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length;
  assert.equal(fourteenMin - afterActivity <= 1, true, "no active heartbeat before 15 minutes elapse");
  // Cross the 15-minute active interval: heartbeat fires well before the idle 60.
  advance(2 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const finalSweeps = paseo.sends.filter((send) => send.agentId === "agent-watcher-1");
  const lastPayload = extractJson(finalSweeps[finalSweeps.length - 1]!.text);
  assert.equal(heartbeatEvents(lastPayload) >= 1, true, "active heartbeat fired on the 15-minute cadence");
  assert.equal(heartbeatDetails(lastPayload).some((detail) => detail.includes("active")), true, "the decision reason names the active state");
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
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  const paseo = new FakePaseo();
  paseo.permissionCounts = { "agent-supervisor-1": 2, "agent-lead-1": 0, "agent-watcher-1": 5 };
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { status: string; pendingPermissions: Array<{ seat: string; agentId: string; count: number | null }>; notes: string[] };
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
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  const paseo = new FakePaseo();
  paseo.permissionCounts = { "agent-lead-1": 1 };
  paseo.permissionFailures = new Set(["agent-watcher-1"]);
  paseo.permissionNulls = new Set(["agent-supervisor-1"]);
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { pendingPermissions: Array<{ seat: string; count: number | null }>; notes: string[] };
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
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  const paseo = new FakePaseo();
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { assignments: Array<{ id: string; status: string; ownerAgentId: string }> };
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

function dispatchBlockerDetails(payload: Record<string, unknown>): string[] {
  const doorbells = (payload.doorbells ?? []) as Array<{ details?: string[] }>;
  return doorbells.flatMap((batch) => batch.details ?? []).filter((detail) => detail.includes("dispatch"));
}

function watcherPayloads(paseo: FakePaseo): Array<Record<string, unknown>> {
  return paseo.sends.filter((send) => send.agentId === "agent-watcher-1").map((send) => extractJson(send.text));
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
  const details = watcherPayloads(paseo).flatMap((payload) => dispatchBlockerDetails(payload));
  assert.equal(details.length, 0, "no escalation while the admission is young");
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
  const firstPassDetails = watcherPayloads(paseo).flatMap((payload) => dispatchBlockerDetails(payload));
  assert.equal(firstPassDetails.length, 1, "exactly one escalation doorbell");
  assert.match(firstPassDetails[0]!, /idle/);
  assert.match(firstPassDetails[0]!, /never proof of loss/);
  assert.doesNotMatch(firstPassDetails[0]!, /\blost\b|\bdropped\b/i);
  for (let i = 0; i < 3; i += 1) {
    advance(5_000);
    await bridge.pump(paseo as never);
  }
  expectations = await readSeededExpectations(filePath);
  assert.equal(expectations[0]!.state, "escalated");
  const allDetails = watcherPayloads(paseo).flatMap((payload) => dispatchBlockerDetails(payload));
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
  const details = watcherPayloads(paseo).flatMap((payload) => dispatchBlockerDetails(payload));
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
  const details = watcherPayloads(paseo).flatMap((payload) => dispatchBlockerDetails(payload));
  assert.equal(details.length, 1, "the terminal transition surfaces exactly once");
  assert.match(details[0]!, /expired-unknown/);
  assert.match(details[0]!, /never proof of loss/);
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
  const freshBridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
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

function watcherSweepCount(paseo: FakePaseo): number {
  return paseo.sends.filter((send) => send.agentId === "agent-watcher-1").length;
}

// The cadence discriminant is heartbeat doorbell events, never raw send
// count: a seeded admission ages past its escalation threshold inside the
// cadence window and the resulting desk.blocker sweep is correct system
// behavior that must not confound the heartbeat measurement.
function heartbeatCount(paseo: FakePaseo): number {
  return paseo.sends
    .filter((send) => send.agentId === "agent-watcher-1")
    .reduce((total, send) => total + heartbeatEvents(extractJson(send.text)), 0);
}

function lastWatcherDetails(paseo: FakePaseo): string[] {
  const sweeps = paseo.sends.filter((send) => send.agentId === "agent-watcher-1");
  return heartbeatDetails(extractJson(sweeps[sweeps.length - 1]!.text));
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
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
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
  assert.equal(watcherSweepCount(paseo) >= 2, true, "escalated expectation keeps the room urgency-active on the active cadence");
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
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
  assert.equal(watcherSweepCount(paseo), 1, "bootstrap baseline only");
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(watcherSweepCount(paseo), 1, "picked-up is verifiably in-flight work - no urgency, the room stays on the idle cadence");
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
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("active-signals: expectation-open"));
  assert.equal(detail, undefined, "a terminal expired-unknown expectation never drives urgency");
});

test("WS4-02b no urgency: a zero-expectation zero-desk-work room stays on the idle cadence with no urgency labels", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(watcherSweepCount(paseo), 1, "bootstrap baseline");
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(watcherSweepCount(paseo), 1, "no urgency means no active cadence - 16 minutes is inside the idle interval");
  advance(45 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(watcherSweepCount(paseo), 2, "the idle heartbeat fires only after the 60-minute cadence");
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("idle"));
  assert.notEqual(detail, undefined, "the firing is an idle-cadence decision");
  assert.equal(lastWatcherDetails(paseo).some((candidate) => candidate.includes("active-signals:")), false, "no active determination means no signal-class label");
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
  assert.equal(watcherSweepCount(paseo), 1, "bootstrap baseline");
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(watcherSweepCount(paseo), 2, "non-terminal desk work drives the active cadence with zero doorbell activity");
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
  assert.notEqual(detail, undefined);
  assert.match(detail!, /^active-signals: desk-work-open \| /, "the driving class is named exactly");
});

test("WS4-02b activity unchanged: doorbell activity still drives the active cadence and labels the activity class exactly", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  assert.equal(watcherSweepCount(paseo), 1, "bootstrap baseline");
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  advance(16 * 60 * 1000);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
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
  const detail = lastWatcherDetails(paseo).find((candidate) => candidate.includes("active-signals:"));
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
  assert.equal(watcherSweepCount(paseo), 1, "urgency never amplifies into a heartbeat storm");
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
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { dispatchExpectations?: unknown };
  assert.deepEqual(reconcile.dispatchExpectations, { admitted: 1, escalated: 0, pickedUp: 0 }, "exact scalar counts per state class, read from the durable store");
});

test("WS4-02b digest: an absent expectation store reads as truthful zero counts, never null", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { dispatchExpectations?: { admitted: unknown } };
  assert.deepEqual(reconcile.dispatchExpectations, { admitted: 0, escalated: 0, pickedUp: 0 }, "absent file means zero expectations exist - a true zero, distinct from unavailable null");
});

test("WS4-02b digest: a corrupt expectation store yields explicit null counts plus notes, never invented zeroes", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  const { filePath } = await seedExpectation(cwd, deskRuntime, {});
  const { writeFile } = await import("node:fs/promises");
  await writeFile(filePath, "this is not valid json", "utf8");
  const payload = await sweepPayloadFor(cwd, bridge, paseo, advance);
  const reconcile = payload.reconcile as { dispatchExpectations?: { admitted: unknown }; notes?: string[] };
  assert.deepEqual(reconcile.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "corruption is explicit null - zero would invent an all-clear");
  assert.equal((reconcile.notes ?? []).some((note) => note.includes("never") && note.includes("zero")), true, "the digest explains that null is never an invented zero");
});
