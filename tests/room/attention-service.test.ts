import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  RoomAttentionService,
  advanceSweepContinuity,
  buildReconcileDigest,
  validateSweepContinuityState,
} from "../../server/room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { ATTENTION_TRIGGER_CATALOG } from "../../server/attention/triggers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FakeHumanInbox, FakePromptSender, assertInstructionsAscii, extractJson, makeMsClock } from "./test-helpers.ts";

function setupService(options: { watcherId?: string | null; supervisorId?: string | null; batchWindowMs?: number } = {}) {
  const { clock, advance, set } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  const watcherId = options.watcherId === undefined ? "watcher-agent-1" : options.watcherId;
  const supervisorId = options.supervisorId === undefined ? "supervisor-agent-1" : options.supervisorId;
  const service = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: (role: string) => (role === "watcher" ? watcherId : role === "supervisor" ? supervisorId : null),
    ...(options.batchWindowMs !== undefined ? { batchWindowMs: options.batchWindowMs } : {}),
  });
  return { clock, advance, set, sender, inbox, service, watcherId, supervisorId };
}

function watcherReport(items: Array<Record<string, unknown>>): string {
  return JSON.stringify({
    attention: items,
    evidenceRefs: ["activity:peer-1:turn-7"],
    quote: [{ ref: "activity:peer-1:turn-7", text: "TypeError: cannot read properties of undefined" }],
    coverage: { windowStart: "activity:peer-1:turn-1", windowEnd: "activity:peer-1:turn-7", agentsObserved: ["peer-1"], truncated: false },
    confidence: "high",
    unknowns: [],
  });
}

// SLP-ATT-01 in-place update justification: attention items gain the required
// asOf key (staleness detectability contract). Fixtures gain valid ISO values or
// explicit null; no routing assertion is weakened or removed.
const urgentItem = {
  class: "urgent",
  trigger: "destructive",
  summary: "peer-1 turn failed with a type error",
  agents: ["peer-1"],
  refs: ["activity:peer-1:turn-7"],
  asOf: "2026-01-01T00:00:07.000Z",
};

const reportItem = {
  class: "report",
  trigger: "dependency-request",
  summary: "peer-1 raised a blocker on schema decision",
  agents: ["peer-1"],
  refs: ["activity:peer-1:turn-7"],
  asOf: "2026-01-01T00:00:07.000Z",
};

test("enqueueDoorbell is synchronous and never returns a promise - hooks cannot block", () => {
  const { service } = setupService();
  const result = service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  assert.equal(result, undefined);
  const ticked = service.tick();
  assert.equal(typeof ticked, "object");
  assert.equal(ticked instanceof Promise, false, "tick is synchronous");
});

test("watcher present: drained doorbells produce one sweep request to the watcher with exact JSON", async () => {
  const { advance, sender, service, watcherId, supervisorId } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1", refs: ["activity:peer-1:turn-7"] });
  service.enqueueDoorbell({ event: "desk.blocker", workspaceId: "ws-1", agentId: "peer-1", detail: "blocked on schema" });
  advance(3_000);
  const ticked = service.tick();
  assert.equal(ticked.drainedBatches, 1);
  assert.equal(sender.sends.length, 0, "nothing sent before flush - hook path never blocks on sends");
  await service.flush();
  const watcherSends = sender.sendsTo(watcherId as string);
  assert.equal(watcherSends.length, 1, "exactly one sweep request for the burst");
  assert.equal(sender.sendsTo(supervisorId as string).length, 0, "supervisor not bothered while watcher validates");
  const text = watcherSends[0]?.text ?? "";
  assertInstructionsAscii(text, "watcher sweep message");
  assert.match(text, /exactly one JSON object/i);
  const payload = extractJson(text) as { kind: string; doorbells: Array<{ count: number; events: Record<string, number> }> };
  assert.equal(payload.kind, "sweep-request");
  assert.equal(payload.doorbells.length, 1);
  assert.equal(payload.doorbells[0]?.count, 2);
  assert.equal(payload.doorbells[0]?.events["agent.turn.failed"], 1);
  assert.equal(payload.doorbells[0]?.events["desk.blocker"], 1);
  const outputSchema = (payload as {
    outputSchema?: {
      type?: string;
      required?: string[];
      properties?: {
        attention?: { items?: { properties?: { class?: { enum?: string[] } } } };
        coverage?: { additionalProperties?: boolean; required?: string[] };
      };
    };
  }).outputSchema;
  assert.equal(outputSchema?.type, "object", "sweep payload carries the exact watcher output schema");
  assert.deepEqual(outputSchema?.required, ["attention", "evidenceRefs", "quote", "coverage", "confidence", "unknowns"]);
  assert.deepEqual(outputSchema?.properties?.attention?.items?.properties?.class?.enum, ["urgent", "report", "log"]);
  assert.deepEqual(outputSchema?.properties?.coverage?.required, ["windowStart", "windowEnd", "agentsObserved", "truncated"]);
  assert.equal(outputSchema?.properties?.coverage?.additionalProperties, false);
});

