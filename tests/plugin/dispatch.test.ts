import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  admitDispatch,
  buildEscalationDetail,
  classifyRecipient,
  completionMatches,
  decideScanAction,
  DispatchExpectationStore,
  DISPATCH_ESCALATE_AFTER_MS,
  DISPATCH_EXPIRE_AFTER_MS,
  DISPATCH_PICKUP_PREFIX,
  MAX_EXPECTATIONS,
  resolveLiveSeatAgent,
  scanTimelineForPickup,
  type DispatchExpectation,
} from "../../server/plugin/dispatch.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeTempWorkspace } from "./test-helpers.ts";

const T0 = Date.parse("2026-01-01T00:00:00.000Z");

function expectation(overrides: Partial<DispatchExpectation> = {}): DispatchExpectation {
  return {
    id: "exp-1",
    messageId: "msg-1",
    workspaceId: "ws-1",
    senderSeat: "lead",
    senderAgentId: "agent-lead-1",
    recipientSeat: "peer-seat-1",
    recipientAgentId: "agent-peer-1",
    admittedAt: new Date(T0).toISOString(),
    state: "admitted",
    stateAt: new Date(T0).toISOString(),
    pickupRef: null,
    escalatedAt: null,
    completionNotifiedAt: null,
    evidence: ["admitted"],
    ...overrides,
  };
}

function roomFixture(seats: Record<string, unknown> = {}) {
  return {
    roomId: "room-1",
    workspaceId: "ws-1",
    seats: {
      lead: { seatId: "lead", agentId: "agent-lead-1", status: "live" },
      "peer-seat-1": { seatId: "peer-seat-1", agentId: "agent-peer-1", status: "live" },
      ...seats,
    },
  } as never;
}

function fakePaseo() {
  const sends: { agentId: string; text: string; options?: unknown }[] = [];
  const failSends = new Set<string>();
  const paseo = {
    agents: {
      ref: (id: string) => ({
        send: async (text: string, options?: unknown) => {
          if (failSends.has(id)) throw new Error("send rejected: queue closed");
          sends.push({ agentId: id, text, options });
        },
      }),
    },
  };
  return { sends, failSends, paseo };
}

// --- expectation store: durability, validation, honesty bounds ---

test("store: absent file reads as explicit absent, never an invented empty state", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  const read = await store.read();
  assert.equal(read.kind, "absent");
});

test("store: admit then read round-trips the expectation exactly, metadata included", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  const admitted = expectation({ metadata: { trace: "abc" } });
  await store.admit(admitted);
  const read = await store.read();
  assert.equal(read.kind, "ok");
  if (read.kind !== "ok") return;
  assert.equal(read.expectations.length, 1);
  assert.deepEqual(read.expectations[0], admitted);
});

test("store: corrupt file reads unavailable-explicit and mutation refuses rather than overwriting in-flight tracking", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const filePath = join(cwd, "dispatch-expectations.json");
  await writeFile(filePath, "{not json at all", "utf8");
  const store = new DispatchExpectationStore({ filePath, clock: () => T0 });
  const read = await store.read();
  assert.equal(read.kind, "unavailable", "corrupt is explicit unavailable, never invented-empty");
  await assert.rejects(
    store.admit(expectation()),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "SLP_DISPATCH_EXPECTATION_STORE_UNAVAILABLE");
      return true;
    },
    "mutation over corrupt state must refuse - overwriting would silently orphan in-flight expectations",
  );
  const after = await store.read();
  assert.equal(after.kind, "unavailable", "the corrupt file is preserved for operator inspection");
});

test("store: shape-invalid file content is unavailable even when json parses", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const filePath = join(cwd, "dispatch-expectations.json");
  await writeFile(filePath, JSON.stringify({ version: 1, expectations: [{ id: "x" }] }), "utf8");
  const store = new DispatchExpectationStore({ filePath, clock: () => T0 });
  assert.equal((await store.read()).kind, "unavailable");
});

test("store: transitions append bounded evidence and rotate beyond the cap", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  await store.admit(expectation());
  for (let i = 0; i < 12; i += 1) {
    await store.transition("exp-1", "admitted", `note-${i}`);
  }
  const read = await store.read();
  assert.equal(read.kind, "ok");
  if (read.kind !== "ok") return;
  const entry = read.expectations[0]!;
  assert.equal(entry.evidence.length <= 8, true, "evidence is bounded");
  assert.equal(entry.evidence[entry.evidence.length - 1], "note-11", "newest evidence survives rotation");
});

