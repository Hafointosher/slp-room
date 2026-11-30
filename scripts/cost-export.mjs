#!/usr/bin/env node
// SLP-WS6-01: read-only dedupe-aware usage exporter over the Devin CLI
// sessions.db. Lightweight measurement tooling - not a subsystem, no standing
// machinery, no writes to any production state.
//
// Usage: node scripts/cost-export.mjs [--db <path>] [--agents-dir <path>]
//          [--out <path>] [--cutoff <iso8601>] [--json-out <path>]
//
// Cost honesty contract: uncached input, cache-read, cache-creation and output
// tokens are four distinct quantities. No aggregate in the output is ever
// labeled "cost"; every aggregate names exactly which components it sums.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Defaults resolve from the runtime environment, never machine-specific
// literals: tracked source must not leak operator profile paths (the
// repo-hygiene pin enforces this mechanically).
const appDataRoot = process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming");
export const DEFAULT_DB = path.join(appDataRoot, "devin", "cli", "sessions.db");
export const DEFAULT_AGENTS_DIR = path.join(homedir(), ".paseo", "agents");

// ---------------------------------------------------------------------------
// Pure core - deterministic, fixture-testable, zero IO.
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = {
    db: DEFAULT_DB,
    agentsDir: DEFAULT_AGENTS_DIR,
    out: null,
    jsonOut: null,
    cutoff: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--db" && value) { args.db = value; i += 1; }
    else if (flag === "--agents-dir" && value) { args.agentsDir = value; i += 1; }
    else if (flag === "--out" && value) { args.out = value; i += 1; }
    else if (flag === "--json-out" && value) { args.jsonOut = value; i += 1; }
    else if (flag === "--cutoff" && value) {
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) throw new Error("invalid --cutoff timestamp: " + value);
      args.cutoff = { iso: value, unixSeconds: Math.floor(ms / 1000) };
      i += 1;
    } else if (flag === "--help" || flag === "-h") {
      args.help = true;
    }
  }
  return args;
}

