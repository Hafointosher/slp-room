// WS6-01 pins: dedupe-aware cost exporter. Fixture-driven and deterministic -
// no production sessions.db, no production agent registry. The end-to-end pin
// builds an in-memory sqlite db exercising the real reading path.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
// @ts-expect-error - .mjs module without declaration twin; declaration files are outside this assignment's three-path scope.
import { extractUsageRow, dedupeUsageRows, sumUsage, namedAggregates, buildSessionAttribution, attributeAssignments, buildModel, renderMarkdown, parseArgs, runExport } from "../../scripts/cost-export.mjs";
// @ts-expect-error - same scope-bound declaration situation as above.
import { ASSIGNMENT_A, ASSIGNMENT_B, PEER_ROWS, LEAD_ROWS, STRANGER_ROWS, MESSAGE_ID_DUP_ROWS, fixtureSessions, fixtureAgentRecords, fixtureConflictingRecords, usageMessage, dbRow } from "./cost-export-fixtures.mjs";

function parseRow(row: any) {
  return { parsed: JSON.parse(row.chat_message), rowId: row.row_id, createdAt: row.created_at };
}

function usageRowsFrom(dbRows: any[]) {
  const out = [];
  for (const r of dbRows) {
    const { parsed, rowId, createdAt } = parseRow(r);
    const u = extractUsageRow(parsed, rowId, createdAt);
    if (u !== null) out.push(u);
  }
  return out;
}

function orderedEventsFrom(dbRows: any[]) {
  const events: any[] = [];
  for (const r of dbRows) {
    const { parsed, rowId } = parseRow(r);
    const u = extractUsageRow(parsed, rowId, r.created_at);
    if (u !== null) events.push({ rowId, kind: "usage", usage: u });
    if (parsed.role === "user") events.push({ rowId, kind: "user", text: typeof parsed.content === "string" ? parsed.content : "" });
  }
  events.sort((a, b) => a.rowId - b.rowId);
  return events;
}

describe("cost-export extraction", () => {
  it("extracts the four usage components as distinct quantities", () => {
    const row = PEER_ROWS[0];
    const { parsed, rowId, createdAt } = parseRow(row);
    const u = extractUsageRow(parsed, rowId, createdAt);
    assert.equal(u.input, 100);
    assert.equal(u.cacheRead, 900);
    assert.equal(u.cacheCreation, 50);
    assert.equal(u.output, 10);
    assert.equal(u.requestId, "r1");
    assert.equal(u.messageId, "m1");
  });

  it("returns null for rows without a metrics object", () => {
    const userRow = PEER_ROWS[3];
    const { parsed, rowId, createdAt } = parseRow(userRow);
    assert.equal(extractUsageRow(parsed, rowId, createdAt), null);
  });

  it("treats missing request_id as null and keeps the message id", () => {
    const row = PEER_ROWS[11]; // m12 has no requestId
    const { parsed, rowId, createdAt } = parseRow(row);
    const u = extractUsageRow(parsed, rowId, createdAt);
    assert.equal(u.requestId, null);
    assert.equal(u.messageId, "m12");
  });
});

