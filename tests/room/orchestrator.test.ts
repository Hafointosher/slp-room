import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomError, RoomErrorCodes } from "../../server/room/errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { postureForRole, RoomOrchestrator } from "../../server/room/orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { buildRolePrompt } from "../../server/room/prompts.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomStore } from "../../server/room/store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { METADATA_KEYS, ROOM_DEFAULTS } from "../../server/room/types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FakeLauncher, FakeLiveness, assertAsciiOnly, makeIdFactory, makeIsoClock, makeTempDir } from "./test-helpers.ts";

async function setup(t: test.TestContext) {
  const root = await makeTempDir(t);
  const clock = makeIsoClock();
  const ids = makeIdFactory();
  const store = await RoomStore.open({ deskDir: join(root, "desk dir with spaces"), clock });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const launcher = new FakeLauncher();
  const liveness = new FakeLiveness();
  const orchestrator = new RoomOrchestrator({ store, launcher, liveness, clock, idFactory: ids });
  return { root, store, launcher, liveness, orchestrator, clock, ids };
}

const startInput = {
  workspaceId: "ws-1",
  cwd: "C:/Users/Test User/demo repo",
};

test("WS6-04 freeze: first start launches exactly the lead seat — supervisor and watcher are never created", async (t) => {
  const { launcher, orchestrator, store } = await setup(t);
  const result = await orchestrator.startRoom(startInput);
  assert.equal(result.created, true);
  assert.equal(launcher.requests.length, 1, "exactly one seat launches");
  const roles = launcher.requests.map((request) => request.metadata["slp/role"]);
  assert.deepEqual(roles, ["lead"], "the creation path omits supervisor and watcher entirely");
  assert.equal(launcher.launchesForRole("peer").length, 0, "peers must never be launched automatically");
  assert.deepEqual(result.seats.map((seat) => seat.action), ["launched"]);
  const room = await store.getRoom(result.roomId);
  assert.deepEqual(Object.keys(room?.seats ?? {}), ["lead"], "room state carries no oversight seat records at all");
});

test("WS6-04 freeze: restart of a pre-freeze room keeps its recorded oversight seats on the keep-live path", async (t) => {
  const { orchestrator, store, launcher, liveness, ids, clock } = await setup(t);
  // simulate a pre-freeze room: all three core seats recorded in state, agents alive
  const first = await orchestrator.startRoom(startInput);
  await store.mutateRoom(first.roomId, (current) => ({
    ...current,
    seats: {
      ...current.seats,
      supervisor: { ...current.seats.lead!, seatId: "supervisor", role: "supervisor" as const, providerFamily: current.seats.lead!.providerFamily, providerId: "slp-devin-supervisor", agentId: "agent-sup-1", status: "live" as const },
      watcher: { ...current.seats.lead!, seatId: "watcher", role: "watcher" as const, providerFamily: current.seats.lead!.providerFamily, providerId: "slp-devin-watcher", agentId: "agent-watch-1", status: "live" as const },
    },
  }));
  liveness.answers.set("agent-sup-1", "alive");
  liveness.answers.set("agent-watch-1", "alive");
  const room0 = await store.getRoom(first.roomId);
  const leadId = room0?.seats.lead?.agentId ?? null;
  if (leadId) liveness.answers.set(leadId, "alive");
  const before = launcher.requests.length;
  const again = await orchestrator.startRoom(startInput);
  assert.equal(again.created, false);
  const actions = again.seats.map((s) => `${s.role}:${s.action}`).sort();
  assert.deepEqual(actions, ["lead:kept-live", "supervisor:kept-live", "watcher:kept-live"], "recorded seats are kept live, never duplicated, never recreated");
  assert.equal(launcher.requests.length, before, "no relaunch of live recorded seats");
  void ids; void clock;
});