test("store: capacity evicts terminal entries first and refuses when everything is non-terminal", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  const live: DispatchExpectation[] = [];
  for (let i = 0; i < MAX_EXPECTATIONS; i += 1) {
    live.push(expectation({ id: `exp-live-${i}`, messageId: `msg-live-${i}` }));
  }
  await store.admit(expectation({ id: "exp-terminal", state: "completed" }));
  for (const entry of live.slice(0, MAX_EXPECTATIONS - 1)) {
    await store.admit(entry);
  }
  // File now holds one terminal plus MAX-1 non-terminal: one more admission evicts the terminal.
  await store.admit(live[MAX_EXPECTATIONS - 1]!);
  let read = await store.read();
  assert.equal(read.kind, "ok");
  if (read.kind !== "ok") return;
  assert.equal(read.expectations.length, MAX_EXPECTATIONS, "bounded at capacity");
  assert.equal(read.expectations.some((entry) => entry.id === "exp-terminal"), false, "terminal evicted first");
  // Now everything is non-terminal: admission must refuse rather than drop live tracking.
  await assert.rejects(
    store.admit(expectation({ id: "exp-overflow", messageId: "msg-overflow" })),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "SLP_DISPATCH_EXPECTATION_CAPACITY");
      return true;
    },
  );
  read = await store.read();
  assert.equal(read.kind, "ok");
  if (read.kind !== "ok") return;
  assert.equal(read.expectations.some((entry) => entry.id === "exp-overflow"), false, "refused admission is never half-recorded");
});

test("store: concurrent mutations serialize without lost updates", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  await Promise.all(Array.from({ length: 10 }, (_, i) => store.admit(expectation({ id: `exp-c-${i}`, messageId: `msg-c-${i}` }))));
  const read = await store.read();
  assert.equal(read.kind, "ok");
  if (read.kind !== "ok") return;
  assert.equal(read.expectations.length, 10, "every serialized admission landed exactly once");
});

// --- pickup scanner ---

test("scanner: exact positive pickup is the recipient tool_call with the exact callId", () => {
  const messageId = "11111111-2222-3333-4444-555555555555";
  const result = scanTimelineForPickup(
    [
      { item: { type: "user_message" }, turnId: "turn-1" },
      { item: { type: "tool_call", callId: `${DISPATCH_PICKUP_PREFIX}${messageId}`, name: "agent_message" }, turnId: "turn-9" },
    ],
    messageId,
  );
  assert.equal(result.found, true);
  if (result.found) {
    assert.equal(result.ref, `${DISPATCH_PICKUP_PREFIX}${messageId};turn:turn-9`, "evidence ref is the callId identity plus the turn id, never timeline text");
  }
});

test("scanner: absence is absence - wrong messageId, wrong type, and empty entries all scan negative", () => {
  const messageId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  assert.equal(scanTimelineForPickup([], messageId).found, false);
  assert.equal(scanTimelineForPickup([{ item: { type: "tool_call", callId: `${DISPATCH_PICKUP_PREFIX}other` } }], messageId).found, false);
  assert.equal(scanTimelineForPickup([{ item: { type: "assistant_message", callId: `${DISPATCH_PICKUP_PREFIX}${messageId}` } }], messageId).found, false, "a non-tool_call with the same callId is not pickup evidence");
  assert.equal(scanTimelineForPickup([{ item: { type: "tool_call", callId: `${DISPATCH_PICKUP_PREFIX}${messageId}-suffix` } }], messageId).found, false, "prefix-only matches never count");
});

test("scanner: missing turn id degrades the ref honestly without inventing one", () => {
  const messageId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const result = scanTimelineForPickup([{ item: { type: "tool_call", callId: `${DISPATCH_PICKUP_PREFIX}${messageId}` } }], messageId);
  assert.equal(result.found, true);
  if (result.found) assert.equal(result.ref, `${DISPATCH_PICKUP_PREFIX}${messageId}`);
});

// --- scan state machine ---