test("watcher absent: doorbells forward to the supervisor directly, marked unverified", async () => {
  const { advance, sender, service, supervisorId } = setupService({ watcherId: null });
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  const sends = sender.sendsTo(supervisorId as string);
  assert.equal(sends.length, 1);
  const text = sends[0]?.text ?? "";
  assertInstructionsAscii(text, "direct message");
  assert.match(text, /UNVERIFIED/i);
  assert.match(text, /watcher (offline|unavailable|absent)/i);
  const payload = extractJson(text) as { kind: string; envelopes: Array<{ mode: string; verified: boolean; verificationMark: string }> };
  assert.equal(payload.kind, "direct-doorbells");
  assert.equal(payload.envelopes[0]?.mode, "direct-unverified");
  assert.equal(payload.envelopes[0]?.verified, false);
  assert.match(payload.envelopes[0]?.verificationMark ?? "", /UNVERIFIED/);
});

test("urgent watcher items dispatch to both supervisor and human inbox with exact JSON plus instructions", async () => {
  const { inbox, sender, service, supervisorId } = setupService();
  const result = service.ingestWatcherText(watcherReport([urgentItem]));
  assert.equal(result.ok, true);
  assert.equal(sender.sends.length, 0, "ingest only queues - never blocks on network");
  assert.equal(inbox.posts.length, 0);
  await service.flush();
  const sup = sender.sendsTo(supervisorId as string);
  assert.equal(sup.length, 1, "urgent reaches the supervisor");
  assert.equal(inbox.posts.length, 1, "urgent reaches the human inbox");
  const text = sup[0]?.text ?? "";
  assertInstructionsAscii(text, "urgent supervisor message");
  assert.match(text, /investigate/i);
  assert.match(text, /not a verdict|not as a verdict/i);
  const payload = extractJson(text) as {
    kind: string;
    items: Array<{ mode: string; verified: boolean; recipients: string[]; item: { class: string; trigger: string } }>;
  };
  assert.equal(payload.kind, "urgent-attention");
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0]?.verified, true);
  assert.equal(payload.items[0]?.mode, "watcher-verified");
  assert.equal(payload.items[0]?.item.class, "urgent");
  assert.equal(payload.items[0]?.item.trigger, "destructive");
  assert.deepEqual(payload.items[0]?.recipients, ["supervisor", "human-inbox"]);
  const inboxPayload = extractJson(inbox.posts[0]?.text ?? "") as { kind: string };
  assert.equal(inboxPayload.kind, "urgent-attention");
});

test("report items are batched and only sent after the batch window elapses", async () => {
  const { advance, sender, service, supervisorId } = setupService({ batchWindowMs: 30_000 });
  const ingested = service.ingestWatcherText(watcherReport([reportItem]));
  assert.equal(ingested.ok, true);
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 0, "report not sent immediately");
  service.tick();
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 0, "window not elapsed yet");
  advance(31_000);
  service.tick();
  await service.flush();
  const sup = sender.sendsTo(supervisorId as string);
  assert.equal(sup.length, 1, "batch flushed after the window");
  const payload = extractJson(sup[0]?.text ?? "") as {
    kind: string;
    batch: { kind: string; items: Array<{ item: { class: string } }> };
  };
  assert.equal(payload.kind, "report-batch");
  assert.equal(payload.batch.items.length, 1);
  assert.equal(payload.batch.items[0]?.item.class, "report");
});

test("malformed watcher output never reaches the supervisor as verified attention", async () => {
  const { sender, service, supervisorId } = setupService();
  const result = service.ingestWatcherText("this is not json at all");
  assert.equal(result.ok, false);
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 0);
  const result2 = service.ingestWatcherText(JSON.stringify({ attention: "wrong-shape" }));
  assert.equal(result2.ok, false);
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 0);
});

test("duplicate fingerprints are suppressed across ingests - no double alerting", async () => {
  const { sender, service, supervisorId } = setupService();
  service.ingestWatcherText(watcherReport([urgentItem]));
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 1);
  const second = service.ingestWatcherText(watcherReport([urgentItem]));
  assert.equal(second.ok, true);
  await service.flush();
  assert.equal(sender.sendsTo(supervisorId as string).length, 1, "duplicate suppressed");
});