test("WS6-04 orientation: lead boot asks the Human for the mission when unfilled, frames against it when filled", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  const unfilled = launcher.requests.find((r) => r.metadata["slp/role"] === "lead");
  assert.match(unfilled?.prompt ?? "", /ask the Human what the mission for this room is/, "unfilled boot asks for the mission");
  assert.match(unfilled?.prompt ?? "", /boot into void/, "the void-boot hazard is named");
  assert.doesNotMatch(unfilled?.prompt ?? "", /The room mission as given by the Human/, "no mission is fabricated");

  const root2 = await makeTempDir(t);
  const store2 = await RoomStore.open({ deskDir: join(root2, "desk"), clock: makeIsoClock() });
  t.after(async () => { await store2.close().catch(() => undefined); });
  const launcher2 = new FakeLauncher();
  const orchestrator2 = new RoomOrchestrator({ store: store2, launcher: launcher2, liveness: new FakeLiveness(), clock: makeIsoClock(), idFactory: makeIdFactory() });
  await orchestrator2.startRoom({ ...startInput, workspaceId: "ws-2", mission: "Ship the orientation tranche" });
  const filled = launcher2.requests.find((r) => r.metadata["slp/role"] === "lead");
  assert.match(filled?.prompt ?? "", /The room mission as given by the Human: Ship the orientation tranche/, "filled mission rides the boot verbatim");
  assert.doesNotMatch(filled?.prompt ?? "", /boot into void/, "filled boot does not ask");
});

test("room defaults: provider family devin, model swe-2-1-medium, thinking option max", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  for (const request of launcher.requests) {
    assert.equal(request.model, "swe-2-1-medium");
    assert.equal(request.thinkingOption, "max");
    assert.equal(request.metadata[METADATA_KEYS.providerFamily], "devin");
  }
  assert.deepEqual(ROOM_DEFAULTS, { providerFamily: "devin", model: "swe-2-1-medium", thinkingOption: "max" });
});

test("launch requests carry workspace, cwd, role provider id and pass-through env", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom({ ...startInput, env: { CODEX_HOME: "C:/isolated/home" } });
  for (const request of launcher.requests) {
    assert.equal(request.workspaceId, "ws-1");
    assert.equal(request.cwd, "C:/Users/Test User/demo repo");
    const role = request.metadata["slp/role"];
    assert.equal(request.provider, `slp-devin-${role}`);
    assert.equal(request.env?.CODEX_HOME, "C:/isolated/home");
  }
});

test("WS6-02: every core-seat launch request carries the canonical posture set for its role", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  assert.equal(launcher.requests.length, 1, "WS6-04 freeze: lead only");
  const byRole = new Map(launcher.requests.map((request) => [request.metadata["slp/role"], request]));
  assert.equal(byRole.get("lead")?.posture.modeId, "smart", "lead is a working seat — shell-capable mediated posture");
  // WS6-04: oversight seats are frozen for new rooms — their postures stay defined
  // for pre-freeze rooms and explicit replacement, pinned at the canonical source
  assert.equal(postureForRole("supervisor" as never).modeId, "ask", "supervisor is oversight — capability-restricted read-only posture");
  assert.equal(postureForRole("watcher" as never).modeId, "ask", "watcher is oversight — capability-restricted read-only posture");
  for (const request of launcher.requests) {
    assert.equal(request.posture, postureForRole(request.metadata["slp/role"] as never), "requests resolve posture through the canonical named sets, never literals");
    assert.notEqual(request.posture.modeId, "bypass", "blanket bypass is never a designed posture");
  }
});

test("WS6-02: peer launch requests carry the working-shell posture", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const result = await orchestrator.startRoom(startInput);
  const leadOutcome = result.seats.find((seat) => seat.role === "lead");
  assert.equal(leadOutcome?.action, "launched");
  await orchestrator.launchPeer(result.roomId, { id: leadOutcome!.agentId!, role: "lead" }, { title: "implementer" });
  const peerRequest = launcher.launchesForRole("peer")[0];
  assert.equal(peerRequest?.posture.modeId, "smart", "peers implement — working-shell-mediated posture");
  assert.equal(peerRequest?.posture, postureForRole("peer"));
});