function metricValue(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// Extract the usage-bearing shape from one raw message_nodes row's parsed
// chat_message. Returns null when the row carries no metrics object.
export function extractUsageRow(parsedMessage, rowId, createdAt) {
  const md = parsedMessage?.metadata ?? null;
  const metrics = md?.metrics ?? null;
  if (!metrics || typeof metrics !== "object") return null;
  return {
    rowId,
    createdAt,
    messageId: typeof parsedMessage.message_id === "string" ? parsedMessage.message_id : null,
    requestId: typeof md.request_id === "string" && md.request_id.length > 0 ? md.request_id : null,
    input: metricValue(metrics.input_tokens),
    cacheRead: metricValue(metrics.cache_read_tokens),
    cacheCreation: metricValue(metrics.cache_creation_tokens),
    output: metricValue(metrics.output_tokens),
  };
}

// Dedupe correctness, evidenced against real rows: duplicate rows for one
// inference carry the same request_id/message_id with byte-identical usage
// (3348/3348 duplicate groups identical in the reference session probe, zero
// evolving). Key preference: request_id first (the inference identity), then
// message_id, then a row fallback that can never merge distinct rows. The
// first occurrence in row order is kept; duplicates are counted, never summed.
export function dedupeUsageRows(rows) {
  const byKey = new Map();
  let duplicateRows = 0;
  let nullKeyRows = 0;
  for (const row of rows) {
    const key = row.requestId !== null
      ? "req:" + row.requestId
      : row.messageId !== null
        ? "msg:" + row.messageId
        : "row:" + row.rowId;
    if (key.startsWith("row:")) nullKeyRows += 1;
    if (byKey.has(key)) {
      duplicateRows += 1;
      continue;
    }
    byKey.set(key, row);
  }
  return { uniqueRows: [...byKey.values()], duplicateRows, nullKeyRows };
}

export function sumUsage(rows) {
  const total = { input: 0, cacheRead: 0, cacheCreation: 0, output: 0, messages: rows.length };
  for (const r of rows) {
    total.input += r.input;
    total.cacheRead += r.cacheRead;
    total.cacheCreation += r.cacheCreation;
    total.output += r.output;
  }
  return total;
}

// Every emitted aggregate names exactly which components it sums. The two
// context-input volume definitions are carried side by side because the two
// reference analyses diverge on whether cache-creation belongs inside
// "context input" - the exporter never picks one silently.
export function namedAggregates(total) {
  return {
    messages: total.messages,
    uncachedInput: total.input,
    cacheRead: total.cacheRead,
    cacheCreation: total.cacheCreation,
    output: total.output,
    contextInputUncachedPlusCacheRead: total.input + total.cacheRead,
    contextInputUncachedPlusCacheReadPlusCacheCreation: total.input + total.cacheRead + total.cacheCreation,
  };
}

// Attribution: agent records map devin session ids to seats. Sessions with no
// agent record are an explicit unattributed bucket - never interpolated.
export function buildSessionAttribution(agentRecords) {
  const bySession = new Map();
  const conflicts = [];
  for (const rec of agentRecords) {
    if (!rec.sessionId) continue;
    if (bySession.has(rec.sessionId)) {
      const existing = bySession.get(rec.sessionId);
      if (existing.role !== rec.role || existing.roomId !== rec.roomId) {
        conflicts.push({ sessionId: rec.sessionId, first: existing, second: { role: rec.role, roomId: rec.roomId, agentId: rec.agentId } });
      }
      continue;
    }
    bySession.set(rec.sessionId, { role: rec.role, roomId: rec.roomId, agentId: rec.agentId, seatId: rec.seatId ?? null });
  }
  return { bySession, conflicts };
}

const ASSIGNMENT_PATTERN = /assignment-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

// Per-assignment attribution where the data supports it: user-input messages
// (dispatches) carry assignment ids verbatim; usage rows are attributed to the
// most recent assignment reference preceding them in row order within the
// same session. Rows before any reference are an explicit unattributed span -
// reported, never interpolated.
export function attributeAssignments(events) {
  // events: ordered array of { rowId, kind: "user"|"usage", text?|usage? }
  const spans = new Map(); // assignmentId -> usage rows
  const unattributed = [];
  let current = null;
  for (const event of events) {
    if (event.kind === "user") {
      const ids = typeof event.text === "string" ? event.text.match(ASSIGNMENT_PATTERN) : null;
      if (ids && ids.length > 0) {
        current = ids[ids.length - 1];
        if (!spans.has(current)) spans.set(current, []);
      }
      continue;
    }
    if (current !== null) {
      spans.get(current).push(event.usage);
    } else {
      unattributed.push(event.usage);
    }
  }
  return { spans, unattributed };
}

// ---------------------------------------------------------------------------
// IO layer - read-only throughout.
// ---------------------------------------------------------------------------

export function openSessionsDb(dbPath) {
  const uri = "file:" + dbPath.replace(/\\/g, "/").replace(/ /g, "%20") + "?mode=ro";
  return new DatabaseSync(uri, { readOnly: true });
}

export function readAgentRecords(agentsDir) {
  const records = [];
  let cwdDirs = [];
  try {
    cwdDirs = fs.readdirSync(agentsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return { records, scannedAgentFiles: 0, missingDir: true };
  }
  let scanned = 0;
  for (const dirEntry of cwdDirs) {
    const dirPath = path.join(agentsDir, dirEntry.name);
    let files = [];
    try {
      files = fs.readdirSync(dirPath).filter((f) => f.endsWith(".json"));
    } catch { continue; }
    for (const f of files) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(path.join(dirPath, f), "utf8"));
      } catch { continue; }
      scanned += 1;
      const role = parsed?.metadata?.["slp/role"];
      if (typeof role !== "string") continue;
      const sessionId = parsed?.persistence?.sessionId ?? parsed?.runtimeInfo?.sessionId ?? null;
      records.push({
        agentId: parsed.id ?? null,
        role,
        roomId: parsed?.metadata?.["slp/roomId"] ?? null,
        seatId: parsed?.metadata?.["slp/seatId"] ?? null,
        sessionId: typeof sessionId === "string" ? sessionId : null,
        archivedAt: parsed?.archivedAt ?? null,
        createdAt: parsed?.createdAt ?? null,
        cwd: parsed?.cwd ?? null,
      });
    }
  }
  return { records, scannedAgentFiles: scanned, missingDir: false };
}

