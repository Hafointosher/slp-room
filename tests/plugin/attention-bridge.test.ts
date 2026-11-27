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
  readonly sends: { agentId: string; text: string }[] = [];
  readonly timelineText: string;
  constructor(timelineText = "") {
    this.timelineText = timelineText;
  }
  readonly agents = {
    ref: (id: string) => ({
      send: async (text: string) => {
        this.sends.push({ agentId: id, text });
      },
      timeline: {
        refetch: async () => ({
          entries: this.timelineText === "" ? [] : [{ item: { type: "assistant_message", text: this.timelineText } }],
        }),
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