test("send failures are captured in the error journal instead of throwing", async () => {
  const { sender, service } = setupService();
  sender.failWith = new Error("simulated network failure");
  sender.failTimes = -1;
  service.ingestWatcherText(watcherReport([urgentItem]));
  const flushed = await service.flush();
  assert.equal(flushed.failed >= 1, true, "failure reported in flush result");
  const errors = service.sendErrors();
  assert.ok(errors.length >= 1, "error journal records the failure");
  assert.match(errors[0]?.error ?? "", /simulated network failure/);
});

test("flush retries a failed send on the next flush and succeeds when the network recovers", async () => {
  const { sender, service, supervisorId } = setupService();
  sender.failWith = new Error("transient failure");
  sender.failTimes = 1;
  service.ingestWatcherText(watcherReport([urgentItem]));
  const first = await service.flush();
  assert.equal(first.failed, 1);
  assert.equal(sender.sends.length, 0);
  const second = await service.flush();
  assert.equal(second.failed, 0);
  assert.equal(sender.sendsTo(supervisorId as string).length, 1, "retried send eventually lands");
});

test("a missing supervisor agent id is reported as an error, never silently dropped", async () => {
  const { advance, service } = setupService({ watcherId: null, supervisorId: null });
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  const errors = service.sendErrors();
  assert.ok(
    errors.some((entry) => /supervisor/i.test(entry.error) || /no agent/i.test(entry.error)),
    "unroutable message reported",
  );
});

test("messages give the supervisor evidence quotes and canonical refs", async () => {
  const { sender, service, supervisorId } = setupService();
  service.ingestWatcherText(watcherReport([urgentItem]));
  await service.flush();
  const payload = extractJson(sender.sendsTo(supervisorId as string)[0]?.text ?? "") as {
    items: Array<{ evidenceRefs: string[]; quotes: Array<{ ref: string; text: string }> }>;
  };
  assert.ok(payload.items[0]?.evidenceRefs.includes("activity:peer-1:turn-7"));
  assert.equal(payload.items[0]?.quotes[0]?.text, "TypeError: cannot read properties of undefined");
});

test("watcher removed mid-run: later doorbells fall back to direct-unverified mode", async () => {
  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  let watcherId: string | null = "watcher-agent-1";
  const service = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: (role: string) => (role === "watcher" ? watcherId : role === "supervisor" ? "supervisor-agent-1" : null),
  });
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  assert.equal(sender.sendsTo("watcher-agent-1").length, 1, "first burst swept by the watcher");
  assert.equal(sender.sendsTo("supervisor-agent-1").length, 0);

  watcherId = null;
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-2" });
  advance(3_000);
  service.tick();
  await service.flush();
  const directSends = sender.sendsTo("supervisor-agent-1");
  assert.equal(directSends.length, 1, "second burst goes direct to the supervisor");
  const payload = extractJson(directSends[0]?.text ?? "") as { kind: string };
  assert.equal(payload.kind, "direct-doorbells");
  assert.equal(sender.sendsTo("watcher-agent-1").length, 1, "no further watcher sweeps");
});

test("flush on an empty outbox is a no-op", async () => {
  const { service } = setupService();
  const result = await service.flush();
  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
});

test("log-class items are never dispatched to any seat", async () => {
  const { advance, sender, inbox, service } = setupService();
  const logItem = {
    class: "log",
    trigger: "direction-change",
    summary: "peer-1 mentioned switching approach",
    agents: ["peer-1"],
    refs: ["activity:peer-1:turn-7"],
    asOf: null,
  };
  const result = service.ingestWatcherText(watcherReport([logItem]));
  assert.equal(result.ok, true);
  advance(200_000);
  service.tick();
  await service.flush();
  assert.equal(sender.sends.length, 0, "log items stay in the journal only");
  assert.equal(inbox.posts.length, 0);
});

test("flushPendingReports force-releases the batch before the window elapsed", async () => {
  const { sender, service, supervisorId } = setupService({ batchWindowMs: 120_000 });
  service.ingestWatcherText(watcherReport([reportItem]));
  assert.equal(service.flushPendingReports(), true);
  await service.flush();
  const sup = sender.sendsTo(supervisorId as string);
  assert.equal(sup.length, 1, "batch force-flushed on the shutdown path");
  const payload = extractJson(sup[0]?.text ?? "") as { kind: string };
  assert.equal(payload.kind, "report-batch");
  assert.equal(service.flushPendingReports(), false, "nothing left to flush");
});