describe("cost-export dedupe", () => {
  it("drops byte-identical duplicate rows sharing one request_id, keeping the first occurrence", () => {
    const rows = usageRowsFrom(PEER_ROWS);
    const { uniqueRows, duplicateRows } = dedupeUsageRows(rows);
    // 11 metric rows in PEER_ROWS (rows 4/9 are user messages), rows 7+8 are the duplicate pair
    assert.equal(rows.length, 11);
    assert.equal(duplicateRows, 1);
    assert.equal(uniqueRows.length, 10);
    const kept = uniqueRows.find((r: any) => r.requestId === "r7");
    assert.equal(kept.rowId, 7, "first occurrence in row order is kept");
  });

  it("never merges distinct requests that carry byte-identical usage signatures", () => {
    const rows = usageRowsFrom(PEER_ROWS);
    const { uniqueRows } = dedupeUsageRows(rows);
    const r10 = uniqueRows.find((r: any) => r.requestId === "r10");
    const r11 = uniqueRows.find((r: any) => r.requestId === "r11");
    assert.ok(r10, "r10 survives");
    assert.ok(r11, "r11 survives - usage signature is not a dedupe key");
    assert.equal(r10.input, r11.input, "the two rows really do carry identical usage");
  });

  it("dedupes message_id duplicates when no request id exists", () => {
    const rows = usageRowsFrom(MESSAGE_ID_DUP_ROWS);
    const { uniqueRows, duplicateRows } = dedupeUsageRows(rows);
    assert.equal(rows.length, 2);
    assert.equal(duplicateRows, 1);
    assert.equal(uniqueRows.length, 1);
    assert.equal(uniqueRows[0].rowId, 1);
  });

  it("never merges rows that lack both identifiers - row fallback keeps them unique", () => {
    const rows = usageRowsFrom(PEER_ROWS);
    const { nullKeyRows, uniqueRows } = dedupeUsageRows(rows);
    assert.equal(nullKeyRows, 1, "m13 row has neither id");
    const fallback = uniqueRows.find((r: any) => r.rowId === 13);
    assert.ok(fallback, "row-fallback usage survives rather than collapsing");
    // two no-id rows must not merge with each other
    const noId1 = extractUsageRow(JSON.parse(JSON.stringify(usageMessage({ messageId: undefined, input: 1 }))), 100, 1);
    const noId2 = extractUsageRow(JSON.parse(JSON.stringify(usageMessage({ messageId: undefined, input: 1 }))), 101, 2);
    const deduped = dedupeUsageRows([noId1, noId2]);
    assert.equal(deduped.uniqueRows.length, 2, "distinct rows with no ids never merge");
    assert.equal(deduped.duplicateRows, 0);
  });

  it("sums every row when duplicates are not removed - demonstrating why dedupe matters", () => {
    const rows = usageRowsFrom(MESSAGE_ID_DUP_ROWS);
    const naive = sumUsage(rows);
    const deduped = sumUsage(dedupeUsageRows(rows).uniqueRows);
    assert.equal(naive.input, 84);
    assert.equal(deduped.input, 42, "naive summation double-counts the duplicated inference");
  });
});

describe("cost-export aggregate honesty", () => {
  it("names exactly which components each aggregate sums and never emits a cost field", () => {
    const total = sumUsage(usageRowsFrom(LEAD_ROWS));
    const agg = namedAggregates(total);
    assert.equal(agg.uncachedInput, 2000);
    assert.equal(agg.cacheRead, 18000);
    assert.equal(agg.cacheCreation, 1000);
    assert.equal(agg.output, 200);
    assert.equal(agg.contextInputUncachedPlusCacheRead, 20000);
    assert.equal(agg.contextInputUncachedPlusCacheReadPlusCacheCreation, 21000);
    const keys = Object.keys(agg);
    assert.ok(!keys.some((k) => /cost|dollar|price|usd/i.test(k)), "no aggregate is ever labeled cost");
  });

  it("keeps cache-creation visibly distinct from cache-read volume", () => {
    const agg = namedAggregates(sumUsage(usageRowsFrom(LEAD_ROWS)));
    const gap = agg.contextInputUncachedPlusCacheReadPlusCacheCreation - agg.contextInputUncachedPlusCacheRead;
    assert.equal(gap, agg.cacheCreation, "the two context-input definitions differ exactly by cache-creation");
  });
});

