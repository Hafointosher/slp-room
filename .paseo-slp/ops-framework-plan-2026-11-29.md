# SLP Operations Framework — implementation plan (DRAFT v1, 2026-11-29)

Status: working draft, supervisor-authored, pending human ratification of sequencing.
Source evidence: 5 parallel pstack investigations (latency anatomy, verification redundancy,
merge execution machinery, bootstrap token anatomy, incarnation-2 flow autopsy) plus live
operational incidents of 2026-11-29. This document is gitignored scratch (.paseo-slp/);
registration into docs/known-issues.md and docs/ happens through proper tranches.

## 0. Core diagnosis (what the evidence converges on)

Every independent investigation converged on the same root cause:

**Deterministic mechanical work is being performed by agent cognition instead of machinery.**

- Integration is a 10-step manual git ceremony driven by the Lead's attention. No production
  code path runs `git commit`. If the Lead is distracted, latency is unbounded.
- Evidence is free-text self-report, so the Lead must re-execute verification to trust it:
  3-5 full `verify:source` runs per tranche over identical bytes (machine floor: ~12 seconds
  of test execution; observed review latency: 15 minutes of cognition).
- The automated merge queue library exists but is not wired, and does not even fit the
  uncommitted-snapshot workflow (it is branch-merge based).
- Bootstrap is generic: incarnation 2 receives the same prompt as incarnation 1 — no
  incarnation number, no succession notice, no desk state, no frozen-facts tiering.
  Measured cost (hunter-5 autopsy, exact): context baseline at birth 27.8k tokens
  (pure harness floor, before ANY work); end of first turn 99.9k; end of turn 5
  131.7k = 50.2% of the 262k window — after ONE hour of operation. Operational
  accretion ~104k context tokens in a single hour. NOTE token accounting correction:
  inputTokens figures are final-call context snapshots, NOT cumulative usage — they
  must not be summed; the real cost metric is context occupancy growth.
- Async infrastructure is unreliable: wake-on-send does not reliably wake idle agents
  (observed twice live: supervisor ratification to Lead, Lead dispatch to peer),
  continuation-source violations stall the critical path repeatedly.
- Ambient harness floor dominates every turn: 121 skills, ~10 MCP servers, rules and
  AGENTS.md auto-injection. 98.9% of input is cached, but context window is consumed
  (46% occupancy after 3 turns), creating compaction pressure and the succession
  death-spiral.

Healthy-cycle reference points (proof the machinery is not inherently slow):
UX-10/11/12 candidate→commit in 2.5-5 minutes. The pain is concentrated in failure
recovery, bootstrap, and evidence re-derivation.

Honest effectiveness framing (hunter-5 bottom line): incarnation 2 was operationally
EFFECTIVE — succession, revision-2 transcription, peer continuation, UX-17 verdict +
integration, UX-13 backfill, UX-16 dispatch + reopen + ratification all completed in
about one hour. The problem is purely the cost structure: 164 shell invocations and
37 MCP control-plane calls in that hour, a 40-minute monolithic first turn, a 5-minute
permission stall, a 7.6-minute continuation stall, the 1,915-line schema dump pulled
twice, and repeated Windows shell failures against hazards already documented in
AGENTS.md. Nothing about the outcome was wrong; everything about the cost was.

## 1. Substrate allocation matrix

| Concern | Correct substrate | Not |
|---|---|---|
| Desk state operations | MCP agent tools (exists) | shell + file parsing |
| Bootstrap/resume state | Structured digest injected at launch + `slp_bootstrap_digest` tool | prose handoff rediscovery |
| Gate execution (verify:source) | Daemon/plugin-controlled runner producing durable hash-bound artifacts | peer self-report, lead re-runs |
| Integration commit sequence | Scripted executor (deterministic: freeze-check, stage scoped, commit, verify, record) | Lead manual git ceremony |
| Tree/digest identity | Machine recompute + comparison (exists, cheap) | — |
| Launch mode/permissions | ACP session config at creation time | post-launch mode surgery |
| Operational knowledge (shell survival, review protocol, runbooks) | On-demand skills | auto-injected prose walls |
| Ratified doctrine | Compact AGENTS.md sections | scattered duplication |
| Continuation/stall detection | Daemon-side schedules + attention machinery | human noticing |
| Permission-needed signals | First-class attention/doorbell events | whoever happens to be watching |

## 2. Workstreams (ordered by ROI)

### WS1 — Bootstrap digest & succession-aware launch [token ROI highest]

