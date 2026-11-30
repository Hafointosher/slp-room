# A1+C1 merged spike — heartbeat/family-semantics probe + WS4-01 divergence reconciliation

Generated: 2026-11-30T16:00Z | assignment-a4a260b0-778b-4eb0-94f9-46d5d3f4a46f | EVIDENCE ONLY, zero implementation

## Thread 1 — WS4-01 source-vs-live divergence: CONFIRMED, divergence is exactly the six primitives

**Source truth** (server/provider/catalog.ts:149-157): the comment states verbatim — "WS4-01: exactly the six bounded wake primitives - create/delete/list/inspect only. pause/resume/update/run/logs remain denied because they mutate or replay opaque platform scheduling state." The six are in LEAD_ALLOWED_TOOLS: create_schedule, create_heartbeat, delete_schedule, delete_heartbeat, list_schedules, inspect_schedule (lines 152-157). policyForRole (line 194-196) applies the lead ceiling to lead AND supervisor; peers/reviewers are denied the entire known catalog (line 122-124, 186-189); watchers are denied everything except four read-only tools (line 126-135, 191-193).

**Live truth** (.paseo/config.json → agents.providers, read 2026-11-30T15:2xZ, verbatim evidence in the probe bundle): every slp-* provider denies all six wake primitives — including lead and supervisor. Counts: lead/supervisor disabledTools=50, peer=61, watcher=57.

**Exact divergence** (mechanical set diff, evidence a1c1-evidence-setdiff.json): denied-in-live-but-not-source = exactly the six primitives {create_heartbeat, create_schedule, delete_heartbeat, delete_schedule, inspect_schedule, list_schedules}; denied-in-source-but-not-live = zero; unknown entries either direction = zero. Arithmetic: source KNOWN_BUILTIN=61 tools (42 core + 19 browser), lead-allowed=17 → source-disabled should be 44; live is 50 = 44+6. The divergence is EXACTLY the six primitives and nothing else — no other policy drift exists.

**Timing**: the six primitives entered source in WS4-01 commit 3e32b5f (2026-11-29T17:15:27+0700, "SLP-WS4-01 async attention wiring") — the diff lines are verbatim additions of the six. The live config predates that change and was never rewritten.

**Mechanism** (why the drift persists): the capability gap already registered at catalog.ts:176-182 — "Paseo 0.17.4 shadows a plugin-registered provider when config for the same id uses extends". Activation wrote the provider entries into daemon config once; plugin reloads since then re-register but the config entries shadow re-registration, so the pre-WS4-01 policy persists. Re-activation has never re-run with post-WS4-01 source. NOTE the operational consequence: the room's Lead seats live TODAY cannot call create_heartbeat/create_schedule — the wake-primitive authority the WS4-01 doctrine assumes is absent in production. (This is evidence only; the fix shape is out of scope for this spike.)

**Docs/SDK citations**: @getpaseo/protocol messages.d.ts:8177 (schedule/create request type), the schedule schema carries maxRuns/expiresAt as optional fields (messages.d.ts, schedule/create object) — bounding is supported by the platform schema but NOT enforced; catalog.d.ts:238/309 (create_heartbeat/delete_heartbeat tool presentation entries).

## Thread 2 — grok family probe: heartbeat end-to-end CONFIRMED; auth is home-bound

**Heartbeat end-to-end** (verbatim schedule record 3d892c10): created 15:33:53Z targeting disposable grok agent c4278626, cron every-minute, maxRuns 2, expiresAt 15:41:53. Run 1 at 15:34:00 FAILED with error verbatim "Agent c4278626-5b2c-49cc-a2bf-4189fa0596d0 already has an active run". Run 2 at 15:35:00 SUCCEEDED with output verbatim "HEARTBEAT-FIRED". Status then completed, nextRunAt null — maxRuns bounding held exactly.