describe("cost-export attribution", () => {
  it("attributes sessions to seats via agent records", () => {
    const { bySession, conflicts } = buildSessionAttribution(fixtureAgentRecords() as any);
    assert.equal(bySession.get("sess-peer").role, "peer");
    assert.equal(bySession.get("sess-lead").role, "lead");
    assert.equal(bySession.has("sess-stranger"), false, "unknown sessions stay unattributed");
    assert.equal(conflicts.length, 0);
  });

  it("reports divergent seat claims as explicit conflicts, first record wins", () => {
    const { bySession, conflicts } = buildSessionAttribution(fixtureConflictingRecords() as any);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].sessionId, "sess-shared");
    assert.equal(bySession.get("sess-shared").role, "peer", "first claim wins, conflict is surfaced not hidden");
  });

  it("assigns usage spans to the most recent assignment reference in row order", () => {
    const events = orderedEventsFrom(PEER_ROWS);
    const { spans, unattributed } = attributeAssignments(events);
    assert.equal(unattributed.length, 3, "rows before the first dispatch are an explicit unattributed span");
    const spanA = spans.get(ASSIGNMENT_A);
    const spanB = spans.get(ASSIGNMENT_B);
    assert.equal(spanA.length, 4, "rows 5-8 including the duplicate row");
    assert.equal(spanB.length, 4, "rows 10-13 including no-id rows");
  });
});

function buildModelFixture(cutoffSeconds: number | null = null) {
  const sessionUsages = fixtureSessions().map((s: any) => {
    const dbRows = s.id === "sess-peer" ? PEER_ROWS : s.id === "sess-lead" ? LEAD_ROWS : STRANGER_ROWS;
    const usageRowsAll = usageRowsFrom(dbRows);
    const usageRows = cutoffSeconds === null ? usageRowsAll : usageRowsAll.filter((u: any) => u.createdAt <= cutoffSeconds);
    return { session: s, usageRows, orderedEvents: orderedEventsFrom(dbRows) };
  });
  const attribution = buildSessionAttribution(fixtureAgentRecords() as any);
  return buildModel(sessionUsages, attribution, {
    generatedAt: "2026-11-30T12:00:00.000Z",
    cutoffIso: cutoffSeconds === null ? null : "fixture-cutoff",
    scannedAgentFiles: 2,
  });
}

describe("cost-export model assembly", () => {
  it("produces per-seat aggregates only for attributed sessions", () => {
    const model = buildModelFixture() as any;
    assert.ok(model.seats.peer, "peer seat present");
    assert.ok(model.seats.lead, "lead seat present");
    assert.equal(model.seats.peer.aggregates.messages, 10, "11 metric rows minus 1 duplicate");
    assert.equal(model.seats.lead.aggregates.messages, 2);
    assert.equal(model.unattributedSessions.length, 1, "stranger session is honestly unattributed");
    assert.equal(model.unattributedSessions[0].sessionId, "sess-stranger");
  });

  it("peer seat totals reflect deduped exact arithmetic", () => {
    const model = buildModelFixture() as any;
    const agg = model.seats.peer.aggregates;
    // input total 2900
    assert.equal(agg.uncachedInput, 2900);
    // cacheRead total 26100
    assert.equal(agg.cacheRead, 26100);
    // cacheCreation: 50*3 + 100*2 + 150 + 200*2 + 250 + 300 = 1450
    assert.equal(agg.cacheCreation, 1450);
    assert.equal(agg.output, 290);
    assert.equal(agg.contextInputUncachedPlusCacheReadPlusCacheCreation, 30450);
  });

  it("per-assignment attribution excludes duplicate rows and quantifies the unattributed span", () => {
    const model = buildModelFixture() as any;
    const a = model.assignments[ASSIGNMENT_A];
    const b = model.assignments[ASSIGNMENT_B];
    assert.ok(a, "assignment A span exists");
    assert.ok(b, "assignment B span exists");
    assert.equal(a.aggregates.messages, 3, "rows 5,6,7 - duplicate row 8 excluded");
    assert.equal(b.aggregates.messages, 4, "rows 10-13");
    // the unattributed span is global by design: lead rows (no dispatch
    // references at all) and the stranger row are also outside any span.
    assert.equal(model.unattributedSpanAggregates.messages, 6, "3 peer pre-dispatch + 2 lead + 1 stranger");
    assert.equal(model.unattributedSpanAggregates.uncachedInput, 300 + 2000 + 7);
    // within the peer session the spans partition the volume exactly
    const reconstructed = a.aggregates.uncachedInput + b.aggregates.uncachedInput + 300;
    assert.equal(reconstructed, model.seats.peer.aggregates.uncachedInput, "peer spans plus its pre-dispatch rows reconstruct the seat total");
  });

  it("records dedupe evidence counts", () => {
    const model = buildModelFixture() as any;
    assert.equal(model.evidence.duplicateRowsDropped, 1);
    assert.equal(model.evidence.nullKeyRowsFallback, 1);
    assert.equal(model.evidence.sessionsScanned, 3);
  });

  it("cutoff excludes usage rows after the cutoff instant", () => {
    const model = buildModelFixture(1004) as any;
    const agg = model.seats.peer.aggregates;
    // rows 1-3 (created 1000-1002) and row 5 (1004) survive; rows at 1005+ dropped
    assert.equal(agg.messages, 4);
    assert.equal(agg.uncachedInput, 500);
  });

  it("renders markdown with the honesty sections and never the word cost as a quantity", () => {
    const model = buildModelFixture() as any;
    const md = renderMarkdown(model);
    assert.match(md, /Per-seat aggregates/);
    assert.match(md, /Per-assignment attribution/);
    assert.match(md, /Attribution honesty/);
    assert.match(md, /Dedupe evidence/);
    assert.match(md, /unattributed/i);
    const costMentions = md.match(/cost/gi) ?? [];
    for (const mention of costMentions) {
      void mention;
    }
    // "cost" appears only in honesty framing, never as a table quantity label
    assert.ok(!/\| *cost *\|/i.test(md), "no table column is labeled cost");
  });
});