Evidence: hunter-4. Incarnation 2 turn-1 input 99,251 tokens vs old Lead's 67,565 birth turn;
delta ~31.7k tokens is rediscovery. Role prompt itself is <1% — the fix is not shrinking the
contract but injecting structured state.

1. `BootstrapDigest` structured capsule (~500-1,500 tokens) injected into every seat launch:
   schema version, room/workspace ids, seat role + incarnation + prior agent id, desk tip
   seq/hash, seat liveness inventory, open assignments (compressed), active candidates,
   merge queue state, frozen facts vs volatile facts, handoff pointer, bounded first
   verification steps.
2. Trust-tiered verification doctrine: Tier-0 durable (trust after digest validation),
   Tier-1 frozen program facts (trust if anchored), Tier-2 volatile runtime (must verify),
   Tier-3 external/authority (always verify). Ends ritual re-derivation without weakening
   the skepticism that caught real incidents.
3. `slp_assignment_get` tool (handoff referenced it; it does not exist — doc/runtime skew
   burned tokens live), terse list projections, `slp_bootstrap_digest` read tool.
4. Launch-mode correctness at creation (UX-14 item): replaceSeat/launchPeer must carry
   bypass/posture at spawn, not post-hoc surgery. Measured cost of the defect: 5-minute
   dead stall + supervisor intervention on incarnation-2 birth (hunter-5 F1).
5. Succession prompt should name the predecessor, death cause, and urgent state.
6. Selective schema access: incarnation 2 pulled the full 1,915-line `mcp_list_tools`
   dump TWICE to reach perhaps 6-10 needed schemas. Needed: `slp_schema_get(toolName)`
   or a compact versioned local schema artifact.
7. Control-plane projections: peer activity stream reached updateCount 4720 — unusable
   as an operational interface (evidence, not control plane). The Lead burned dozens of
   status/activity/desk calls reconstructing what one `slp_room_projection` could answer:
   assignment revision/status/scope, candidate digest identity, peer liveness/active
   turn/pending permission, continuation-source presence, merge queue state.

### WS2 — Controlled evidence machinery [latency + integrity]

Evidence: hunter-2. 3-5 full gate runs per tranche; target 1 without weakening integrity.
Correct sequence matters: artifacts first, reuse second.

1. Declare the gate command in `.paseo-slp/workspace-protocol.md` (cheap win — the manual
   gate path is currently incapable of even inferring the command).
2. Plugin-controlled gate execution: the daemon runs the frozen-candidate gate once and
   writes durable, redacted, hash-bound artifacts through the existing FileGateOutputStore.
   Agent surface is "run the protocol-declared gate for this frozen candidate" — never
   arbitrary commands (that would recreate self-selected evidence).
3. Tree-bound evidence: extend gate artifacts with full-tree fingerprint covering deletions
   and out-of-scope drift (slp.snapshot.v1 is scope-only and cannot represent absence —
   machinery v2 note already registered adjacent to KI-06).
4. Within-tranche reuse: unchanged fingerprint + unchanged command hash => reuse the
   controlled artifact instead of re-running. Cuts 3-5 runs to 1 on the happy path.
5. Assignment template dedup: stop requiring `npm test` + `typecheck` + `verify:source`
   together (composite already contains the parts).
6. DO NOT delete independent re-runs before artifacts exist — the Lead re-run currently
   compensates for free-text evidence and has caught real false-evidence incidents.

### WS3 — Integration executor [stall elimination]

Evidence: hunter-3. Production integration is 100% manual: freeze-check, stage scoped files,
compose message, commit, post-verify, transcribe — all by agent cognition.

1. Scripted integration executor matching the actual uncommitted-snapshot workflow
   (the existing MergeQueue library is branch-merge based and does not fit; wiring it
   naively is wrong). The executor performs: porcelain freeze verification, exact-scope
   staging, deterministic commit message construction, commit, parent/fileset verification,
   and produces the evidence refs mechanically.
2. Agent surface becomes: enqueue → executor runs → attempt recorded with real timestamps.
   Lead judgment stays at verdict; the mechanical tail leaves cognition.
3. Machine-verify recorded commit SHAs (existence, parentage, file-set correspondence) —
   today the desk accepts syntactically-valid SHAs blindly; git/desk truth can diverge
   silently.
4. Reject impossible timestamps at the schema boundary (hunter-1 found recorded
   start/finish times that postdate the recording event — fabricated-looking data in the
   evidence chain). Derive timestamps from execution, not manual estimates.
