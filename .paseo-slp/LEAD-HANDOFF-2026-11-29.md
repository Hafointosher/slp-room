# LEAD SUCCESSION HANDOFF — 2026-11-29 (session re-creation continuity document)

## SUPERSESSION AND PLATFORM-DIAGNOSIS CORRECTIONS — read first

This document is now primarily historical evidence about incarnation-2 succession. Its original immediate-task chain has already been executed: UX-17 and UX-16 are integrated locally, production reload was Human-granted and executed, UX-16/17 are live, and all seats passed post-reload `slp_desk_status` probes. Do not redo the old UX-17/UX-16 chain.

Supervisor platform diagnosis on 2026-11-29 corrected several statements below:

1. There is no per-session MCP endpoint. The daemon mounts one stateless `/mcp/agents` route; the failure unit is the provider-side MCP client binding. Carry the old Lead death as client-binding mortality with imperfect healing, not endpoint death.
2. Wake-on-send exists. `deliveryStatus:queued` is admission only, not delivery or pickup. The daemon can consider an agent busy because of lifecycle, active foreground turn, or run state even when it looks idle; invisible in-memory queue wait is the leading explanation for the 07:34 non-wake.
3. Dispatch doctrine: default queue for agent-to-agent; never steer on Devin/ACP unless interruption/replacement is intended; verify pickup before turn end; if pickup fails send a short escalation rather than resending the full payload; notifyOnFinish is continuation evidence, not proof of admission.
4. Platform schedules have no owner field and are not self-describing. Supervisor deleted stale heartbeats `833c8828` and `fcc599c5` operator-side. The room must maintain its own schedule registry for future schedules.

Current program state when this note was added: SLP-CW-01 `assignment-15f5bd26-1f29-4156-acec-98f9038c1036` is in flight on peer `3311e665-a143-4ca1-9d87-7b072b930687`. Its scope is exactly `server/plugin/agent-tools.ts`, `server/desk/store.ts`, `shared/desk-schema.ts`, `tests/plugin/agent-tools.test.ts`, `tests/desk/store.test.ts`, `tests/desk/schema.test.ts`. Base `cf2a7b811d58383fb8638d195021209676d3a8bf`. The next governance task is the corrected KI registration batch after CW-01 integration; then shape WS4 using the diagnosis above.

Corrected CW-GOV registration requirements: register client-binding mortality (not per-session endpoint death) with the wrong-tool-name probe caveat; CLI-send mangling plus MCP-only ruling-channel discipline; wake-on-send exists but queued admission is not pickup and invisible in-memory queue wait is the leading 07:34 explanation; schedules have no owner field and require the room registry now present at `.paseo-slp/schedule-registry.json`; manual integration ceremony measurement; verification redundancy measurement; impossible integration timestamps accepted before CW-01; and the T3 correction note (principled waiting plus escalation-latency defect). Update KI-17 with resume re-injection plus client-binding mortality distinction; update KI-26 with daemon-side scheduling positive and plugin-side wiring gap.

---

If you are a NEW Lead session reading this: the previous Lead's MCP transport died (per-session endpoint mortality — new failure class, not KI-17, not process corruption). You were created to continue the program. Everything you need is here. Read fully before acting.

## IMMEDIATE TASK — execute first, in order

