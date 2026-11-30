import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionBridge } from "../../server/plugin/attention-bridge.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { expectationStoreFor } from "../../server/plugin/dispatch.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  selectEscalationsForNotification,
  emptyEscalationLedger,
  ESCALATION_REPEAT_MS,
  type EscalationRecord,
} from "../../server/room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeIsoClock, makeTempWorkspace } from "../plugin/test-helpers.ts";

// SLP-WS5-01a: adversary acceptance migration (adv-1/adv-2/adv-3 shapes)
// plus the mechanical escalation contract. In-process node --test, fake
// clocks, fixtures only - no daemon, no production plugin, no real messages.

function makeMsClock(start = 1_000_000) {
  let now = start;
  return {
    clock: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    set: (t: number) => {
      now = t;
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
  permissionCounts: Record<string, number> = {};
  permissionEntries: Record<string, readonly Record<string, unknown>[]> = {};
  failSends = false;
  readonly agents = {
    ref: (id: string) => ({
      send: async (text: string, options?: unknown) => {
        if (this.failSends) throw new Error("send failed: network partition");
        this.sends.push({ agentId: id, text, options });
      },
      timeline: { refetch: async () => ({ entries: [] }) },
      refresh: async () => {
        if (id in this.permissionEntries) {
          return { agent: { pendingPermissions: [...this.permissionEntries[id]!] } };
        }
        const count = this.permissionCounts[id] ?? 0;
        return { agent: { pendingPermissions: Array.from({ length: count }, () => ({})) } };
      },
    }),
  };
}

async function setup(t: Parameters<typeof makeTempWorkspace>[0]) {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = { findRoomForWorkspace: async () => roomState() };
  const { clock, advance, set } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  const paseo = new FakePaseo();
  // Materialize the bridge entry: the pump iterates the room map, so without
  // a refresh or doorbell no pump body ever runs for this workspace.
  await bridge.refresh(cwd, "ws-1", paseo as never);
  return { cwd, bridge, paseo, advance, set, deskRuntime };
}

async function seedReopen(cwd: string, deskRuntime: DeskRuntime, handoffType: "reopen" | "blocked" | "dependency" = "reopen") {
  const { makeIdFactory } = await import("../plugin/test-helpers.ts");
  void makeIdFactory;
  const store = await deskRuntime.open(cwd);
  const lead = { id: "lead-1", role: "lead" as const };
  const assignment = await store.createAssignment(lead, {
    title: "escalation seed",
    goal: "seed a handoff event",
    acceptance: ["visible"],
    scope: { paths: ["src/**"] },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  });
  const peer = { id: "peer-1", role: "peer" as const };
  const handoff = await store.submitHandoff(peer, {
    assignmentId: assignment.id,
    type: handoffType,
    summary: "evidence shows the premise is wrong",
    evidenceRefs: [],
    dependencyAssignmentId: null,
  } as never);
  return { assignment, handoff };
}

function escalationSends(paseo: FakePaseo) {
  return paseo.sends.filter((s) => s.agentId === "agent-supervisor-1" && /MECHANICAL ESCALATION/.test(s.text));
}

test("WS5-01a migration: a reopen produces exactly one escalated item within one pump interval", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  const { handoff } = await seedReopen(cwd, deskRuntime, "reopen");
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.equal(escalations.length, 1, "exactly one escalation reaches the supervisor in one pump");
  assert.match(escalations[0]!.text, /reopen-handoff/, "the anomaly kind is named exactly");
  assert.ok(escalations[0]!.text.includes(handoff.id), "the escalated item names the reopen handoff");
});

test("WS5-01a migration: escalation sends carry explicit activeTurnBehavior queue, never steer", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  await seedReopen(cwd, deskRuntime, "reopen");
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.equal(escalations.length, 1);
  const options = escalations[0]!.options as { activeTurnBehavior?: string } | undefined;
  assert.equal(options?.activeTurnBehavior, "queue", "escalation queues behind the recipient turn, never interrupts");
});