**Critical negative finding — busy-agent semantics**: a heartbeat firing on a busy agent does NOT queue, does NOT interrupt, does NOT retry — the run is consumed and failed. Both probe families showed this (grok run 1, devin recovery runs 1-2). Doctrinal consequence: a seat stuck in a long continuous turn cannot be woken — heartbeats only rescue IDLE seats, and a busy seat burns the maxRuns budget. Any heartbeat doctrine must treat maxRuns as consumable-by-busy, not consumable-by-wake.

**Wake semantics**: same-session resume, not fork, not error. Evidence: the wake arrived inside the same agent timeline; the agent's reasoning verbatim — "The reply will be exactly 'HEARTBEAT-FIRED'" — referenced its own prior context across the wake boundary (grok), and "A heartbeat recovery just fired. I need to respond with HEARTBEAT-RECOVERY-FIRED." (devin). Timeline continuity in the probe bundles.

**Grok auth is home-bound** — the room's isolated-home overlay breaks grok: slp-grok-lead diagnostic verbatim — "ACP session/new: error: Authentication required … no auth method id provided". Live config env evidence: slp-grok-lead carries env {GROK_HOME: C:\\Users\\<operator-home>\\.paseo-slp\\provider-homes\\grok\\lead}; grok's real auth lives at ~/.grok/auth.json of the real user home (verified present). The base grok provider (no overlay) is available/Ready — same binary, same version (1.0.92), same command ["grok","agent","stdio"]. Conclusion: grok resolves credentials under GROK_HOME and the isolated home has no auth.json. All four slp-grok-* providers are in error state in production today — grok seats cannot launch at all. (Evidence only; remediation shaping is out of scope.)

**Capability matrix rows** (live-probe evidence unless noted):

| row | grok | devin |
|---|---|---|
| modes | modeless CONFIRMED — ACP handshake modes=0 (diagnostic), agent inspect AvailableModes=[] | 5 modes: accept-edits(Code), smart(Smart), ask(Ask), plan(Plan), bypass(Bypass Permissions) |
| models | 6 via daemon: grok-4.7, grok-4.7-build-fast, grok-4.6, others + omniroute/9router gateway entries | 121 via ACP handshake (diagnostic); daemon list: adaptive, swe-2-1-medium, swe-2-high, swe-2-flash-medium, … |
| thinking | xhigh/high/medium/low, default xhigh (grok-4.7) | medium/high/max per daemon surface, default max — NOTE: the daemon composes model+thinkingOption while the CLI exposes baked variants (swe-2-1-max); both representations are live |
| steer | NOT supported — verbatim daemon message: "This agent's provider cannot steer, so your message interrupts the running turn." | NOT supported — same verbatim wording class observed on devin seats |
| capabilities (inspect) | Streaming/Persistence/DynamicModes/McpServers all true | identical — all true |
| default model | grok-4.7 | swe-2-high (base provider default in probe), thinking max |
| heartbeat self-arming | works — create accepted, fired end-to-end | works — same mechanics (recovery probe) |

**Grok session quirk (honest negative)**: the probe's initial prompt arrived truncated to the single word "You" — the grok agent recovered its instructions by locating and reading the launcher script on disk (resourceful, but a prompt-delivery anomaly worth platform investigation). Also observed: grok probe wrote a scratch test file into the repo because --cwd was not honored (see quirks below); it cleaned up after itself.

## Thread 3 — devin error/stalled-state recovery: POSITIVE for the idle-stall class

**Scenario reproduced**: disposable devin probe agent (a032c941) armed with bounded heartbeat a1c1-recovery (969e47ba: maxRuns 3, expiresIn 12m). The agent was in a continuous busy turn; firings at 15:48 and 15:49 both failed busy (verbatim same "already has an active run"). The agent was then interrupted (paseo stop — operationally the stalled-turn state the doctrine worries about). The 15:50:00 firing SUCCEEDED — output verbatim "HEARTBEAT-RECOVERY-FIRED" — the idle/stalled seat woke and resumed its session WITHOUT Human rescue beyond the interrupt itself. Backup heartbeat a1c1-recovery2 (76e8f669) then completed a perfect bounded lifecycle: three consecutive minute-boundary successes (15:51/15:52/15:53), maxRuns 3 exhausted, status completed, nextRunAt null — no further firings.

