import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomAttentionService } from "../../server/room/attention-service.ts";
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

const urgentItem = {
  class: "urgent",
  trigger: "agent.turn.failed",
  summary: "peer-1 turn failed with a type error",
  agents: ["peer-1"],
  refs: ["activity:peer-1:turn-7"],
};

const reportItem = {
  class: "report",
  trigger: "desk.blocker",
  summary: "peer-1 raised a blocker on schema decision",
  agents: ["peer-1"],
  refs: ["activity:peer-1:turn-7"],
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
  assert.equal(payload.items[0]?.item.trigger, "agent.turn.failed");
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