test("state machine: young admitted expectations scan to none - absence is never loss proof", () => {
  const decision = decideScanAction({
    expectation: expectation(),
    pickup: { found: false },
    classification: "idle",
    statusLabel: "idle",
    nowMs: T0 + 1000,
  });
  assert.equal(decision.kind, "none");
});

test("state machine: pickup evidence wins over any aging - even past the expiry threshold", () => {
  const decision = decideScanAction({
    expectation: expectation(),
    pickup: { found: true, ref: "paseo-agent-message:msg-1;turn:turn-1" },
    classification: "idle",
    statusLabel: "idle",
    nowMs: T0 + DISPATCH_EXPIRE_AFTER_MS + 99999,
  });
  assert.equal(decision.kind, "pickup");
});

test("state machine: aged admitted escalates exactly once - escalated state never re-escalates", () => {
  const aged = T0 + DISPATCH_ESCALATE_AFTER_MS + 1;
  const first = decideScanAction({
    expectation: expectation(),
    pickup: { found: false },
    classification: "idle",
    statusLabel: "idle",
    nowMs: aged,
  });
  assert.equal(first.kind, "escalate");
  const again = decideScanAction({
    expectation: expectation({ state: "escalated", escalatedAt: new Date(aged).toISOString() }),
    pickup: { found: false },
    classification: "idle",
    statusLabel: "idle",
    nowMs: aged + 1000,
  });
  assert.equal(again.kind, "none", "exactly one escalation per expectation");
});

test("state machine: escalation language distinguishes busy from idle-aging and never claims loss", () => {
  const aged = T0 + DISPATCH_ESCALATE_AFTER_MS + 1;
  const busy = decideScanAction({ expectation: expectation(), pickup: { found: false }, classification: "busy", statusLabel: "running", nowMs: aged });
  assert.equal(busy.kind, "escalate");
  if (busy.kind === "escalate") {
    assert.match(busy.detail, /queue wait may be legitimate/);
    assert.doesNotMatch(busy.detail, /lost|dropped/i);
  }
  const idle = decideScanAction({ expectation: expectation(), pickup: { found: false }, classification: "idle", statusLabel: "idle", nowMs: aged });
  assert.equal(idle.kind, "escalate");
  if (idle.kind === "escalate") {
    assert.match(idle.detail, /idle/);
    assert.match(idle.detail, /never proof of loss/);
    assert.doesNotMatch(idle.detail, /\blost\b|\bdropped\b/i);
  }
});

test("state machine: expiry is terminal-unknown from both admitted and escalated", () => {
  const expired = T0 + DISPATCH_EXPIRE_AFTER_MS;
  for (const state of ["admitted", "escalated"] as const) {
    const decision = decideScanAction({
      expectation: expectation({ state }),
      pickup: { found: false },
      classification: "idle",
      statusLabel: "idle",
      nowMs: expired,
    });
    assert.equal(decision.kind, "expire", `expiry fires from ${state}`);
  }
});

test("state machine: terminal and picked-up states never scan to actions", () => {
  for (const state of ["picked-up", "completed", "expired-unknown"] as const) {
    const decision = decideScanAction({
      expectation: expectation({ state }),
      pickup: { found: false },
      classification: "idle",
      statusLabel: "idle",
      nowMs: T0 + DISPATCH_EXPIRE_AFTER_MS * 2,
    });
    assert.equal(decision.kind, "none", `${state} is out of the scan's scope`);
  }
});

test("state machine: escalation detail text is honest unknown-language by construction", () => {
  const detail = buildEscalationDetail(expectation(), "idle", "idle", 600000);
  assert.match(detail, /not yet observed|not observed/);
  assert.match(detail, /never proof of loss/);
  assert.doesNotMatch(detail, /\blost\b|\bdropped\b|\bdead\b/i);
});

// --- completion matcher ---

test("completion: exact turn correlation matches, wrong turn and unrelated completions never match", () => {
  const exp = expectation({ state: "picked-up", pickupRef: `${DISPATCH_PICKUP_PREFIX}msg-1;turn:turn-42` });
  assert.equal(completionMatches(exp, { agentId: "agent-peer-1", turnId: "turn-42", at: T0 + 5000 }), true);
  assert.equal(completionMatches(exp, { agentId: "agent-peer-1", turnId: "turn-43", at: T0 + 5000 }), false, "an unrelated turn never completes the expectation");
  assert.equal(completionMatches(exp, { agentId: "agent-peer-1", turnId: null, at: T0 + 5000 }), false, "a turnless observation never satisfies exact correlation");
  assert.equal(completionMatches(exp, { agentId: "agent-other", turnId: "turn-42", at: T0 + 5000 }), false, "another agent's turn never matches");
});

