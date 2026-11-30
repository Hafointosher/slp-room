import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomAttentionService } from "../../server/room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PluginAttentionBridge } from "../../server/plugin/attention-bridge.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskRuntime } from "../../server/plugin/desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FakeHumanInbox, FakePromptSender, makeMsClock } from "../room/test-helpers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeIsoClock, makeTempWorkspace } from "../plugin/test-helpers.ts";

// ---------------------------------------------------------------------------
// WS5-01b retirement pins (spec item d/5, acceptance item 3). The periodic
// LLM watcher is retired: no sweep can fire, the retired modules are absent
// from the build, and the surviving machinery - pump, escalation, heartbeat,
// dispatch expectations - is proven intact on its post-retirement surface.
// ---------------------------------------------------------------------------

function setupService(options: { watcherId?: string | null; supervisorId?: string | null } = {}) {
  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  const watcherId = options.watcherId === undefined ? "watcher-agent-1" : options.watcherId;
  const supervisorId = options.supervisorId === undefined ? "supervisor-agent-1" : options.supervisorId;
  const service = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: (role: string) => (role === "watcher" ? watcherId : role === "supervisor" ? supervisorId : null),
  });
  return { clock, advance, sender, inbox, service, watcherId, supervisorId };
}

test("retirement: tick with formerly-sweep-eligible state produces zero sweep activity", async () => {
  // THE acceptance pin: doorbells that would have produced a watcher sweep in
  // the old design - live watcher seat, debounce elapsed, drained batches -
  // now produce nothing at all. No sweep request, no direct fallback, no
  // report batch, no inbox post. Doorbells are pure activity evidence.
  const { advance, sender, inbox, service } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  service.enqueueDoorbell({ event: "agent.permission.requested", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  const result = service.tick();
  assert.equal(result.drainedBatches >= 1, true, "batches still drain - evidence is consumed");
  assert.equal("queuedWatcherSweep" in result, false, "the sweep staging flag is gone from the contract");
  await service.flush();
  assert.equal(sender.sends.length, 0, "zero delivery to any seat - no sweep can fire after retirement");
  assert.equal(inbox.posts.length, 0, "zero inbox traffic from doorbell evidence");
  assert.equal(service.deliveryJournal().length, 0, "nothing was ever staged - the journal is honestly empty");
});

test("retirement: removed modules are absent from the build", async () => {
  // The retired modules must not exist: watcher-output validation, fingerprint
  // suppression, the trigger catalog, the router, the legacy plugin runtime.
  // Import failure is the proof of absence.
  const retired = [
    "../../server/attention/watcher-output.ts",
    "../../server/attention/fingerprint.ts",
    "../../server/attention/triggers.ts",
    "../../server/attention/router.ts",
    "../../server/plugin/attention-runtime.ts",
  ];
  for (const specifier of retired) {
    let imported = false;
    try {
      await import(specifier);
      imported = true;
    } catch {
      imported = false;
    }
    assert.equal(imported, false, `retired module must be absent: ${specifier}`);
  }
});

test("retirement: surviving mechanical escalation still delivers end-to-end through the service", async () => {
  // The surviving message path is proven intact on the same harness that
  // formerly pinned sweeps: stage, flush, supervisor plus human inbox.
  const { sender, inbox, service, supervisorId } = setupService();
  service.stageEscalation("retirement-survivor escalation evidence");
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 1, "escalation reaches the supervisor");
  assert.equal(inbox.posts.length, 1, "escalation reaches the human inbox");
  assert.equal(inbox.posts[0]?.text.includes("retirement-survivor escalation evidence"), true);
  const journal = service.deliveryJournal();
  assert.equal(journal.filter((entry) => entry.kind === "urgent-attention").length, 2, "both deliveries journaled on the surviving kind");
});

test("retirement: heartbeat is a delivered supervisor pulse, never a doorbell sweep", async (t) => {
  // The ratified boundary names heartbeats a surviving message path. The
  // bridge-level proof: the bootstrap cadence produces exactly one delivered
  // pulse to the supervisor carrying mechanical state, and nothing reaches
  // the watcher seat.
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = {
    findRoomForWorkspace: async () => ({
      roomId: "room-1",
      workspaceId: "ws-1",
      seats: {
        supervisor: { seatId: "supervisor", agentId: "agent-supervisor-1", status: "live" },
        lead: { seatId: "lead", agentId: "agent-lead-1", status: "live" },
        watcher: { seatId: "watcher", agentId: "agent-watcher-1", status: "live" },
      },
    }),
  };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  t.after(async () => bridge.close());
  const sends: { agentId: string; text: string }[] = [];
  const paseo = {
    agents: {
      ref: (id: string) => ({
        send: async (text: string) => {
          sends.push({ agentId: id, text });
        },
        timeline: { refetch: async () => ({ entries: [] }) },
        refresh: async () => ({ agent: { pendingPermissions: [] } }),
      }),
    },
  };
  await bridge.refresh(cwd, "ws-1", paseo as never);
  await bridge.pump(paseo as never);
  advance(3_000);
  await bridge.pump(paseo as never);
  const beats = sends.filter((send) => send.agentId === "agent-supervisor-1" && send.text.startsWith("room heartbeat - "));
  assert.equal(beats.length, 1, "exactly one bootstrap heartbeat pulse is delivered");
  assert.equal(beats[0]!.text.includes("bootstrap"), true, "the pulse carries the mechanical cadence reason");
  assert.equal(sends.some((send) => send.agentId === "agent-watcher-1"), false, "nothing ever reaches the watcher seat");
});

test("retirement: snapshot honesty - empty journal, zero report items, deliberate-retirement text", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = {
    findRoomForWorkspace: async () => ({
      roomId: "room-1",
      workspaceId: "ws-1",
      seats: {
        supervisor: { seatId: "supervisor", agentId: "agent-supervisor-1", status: "live" },
        watcher: { seatId: "watcher", agentId: "agent-watcher-1", status: "live" },
      },
    }),
  };
  const { clock } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  t.after(async () => bridge.close());
  const paseo = {
    agents: {
      ref: () => ({
        send: async () => undefined,
        timeline: { refetch: async () => ({ entries: [] }) },
        refresh: async () => ({ agent: { pendingPermissions: [] } }),
      }),
    },
  };
  await bridge.refresh(cwd, "ws-1", paseo as never);
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.journal.length, 0, "the routing journal is retired - empty is truthful, never invented entries");
  assert.equal(snapshot.pending.reportItems, 0, "report batching is retired - zero is truthful");
  assert.equal(snapshot.watcher.status, "capability_gap", "watcher absence rides the capability_gap shape within the frozen union");
  if (snapshot.watcher.status === "capability_gap") {
    assert.match(snapshot.watcher.missingPrimitive, /watcher retired/);
    assert.match(snapshot.watcher.missingPrimitive, /deliberate, never a malfunction/);
  }
});