test("doorbell bursts across multiple agents coalesce into one sweep request per tick", async () => {
  const { advance, sender, service, watcherId } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  service.enqueueDoorbell({ event: "agent.permission.requested", workspaceId: "ws-1", agentId: "peer-2" });
  advance(3_000);
  const ticked = service.tick();
  assert.equal(ticked.drainedBatches, 2);
  await service.flush();
  const sweeps = sender.sendsTo(watcherId as string);
  assert.equal(sweeps.length, 1, "one sweep request covers both agents");
  const payload = extractJson(sweeps[0]?.text ?? "") as { doorbells: unknown[] };
  assert.equal(payload.doorbells.length, 2);
});

test("introspection: pending counts reflect collector and router state", async () => {
  const { advance, service } = setupService();
  assert.equal(service.pendingKeyCount(), 0);
  assert.equal(service.pendingDoorbellCount(), 0);
  assert.equal(service.pendingReportCount(), 0);
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  assert.equal(service.pendingKeyCount(), 1);
  assert.equal(service.pendingDoorbellCount(), 1);
  advance(3_000);
  service.tick();
  assert.equal(service.pendingKeyCount(), 0, "drained doorbells leave the collector");
  assert.equal(service.pendingDoorbellCount(), 0);
  service.ingestWatcherText(watcherReport([reportItem]));
  assert.equal(service.pendingReportCount(), 1, "report-class item accumulates in the router");
  advance(200_000);
  service.tick();
  assert.equal(service.pendingReportCount(), 0, "flushed batch leaves the router");
});

test("delivery journal records kind, target and outcome for successful sends", async () => {
  const { advance, sender, service, watcherId, supervisorId } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  service.ingestWatcherText(watcherReport([urgentItem]));
  await service.flush();
  const journal = service.deliveryJournal();
  const sweep = journal.find((entry) => entry.kind === "watcher-sweep");
  assert.notEqual(sweep, undefined, "watcher sweep delivery is journaled");
  assert.equal(sweep?.agentId, watcherId);
  assert.equal(sweep?.outcome, "sent");
  assert.equal(sweep?.error, null);
  const urgent = journal.filter((entry) => entry.kind === "urgent-attention");
  assert.equal(urgent.length, 2, "urgent reaches both the supervisor and the human inbox");
  assert.equal(urgent.some((entry) => entry.role === "supervisor" && entry.agentId === supervisorId), true);
  assert.equal(urgent.some((entry) => entry.role === "human-inbox"), true);
});

test("delivery journal records dropped messages after the attempt cap", async () => {
  const { advance, sender, service, watcherId } = setupService();
  sender.failWith = new Error("simulated daemon outage");
  sender.failTimes = -1;
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await service.flush();
  }
  const journal = service.deliveryJournal();
  const dropped = journal.find((entry) => entry.kind === "watcher-sweep" && entry.outcome === "dropped");
  assert.notEqual(dropped, undefined, "final drop is journaled");
  assert.equal(dropped?.agentId, watcherId);
  assert.match(dropped?.error ?? "", /dropping message/);
});

test("delivery journal is bounded", async () => {
  const { advance, service } = setupService();
  for (let burst = 0; burst < 30; burst += 1) {
    service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: `peer-${burst}` });
    advance(3_000);
    service.tick();
    await service.flush();
  }
  assert.equal(service.deliveryJournal().length <= 200, true);
});

test("entries staged before seat resolution re-resolve the agent id at send time", async () => {
  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  let supervisorId: string | null = null;
  const service = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: (role: string) => (role === "watcher" ? null : supervisorId),
  });
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  assert.equal(sender.sends.length, 0, "unresolved supervisor cannot receive the direct fallback yet");
  supervisorId = "supervisor-agent-late";
  await service.flush();
  assert.equal(sender.sendsTo("supervisor-agent-late").length, 1, "retry re-resolves the seat once it exists");
  const payload = extractJson(sender.sendsTo("supervisor-agent-late")[0]?.text ?? "") as { kind: string };
  assert.equal(payload.kind, "direct-doorbells");
});

// --- SLP-ATT-01: semantic classification, continuity echo, reconciliation digest ---

function fixtureContinuityState(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    sweepSequence: 3,
    updatedAt: "2026-01-01T00:00:05.000Z",
    coverage: { windowStart: "activity:peer-1:turn-1", windowEnd: "activity:peer-1:turn-7", agentsObserved: ["peer-1"], truncated: false },
    unknowns: ["peer-2 timeline unreadable"],
    ...overrides,
  };
}

function fixtureSweepInputs() {
  return {
    continuity: { status: "ok" as const, prior: fixtureContinuityState(), notes: [] as string[] },
    reconcile: {
      status: "ok" as const,
      incidents: [{ id: "incident-1", state: "open", severity: "warning", fingerprint: "fp-1" }],
      capabilityGaps: [{ id: "capability-gap-1", status: "acknowledged", capability: "permission lease" }],
      notes: [] as string[],
    },
  };
}