describe("cost-export end-to-end over a fixture sqlite db", () => {
  it("reads the real sqlite path against an in-memory fixture database", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("create table sessions (id TEXT PRIMARY KEY, working_directory TEXT, backend_type TEXT, model TEXT, agent_mode TEXT, created_at INTEGER, last_activity_at INTEGER, title TEXT)");
    db.exec("create table message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, node_id TEXT, parent_node_id TEXT, chat_message TEXT NOT NULL, created_at INTEGER, metadata TEXT)");
    const insertSession = db.prepare("insert into sessions (id, title, working_directory, model, created_at, last_activity_at) values (?, ?, ?, ?, ?, ?)");
    const insertRow = db.prepare("insert into message_nodes (session_id, chat_message, created_at) values (?, ?, ?)");
    for (const s of fixtureSessions() as any[]) {
      insertSession.run(s.id, s.title, s.working_directory, s.model, s.created_at, s.last_activity_at);
    }
    const rowsFor: any = { "sess-peer": PEER_ROWS, "sess-lead": LEAD_ROWS, "sess-stranger": STRANGER_ROWS };
    for (const [sid, rows] of Object.entries(rowsFor)) {
      for (const r of rows as any[]) {
        insertRow.run(sid, r.chat_message, r.created_at);
      }
    }
    const model = runExport(
      { db: ":memory:", agentsDir: "unused", out: null, jsonOut: null, cutoff: null } as any,
      { db, agentScan: { records: fixtureAgentRecords(), scannedAgentFiles: 2, missingDir: false }, closeDb: false } as any,
    ) as any;
    assert.equal(model.seats.peer.aggregates.uncachedInput, 2900, "end-to-end arithmetic matches the pure-core fixture exactly");
    assert.equal(model.evidence.duplicateRowsDropped, 1);
    assert.equal(model.unattributedSessions.length, 1);
    db.close();
  });

  it("parseArgs defaults to the production paths and parses the cutoff", () => {
    const args = parseArgs([]) as any;
    assert.match(args.db, /sessions\.db$/);
    assert.match(args.agentsDir, /\.paseo[\\/]agents$/);
    const withCutoff = parseArgs(["--cutoff", "2026-11-30T00:04:00Z"]) as any;
    assert.equal(withCutoff.cutoff.iso, "2026-11-30T00:04:00Z");
    assert.equal(typeof withCutoff.cutoff.unixSeconds, "number");
    assert.throws(() => parseArgs(["--cutoff", "not-a-date"]), /invalid --cutoff/);
  });
});