test("seat metadata uses the plugin convention keys on every launch", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const result = await orchestrator.startRoom(startInput);
  for (const request of launcher.requests) {
    assert.ok(request.metadata[METADATA_KEYS.role], "slp/role present");
    assert.ok(request.metadata[METADATA_KEYS.seatId], "slp/seatId present");
    assert.equal(request.metadata[METADATA_KEYS.roomId], result.roomId, "slp/roomId matches the room");
    assert.equal(request.metadata[METADATA_KEYS.providerFamily], "devin");
    assert.ok(request.metadata[METADATA_KEYS.authorities], "slp/authorities present");
  }
  assert.equal(METADATA_KEYS.role, "slp/role");
  assert.equal(METADATA_KEYS.providerFamily, "slp/providerFamily");
  assert.equal(METADATA_KEYS.seatId, "slp/seatId");
  assert.equal(METADATA_KEYS.roomId, "slp/roomId");
});

test("labels identify the room, role and family for discovery", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const result = await orchestrator.startRoom(startInput);
  for (const request of launcher.requests) {
    assert.ok(request.labels.includes("slp"), "slp label present");
    assert.ok(
      request.labels.some((label) => label.includes(result.roomId)),
      "room label present",
    );
    const role = request.metadata["slp/role"];
    assert.ok(
      request.labels.some((label) => label.includes(role as string)),
      "role label present",
    );
  }
});

test("idempotent restart: live seats are not duplicated", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const first = await orchestrator.startRoom(startInput);
  assert.equal(launcher.requests.length, 1);
  const second = await orchestrator.startRoom(startInput);
  assert.equal(second.created, false);
  assert.equal(launcher.requests.length, 1, "no additional launches while seats are live");
  assert.ok(second.seats.every((seat) => seat.action === "kept-live"));
  assert.equal(second.roomId, first.roomId);
});