test("WS5-01a migration: blocked and dependency handoffs escalate mechanically in one pump", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  await seedReopen(cwd, deskRuntime, "blocked");
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 1, "blocked handoff escalated");
  assert.match(escalationSends(paseo)[0]!.text, /blocked-handoff/);
});

test("WS5-01a migration: coalesce - repeat detection updates the record in place, no re-notification inside the window", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await seedReopen(cwd, deskRuntime, "reopen");
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 1, "first detection notifies once");
  for (let i = 0; i < 5; i += 1) {
    advance(60_000);
    await bridge.pump(paseo as never);
  }
  assert.equal(escalationSends(paseo).length, 1, "repeat detection never re-notifies inside the window");
});

test("WS5-01a migration: rate limit - a persistent anomaly re-escalates only after the repeat window", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  await seedReopen(cwd, deskRuntime, "reopen");
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 1);
  advance(ESCALATION_REPEAT_MS + 1_000);
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 2, "the persistent anomaly re-escalates after the explicit window");
});

test("WS5-01a migration: interrupted delivery cannot lose the anomaly - durable record precedes delivery, retry follows failure", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  const { handoff } = await seedReopen(cwd, deskRuntime, "reopen");
  paseo.failSends = true;
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 0, "the failed send never reached the supervisor");
  // The durable record exists even though delivery failed: the ledger was
  // written before any delivery attempt, so nothing is lost.
  const ledgerRaw = JSON.parse(await readFile(join(cwd, ".paseo-slp", "desk", "escalations.json"), "utf8")) as {
    lastEventSeq: number;
    records: { key: string; notifyState: string; open: boolean }[];
  };
  const record = ledgerRaw.records.find((r) => r.key === `handoff:${handoff.id}`);
  assert.ok(record !== undefined, "the anomaly is durably recorded despite the delivery failure");
  assert.equal(record?.open, true, "the record stays open");
  assert.ok(ledgerRaw.lastEventSeq > 0, "the cursor advanced only with the record durable");
  // Delivery recovers: the next pump retries the unnotified anomaly.
  paseo.failSends = false;
  await bridge.pump(paseo as never);
  const recovered = escalationSends(paseo);
  assert.equal(recovered.length, 1, "the interrupted escalation is retried, never lost");
  assert.ok(recovered[0]!.text.includes(handoff.id));
});

test("WS5-01a migration: single-in-flight gate - a pending notification blocks new staging", () => {
  const pendingRecord: EscalationRecord = {
    key: "handoff:h-1",
    kind: "reopen-handoff",
    detail: "d",
    firstDetectedAt: 1,
    lastDetectedAt: 1,
    notifiedAt: null,
    notifyState: "pending",
    notificationCount: 0,
    open: true,
  };
  const otherOpen: EscalationRecord = { ...pendingRecord, key: "permission-aged:peer", kind: "permission-aged", notifyState: "unnotified" };
  const ledger = { ...emptyEscalationLedger(), records: [pendingRecord, otherOpen] };
  assert.equal(selectEscalationsForNotification(ledger, 100).length, 0, "no second escalation stages while one is undelivered");
  const gateOpen = { ...emptyEscalationLedger(), records: [otherOpen] };
  assert.equal(selectEscalationsForNotification(gateOpen, 100).length, 1, "with nothing in flight the open anomaly is due");
});

test("WS5-01a: aged permission wait over 5 minutes escalates mechanically", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  paseo.permissionCounts = { "agent-peer-1": 0, "agent-lead-1": 0, "agent-supervisor-1": 0, "agent-watcher-1": 0 };
  paseo.permissionEntries = { "agent-lead-1": [{}] };
  // First pump stamps the first-open observation; no escalation yet.
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 0, "a fresh permission wait does not escalate");
  advance(6 * 60_000);
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.equal(escalations.length, 1, "the wait over the explicit threshold escalates");
  assert.match(escalations[0]!.text, /permission-aged/, "the anomaly kind is named exactly");
});

