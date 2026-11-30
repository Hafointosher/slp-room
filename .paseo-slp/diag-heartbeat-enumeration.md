# DIAG heartbeat enumeration — root cause and repair shape

**Tranche:** assignment-95acf854-d409-4077-a296-f343da6bbf62 (evidence-only diagnostic)
**Base:** 48fe7ed6676771ee2805956d034646c477a65207
**Verdict up front:** the premise is falsified by production evidence. In-plugin loopback enumeration **works** — it works continuously, right now, in production. No candidate failure point (import resolution, pid parse, credential, connect, scheduleList, target resolution, pump wiring) is failing. What is broken is narrower and more interesting: three of seven extraction fields mismatch the platform's actual shapes, and because exactly those fields are the volatile ones, the projection content is invariant — the rewrite-skip fires every pump and a **healthy system presents as frozen**. The observed "never materializes" is a measurement artifact of the projection's own design, layered on real extraction bugs.

## The evidence chain (all production read-only, verbatim)

### 1. The projection exists and materialized post-integration

`.paseo-slp/desk/heartbeats.json` exists, mtime 2026-11-30T17:56:01.587Z, containing the overnight-metronome. Timeline from the desk event ledger:

- integration of A1-phase-2b completed **17:53:58.970Z** (seq 306, commit 48fe7ed)
- projection written **17:56:01Z** — two minutes after integration, i.e. on the first pumps after the post-integration reload

File creation requires `enumerated.length > 0` by construction — the write is positive proof of end-to-end enumeration success in-plugin, post-reload, in production.

### 2. In-plugin enumeration is live RIGHT NOW (daemon log, verbatim)

Production daemon.log carries continuous connect/close pairs for the enumeration client — timestamps 1796067109419/1796067111427 epoch-ms (~19:31Z, minutes before this tranche), exactly 2 seconds apart matching the pump interval, each session completing (code 1000 "Client closed") within ~1ms:

```
clientId: "slp-room-heartbeat-visibility", sessionId: 63a5ed32-..., resumed: true, msg: "Client connected via hello"
clientId: "slp-room-heartbeat-visibility", code: 1000, reason: "Client closed", msg: "Client disconnected; waiting for reconnect"
```

This kills every connectivity-suspect simultaneously: the dynamic import resolves in-plugin, paseo.pid parses, the credential reads, createHostClient connects, over and over, every pump cycle.

### 3. The raw platform shapes vs the extraction logic — three verbatim mismatches

Read-only `scheduleList` capture against production (same loopback path the plugin uses). The overnight-metronome record:

```json
{
  "id": "9c57f22f",
  "name": "overnight-metronome",
  "cadence": { "type": "cron", "expression": "23 * * * *" },
  "target": { "type": "agent", "agentId": "d7bbd201-1336-4a85-b7cf-09c2dac452b7" },
  "status": "active",
  "nextRunAt": "2026-11-30T20:23:00.000Z",
  "lastRunAt": "2026-11-30T19:25:22.204Z",
  "expiresAt": "2026-12-01T02:31:02.939Z",
  "maxRuns": 10
}
```

Against the extraction in enumerateHeartbeatProjection:

| field | extraction expects | platform actually carries | result |
|---|---|---|---|
| cadence | string | **object** `{type:"cron", expression}` | constant `"unknown"` |
| armedBy | `schedule.createdBy` string | **field does not exist** | constant `"unknown"` |
| runsConsumed | `runs[]` array or `runsConsumed` number | **neither exists in the listing surface** | constant `0` |
| target | string or nested agentId | nested `{type, agentId}` — handled | works (targetRole correct) |
| name/maxRuns/expiresAt | as expected | as expected | work |

Run consumption is not merely mismatched — it is **unmeasurable from this surface**: the listing exposes run state only through `status`, `lastRunAt`, `nextRunAt`. Arming identity (`createdBy`) is absent entirely — a platform capability gap, not an extraction bug.

### 4. The consistency proof — extraction of live truth byte-matches the file

Applying the exact extraction logic to the live capture produces, field for field: name MATCH, cadence "unknown" MATCH, maxRuns 10 MATCH, runsConsumed 0 MATCH, expiresAt MATCH, armedBy "unknown" MATCH. The projection file **is** current truth — it is not frozen archaeology. The supervisor seat target identity verified independently: room.json carries supervisor agentId `d7bbd201-1336-4a85-b7cf-09c2dac452b7`, exactly the metronome target.

### 5. Why a healthy system presents as frozen — the measurement confound