**What error-state means operationally (evidence-bounded)**: this probe covered the interrupt/stall class — seat idle after an interrupted or exhausted turn. Recovery positive. The harder crash class (provider process death mid-turn) was NOT reproduced in this spike — explicit unknown, documented below.

**Amplifying negative (doctrinally important)**: before interruption, two of three maxRuns were consumed by busy-failures. Had the turn continued one more minute, the heartbeat would have exhausted having never once tested the wake. Bounded heartbeats on continuously-busy seats are decorative.

## Platform quirks documented (evidence, verbatim where noted)

1. **--cwd not honored by paseo run** — both probe launches reported cwd "C:\\Users\\<operator-home>\\slp-room" despite --cwd pointing at probe dirs; agents default to the caller workspace. Pollution consequence is real: probe1 wrote six artifact files into the repo root (provenance-verified by birthtime 15:38-15:42Z, cleaned, porcelain restored).
2. **MSYS shell quoting degrades probe-agent competence** — both devin probe agents burned many minutes fighting mangled path quoting instead of executing their one-step task. Nested-quote shell commands in prompts are a reliable failure mode; the helper-script-on-disk pattern eliminated it.
3. **Agent identity for CLI scoping is env-carried** — PASEO_AGENT_ID determines "this agent" for heartbeat create; overriding it targets another agent (used for deterministic probe arming on disposable agents only).
4. **slp-devin-lead live env is empty** — no isolated-home overlay for devin, consistent with the config-activation rule that devin session storage must not be redirected.
5. **Heartbeat schema bounding is optional, not enforced** — maxRuns/expiresAt are ZodOptional in the SDK (messages.d.ts schedule/create); the room's bounded-mandatory rule is doctrine, not platform guarantee.

## Explicit unknowns (evidence could not be obtained)

1. Crash-class error recovery (provider process death mid-turn) — not reproduced; only the interrupt/stall class was tested. Whether the daemon marks crash-dead agents error and whether heartbeats resume them remains unevidenced.
2. Whether the wake-resumed session is byte-identical continuity vs reconstruction — evidence is timeline-continuity-level, not session-internals-level.
3. Grok persistence across daemon restart — not tested.
4. Why the grok initial prompt truncated to "You" — anomaly recorded, cause unknown.
5. Whether re-running activation with post-WS4-01 source would rewrite the live policy (the divergence fix path) — evidence strongly implies yes but no probe touched production activation.

## Zero-production-impact evidence

Production room state untouched — no production agent was probed, stopped, or messaged; all evidence reads of production config were read-only file/daemon reads. Probe targets: three disposable agents (c4278626 grok, e2853f9b devin-probe1, a032c941 devin-probe2), all archived after the probe. Probe heartbeats: three (3d892c10, 969e47ba, 76e8f669) — all bounded with maxRuns+expiresIn at creation, all observed completing within budget, all deleted after harvest (deletion output verbatim in the probe bundle). Repo pollution from probe1 cleaned and porcelain verified clean. Probe bundle artifacts retained at C:\slp-tmp\a1c1-evidence-*.json.

## Method notes

Merged-probe character: one pass, two consumers — the same grok/devin capability rows serve both the heartbeat doctrine's family-awareness (A1) and the C1 capability matrix. Probe infrastructure: paseo CLI run/heartbeat/permit/archive against the production daemon, disposable targets only; direct schedule-record reads from .paseo/schedules/*.json as the verbatim firing ledger. No standing machinery created; no production configuration mutated; the heartbeat-arming env override was used exclusively on disposable probe agents.