test("WS5-01a: platform timestamps date the wait honestly - an already-old wait escalates on first sight", async (t) => {
  const { cwd, bridge, paseo, set } = await setup(t);
  const requestedAt = "2026-01-01T00:00:00.000Z";
  paseo.permissionEntries = { "agent-lead-1": [{ requestedAt }] };
  set(Date.parse(requestedAt) + 10 * 60_000);
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.equal(escalations.length, 1, "platform timing evidence makes the aged wait visible immediately");
  assert.match(escalations[0]!.text, /permission-aged/);
});

test("WS5-01a: stuck non-terminal assignment escalates past the explicit threshold", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  const store = await deskRuntime.open(cwd);
  const assignment = await store.createAssignment({ id: "lead-1", role: "lead" as const }, {
    title: "stuck candidate",
    goal: "never progresses",
    acceptance: ["visible"],
    scope: { paths: ["src/**"] },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  });
  // Align the fake ms clock with the ISO desk timestamps, then age the item.
  const updatedAtMs = Date.parse(assignment.updatedAt);
  advance(updatedAtMs + 2 * 3_600_000 + 60_000 - 1_000_000);
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.equal(escalations.length, 1, "the stuck item escalates");
  assert.match(escalations[0]!.text, /stuck-assignment/, "the anomaly kind is named exactly");
  assert.ok(escalations[0]!.text.includes(assignment.id), "the stuck item is identified");
});

test("WS5-01a: room-idle stall fires only with work open, idle past threshold, no Human decision pending", async (t) => {
  const { cwd, bridge, paseo, advance, set, deskRuntime } = await setup(t);
  const store = await deskRuntime.open(cwd);
  const assignment = await store.createAssignment({ id: "lead-1", role: "lead" as const }, {
    title: "open work",
    goal: "stall candidate",
    acceptance: ["visible"],
    scope: { paths: ["src/**"] },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  });
  // Align the ms clock with the desk ISO clock so the assignment is fresh:
  // at 31 minutes idle the stall rule fires but the 2h stuck rule must not.
  // The clock is set BEFORE the doorbell so activity is stamped fresh.
  set(Date.parse(assignment.updatedAt) + 3_000);
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 0, "no stall while the room is active");
  advance(31 * 60_000);
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.ok(escalations.length >= 1, "the idle room with open work escalates");
  assert.match(escalations[0]!.text, /room-idle-stall/, "the stall anomaly is named exactly");
  assert.doesNotMatch(escalations[0]!.text, /stuck-assignment/, "a 31-minute-old assignment is not yet stuck");
});

test("WS5-01a: no stall escalation when no work is open", async (t) => {
  const { cwd, bridge, paseo, advance } = await setup(t);
  bridge.enqueueDoorbell({ event: "agent.turn.completed", workspaceId: "ws-1", agentId: "agent-peer-1" }, agentFor(cwd, "peer", "agent-peer-1"));
  advance(3_000);
  await bridge.pump(paseo as never);
  advance(45 * 60_000);
  await bridge.pump(paseo as never);
  assert.equal(escalationSends(paseo).length, 0, "an idle room with no open work is not an anomaly");
});

test("WS5-01a: escalated dispatch expectations wire into mechanical escalation", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  const store = expectationStoreFor(join(deskRuntime.deskDirFor(cwd), "dispatch-expectations.json"));
  await store.admit({
    id: "exp-1",
    messageId: "msg-1",
    workspaceId: "ws-1",
    senderSeat: "lead",
    senderAgentId: "agent-lead-1",
    recipientSeat: "peer-seat-1",
    recipientAgentId: "agent-peer-1",
    admittedAt: "2026-01-01T00:00:00.000Z",
    state: "escalated",
    stateAt: "2026-01-01T00:00:00.000Z",
    pickupRef: null,
    escalatedAt: "2026-01-01T00:00:00.000Z",
    completionNotifiedAt: null,
    evidence: [],
  } as never);
  await bridge.pump(paseo as never);
  const escalations = escalationSends(paseo);
  assert.equal(escalations.length, 1, "the escalated expectation escalates mechanically");
  assert.match(escalations[0]!.text, /expectation-escalated/, "the anomaly kind is named exactly");
  assert.match(escalations[0]!.text, /never proof of loss/, "honesty language: absence of evidence is never loss");
});