test("completion: never-picked-up and already-notified expectations never match", () => {
  const admitted = expectation({ state: "admitted" });
  assert.equal(completionMatches(admitted, { agentId: "agent-peer-1", turnId: null, at: T0 + 99999 }), false, "no notification for never-picked-up expectations");
  const notified = expectation({
    state: "picked-up",
    pickupRef: `${DISPATCH_PICKUP_PREFIX}msg-1;turn:turn-42`,
    completionNotifiedAt: new Date(T0 + 4000).toISOString(),
  });
  assert.equal(completionMatches(notified, { agentId: "agent-peer-1", turnId: "turn-42", at: T0 + 5000 }), false, "exactly-once dedup is anchored in the durable mark");
});

test("completion: degraded fallback without turn evidence uses pickup-transition time", () => {
  const exp = expectation({
    state: "picked-up",
    pickupRef: `${DISPATCH_PICKUP_PREFIX}msg-1`,
    stateAt: new Date(T0 + 2000).toISOString(),
  });
  assert.equal(completionMatches(exp, { agentId: "agent-peer-1", turnId: null, at: T0 + 3000 }), true);
  assert.equal(completionMatches(exp, { agentId: "agent-peer-1", turnId: null, at: T0 + 1000 }), false, "a completion observed before pickup never counts");
});

// --- classification ---

test("classification: running or activeTurn means busy, idle means idle, everything else named exactly", () => {
  assert.deepEqual(classifyRecipient({ status: "running", activeTurn: null }), { classification: "busy", statusLabel: "running" });
  assert.deepEqual(classifyRecipient({ status: "idle", activeTurn: { turnId: "t" } }), { classification: "busy", statusLabel: "idle" });
  assert.deepEqual(classifyRecipient({ status: "idle", activeTurn: null }), { classification: "idle", statusLabel: "idle" });
  assert.deepEqual(classifyRecipient({ status: "error", activeTurn: null }), { classification: "other", statusLabel: "error" });
  assert.deepEqual(classifyRecipient(null), { classification: "other", statusLabel: "unavailable" });
});

// --- seat resolution ---

test("resolveLiveSeatAgent: key and seatId match resolve; planned, dead, agentless and unknown seats never resolve", () => {
  const room = roomFixture();
  assert.deepEqual(resolveLiveSeatAgent(room, "peer-seat-1"), { seatId: "peer-seat-1", agentId: "agent-peer-1" });
  assert.deepEqual(resolveLiveSeatAgent(room, "lead"), { seatId: "lead", agentId: "agent-lead-1" });
  const dead = roomFixture({ "peer-seat-1": { seatId: "peer-seat-1", agentId: "agent-peer-1", status: "dead" } });
  assert.equal(resolveLiveSeatAgent(dead, "peer-seat-1"), null, "a dead seat never resolves");
  const planned = roomFixture({ "peer-seat-1": { seatId: "peer-seat-1", agentId: null, status: "planned" } });
  assert.equal(resolveLiveSeatAgent(planned, "peer-seat-1"), null, "a planned seat without agent never resolves");
  assert.equal(resolveLiveSeatAgent(room, "no-such-seat"), null, "unknown seats never resolve");
});

// --- admit orchestration ---