test("a dead seat is recorded as an incident and NOT replaced automatically", async (t) => {
  const { launcher, liveness, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  const leadLaunch = launcher.launchesForRole("lead")[0];
  assert.ok(leadLaunch);
  liveness.answers.set(leadLaunch.resultAgentId, "dead");
  const second = await orchestrator.startRoom(startInput);
  assert.equal(launcher.launchesForRole("lead").length, 1, "no automatic replacement launch");
  const leadOutcome = second.seats.find((seat) => seat.role === "lead");
  assert.equal(leadOutcome?.action, "dead-recorded");
  const room = await orchestrator.getRoom(second.roomId);
  assert.ok(room);
  const incident = room.incidents.find((entry) => entry.kind === "seat-dead");
  assert.ok(incident, "seat-dead incident recorded");
  assert.equal(incident.seatId, leadOutcome?.seatId);
  const leadSeat = room.seats[leadOutcome?.seatId as string];
  assert.equal(leadSeat?.status, "dead");
});

test("liveness unknown is fail-closed: no duplicate launch, incident recorded", async (t) => {
  const { launcher, liveness, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  const leadLaunch = launcher.launchesForRole("lead")[0];
  assert.ok(leadLaunch);
  liveness.answers.set(leadLaunch.resultAgentId, "unknown");
  const second = await orchestrator.startRoom(startInput);
  assert.equal(launcher.launchesForRole("lead").length, 1, "unknown liveness must not duplicate the seat");
  const leadOutcome = second.seats.find((seat) => seat.role === "lead");
  assert.equal(leadOutcome?.action, "liveness-unknown");
  const room = await orchestrator.getRoom(second.roomId);
  assert.ok(room?.incidents.some((entry) => entry.kind === "liveness-check-failed"));
});

test("repeated restarts with a dead seat do not spam duplicate incidents", async (t) => {
  const { launcher, liveness, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadLaunch = launcher.launchesForRole("lead")[0];
  assert.ok(leadLaunch);
  liveness.answers.set(leadLaunch.resultAgentId, "dead");
  await orchestrator.startRoom(startInput);
  await orchestrator.startRoom(startInput);
  await orchestrator.startRoom(startInput);
  const room = await orchestrator.getRoom(started.roomId);
  const deadIncidents = room?.incidents.filter((entry) => entry.kind === "seat-dead") ?? [];
  assert.equal(deadIncidents.length, 1, "one incident per death, not per restart");
});

test("a seat dying again after replacement records a fresh incident", async (t) => {
  const { launcher, liveness, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const firstLead = launcher.launchesForRole("lead")[0]?.resultAgentId as string;
  liveness.answers.set(firstLead, "dead");
  await orchestrator.startRoom(startInput);
  await orchestrator.replaceSeat(started.roomId, "lead");
  const secondLead = launcher.launchesForRole("lead")[1]?.resultAgentId as string;
  assert.ok(secondLead);
  liveness.answers.set(secondLead, "dead");
  await orchestrator.startRoom(startInput);
  const room = await orchestrator.getRoom(started.roomId);
  const deadIncidents = room?.incidents.filter((entry) => entry.kind === "seat-dead") ?? [];
  assert.equal(deadIncidents.length, 2, "each distinct death is recorded");
});

test("explicit replacement launches a new incarnation and preserves history", async (t) => {
  const { launcher, liveness, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadLaunch = launcher.launchesForRole("lead")[0];
  assert.ok(leadLaunch);
  liveness.answers.set(leadLaunch.resultAgentId, "dead");
  await orchestrator.startRoom(startInput);
  const replacement = await orchestrator.replaceSeat(started.roomId, "lead");
  assert.equal(replacement.action, "replaced");
  assert.equal(launcher.launchesForRole("lead").length, 2, "replacement launches exactly one new seat");
  const room = await orchestrator.getRoom(started.roomId);
  assert.ok(room);
  const leadSeat = room.seats[replacement.seatId];
  assert.equal(leadSeat?.status, "live");
  assert.equal(leadSeat?.incarnation, 2);
  assert.deepEqual(leadSeat?.priorAgentIds, [leadLaunch.resultAgentId]);
  assert.notEqual(leadSeat?.agentId, leadLaunch.resultAgentId);
});

test("replacement of a live seat is refused unless forced", async (t) => {
  const { orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  await assert.rejects(orchestrator.replaceSeat(started.roomId, "lead"), (error: unknown) => {
    assert.equal(error instanceof RoomError, true);
    assert.equal((error as RoomError).code, RoomErrorCodes.SEAT_STILL_LIVE);
    return true;
  });
});

test("peer creation requests from non-Lead actors produce typed authority errors", async (t) => {
  const { orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  for (const role of ["supervisor", "watcher", "peer", "human"] as const) {
    await assert.rejects(
      orchestrator.launchPeer(started.roomId, { id: `${role}-actor`, role }, { title: "implement bounded outcome" }),
      (error: unknown) => {
        assert.equal(error instanceof RoomError, true);
        assert.equal((error as RoomError).code, RoomErrorCodes.AUTHORITY_LEAD_REQUIRED);
        return true;
      },
      `${role} must not create peers`,
    );
  }
});

test("a lead-role actor who is not the room's actual lead seat is rejected", async (t) => {
  const { orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  await assert.rejects(
    orchestrator.launchPeer(started.roomId, { id: "impostor-lead", role: "lead" }, { title: "implement bounded outcome" }),
    (error: unknown) => {
      assert.equal(error instanceof RoomError, true);
      assert.equal((error as RoomError).code, RoomErrorCodes.AUTHORITY_LEAD_REQUIRED);
      return true;
    },
    "authority is bound to the seat, not the claimed role",
  );
});

test("Lead can explicitly create a peer bound to the lead parentage", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadAgentId = launcher.launchesForRole("lead")[0]?.resultAgentId;
  assert.ok(leadAgentId);
  const before = launcher.requests.length;
  const result = await orchestrator.launchPeer(
    started.roomId,
    { id: leadAgentId, role: "lead" },
    { title: "implement bounded outcome" },
  );
  assert.equal(launcher.requests.length, before + 1, "exactly one peer launched");
  assert.equal(result.role, "peer");
  const peerLaunch = launcher.launchesForRole("peer")[0];
  assert.ok(peerLaunch);
  assert.equal(peerLaunch.metadata["slp/role"], "peer");
  assert.equal(peerLaunch.metadata["slp/roomId"], started.roomId);
  assert.ok(peerLaunch.metadata["slp/parentLeadId"], "peer carries parent lead reference");
  assert.equal(peerLaunch.provider, "slp-devin-peer");
  const room = await orchestrator.getRoom(started.roomId);
  assert.ok(room);
  assert.ok(room.seats[result.seatId], "peer seat recorded in room state");
  assert.equal(room.seats[result.seatId]?.role, "peer");
});

test("peer seat title carries the brief title in ASCII machine text", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadAgentId = launcher.launchesForRole("lead")[0]?.resultAgentId as string;
  await orchestrator.launchPeer(started.roomId, { id: leadAgentId, role: "lead" }, { title: "implement schema migration" });
  const peerLaunch = launcher.launchesForRole("peer")[0];
  assert.match(peerLaunch?.title ?? "", /implement schema migration/);
  assertAsciiOnly(peerLaunch?.title ?? "", "peer title");
});

test("non-ASCII brief titles are ASCII-rendered in seat titles", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadAgentId = launcher.launchesForRole("lead")[0]?.resultAgentId as string;
  await orchestrator.launchPeer(started.roomId, { id: leadAgentId, role: "lead" }, { title: "xây dựng tính năng" });
  const peerLaunch = launcher.launchesForRole("peer")[0];
  assertAsciiOnly(peerLaunch?.title ?? "", "peer title with vietnamese input");
});

test("supervisor prompt forbids implementing and accepting; enforces evidence-seeking", async (t) => {
  // WS6-04: oversight seats are frozen for new rooms — the contract is pinned at
  // the builder, which still serves pre-freeze rooms and explicit replacement
  const prompt = buildRolePrompt({ role: "supervisor", roomId: "room-1", workspaceId: "ws-1", cwd: "C:/x", providerFamily: "devin" });
  assertAsciiOnly(prompt, "supervisor prompt");
  assert.match(prompt, /do not implement/i);
  assert.match(prompt, /never (accept|write a verdict|integrate)/i);
  assert.match(prompt, /evidence/i);
});

test("lead prompt owns decomposition and peer creation; human final acceptance is explicit", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  const prompt = launcher.launchesForRole("lead")[0]?.prompt ?? "";
  assertAsciiOnly(prompt, "lead prompt");
  assert.match(prompt, /only you may create peers|only the lead may create peers/i);
  assert.match(prompt, /decomposition/i);
  assert.match(prompt, /human (retains|reserves|owns) final acceptance/i);
});

test("watcher prompt is an honest stand-down - the role is retired", async (t) => {
  // WS5-01b forced repair (out-of-scope file, compile/behavior closure): the
  // observe-and-report contract this pin asserted is retired watcher doctrine
  // and dies with the machinery it served. The surviving truth: the contract
  // is an honest stand-down - no sweeps, no classification, never a whisper
  // of the retired JSON output contract.
  // WS6-04: oversight seats are frozen for new rooms — the stand-down contract is
  // pinned at the builder, which still serves pre-freeze rooms and explicit replacement
  const prompt = buildRolePrompt({ role: "watcher", roomId: "room-1", workspaceId: "ws-1", cwd: "C:/x", providerFamily: "devin" });
  assertAsciiOnly(prompt, "watcher prompt");
  assert.match(prompt, /retired/i);
  assert.match(prompt, /perform no sweeps/i);
  assert.match(prompt, /never edit project files/i);
  assert.doesNotMatch(prompt, /exactly one JSON object/i, "no residue of the retired output contract");
  assert.doesNotMatch(prompt, /trigger catalog/i, "no residue of the retired classification duty");
});

test("peer prompt forbids orchestration and self-acceptance", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadAgentId = launcher.launchesForRole("lead")[0]?.resultAgentId as string;
  await orchestrator.launchPeer(started.roomId, { id: leadAgentId, role: "lead" }, { title: "bounded outcome" });
  const prompt = launcher.launchesForRole("peer")[0]?.prompt ?? "";
  assertAsciiOnly(prompt, "peer prompt");
  assert.match(prompt, /do not spawn or manage agents/i);
  assert.match(prompt, /accept your own work/i);
  assert.match(prompt, /human (retains|reserves|owns) final acceptance/i);
});

test("no prompt contains Vietnamese or other non-ASCII runtime-contract violations", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const leadAgentId = launcher.launchesForRole("lead")[0]?.resultAgentId as string;
  await orchestrator.launchPeer(started.roomId, { id: leadAgentId, role: "lead" }, { title: "bounded outcome" });
  assert.equal(launcher.requests.length, 2, "WS6-04 freeze: lead + peer only");
  for (const request of launcher.requests) {
    assertAsciiOnly(request.prompt, `prompt for ${request.metadata["slp/role"]}`);
    assertAsciiOnly(request.title, `title for ${request.metadata["slp/role"]}`);
  }
});

test("launch failure records an incident and does not brick the other seats", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  // WS6-04: single-seat rooms — the failure path is pinned on the lead itself
  launcher.failForRoles.add("lead");
  const result = await orchestrator.startRoom(startInput);
  assert.equal(launcher.requests.length, 0, "failed launch never recorded a success");
  const leadOutcome = result.seats.find((seat) => seat.role === "lead");
  assert.equal(leadOutcome?.action, "launch-failed");
  assert.equal(result.seats.filter((seat) => seat.action === "launched").length, 0);
  const room = await orchestrator.getRoom(result.roomId);
  assert.ok(room?.incidents.some((entry) => entry.kind === "launch-failed"));
});

test("a seat that never launched is retried on restart - no duplicate is possible", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  launcher.failForRoles.add("lead");
  const first = await orchestrator.startRoom(startInput);
  assert.equal(first.seats.find((seat) => seat.role === "lead")?.action, "launch-failed");
  launcher.failForRoles.clear();
  const second = await orchestrator.startRoom(startInput);
  assert.equal(second.seats.find((seat) => seat.role === "lead")?.action, "launched");
  assert.equal(launcher.launchesForRole("lead").length, 1, "exactly one retry launch, no duplicate");
});