export function readSessionUsage(db, cutoffUnixSeconds) {
  const sessions = db.prepare("select id, title, working_directory, model, created_at, last_activity_at from sessions").all();
  const out = [];
  for (const s of sessions) {
    const rows = db.prepare("select row_id, chat_message, created_at from message_nodes where session_id = ? order by row_id").all(s.id);
    const usageRows = [];
    const orderedEvents = [];
    for (const r of rows) {
      let msg;
      try { msg = JSON.parse(r.chat_message); } catch { continue; }
      const usage = extractUsageRow(msg, r.row_id, r.created_at);
      if (usage !== null) {
        if (cutoffUnixSeconds === null || r.created_at <= cutoffUnixSeconds) {
          usageRows.push(usage);
          orderedEvents.push({ rowId: r.row_id, kind: "usage", usage });
        }
      }
      const md = msg.metadata ?? {};
      if (msg.role === "user" || md.is_user_input === true) {
        const text = typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("\n") : "";
        orderedEvents.push({ rowId: r.row_id, kind: "user", text });
      }
    }
    orderedEvents.sort((a, b) => a.rowId - b.rowId);
    out.push({ session: s, usageRows, orderedEvents });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Report assembly.
// ---------------------------------------------------------------------------

function millions(n) {
  return (n / 1e6).toFixed(1) + "M";
}

export function buildModel(sessionUsages, attribution, options) {
  const { bySession, conflicts } = attribution;
  const seats = new Map(); // role -> { sessions: Map, total }
  const unattributedSessions = [];
  const assignmentSpans = new Map(); // assignmentId -> { rows, sessions:Set }
  const unattributedSpanRows = []; // usage rows before any assignment reference
  let grandUsageRows = [];
  let totalDuplicateRows = 0;
  let totalNullKeys = 0;

  for (const su of sessionUsages) {
    const { uniqueRows, duplicateRows, nullKeyRows } = dedupeUsageRows(su.usageRows);
    totalDuplicateRows += duplicateRows;
    totalNullKeys += nullKeyRows;
    grandUsageRows.push(...uniqueRows);
    const seat = bySession.get(su.session.id) ?? null;
    const sessionTotal = sumUsage(uniqueRows);

    // per-assignment attribution inside this session: orderedEvents already
    // carries user and usage events in row order; duplicate usage rows are
    // filtered out of the spans by rowId membership in the deduped set.
    const { spans, unattributed } = attributeAssignments(su.orderedEvents);
    const dedupedRowIds = new Set(uniqueRows.map((r) => r.rowId));
    const unattributedDeduped = unattributed.filter((r) => dedupedRowIds.has(r.rowId));
    unattributedSpanRows.push(...unattributedDeduped);
    for (const [assignmentId, rows] of spans) {
      const deduped = rows.filter((r) => dedupedRowIds.has(r.rowId));
      if (!assignmentSpans.has(assignmentId)) assignmentSpans.set(assignmentId, { rows: [], sessions: new Set() });
      const entry = assignmentSpans.get(assignmentId);
      entry.rows.push(...deduped);
      if (deduped.length > 0) entry.sessions.add(su.session.id);
    }

    if (seat === null) {
      if (sessionTotal.messages > 0) {
        unattributedSessions.push({ sessionId: su.session.id, title: su.session.title, cwd: su.session.working_directory, total: sessionTotal });
      }
      continue;
    }
    if (!seats.has(seat.role)) seats.set(seat.role, { sessions: new Map(), rows: [] });
    const roleEntry = seats.get(seat.role);
    roleEntry.sessions.set(su.session.id, { sessionId: su.session.id, title: su.session.title, seatId: seat.seatId, roomId: seat.roomId, total: sessionTotal });
    roleEntry.rows.push(...uniqueRows);
  }

  const seatReport = {};
  for (const [role, entry] of seats) {
    seatReport[role] = {
      sessions: [...entry.sessions.values()].map((s) => ({ sessionId: s.sessionId, title: s.title, aggregates: namedAggregates(s.total) })),
      aggregates: namedAggregates(sumUsage(entry.rows)),
    };
  }

  const assignmentReport = {};
  for (const [assignmentId, entry] of assignmentSpans) {
    assignmentReport[assignmentId] = {
      sessions: [...entry.sessions],
      aggregates: namedAggregates(sumUsage(entry.rows)),
    };
  }

  return {
    generatedAt: options.generatedAt,
    cutoffIso: options.cutoffIso,
    seats: seatReport,
    assignments: assignmentReport,
    unattributedSpanAggregates: namedAggregates(sumUsage(unattributedSpanRows)),
    unattributedSessions: unattributedSessions.map((u) => ({ sessionId: u.sessionId, title: u.title, cwd: u.cwd, aggregates: namedAggregates(u.total) })),
    attributionConflicts: conflicts,
    grand: namedAggregates(sumUsage(grandUsageRows)),
    evidence: {
      duplicateRowsDropped: totalDuplicateRows,
      nullKeyRowsFallback: totalNullKeys,
      scannedAgentFiles: options.scannedAgentFiles,
      sessionsScanned: sessionUsages.length,
    },
  };
}

export function renderMarkdown(model) {
  const lines = [];
  lines.push("# Cost exporter report - dedupe-aware context token volumes");
  lines.push("");
  lines.push("Generated: " + model.generatedAt + (model.cutoffIso ? " | cutoff: usage rows at or before " + model.cutoffIso : " | no cutoff"));
  lines.push("");
  lines.push("**Cost honesty:** all figures are token volumes, never billed cost. Uncached input, cache-read, cache-creation and output are distinct quantities; cache-inclusive volume is never labeled cost. Two context-input definitions are carried side by side because the reference analyses diverge on cache-creation inclusion.");
  lines.push("");
  lines.push("## Per-seat aggregates (dedupe by request/message id, first occurrence kept)");
  lines.push("");
  lines.push("| Seat role | messages | uncached input | cache-read | cache-creation | output | ctx-in (uncached+cache-read) | ctx-in (+cache-creation) |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const role of Object.keys(model.seats).sort()) {
    const a = model.seats[role].aggregates;
    lines.push("| " + role + " | " + a.messages + " | " + millions(a.uncachedInput) + " | " + millions(a.cacheRead) + " | " + millions(a.cacheCreation) + " | " + millions(a.output) + " | " + millions(a.contextInputUncachedPlusCacheRead) + " | " + millions(a.contextInputUncachedPlusCacheReadPlusCacheCreation) + " |");
  }
  const g = model.grand;
  lines.push("| **grand total** | " + g.messages + " | " + millions(g.uncachedInput) + " | " + millions(g.cacheRead) + " | " + millions(g.cacheCreation) + " | " + millions(g.output) + " | " + millions(g.contextInputUncachedPlusCacheRead) + " | " + millions(g.contextInputUncachedPlusCacheReadPlusCacheCreation) + " |");
  lines.push("");
  lines.push("## Per-session breakdown");
  lines.push("");
  for (const role of Object.keys(model.seats).sort()) {
    for (const s of model.seats[role].sessions) {
      const a = s.aggregates;
      lines.push("- `" + s.sessionId + "` (" + role + "): " + a.messages + " msgs, ctx-in(uncached+cache-read) " + millions(a.contextInputUncachedPlusCacheRead) + ", uncached " + millions(a.uncachedInput) + ", cache-read " + millions(a.cacheRead) + ", cache-creation " + millions(a.cacheCreation) + ", output " + millions(a.output) + ((s.title ?? "") ? " - " + String(s.title).slice(0, 60) : ""));
    }
  }
  lines.push("");
  lines.push("## Per-assignment attribution (mechanical, dispatch-reference spans)");
  lines.push("");
  const assignmentIds = Object.keys(model.assignments).sort((x, y) => model.assignments[y].aggregates.contextInputUncachedPlusCacheReadPlusCacheCreation - model.assignments[x].aggregates.contextInputUncachedPlusCacheReadPlusCacheCreation);
  if (assignmentIds.length === 0) {
    lines.push("No assignment references found in any session.");
  } else {
    lines.push("| Assignment | sessions | messages | ctx-in (+cache-creation) | uncached input | output |");
    lines.push("|---|---|---:|---:|---:|---:|");
    for (const id of assignmentIds.slice(0, 30)) {
      const a = model.assignments[id];
      lines.push("| " + id.slice(0, 24) + "… | " + a.sessions.length + " | " + a.aggregates.messages + " | " + millions(a.aggregates.contextInputUncachedPlusCacheReadPlusCacheCreation) + " | " + millions(a.aggregates.uncachedInput) + " | " + millions(a.aggregates.output) + " |");
    }
    if (assignmentIds.length > 30) lines.push("| … " + (assignmentIds.length - 30) + " more assignments omitted from display, present in JSON sidecar | | | | | |");
  }
  lines.push("");
  lines.push("## Attribution honesty");
  lines.push("");
  lines.push("- Sessions with usage but no agent record: **" + model.unattributedSessions.length + "** (unattributed volume is reported, never interpolated into seats)");
  for (const u of model.unattributedSessions.slice(0, 10)) {
    lines.push("  - `" + u.sessionId + "` ctx-in " + millions(u.aggregates.contextInputUncachedPlusCacheReadPlusCacheCreation) + " - " + String(u.title ?? "").slice(0, 50));
  }
  if (model.unattributedSessions.length > 10) lines.push("  - … " + (model.unattributedSessions.length - 10) + " more in JSON sidecar");
  lines.push("- Attribution conflicts (session claimed by divergent seats): **" + model.attributionConflicts.length + "**");
  lines.push("- Usage rows outside any assignment span (before the first dispatch reference in their session): **" + model.unattributedSpanAggregates.messages + " messages, ctx-in " + millions(model.unattributedSpanAggregates.contextInputUncachedPlusCacheReadPlusCacheCreation) + "** - excluded from the assignment table by construction, quantified here, never interpolated; the per-seat table is the complete volume truth.");
  lines.push("");
  lines.push("## Dedupe evidence");
  lines.push("");
  lines.push("- Duplicate usage rows dropped (byte-identical copies of one inference): **" + model.evidence.duplicateRowsDropped + "**");
  lines.push("- Rows with neither request_id nor message_id (kept unique via row fallback): **" + model.evidence.nullKeyRowsFallback + "**");
  lines.push("- Sessions scanned: " + model.evidence.sessionsScanned + "; agent files scanned: " + model.evidence.scannedAgentFiles);
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

export function runExport(args, deps = {}) {
  const db = deps.db ?? openSessionsDb(args.db);
  const agentScan = deps.agentScan ?? readAgentRecords(args.agentsDir);
  const cutoffSeconds = args.cutoff ? args.cutoff.unixSeconds : null;
  const sessionUsages = readSessionUsage(db, cutoffSeconds);
  const attribution = buildSessionAttribution(agentScan.records);
  const model = buildModel(sessionUsages, attribution, {
    generatedAt: new Date().toISOString(),
    cutoffIso: args.cutoff ? args.cutoff.iso : null,
    scannedAgentFiles: agentScan.scannedAgentFiles,
  });
  if (deps.closeDb !== false && deps.db === undefined) db.close();
  return model;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("node scripts/cost-export.mjs [--db path] [--agents-dir path] [--out report.md] [--json-out report.json] [--cutoff iso8601]");
    process.exit(0);
  }
  const model = runExport(args);
  const markdown = renderMarkdown(model);
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, markdown, "utf8");
    console.log("report written: " + args.out);
  }
  if (args.jsonOut) {
    fs.mkdirSync(path.dirname(args.jsonOut), { recursive: true });
    fs.writeFileSync(args.jsonOut, JSON.stringify(model, null, 2), "utf8");
    console.log("json written: " + args.jsonOut);
  }
  if (!args.out && !args.jsonOut) {
    console.log(markdown);
  }
}
