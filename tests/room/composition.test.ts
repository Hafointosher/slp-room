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

  // The wiring pattern: resolve seat agent ids from durable room state.
  // Only LIVE seats resolve: a dead seat keeps its agent id for
  // forensics, but routing to it would black-hole the messages.
  const resolveFromRoom = (role: string): string | null => liveSeatAgentId(latestRoom, role);
  let latestRoom = await orchestrator.getRoom(started.roomId);

  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  const attention = new RoomAttentionService({ clock, sender, inbox, resolveAgentId: resolveFromRoom });

  // a peer turn fails: hook enqueues, debounce elapses, watcher sweep goes to the watcher seat
  attention.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-agent-9" });
  advance(3_000);
  attention.tick();
  await attention.flush();
  const watcherAgentId = latestRoom?.seats.watcher?.agentId as string;
  const supervisorAgentId = latestRoom?.seats.supervisor?.agentId as string;
  assert.equal(sender.sendsTo(watcherAgentId).length, 1, "sweep reached the watcher seat the room launched");

  // the watcher reports an urgent trigger: routes to the supervisor seat and the human inbox
  attention.ingestWatcherText(
    JSON.stringify({
      attention: [
        {
          class: "urgent",
          trigger: "destructive",
          summary: "peer-agent-9 ran a destructive reset outside its lease",
          agents: ["peer-agent-9"],
          refs: ["activity:peer-agent-9:turn-3"],
          // Required by the ATT-01 staleness contract: every attention item
          // carries asOf (ISO 8601 timestamp of newest primary evidence, or null).
          asOf: "2026-01-01T00:00:07Z",
        },
      ],
      evidenceRefs: ["activity:peer-agent-9:turn-3"],
      quote: [{ ref: "activity:peer-agent-9:turn-3", text: "git reset --hard origin/main" }],
      coverage: { windowStart: "activity:peer-agent-9:turn-1", windowEnd: "activity:peer-agent-9:turn-3", agentsObserved: ["peer-agent-9"], truncated: false },
      confidence: "high",
      unknowns: [],
    }),
  );
  await attention.flush();
  assert.equal(sender.sendsTo(supervisorAgentId).length, 1, "urgent reached the supervisor seat the room launched");
  assert.equal(inbox.posts.length, 1, "urgent reached the human inbox");
  const payload = extractJson(sender.sendsTo(supervisorAgentId)[0]?.text ?? "") as {
    items: Array<{ item: { trigger: string } }>;
  };
  assert.equal(payload.items[0]?.item.trigger, "destructive");

  // watcher seat dies: liveness check records it, no automatic replacement
  liveness.answers.set(watcherAgentId, "dead");
  const restarted = await orchestrator.startRoom({ workspaceId: "ws-1", cwd: "C:/Users/Test User/demo repo" });
  assert.equal(restarted.seats.find((seat) => seat.role === "watcher")?.action, "dead-recorded");
  latestRoom = await orchestrator.getRoom(started.roomId);
  assert.equal(latestRoom?.seats.watcher?.status, "dead");

  // with the watcher dead, the wiring resolves no watcher: doorbells fall back to direct-unverified
  attention.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-agent-9" });
  advance(3_000);
  attention.tick();
  await attention.flush();
  const directSends = sender.sendsTo(supervisorAgentId);
  assert.equal(directSends.length, 2, "second supervisor message is the direct-unverified fallback");
  const directPayload = extractJson(directSends[1]?.text ?? "") as { kind: string; envelopes: Array<{ verified: boolean }> };
  assert.equal(directPayload.kind, "direct-doorbells");
  assert.equal(directPayload.envelopes[0]?.verified, false);
});