test("launch env is never persisted into room.json - no credential material at rest", async (t) => {
  const { root, launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom({
    ...startInput,
    env: { SLP_TEST_SECRET: "sk-test-credential-material-0000" },
  });
  assert.equal(launcher.requests[0]?.env?.SLP_TEST_SECRET, "sk-test-credential-material-0000", "env reaches the launcher");
  const raw = await readFile(join(root, "desk dir with spaces", "room.json"), "utf8");
  assert.equal(raw.includes("sk-test-credential-material-0000"), false, "secret value must never persist");
  assert.equal(raw.includes("SLP_TEST_SECRET"), false, "secret key must never persist");
});

test("seat state survives store close and reopen", async (t) => {
  const root = await makeTempDir(t);
  const clock = makeIsoClock();
  const ids = makeIdFactory();
  const deskDir = join(root, "desk");
  const store1 = await RoomStore.open({ deskDir, clock });
  const launcher = new FakeLauncher();
  const liveness = new FakeLiveness();
  const orch1 = new RoomOrchestrator({ store: store1, launcher, liveness, clock, idFactory: ids });
  const started = await orch1.startRoom(startInput);
  await store1.close();

  const store2 = await RoomStore.open({ deskDir, clock });
  t.after(async () => {
    await store2.close().catch(() => undefined);
  });
  const orch2 = new RoomOrchestrator({ store: store2, launcher, liveness, clock, idFactory: ids });
  const room = await orch2.getRoom(started.roomId);
  assert.ok(room, "room recovered after reopen");
  assert.equal(room.workspaceId, "ws-1");
  assert.equal(Object.keys(room.seats).length, 1, "WS6-04 freeze: lead seat state survives");
  assert.equal(room.seats["lead"]?.status, "live");
  assert.ok(room.seats["lead"]?.agentId);
});

test("core seat ids are stable role names so restarts find the same seats", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom(startInput);
  for (const request of launcher.requests) {
    const role = request.metadata["slp/role"];
    assert.equal(request.metadata["slp/seatId"], role);
  }
});