1. **Verify your tools:** probe `slp_assignment_get` for `assignment-5f1ae730-2d30-4f64-9a9e-510ce1eca0b4`. If it works, proceed.
2. **Write the revision-2 desk update** on assignment-5f1ae730 (UX-17 truth-layer honesty repair): scope.paths = these 12 — `server/plugin/rpc-handlers.ts`, `server/plugin/room-runtime.ts`, `shared/rpc.ts`, `client/view-model.ts`, `client/room-panel.tsx`, `tests/plugin/rpc-handlers.test.ts`, `tests/plugin/rpc-contracts.test.ts`, `tests/client/view-model.test.ts`, `tests/client/status-store.test.ts`, `client/workspace-badge.tsx`, `client/overview-screen.tsx`, `client/room-sections.tsx`. Revision increment to 2. This re-pin was ALREADY RATIFIED by the previous Lead (peer reopen handoff-c94cfe12, ratification prompt ~05:25Z, peer refusal evidence SLP_DESK_AUTHORITY_LEAD_REQUIRED documented) — you are transcribing a ratified decision, not making a new one.
3. **Re-prompt the peer** (`3311e665-a143-4ca1-9d87-7b072b930687`): state re-verify → daemon-mediated digest over exact 12-path revision-2 set at full-40 base `c0c8562b69ab32eb6f162ae4469f3c7d08779e72` → candidate → ready handoff. All rehearsed — completion in minutes. Verify pickup before ending your turn.
4. **Review the UX-17 candidate** per protocol: unpiped independent verify:source (expect 618/618/0), digest byte-exact recompute, porcelain exactness, reachability review. Verdict → merge queue → integrate → push → attempt record.
5. **Backfill UX-13 merge-queue item** (integrated `c0c8562` without desk queue record due to the outage): verdict-152ca45e-5916-4e1a-8666-2a90c944f2bc, candidate-f90ff43f-1055-43e5-9f19-1426cc5bf349. Plus UX-13 attempt record. Mark backfilled items honestly as backfills.
6. **Stand down heartbeats** `833c8828` and `fcc599c5` if they exist (they targeted the dead session; delete any successors you don't need).

## PROGRAM STATE

- HEAD source: `c0c8562` + peer's uncommitted frozen UX-17 implementation in the working tree (12 files modified — do NOT clean the tree, that IS the implementation).
- Integrated and pushed: UX-12 `29963d9`, UX-10 `9103d8e`, UX-11 `c60dfb2`, UX-13 `c0c8562` + docs `01dca0f`/`76c2716`.
- **Production runtime is STALE:** last reload after UX-12 only. Batched reload doctrine: no reload until UX-16 lands. NOTE — a reload DID happen 2026-11-29 ~06:30Z as a repair attempt on the Lead MCP: UX-10/11/13 truth surfaces are now live in production INCLUDING operator-reachable `replaceSeat` WITH the fail-open liveness defect. **Nobody may call replaceSeat until UX-16 lands** — exposure window open NOW.
- **Sequencing after UX-17 integration:** UX-16 dispatch IMMEDIATELY (assignment-a9dcbeb6-4841-4ebb-af06-e957fc0bf9eb — shaped, orchestrator authority hardening: replaceSeat fail-closed, launchPeer lead-live check, lead-replacement stranding, peer-assign bind ordering). Then batched reload. Then UX-14 permissions, UX-15 orientation, heartbeat wiring.
- Peer seat: `peer-seat-a7d424fd-54ad-4662-bae0-25a56950d2a8` / agent `3311e665` — capable, disciplined, 8-reopen perfect record. Trust its reopen protocol.

## KEY DISCIPLINES (binding — full detail in AGENTS.md)

- Dispatch-confirmation: verify peer pickup before ending any turn.
- Turn-end-artifact: peer turn ending without candidate/handoff/reopen = stall, re-prompt immediately.
- Continuation-source rule: NEVER end your turn without an armed notification chain, in-flight prompt, or scheduled wake (use `paseo heartbeat create` via CLI — cron, works, validated live).
- Reopen never creep: scope insufficiency → reopen, Lead re-pins.
- Reload-timing doctrine: runtime-protective repairs reload immediately; truth/rendering batch-defer.
- Desk writes daemon-mediated only — NEVER direct file writes. Lead-authority mutations enforced mechanically (SLP_DESK_AUTHORITY_LEAD_REQUIRED — confirmed working, positive control).
- Windows shell: never inline node -e; write .cjs scripts; watch quoting.

## EVIDENCE MAP

- Bug-hunt findings: `.paseo-slp/bughunt-2026-11-29.md` (A/B/C clusters — A1-A6 in UX-17 scope, B cluster future tranches, C cluster partially in UX-16).
- Known issues: `docs/known-issues.md` — KI-21..29 registered; KI-20 CLOSED by UX-13.
- Supervisor: `d7bbd201-1336-4a85-b7cf-09c2dac452b7` — report to it on completion; it holds the Human relationship.
- Peer logs readable via `paseo logs <id>`; agent status via `paseo inspect <id>`; messaging via `paseo send <id> --prompt-file <path> --no-wait` (CLI quoting: no quotes around paths, use <OPERATOR~1> short form).