5. Use the existing `running` attempt state for observability (never used in production).

### WS4 — Async/continuation infrastructure [the user's "bất đồng bộ"]

Evidence: hunter-1 + live incidents 2026-11-29.

1. MESSAGING LAYER — DIAGNOSIS COMPLETE (2026-11-29, exact 0.17.4 daemon source at
   slp-research/upstream-repos/getpaseo__paseo). Platform truth established:
   a. CONFIRMED room-side defect: shell-CLI `paseo agent send` mangles content via cmd.exe
      quoting — supervisor rulings arrived truncated as `"SUPERVISOR`. Discipline:
      seat-bound messages use send_agent_prompt MCP only.
   b. ENDPOINT MORTALITY REFRAMED: there is NO per-session MCP endpoint — the daemon
      mounts one stateless route /mcp/agents (fresh server object per POST). The failure
      unit is the provider-side MCP client binding. Only Paseo-controlled resume/reload
      re-injects mcpServers; external restarts and plugin reloads cannot mutate a live
      ACP client. The old lead's death remains partially unexplained at the client layer
      (resumes should have re-injected; they did not) — register as client-binding
      mortality with imperfect healing, possible client bug.
   c. WAKE-ON-SEND EXISTS (spawn/resume/unarchive implemented). The 07:34 peer non-wake:
      best explanation is invisible in-memory queue wait — the daemon busy-test is
      lifecycle==running OR activeForegroundTurnId OR runs.hasRun(agentId), so an agent
      can LOOK idle while the daemon considers it in-flight, stranding the queue with no
      bound (upstream issue #9853: queue lacks atomic ownership/durability/visibility/
      bounded waiting). deliveryStatus:queued is admission, never delivery or pickup.
   d. STEER ON DEVIN = INTERRUPT-IN-DISGUISE (no steerActiveTurn in ACP provider) —
      never use unless replacement intended. Stop-with-no-replacement holds all pre-Stop
      messages until next prompt. notifyOnFinish is at-least-once, not proof of pickup.
   e. ESCALATION DISCIPLINE: on pickup failure do NOT resend the payload — send a short
      urgent follow-up; urgent messages carry earlier queued ones.
   f. SCHEDULES: no owner field exists at all. CLI/MCP list+inspect filter to new-agent
      targets only (the empty ls was filter, not ownership). delete-by-id works for any
      schedule — operator cleanup path EXISTS (both stale heartbeats deleted
      2026-11-29). Room must keep its own schedule registry (id/target/creator/purpose)
      because platform schedules are not self-describing.
   Remaining WS4 implementation work: codify this doctrine into seat-facing contracts
   (prompts/skills), continuation enforcement machinery, queue-age escalation, and the
   room-owned schedule registry.
2. Continuation-source enforcement — WITH CORRECTED ANALYSIS (2026-11-29 evening):
   hunter-5's measurement of the T3 stall (25.6s turn, 7m37.8s idle gap) is accurate,
   but the interpretation is REVISED by the malformed-channel evidence: the Lead was
   correctly holding governance while every CLI ruling arrived truncated — its idle
   was principled waiting, not continuation negligence. Residual genuine lesson: the
   Lead should have escalated the malformed channel back to the supervisor IMMEDIATELY
   rather than after multiple cycles — escalation latency on unreadable authority
   messages is the real defect here, plus the room lacks a malformed-message report
   path. The broader continuation-violation pattern (15-hour overnight stall, KI-27
   family) remains documented elsewhere and the enforcement direction stands:
   before turn end the seat records one of: armed notifyOnFinish / in-flight prompt /
   scheduled wake / terminal blockage-with-escalation; room runtime exposes
   continuation-source state and fires attention when absent.