test("selected provider family override propagates to provider id and metadata", async (t) => {
  const { launcher, orchestrator } = await setup(t);
  await orchestrator.startRoom({
    ...startInput,
    providerFamily: "claude",
    model: "claude-test-model",
    thinkingOption: "low",
  });
  const leadLaunch = launcher.launchesForRole("lead")[0];
  assert.equal(leadLaunch?.provider, "slp-claude-lead");
  assert.equal(leadLaunch?.model, "claude-test-model");
  assert.equal(leadLaunch?.thinkingOption, "low");
  assert.equal(leadLaunch?.metadata["slp/providerFamily"], "claude");
});

// ---------------------------------------------------------------------------
// SLP-UX-16: seat-lifecycle authority hardening
// ---------------------------------------------------------------------------

test("UX-16 replaceSeat refuses typed-distinct on UNKNOWN liveness — fail closed, never conflated with still-live", async (t) => {
  const { orchestrator, liveness } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const room = await orchestrator.getRoom(started.roomId);
  const leadAgent = room?.seats["lead"]?.agentId;
  assert.ok(leadAgent);
  liveness.answers.set(leadAgent, "unknown");
  await assert.rejects(
    orchestrator.replaceSeat(started.roomId, "lead"),
    (error) =>
      error instanceof Error &&
      "code" in error &&
      (error as { code: string }).code === "SLP_ROOM_SEAT_LIVENESS_UNVERIFIED" &&
      error.message.includes("verify daemon/agent state and retry") &&
      error.message.includes("never death evidence"),
    "unknown liveness refuses with its own typed code carrying the operator guidance — verify and retry, never implicit force",
  );
  liveness.answers.set(leadAgent, "alive");
  await assert.rejects(
    orchestrator.replaceSeat(started.roomId, "lead"),
    (error) => error instanceof Error && "code" in error && (error as { code: string }).code === "SLP_ROOM_SEAT_STILL_LIVE",
    "alive still refuses with the distinct still-live code — the two truths never collapse",
  );
});

