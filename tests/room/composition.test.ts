import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomAttentionService } from "../../server/room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { liveSeatAgentId, RoomOrchestrator } from "../../server/room/orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomStore } from "../../server/room/store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FakeHumanInbox, FakeLauncher, FakeLiveness, FakePromptSender, extractJson, makeIdFactory, makeIsoClock, makeMsClock, makeTempDir } from "./test-helpers.ts";

test("composition: room seats drive attention routing through injected interfaces only", async (t) => {
  const root = await makeTempDir(t);
  const isoClock = makeIsoClock();
  const ids = makeIdFactory();
  const store = await RoomStore.open({ deskDir: join(root, "desk"), clock: isoClock });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const launcher = new FakeLauncher();
  const liveness = new FakeLiveness();
  const orchestrator = new RoomOrchestrator({ store, launcher, liveness, clock: isoClock, idFactory: ids });

  const started = await orchestrator.startRoom({
    workspaceId: "ws-1",
    cwd: "C:/Users/Test User/demo repo",
  });
  assert.equal(started.seats.every((seat) => seat.action === "launched"), true);

  // WS6-04 forced repair (out-of-scope test, closure-blocking): new rooms freeze
  // oversight seats, so this composition pin seeds them as pre-freeze recorded
  // seats — exactly what a room created before the freeze carries in durable state.
  // The wiring resolution this test exists to prove is unchanged: seat agent ids
  // resolve from room state, and pre-freeze rooms keep their recorded seats live.
  const leadSeat = (await orchestrator.getRoom(started.roomId))?.seats.lead;
  await store.mutateRoom(started.roomId, (current) => ({
    ...current,
    seats: {
      ...current.seats,
      supervisor: { ...leadSeat!, seatId: "supervisor", role: "supervisor" as const, providerId: "slp-devin-supervisor", agentId: "comp-supervisor-1", status: "live" as const },
      watcher: { ...leadSeat!, seatId: "watcher", role: "watcher" as const, providerId: "slp-devin-watcher", agentId: "comp-watcher-1", status: "live" as const },
    },
  }));

  // The wiring pattern: resolve seat agent ids from durable room state.
  // Only LIVE seats resolve: a dead seat keeps its agent id for
  // forensics, but routing to it would black-hole the messages.
  const resolveFromRoom = (role: string): string | null => liveSeatAgentId(latestRoom, role);
  let latestRoom = await orchestrator.getRoom(started.roomId);

  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  const attention = new RoomAttentionService({ clock, sender, inbox, resolveAgentId: resolveFromRoom });

  // WS5-01b repair: the watcher composition is retired. Doorbells drain as
  // pure activity evidence and deliver nothing; the surviving send path is
  // mechanical escalation, which reaches the room-resolved supervisor seat
  // and the human inbox. The wiring resolution this pin exists to prove -
  // seat agent ids resolved from durable room state - is unchanged.
  attention.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-agent-9" });
  advance(3_000);
  attention.tick();
  await attention.flush();
  const watcherAgentId = latestRoom?.seats.watcher?.agentId as string;
  const supervisorAgentId = latestRoom?.seats.supervisor?.agentId as string;
  assert.equal(sender.sends.length, 0, "drained doorbells deliver nothing in the retired design");

  attention.stageEscalation("composition escalation evidence");
  await attention.flush();
  assert.equal(sender.sendsTo(supervisorAgentId).length, 1, "escalation reached the supervisor seat the room launched");
  assert.equal(inbox.posts.length, 1, "escalation reached the human inbox");

  // watcher seat dies: liveness check records it, no automatic replacement
  liveness.answers.set(watcherAgentId, "dead");
  const restarted = await orchestrator.startRoom({ workspaceId: "ws-1", cwd: "C:/Users/Test User/demo repo" });
  assert.equal(restarted.seats.find((seat) => seat.role === "watcher")?.action, "dead-recorded");
  latestRoom = await orchestrator.getRoom(started.roomId);
  assert.equal(latestRoom?.seats.watcher?.status, "dead");

  // Retired truth is uniform: with the watcher dead, drained doorbells still
  // deliver nothing - the fallback existed only to compensate for an offline
  // watcher and dies with it. The surviving path still resolves through the
  // room wiring: a second escalation reaches the live supervisor seat.
  attention.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-agent-9" });
  advance(3_000);
  attention.tick();
  await attention.flush();
  assert.equal(sender.sendsTo(supervisorAgentId).length, 1, "drained doorbells deliver nothing even with the watcher dead");
  attention.stageEscalation("post-mortem escalation evidence");
  await attention.flush();
  assert.equal(sender.sendsTo(supervisorAgentId).length, 2, "the surviving path still resolves the live supervisor seat through durable room state");
});