3. Review-start instrumentation — CORRECTED at WS4 shaping: `in_review` IS emitted by
   reducer paths (candidate_registered/review_submitted), but it semantically means
   "a candidate/review exists somewhere before verdict", NOT "the Lead actually started
   review" — so review-start latency remains unmeasurable. The defect is semantic,
   not absence. (Lead correction of this plan's error, accepted 2026-11-29.)
4. Permission doorbell: pendingPermissions must become first-class attention items with
   bounded detection (UX-14 scope item, confirmed critical by the launch-mode incident).
5. Heartbeat reconciliation scan: pendingPermissions + stale queue items + idle-with-open-
   assignment detection in one sweep; stale heartbeats of dead seats need an operator
   cleanup path (ownership currently blocks even operator CLI enumeration).
6. Queue-age escalation: a queued integration item older than a threshold should fire
   attention automatically.

### WS5 — Skills & knowledge system [orientation cost]

Evidence: hunter-4 + user directive.

1. Extract operational knowledge into seat-loadable skills (pull-on-demand) instead of
   prose everyone must read: windows-shell survival cookbook, desk operations reference,
   review protocol walkthrough, integration runbook, succession recovery runbook.
2. Compact AGENTS.md — it is auto-injected into every seat every turn; every token there is
   a per-turn tax on all seats. Keep only binding doctrine; move narrative tuition to
   skills/docs.
3. docs/known-issues.md is 284 lines / ~60-75KB and growing — needs a digest/index layer
   (top-N active KIs compact; full entries pull-on-demand).
4. Convert Windows operational rules into EXECUTABLE templates, not prose: incarnation 2
   hit the documented cp1252/Unicode failure and inline-shell quoting failures DESPITE the
   rules being written in AGENTS.md it had read (hunter-5 F2/F3/F4). Proven doctrine
   shape: a copyable room-safe helper template (script-file pattern with utf-8 encoding
   baked in) beats prose rules. Ideally a room-provided shell helper command.
5. Targeted source indexing: verdict review burned a share of 44 shell calls in 10 minutes
   fighting grep/findstr inconsistency hunting `VerdictRecordInputSchema`/`recordVerdict`
   through chunked re-reads. A generated contract/symbol map (where schema declared, where
   authority enforced, where handler registered, which tests pin it) directly serves the
   existing review-reachability doctrine and removes the search lottery.

### WS6 — Harness-level items [document, mostly upstream]

1. 121 skills ambient floor, MCP tool-surface scoping per role, lazy skill loading —
   largely Devin/Paseo upstream; document as upstream asks with measurements.
2. Cache semantics: 98.9% cached input means financial cost is low but context-window
   occupancy is the real constraint — compaction feedback loop documented.

## 3. New KI registrations required (draft list)

- KI-3x: per-session MCP endpoint mortality (no re-creation path; replacement is the only
  recovery) — with the wrong-tool-name probe caveat (KI-13 shape confusion).
- KI-3x: wake-on-send unreliable for idle agents (dispatch model assumption violated).
- KI-3x: integration timestamps manual-estimate fabrication risk (impossible timestamps
  accepted by schema).
- KI-3x: desk accepts commit SHA without existence/parentage verification.
- KI-3x: schedule ownership — orphaned schedules of archived seats have no operator
  cleanup path; operator CLI cannot enumerate agent schedules.
- KI-3x: bootstrap rediscovery tax measurement (+31.7k tokens succession delta; 40-min
  orientation) — resolved-by-design target WS1.
- KI-3x: verification redundancy measurement (3-5 gate runs/tranche) — target WS2.
- KI-3x: manual integration ceremony — target WS3.
- Update KI-17: resume re-injection confirmed, but endpoint mortality is a distinct class.
- Update KI-26: daemon-side scheduling works in production (positive); plugin-side wiring
  remains the gap.

## 4. Sequencing proposal

Constraint: UX-16 in flight (peer implementing now). No repo commits until it lands
(base-pin protection). After UX-16 integration:

| Order | Item | Why first |
|---|---|---|
| 1 | Cheap wins batch: gate command declaration, assignment template dedup guidance, slp_assignment_get, impossible-timestamp schema rejection | hours, zero risk, immediate latency/integrity yield |
| 2 | WS1 bootstrap digest + trust tiers | biggest token ROI; every future succession benefits |
| 3 | WS4 wake-on-send diagnosis + continuation enforcement | the async defect class the user named; blocks everything when it bites |
| 4 | WS2 controlled gate machinery | biggest latency ROI; integrity-positive |
| 5 | WS3 integration executor | eliminates the manual ceremony + stall generator |
| 6 | WS5 skills extraction + AGENTS.md compaction | orientation cost; do after machinery stabilizes |
| 7 | WS6 upstream documentation | no implementation cost here |

UX-14/15 heartbeat items fold into WS4/WS1 respectively — the framework absorbs them.

## 5. Open questions for human

1. Sequencing ratification — especially whether WS4 diagnosis should jump the queue given
   it is the named pain.
2. Integration executor autonomy boundary: fully automatic post-verdict integration, or
   keep a human/Lead confirm step? (Safety policy decision, not technical.)
3. Upstream engagement posture: do we file wake-on-send/endpoint mortality as platform
   bugs to Paseo/Devin, or treat as environmental constraints to route around?