test("UX-16 replaceSeat PROCEEDS on positively-dead evidence — non-vacuous opposite direction", async (t) => {
  const { orchestrator, liveness } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const room = await orchestrator.getRoom(started.roomId);
  const leadAgent = room?.seats["lead"]?.agentId;
  assert.ok(leadAgent);
  liveness.answers.set(leadAgent, "dead");
  const result = await orchestrator.replaceSeat(started.roomId, "lead");
  assert.equal(result.action, "replaced", "positive death evidence permits replacement");
  assert.notEqual(result.agentId, leadAgent, "a genuinely new agent launches");
});

test("UX-16 launchPeer typed-refuses a dead-recorded lead even when actor.id matches its agentId", async (t) => {
  const { orchestrator, liveness } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const room = await orchestrator.getRoom(started.roomId);
  const leadAgent = room?.seats["lead"]?.agentId;
  assert.ok(leadAgent);
  liveness.answers.set(leadAgent, "dead");
  await orchestrator.startRoom(startInput);
  const after = await orchestrator.getRoom(started.roomId);
  assert.equal(after?.seats["lead"]?.status, "dead", "lead death is recorded");
  await assert.rejects(
    orchestrator.launchPeer(started.roomId, { id: leadAgent, role: "lead" }, { title: "peer" }),
    (error) => error instanceof Error && "code" in error && (error as { code: string }).code === "SLP_ROOM_LEAD_SEAT_NOT_LIVE",
    "identity match on a dead lead is not authority — typed distinctly",
  );
});