The projection write is conditional on content change (the absent-desk/no-op-pump discipline). But the only fields that *would* change over a heartbeat's lifetime are the volatile ones — runsConsumed incrementing, cadence/armedBy static strings — and exactly those extract as constants. The invariant fields (name, targetRole, maxRuns, expiresAt) genuinely don't change. Therefore content equality holds every pump, the rewrite never fires, and `enumeratedAt` inside the file stays frozen at first-write forever. A reader cannot distinguish healthy enumeration from total failure — **the projection carries no liveness signal**. The overnight verification read exactly this frozen timestamp and zero run count and concluded non-materialization; the conclusion was reasonable given what the surface exposes, and wrong because the surface itself is misleading.

## Root cause statement

No step of the enumeration pipeline fails. The defects, in order of importance:

1. **D1 — the projection has no liveness signal (design defect, the diagnostic root cause).** `enumeratedAt` is write-time, not enumeration-time; with the rewrite-skip, it cannot evidence ongoing enumeration health. This is what made a healthy system indistinguishable from a dead one.
2. **D2 — cadence extraction mismatches the real shape** (`{type, expression}` object, not string): visibility data loss, constant "unknown".
3. **D3 — runsConsumed is unmeasurable from the listing surface** (platform capability gap): the field is constant-zero noise masquerading as data.
4. **D4 — createdBy does not exist in the platform shape** (platform capability gap): armedBy is constant-"unknown" noise masquerading as data.

## Repair shape — diff proposals, no implementation

### R1 (D2, cadence) — extraction fix, small and safe

In `enumerateHeartbeatProjection`, extend the cadence extraction:

```diff
- const cadence = typeof schedule.cadence === "string" ? schedule.cadence : typeof schedule.cron === "string" ? `cron:${schedule.cron}` : "unknown";
+ const cadenceObj = typeof schedule.cadence === "object" && schedule.cadence !== null ? schedule.cadence as { type?: unknown; expression?: unknown } : null;
+ const cadence = typeof schedule.cadence === "string" ? schedule.cadence
+   : cadenceObj !== null && typeof cadenceObj.expression === "string" ? `${typeof cadenceObj.type === "string" ? cadenceObj.type : "cron"}:${cadenceObj.expression}`
+   : typeof schedule.cron === "string" ? `cron:${schedule.cron}`
+   : "unknown";
```

### R2 (D3, runs) — replace the unmeasurable with the measurable

The platform-exposed run evidence is `status`, `lastRunAt`, `nextRunAt`. Proposal: reshape HeartbeatProjection — drop `runsConsumed` (it can never carry truth from this surface), add `status: string` and `lastRunAt: string | null`. Detection impact: **zero** — neither detection rule reads runsConsumed. Ledger validation must reject-or-accept per the reshape; this is a ledger-version bump or a tolerated-field migration, reviewer decision. Side benefit: `lastRunAt` changes on every firing, so content genuinely changes over an active heartbeat's life and natural rewrites resume — the projection becomes self-evidencing for armed seats.

### R3 (D4, armedBy) — honest absence

Drop `armedBy` from the projection or carry it as explicit `null` with a comment naming the platform capability gap; never a constant "unknown" string that looks like data. The doctrine's visibility-of-who-armed want is a platform feature request candidate (register in the capability matrix).

### R4 (D1, liveness) — the structural repair, two cheap layers

1. Refresh `enumeratedAt` on a bounded cadence even when content is unchanged — e.g. rewrite when unchanged **at most once per 5 minutes**. Cost bound: 288 small writes/day/desk, trivially acceptable; benefit: staleness beyond 5 minutes is positive evidence of enumeration failure, making the fail-safe direction observable for the first time.
2. Alternatively or additionally: record enumeration failure explicitly — a `lastEnumerationError: { at, message } | null` field in the projection ledger (written through the same bounded-cadence path, never per-pump). The silent catch currently swallows the error text; carrying the bounded error message into the projection converts silent failure into visible failure without violating the never-break-the-pump discipline. This is the smallest change that would have made tonight's misdiagnosis impossible.

### R5 — test obligations riding the repair

The fix tranche should pin: extraction of the verbatim platform shapes (the captured metronome record as fixture — object-cadence, nested target, absent createdBy), the liveness rewrite cadence bound (no rewrite inside the window, rewrite after), and the error-carrying path (injected enumerator failure surfaces in the projection within the bounded window).

## Method notes

- Production contact was read-only throughout: desk file reads, daemon log reads, one read-only loopback `scheduleList` capture (clientId slp-diag-readonly, connect-read-close, zero mutation).
- The disposable-daemon reproduction the spec offered as method was **not needed**: production evidence settles every candidate failure point directly and positively. Running it would have re-proven what the daemon log already proves continuously in production. Recorded as a deliberate evidence-economy decision, not an omission.
- The first store record (`slp-writer-permission-drain`, completed, non-room target) is correctly excluded by the target resolution — negative-space confirmation that filtering works.
- Timing note: the store capture's `nextRunAt` 20:23Z reads as future at capture time (~19:31Z UTC); local date 2026-12-01 is UTC+7 — no clock anomaly.