async function deliveredSweepPayload(
  service: InstanceType<typeof RoomAttentionService>,
  sender: FakePromptSender,
  watcherId: string,
  advance: (ms: number) => void,
  inputs?: ReturnType<typeof fixtureSweepInputs>,
) {
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick(undefined, inputs === undefined ? undefined : (inputs as never));
  await service.flush();
  const sends = sender.sendsTo(watcherId);
  assert.equal(sends.length, 1, "exactly one sweep request delivered");
  return extractJson(sends[0]!.text) as Record<string, unknown>;
}

test("sweep payload carries the complete trigger catalog - the classified referent exists", async () => {
  // KI-05 defect: the contract said "classify only the configured attention
  // triggers" with no catalog in the payload - binding text with no referent.
  const { advance, sender, service, watcherId } = setupService();
  const payload = await deliveredSweepPayload(service, sender, watcherId as string, advance, fixtureSweepInputs());
  const catalog = payload.triggerCatalog as Array<{ trigger: string; class: string; meaning: string; actor: string }> | undefined;
  assert.ok(Array.isArray(catalog), "payload carries triggerCatalog");
  assert.deepEqual(catalog, JSON.parse(JSON.stringify(ATTENTION_TRIGGER_CATALOG)), "payload catalog is the complete normalized catalog");
  const names = catalog!.map((entry) => entry.trigger);
  for (const required of ["destructive", "permission-blocked", "human-needed", "reopen-request", "dependency-request", "acceptance-gap", "stall"]) {
    assert.equal(names.includes(required), true, `catalog in payload contains ${required}`);
  }
  const acceptanceGap = catalog!.find((entry) => entry.trigger === "acceptance-gap");
  assert.equal(acceptanceGap?.class, "report");
  assert.ok((acceptanceGap?.meaning ?? "").length > 0);
});

test("sweep payload echoes continuity state and reconcile digest exactly as provided", async () => {
  const { advance, sender, service, watcherId } = setupService();
  const inputs = fixtureSweepInputs();
  const payload = await deliveredSweepPayload(service, sender, watcherId as string, advance, inputs);
  assert.deepEqual(payload.continuity, JSON.parse(JSON.stringify(inputs.continuity)), "continuity echoed byte-faithfully");
  assert.deepEqual(payload.reconcile, JSON.parse(JSON.stringify(inputs.reconcile)), "reconcile digest echoed byte-faithfully");
});

test("sweep payload without inputs marks continuity and reconcile explicitly unavailable - never silent omission", async () => {
  const { advance, sender, service, watcherId } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  const payload = extractJson(sender.sendsTo(watcherId as string)[0]!.text) as {
    continuity: { status: string; prior: unknown; notes: string[] };
    reconcile: { status: string; incidents: unknown[]; capabilityGaps: unknown[]; notes: string[] };
  };
  assert.equal(payload.continuity.status, "unavailable", "continuity explicitly unavailable");
  assert.equal(payload.continuity.prior, null);
  assert.ok(payload.continuity.notes.length > 0, "continuity note explains the omission");
  assert.equal(payload.reconcile.status, "unavailable", "reconcile explicitly unavailable");
  assert.deepEqual(payload.reconcile.incidents, []);
  assert.deepEqual(payload.reconcile.capabilityGaps, []);
  assert.ok(payload.reconcile.notes.length > 0, "reconcile note explains the omission");
});

test("buildReconcileDigest keeps only open and acknowledged items, sorted, with exact field shape", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [
      { id: "incident-b", state: "acknowledged", severity: "urgent", fingerprint: "fp-b" },
      { id: "incident-a", state: "open", severity: "warning", fingerprint: "fp-a" },
      { id: "incident-resolved", state: "resolved", severity: "info", fingerprint: "fp-r" },
      { id: "incident-noise", state: "noise", severity: "info", fingerprint: "fp-n" },
    ],
    capabilityGaps: [
      { id: "gap-b", status: "open", capability: "permission lease" },
      { id: "gap-a", status: "acknowledged", capability: "watcher seat" },
      { id: "gap-resolved", status: "resolved", capability: "old gap" },
    ],
    // SLP-WS4-02b in-place update justification: an unprobed expectation input
    // now degrades to explicit null counts plus an explanatory note. This pin's
    // intent is field shape with empty notes, so the fixture probes truthfully;
    // no assertion is weakened or removed.
    expectationCounts: { admitted: 0, escalated: 0, pickedUp: 0 },
  } as never);
  assert.equal(digest.status, "ok");
  assert.deepEqual(
    digest.incidents.map((entry) => entry.id),
    ["incident-a", "incident-b"],
    "open+acknowledged only, sorted by id",
  );
  assert.deepEqual(digest.incidents[0], { id: "incident-a", state: "open", severity: "warning", fingerprint: "fp-a" });
  assert.deepEqual(
    digest.capabilityGaps.map((entry) => entry.id),
    ["gap-a", "gap-b"],
    "open+acknowledged only, sorted by id",
  );
  assert.deepEqual(digest.capabilityGaps[0], { id: "gap-a", status: "acknowledged", capability: "watcher seat" });
  assert.deepEqual(digest.notes, []);
});