test("admitDispatch: sends exactly once with wrapper-generated messageId, sourceAgentId and explicit queue, then records the admitted expectation", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  const { sends, paseo } = fakePaseo();
  let uuidTick = 0;
  const result = await admitDispatch({
    room: roomFixture(),
    senderSeatRef: "lead",
    recipientSeatRef: "peer-seat-1",
    text: "implement the thing",
    workspaceId: "ws-1",
    paseo: paseo as never,
    store,
    metadata: { trace: "t-1" },
    clock: () => T0,
    uuidFactory: () => `uuid-${++uuidTick}`,
  });
  assert.equal(sends.length, 1, "exactly one send");
  assert.equal(sends[0]!.agentId, "agent-peer-1", "send targets the recipient platform agent, never the seat id");
  assert.equal(sends[0]!.text, "implement the thing");
  assert.deepEqual(sends[0]!.options, { sourceAgentId: "agent-lead-1", messageId: "uuid-1", activeTurnBehavior: "queue" }, "explicit queue semantics with the wrapper-generated messageId and the live sender agent as source");
  assert.equal(result.messageId, "uuid-1");
  assert.equal(result.expectationId, "exp-uuid-2");
  const read = await store.read();
  assert.equal(read.kind, "ok");
  if (read.kind !== "ok") return;
  assert.equal(read.expectations.length, 1);
  const recorded = read.expectations[0]!;
  assert.equal(recorded.state, "admitted");
  assert.equal(recorded.messageId, "uuid-1");
  assert.equal(recorded.senderAgentId, "agent-lead-1");
  assert.equal(recorded.recipientAgentId, "agent-peer-1");
  assert.deepEqual(recorded.metadata, { trace: "t-1" });
  assert.match(recorded.evidence[0] ?? "", /admission is not pickup/);
});

test("admitDispatch: unresolvable or non-live seats typed-refuse before any send", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  const { sends, paseo } = fakePaseo();
  await assert.rejects(
    admitDispatch({
      room: roomFixture({ lead: { seatId: "lead", agentId: "agent-lead-1", status: "dead" } }),
      senderSeatRef: "lead",
      recipientSeatRef: "peer-seat-1",
      text: "x",
      workspaceId: "ws-1",
      paseo: paseo as never,
      store,
      clock: () => T0,
    }),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "SLP_DISPATCH_SENDER_SEAT_UNAVAILABLE");
      return true;
    },
  );
  await assert.rejects(
    admitDispatch({
      room: roomFixture({ "peer-seat-1": { seatId: "peer-seat-1", agentId: null, status: "planned" } }),
      senderSeatRef: "lead",
      recipientSeatRef: "peer-seat-1",
      text: "x",
      workspaceId: "ws-1",
      paseo: paseo as never,
      store,
      clock: () => T0,
    }),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "SLP_DISPATCH_RECIPIENT_SEAT_UNAVAILABLE");
      return true;
    },
  );
  assert.equal(sends.length, 0, "zero sends when seat resolution fails");
  assert.equal((await store.read()).kind, "absent", "zero side effects on typed refusal");
});

test("admitDispatch: send rejection means admission never happened - typed failure with zero recorded expectation", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const store = new DispatchExpectationStore({ filePath: join(cwd, "dispatch-expectations.json"), clock: () => T0 });
  const harness = fakePaseo();
  harness.failSends.add("agent-peer-1");
  const { sends, paseo } = harness;
  await assert.rejects(
    admitDispatch({
      room: roomFixture(),
      senderSeatRef: "lead",
      recipientSeatRef: "peer-seat-1",
      text: "x",
      workspaceId: "ws-1",
      paseo: paseo as never,
      store,
      clock: () => T0,
    }),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "SLP_DISPATCH_ADMISSION_FAILED");
      assert.match((error as Error).message, /before queue admission/);
      return true;
    },
  );
  assert.equal(sends.length, 0, "the rejected send recorded nothing");
  assert.equal((await store.read()).kind, "absent", "no expectation without admission");
});

test("admitDispatch: expectation record failure after a successful send is never silent - the typed error carries the messageId actionably", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const filePath = join(cwd, "dispatch-expectations.json");
  await writeFile(filePath, "{corrupt", "utf8");
  const store = new DispatchExpectationStore({ filePath, clock: () => T0 });
  const { sends, paseo } = fakePaseo();
  let uuidTick = 0;
  await assert.rejects(
    admitDispatch({
      room: roomFixture(),
      senderSeatRef: "lead",
      recipientSeatRef: "peer-seat-1",
      text: "x",
      workspaceId: "ws-1",
      paseo: paseo as never,
      store,
      clock: () => T0,
      uuidFactory: () => `uuid-${++uuidTick}`,
    }),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "SLP_DISPATCH_EXPECTATION_RECORD_FAILED");
      assert.match((error as Error).message, /uuid-1/, "the untracked in-flight messageId is carried actionably");
      return true;
    },
  );
  assert.equal(sends.length, 1, "the send did happen - the error reports the compensation, not a false never-sent");
});