test("UX-16 lead replacement reparents peer records and records the honest caveat incident", async (t) => {
  const { orchestrator, liveness, launcher } = await setup(t);
  const started = await orchestrator.startRoom(startInput);
  const room = await orchestrator.getRoom(started.roomId);
  const leadAgent = room?.seats["lead"]?.agentId;
  assert.ok(leadAgent);
  const peer = await orchestrator.launchPeer(started.roomId, { id: leadAgent, role: "lead" }, { title: "peer one" });
  liveness.answers.set(leadAgent, "dead");
  await orchestrator.replaceSeat(started.roomId, "lead");
  const after = await orchestrator.getRoom(started.roomId);
  const newLead = after?.seats["lead"]?.agentId;
  assert.ok(newLead);
  assert.notEqual(newLead, leadAgent);
  assert.equal(after?.seats[peer.seatId]?.parentLeadAgentId, newLead, "peer record reparented to the new lead — routing never silently stranded");
  const incident = after?.incidents.find((entry) => entry.kind === "lead-replaced-peers-reparented");
  assert.ok(incident, "the reparenting is surfaced as an incident, never silent");
  assert.ok(incident.detail.includes("host-parented"), "the immutable live-parent caveat rides the incident honestly");
  assert.ok(launcher.requests.length > 0);
});

// ---------------------------------------------------------------------------
// SLP-WS4-01: async messaging doctrine is exact ASCII contract in every role
// ---------------------------------------------------------------------------

test("WS4-01: every role prompt carries the exact ASCII async messaging doctrine", async () => {
  const { buildRolePrompt } = await import("../../server/room/prompts.ts");
  for (const role of ["supervisor", "lead", "watcher", "peer"] as const) {
    const prompt = buildRolePrompt({ role, roomId: "room-1", workspaceId: "ws-1", cwd: "C:/x", providerFamily: "devin" });
    assertAsciiOnly(prompt, role + " prompt");
    assert.match(prompt, /queue semantics by default/i, role + ": queue default doctrine");
    assert.match(prompt, /never steer .* unless replacement is intended/i, role + ": steer prohibition");
    assert.match(prompt, /queued is admission only/i, role + ": queued is admission only");
    assert.match(prompt, /verify pickup before ending your turn/i, role + ": verify pickup");
    assert.match(prompt, /one short escalation/i, role + ": short escalation not resend");
    assert.match(prompt, /malformed authority/i, role + ": malformed authority escalates");
    assert.match(prompt, /never end a turn without at least one continuation source/i, role + ": continuation source rule");
  }
});


// ---------------------------------------------------------------------------
// SLP-WS4-02b: dispatch migration hardening doctrine is exact ASCII in every role
// ---------------------------------------------------------------------------

test("WS4-02b: every role prompt carries the exact ASCII dispatch migration doctrine", async () => {
  const { buildRolePrompt } = await import("../../server/room/prompts.ts");
  for (const role of ["supervisor", "lead", "watcher", "peer"] as const) {
    const prompt = buildRolePrompt({ role, roomId: "room-1", workspaceId: "ws-1", cwd: "C:/x", providerFamily: "devin" });
    assertAsciiOnly(prompt, role + " prompt");
    assert.match(prompt, /slp_dispatch_send once the reloaded plugin is live/, role + ": critical dispatches through the wrapper once live");
    assert.match(prompt, /send_agent_prompt remains the migration path for non-critical or pre-reload traffic/, role + ": direct send migration path");
    assert.match(prompt, /admission only: the wrapper never claims pickup/, role + ": wrapper admission is never pickup");
    assert.match(prompt, /control-plane observation notices, never recipient-authored replies/, role + ": completion notices are control-plane observations");
    assert.match(prompt, /verify substantive results through the desk before acting/, role + ": verify through the desk");
    assert.match(prompt, /expired-unknown is terminal-unknown, never proof of loss/, role + ": expired-unknown honesty");
    assert.match(prompt, /never fabricate expectation state/, role + ": never fabricate expectation state");
  }
});