test("buildReconcileDigest is bounded: overflow surfaces as truncation notes, never silent drops", () => {
  const incidents = Array.from({ length: 40 }, (_, index) => ({
    id: `incident-${String(index).padStart(3, "0")}`,
    state: "open",
    severity: "info",
    fingerprint: `fp-${index}`,
  }));
  const digest = buildReconcileDigest({ kind: "snapshot", incidents, capabilityGaps: [] } as never);
  assert.equal(digest.status, "ok");
  assert.ok(digest.incidents.length < incidents.length, "digest is capped");
  assert.ok(
    digest.notes.some((note) => /truncated/i.test(note) && /incident/i.test(note)),
    "truncation surfaces in notes",
  );
});

test("buildReconcileDigest absent and unavailable shapes are explicit, never empty-ok", () => {
  const absent = buildReconcileDigest({ kind: "absent" } as never);
  assert.equal(absent.status, "absent");
  assert.deepEqual(absent.incidents, []);
  assert.deepEqual(absent.capabilityGaps, []);
  const unavailable = buildReconcileDigest({ kind: "unavailable", error: "ledger quarantined mid-read" } as never);
  assert.equal(unavailable.status, "unavailable");
  assert.deepEqual(unavailable.incidents, []);
  assert.ok(unavailable.notes.some((note) => note.includes("ledger quarantined mid-read")), "error detail surfaces in notes");
});

test("advanceSweepContinuity advances on validated non-truncated output and carries coverage plus unknowns", () => {
  const output = {
    attention: [],
    evidenceRefs: [],
    quote: [],
    coverage: { windowStart: "activity:peer-1:turn-1", windowEnd: "activity:peer-1:turn-9", agentsObserved: ["peer-1"], truncated: false },
    confidence: "high",
    unknowns: ["peer-2 timeline unreadable"],
  };
  const first = advanceSweepContinuity(null, output as never, "2026-01-01T00:00:10.000Z");
  assert.ok(first !== null);
  assert.equal(first!.version, 1);
  assert.equal(first!.sweepSequence, 1, "first validated sweep starts the sequence");
  assert.equal(first!.updatedAt, "2026-01-01T00:00:10.000Z");
  assert.deepEqual(first!.coverage, output.coverage);
  assert.deepEqual(first!.unknowns, output.unknowns);
  const second = advanceSweepContinuity(first, output as never, "2026-01-01T00:00:20.000Z");
  assert.equal(second!.sweepSequence, 2, "sequence increments per validated sweep");
});

test("advanceSweepContinuity never advances past unread evidence: truncated coverage returns null", () => {
  const truncatedOutput = {
    attention: [],
    evidenceRefs: [],
    quote: [],
    coverage: { windowStart: null, windowEnd: "activity:peer-1:turn-9", agentsObserved: [], truncated: true },
    confidence: "low",
    unknowns: [],
  };
  const prior = advanceSweepContinuity(null, { ...truncatedOutput, coverage: { ...truncatedOutput.coverage, truncated: false } } as never, "2026-01-01T00:00:10.000Z");
  const result = advanceSweepContinuity(prior, truncatedOutput as never, "2026-01-01T00:00:20.000Z");
  assert.equal(result, null, "truncated coverage means unread evidence - no state advance");
});

test("validateSweepContinuityState accepts a well-formed state and rejects corrupt shapes", () => {
  const valid = fixtureContinuityState();
  const validated = validateSweepContinuityState(valid);
  assert.deepEqual(validated, valid);
  for (const corrupt of [
    null,
    "text",
    { version: 2, sweepSequence: 1, updatedAt: "x", coverage: valid.coverage, unknowns: [] },
    { version: 1, sweepSequence: "three", updatedAt: "x", coverage: valid.coverage, unknowns: [] },
    { version: 1, sweepSequence: 1, updatedAt: "x", coverage: valid.coverage },
    { version: 1, sweepSequence: 1, updatedAt: "x", coverage: null, unknowns: [] },
  ]) {
    assert.equal(validateSweepContinuityState(corrupt), null, JSON.stringify(corrupt).slice(0, 80));
  }
});