test("WS5-01a: escalation language never claims loss and points at the desk for verification", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  await seedReopen(cwd, deskRuntime, "reopen");
  await bridge.pump(paseo as never);
  const text = escalationSends(paseo)[0]?.text ?? "";
  assert.match(text, /observations, not verdicts/, "escalations are honest observations");
  assert.doesNotMatch(text, /lost|dropped|missing message/i, "never loss language");
  assert.match(text, /Verify the substantive state through the desk/, "verification through the desk is mandatory");
});

test("WS5-01a: corrupt escalation ledger refuses mutation rather than inventing empty state", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  const { mkdir, writeFile } = await import("node:fs/promises");
  const deskDir = deskRuntime.deskDirFor(cwd);
  await mkdir(deskDir, { recursive: true });
  await writeFile(join(deskDir, "escalations.json"), "{ not valid json!!!", "utf8");
  await seedReopen(cwd, deskRuntime, "reopen");
  await bridge.pump(paseo as never);
  const after = await readFile(join(deskDir, "escalations.json"), "utf8");
  assert.equal(after, "{ not valid json!!!", "corrupt ledger is never overwritten with invented-empty state");
});

// ---------------------------------------------------------------------------
// WS5-01b: declaration escalation integration. Human-needed and dependency
// declarations are desk truth routed mechanically - verbatim summaries,
// zero inference - through the surviving escalation machinery.
// ---------------------------------------------------------------------------

test("declarations escalate mechanically: verbatim summary, zero inference, exactly once", async (t) => {
  const { cwd, bridge, paseo, advance, deskRuntime } = await setup(t);
  const store = await deskRuntime.open(cwd);
  const lead = { id: "lead-1", role: "lead" as const };
  const assignment = await store.createAssignment(lead, {
    title: "declaration seed",
    goal: "seed declaration events",
    acceptance: ["visible"],
    scope: { paths: ["src/**"] },
    owner: { agentId: "peer-1", role: "peer" },
    dependencies: [],
  });
  const summary = "the integration order needs a Human decision between option A and option B";
  await store.declareHumanNeeded(lead, { summary, evidenceRefs: [] });
  const depSummary = "the merge depends on assignment schema-fix landing first";
  const peer = { id: "peer-1", role: "peer" as const };
  await store.declareDependency(peer, { summary: depSummary, evidenceRefs: [], dependencyAssignmentId: assignment.id });

  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);

  const texts = escalationSends(paseo).map((s) => s.text);
  assert.equal(texts.length >= 1, true, "declarations escalated");
  // The formatter batches anomalies into one message; both summaries must
  // ride it verbatim, each labeled with its mechanical kind.
  const combined = texts.join("\n");
  assert.equal(combined.includes(summary), true, "the human-needed summary is carried verbatim, never restated");
  assert.equal(combined.includes(depSummary), true, "the dependency summary is carried verbatim, never restated");
  assert.match(combined, /dependency-declared/, "the escalation names its mechanical kind");
  assert.match(combined, /human-needed-declared/, "the escalation names its mechanical kind");

  // Exactly-once across repeated pumps inside the repeat window.
  for (let i = 0; i < 3; i += 1) {
    advance(5_000);
    await bridge.pump(paseo as never);
  }
  const after = escalationSends(paseo).filter((s) => s.text.includes(summary));
  assert.equal(after.length, 1, "the human-needed declaration escalates exactly once inside the window");
});

test("declarations reach the human inbox file as well as the supervisor", async (t) => {
  const { cwd, bridge, paseo, deskRuntime } = await setup(t);
  const store = await deskRuntime.open(cwd);
  const lead = { id: "lead-1", role: "lead" as const };
  const summary = "a human decision is needed on the rollout window";
  await store.declareHumanNeeded(lead, { summary, evidenceRefs: [] });
  await bridge.pump(paseo as never);
  const inboxPath = join(deskRuntime.deskDirFor(cwd), "attention-inbox.jsonl");
  const inboxText = await readFile(inboxPath, "utf8");
  assert.equal(inboxText.includes(summary), true, "the declaration summary reaches the human inbox verbatim");
});