test("ingestWatcherText exposes the validated output for continuity advance - or null when malformed", () => {
  const { service } = setupService();
  const ok = service.ingestWatcherText(watcherReport([reportItem]));
  assert.equal(ok.ok, true);
  assert.ok(ok.output !== null, "validated output exposed");
  assert.equal(ok.output!.coverage.windowEnd, "activity:peer-1:turn-7");
  const bad = service.ingestWatcherText("not json at all");
  assert.equal(bad.ok, false);
  assert.equal(bad.output, null, "malformed output exposes nothing");
});

// ---------------------------------------------------------------------------
// SLP-WS4-01: reconcile digest assignments, merge queue, permission counts
// ---------------------------------------------------------------------------

test("WS4-01: digest carries bounded non-terminal assignments and incomplete merge entries with exact small fields", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [
      { id: "assignment-2", status: "in_progress", ownerAgentId: "peer-1", updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: "assignment-1", status: "accepted", ownerAgentId: "peer-2", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "assignment-3", status: "integrated", ownerAgentId: "peer-1", updatedAt: "2026-01-03T00:00:00.000Z" },
      { id: "assignment-4", status: "cancelled", ownerAgentId: "peer-1", updatedAt: "2026-01-04T00:00:00.000Z" },
    ],
    mergeQueue: [
      { id: "queue-2", status: "queued", candidateId: "candidate-2", enqueuedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: "queue-1", status: "failed", candidateId: "candidate-1", enqueuedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z" },
      { id: "queue-3", status: "completed", candidateId: "candidate-3", enqueuedAt: "2026-01-03T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z" },
      { id: "queue-4", status: "cancelled", candidateId: "candidate-4", enqueuedAt: "2026-01-04T00:00:00.000Z", updatedAt: "2026-01-04T00:00:00.000Z" },
    ],
    pendingPermissions: [],
  } as never);
  assert.equal(digest.status, "ok");
  // Non-terminal only: integrated/cancelled assignments and completed/cancelled queue items are excluded.
  assert.deepEqual(digest.assignments, [
    { id: "assignment-1", status: "accepted", ownerAgentId: "peer-2", updatedAt: "2026-01-01T00:00:00.000Z" },
    { id: "assignment-2", status: "in_progress", ownerAgentId: "peer-1", updatedAt: "2026-01-02T00:00:00.000Z" },
  ], "non-terminal assignments sorted by id with exact small fields");
  assert.deepEqual(digest.mergeQueue, [
    { id: "queue-1", status: "failed", candidateId: "candidate-1", enqueuedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z" },
    { id: "queue-2", status: "queued", candidateId: "candidate-2", enqueuedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
  ], "incomplete merge-queue entries sorted by id with exact small fields");
});

test("WS4-01: digest permission counts are scalar-only, deterministically ordered, never invented zeroes", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [
      { seat: "watcher", agentId: "agent-watcher-1", count: 0 },
      { seat: "lead", agentId: "agent-lead-1", count: 3 },
      { seat: "peer-1", agentId: "agent-peer-1", count: null },
    ],
    permissionNotes: ["peer-1 refresh failed: connection reset"],
  } as never);
  assert.equal(digest.status, "ok");
  // WS5-01a in-place update justification: entries gain the additive scalar
  // oldestSince field (permission-wait age, R5) - a string-or-null timestamp,
  // never text or payload, so the pin's scalar-only intent is unchanged.
  assert.deepEqual(digest.pendingPermissions, [
    { seat: "lead", agentId: "agent-lead-1", count: 3, oldestSince: null },
    { seat: "peer-1", agentId: "agent-peer-1", count: null, oldestSince: null },
    { seat: "watcher", agentId: "agent-watcher-1", count: 0, oldestSince: null },
  ], "counts sorted by seat, scalar only, null is never rewritten to zero");
  assert.equal(digest.notes.some((note) => note.includes("peer-1 refresh failed")), true, "probe failure notes survive");
  for (const entry of digest.pendingPermissions) {
    assert.deepEqual(Object.keys(entry).sort(), ["agentId", "count", "oldestSince", "seat"], "permission entries carry no text or payload fields");
  }
});

test("WS4-01: digest absent and unavailable shapes carry the extended keys empty", () => {
  const absent = buildReconcileDigest({ kind: "absent" } as never);
  assert.deepEqual(absent.assignments, []);
  assert.deepEqual(absent.mergeQueue, []);
  assert.deepEqual(absent.pendingPermissions, []);
  const unavailable = buildReconcileDigest({ kind: "unavailable", error: "ledger quarantined" } as never);
  assert.deepEqual(unavailable.assignments, []);
  assert.deepEqual(unavailable.mergeQueue, []);
  assert.deepEqual(unavailable.pendingPermissions, []);
});

test("WS4-01: digest bounding is truncation-honest for assignments, merge queue and permission counts", () => {
  const assignments = Array.from({ length: 40 }, (_, i) => ({
    id: "assignment-" + String(i).padStart(3, "0"),
    status: "in_progress",
    ownerAgentId: "peer-1",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments,
    mergeQueue: [],
    pendingPermissions: [],
  } as never);
  assert.equal(digest.assignments.length, 32, "bounded at 32");
  assert.equal(digest.notes.some((note) => note.includes("truncated") && note.includes("assignment")), true, "overflow surfaces as a truncation note, never silent");
});

test("WS4-01: sweep instructions name assignments, merge-queue entries and permission counts as attention candidates", async () => {
  const { service, advance, sender, watcherId } = setupService();
  service.enqueueDoorbell({ event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1" });
  advance(3_000);
  service.tick();
  await service.flush();
  const text = sender.sendsTo(watcherId as string)[0]?.text ?? "";
  assert.match(text, /assignment/i, "instructions cover non-terminal assignments");
  assert.match(text, /merge[- ]queue/i, "instructions cover incomplete merge-queue entries");
  assert.match(text, /permission/i, "instructions cover pending-permission counts");
  assertInstructionsAscii(text, "sweep instructions stay ASCII");
});


// ---------------------------------------------------------------------------
// SLP-WS4-02b: reconcile digest dispatch-expectation counts - scalar, bounded,
// explicit null plus notes on every failure mode, never invented zeroes
// ---------------------------------------------------------------------------

test("WS4-02b: digest carries exact per-state-class dispatch expectation counts as scalars only", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [],
    expectationCounts: { admitted: 2, escalated: 1, pickedUp: 3 },
  } as never);
  assert.equal(digest.status, "ok");
  assert.deepEqual(digest.dispatchExpectations, { admitted: 2, escalated: 1, pickedUp: 3 }, "exact scalar counts per state class");
  assert.deepEqual(Object.keys(digest.dispatchExpectations).sort(), ["admitted", "escalated", "pickedUp"], "count entries carry no text or payload keys");
});

test("WS4-02b: expectation read failure yields explicit null counts plus notes, never invented zeroes", () => {
  const digest = buildReconcileDigest({
    kind: "snapshot",
    incidents: [],
    capabilityGaps: [],
    assignments: [],
    mergeQueue: [],
    pendingPermissions: [],
    expectationCounts: null,
    expectationNotes: ["dispatch expectation counts unavailable: store corrupt - explicit null, never an invented zero"],
  } as never);
  assert.equal(digest.status, "ok");
  assert.deepEqual(digest.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "failure is explicit null, never zero");
  assert.equal(digest.notes.some((note) => note.includes("never an invented zero")), true, "the failure note survives into the digest");
});

test("WS4-02b: absent and unavailable digest kinds still carry independently probed expectation counts", () => {
  const absent = buildReconcileDigest({ kind: "absent", expectationCounts: { admitted: 1, escalated: 0, pickedUp: 0 } } as never);
  assert.deepEqual(absent.dispatchExpectations, { admitted: 1, escalated: 0, pickedUp: 0 }, "truthful counts ride the absent shape - the probe is independent of desk state");
  const unavailable = buildReconcileDigest({ kind: "unavailable", error: "ledger quarantined", expectationCounts: null, expectationNotes: ["store corrupt mid-read"] } as never);
  assert.deepEqual(unavailable.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "null counts ride the unavailable shape");
  assert.equal(unavailable.notes.some((note) => note.includes("store corrupt mid-read")), true, "probe notes survive the unavailable shape");
});

test("WS4-02b: an unprobed digest degrades to explicit null counts with an explanatory note, never silent zeroes", () => {
  const digest = buildReconcileDigest({ kind: "snapshot", incidents: [], capabilityGaps: [], assignments: [], mergeQueue: [], pendingPermissions: [] } as never);
  assert.deepEqual(digest.dispatchExpectations, { admitted: null, escalated: null, pickedUp: null }, "unprobed is explicit null - zero would be a genuine observation claim");
  assert.equal(digest.notes.some((note) => /not probed/.test(note) && /never/.test(note)), true, "the unprobed note explains the nulls");
});

test("WS4-02b: sweep instructions teach expectation-count reconciliation honesty in exact ASCII", async () => {
  const { formatSweepRequest } = await import("../../server/room/attention-service.ts");
  const text = formatSweepRequest([], undefined);
  assert.match(text, /dispatch-expectation counts per state class/, "instructions name the expectation counts");
  assert.match(text, /[Nn]ull counts are explicit unavailability, never zero/, "instructions carry the null-is-never-zero doctrine");
  assertInstructionsAscii(text, "sweep instructions");
});
