# A3-phase-1 spike — KI-17 recalibration evidence base

**Assignment:** assignment-e65bd579-1eee-4bd3-9950-813c399b7979 · base `b1beea1f483afcc3b733e2486f6546243cf75c28` · evidence-only, zero production mutations, zero source edits.
**Experiment platform:** disposable daemon per the A2P2 harness recipe (pre-seed config, single daemon lifetime, stop-equals-teardown). Daemon version **0.17.4 — identical to production** (verified via status RPC: `"daemonVersion":"0.17.4"`), so version skew explains nothing below.

---

## 1. Official-docs claims (verbatim, sections named)

Sources: `https://paseo.sh/docs/plugins/hooks.md` (section `## agent.open.before` → `### Attach tools to agents` spanning L481-625: the change-application table at L586-591 and the lifecycle bullets L593-625) and `https://paseo.sh/docs/plugins/reference.md` (L642). All quotes verbatim from the fetched pages, retrieved 2026-11-30.

**On reload-triggered re-attachment (hooks.md L593-597):**

> "When a plugin declaring `agent.open.before` starts, stops, or reloads, Paseo reruns that plugin's callback for each open session, before the session's next agent tool call or prompt. The callback gets the request it saw at the session's last open, with `reason: "refresh"` and the agent's current title, workspace, labels, and metadata. A later plugin in the chain also reruns when the env or instructions it receives change. Other callbacks do not run."

**On continuity during the reload itself (hooks.md L599-601):**

> "A reload counts as one change. A tool call or prompt during the reload waits for the plugin to start, so the session does not lose the plugin's tools in between. If the plugin fails to start, the session continues as if the plugin stopped."

**On immediate tool replacement, even mid-turn (hooks.md L603-604):**

> "The tools the callback returns replace its old tools at once, also during a running turn. The new plugin instance answers the calls."

**On reopen semantics (hooks.md L605-610):**

> "If the env, instructions, MCP servers, tool definitions, or the plugin that provides a tool differ from what the session launched with, the session reopens before its next idle prompt. A running turn continues without interruption. […] If nothing differs, the session keeps running with its background work and subagents."

**On failure handling (hooks.md L611-614):**

> "If the callback throws or times out, its tools stay off, and the session reopens before its next idle prompt. Paseo does not rerun it for the same plugin instance."

**On explicit reload vs refresh (hooks.md L590-591):**

> "Call `await paseo.agents.ref(id).reload({ requestId: "reload-notes" })`. […] This reopens the provider session, reruns hooks with `reason: "refresh"`, and interrupts a running turn." / "`refresh()` […] reads state without reopening the session."

**On session scope (reference.md L642):** "Closed agents have no session scope until resumed."

**On definition lifetime (hooks.md L572):** "Closing or reopening an agent session drops its old definitions."

### 1a. The docs contradict KI-17's root-cause framing directly

KI-17's register entry (docs/known-issues.md L89) claims: *"Khi plugin reload: process mới chưa từng thấy session nào đang sống open (không hook nào fire cho existing sessions) → daemon không có implementation để route"* — no hook fires for existing sessions, so the daemon cannot route. The docs assert the opposite: the platform **does** rerun the callback for each open session on reload, replacement is atomic even mid-turn, and calls during the reload **wait** rather than fail. Three possible reconciliations, discriminated by the matrix in §2:

- **(R1)** The docs describe newer/platform-ideal behavior not present or not working in 0.17.4 — KI-17's observations stand as the platform's real behavior.
- **(R2)** The rerun machinery exists in 0.17.4 but has a gap (e.g. rerun fails silently for ACP-native devin sessions, or collision/throw handling at L611-614 kicks in and tools "stay off").
- **(R3)** KI-17's production observations need re-explanation — the vanishing was real but the mechanism differs (e.g. KI-30 client-binding mortality compounding), or portions were KI-13-shaped misreadings.

---

## 2. Disposable-daemon experiment matrix — verbatim outcomes

### 2a. The experiment platform has two load-bearing confounds (themselves evidence)

**Confound 1 — invocation transport hang.** `slp_probe_echo` invocation **hangs indefinitely in the disposable environment even pre-reload with a healthy plugin** — baseline invoke started 22:10:59 UTC, status `running` for 4+ minutes. Plugin-side hang is impossible by construction: the handler is `prepare()` (trivial cwd resolution) + `identityFor()` (synchronous pure function), all inside try/catch fast-fail (server/plugin/agent-tools.ts L643-660, desk-runtime.ts L150-152). Meanwhile the agent's `mcp_list_tools` capability **completed** in the same session at 22:10:44 and correctly showed `slp_desk_status`, `slp_assignment_list` etc. — so the MCP connection is alive for listing while invocation never returns. Production contrast: the 2026-11-28 watcher experiment has `slp_probe_echo` succeeding application-level ("SLP probe echo complete."). Same daemon version both sides. The hang is environmental (candidates: scrubbed daemon env `{HOME}` only — no USERPROFILE/APPDATA/PATH — affecting the ACP bridge's invocation path, per scripts/isolated-paseo.mjs L344-356), mechanism undetermined — **honest unknown U1**.

**Confound 2 — resume breakage.** A never-prompted idle agent (agent2, created 22:09, first prompt attempted ~22:27) showed status `closed` and prompting it failed verbatim with **`Session not found`**. This matches the AGENTS.md-documented devin session-storage breakage ("the CLI resolves its canonical per-user store inconsistently and resume breaks with 'Session not found'") — the scrubbed env reproduces the redirection-inconsistency even without explicit DEVIN_SESSIONS_DIR redirection. Consequence: **matrix cells requiring process-exit-then-resume cannot execute in this environment** — the platform cannot reproduce production's resume path at all.

These confounds bound what the matrix can testify: cells (a) and (c) are answered environmentally-negative (not production-negative), and the discriminating evidence comes from within-single-process-lifetime cells.

### 2b. Cell (a) — idle seat re-prompted post-reload

Verbatim outcome: agent2 (never prompted pre-reload, idle) — post-reload first prompt rejected **`Session not found`**, agent status `closed`. **This is Confound 2, not binding evidence** — the resume machinery itself is dead in this environment before any tool-binding question is reached. The production question (does resume re-inject?) cannot be answered here — **honest unknown U2**, with the production watcher experiment (KI-17 L91: re-injection confirmed application-level) remaining the best evidence, uncontested by anything observed here.

### 2c. Cell (b) — continuously-active seat reloaded mid-turn

Setup: agent3 (slp-devin-peer/smart) given a continuous multi-step shell task; reload executed ~6s into the turn. Verbatim measurements:

- Mid-turn reload wallclock: **8,063ms** (second measurement; first was 9,067ms — see §4).
- **Immediate post-reload agent status: `running`** — the turn was not killed by the reload. Consistent with docs L606 "A running turn continues without interruption."
- The turn then **wedged on a permission pending** — fixture flaw, not binding evidence: the fixture used `ping`, which is non-whitelisted shell and pends forever on a disposable daemon with no human approver. No turn-completion evidence either way. (A2P2's permission findings apply verbatim: non-whitelisted shell pends, whitelisted never does.)
- The interesting correlate from cell (a)'s agent1 timeline instead: the baseline invoke that had been hanging since 22:10:59 **failed at 22:15:02.556 — exactly 45ms after the reloaded plugin reported ready (22:15:02.511, daemon plugin logs)** — with verbatim detail `"Canceled due to user interrupt"` / `"Tool call failed"`. Whatever parked the call, the platform's reload-completion processing is what retired it. No human interrupted anything in this window — the "user interrupt" attribution is itself a misattribution instance in the KI-14 family.

### 2d. Cell (d, improvised discriminator) — live-process inventory pre/post reload within one process lifetime

The decisive KI-17 question executable in this environment: does a **live, warm process** lose the slp_* tools from its MCP surface when the plugin reloads? Fixture: agent4 inventory-listing turn (baseline) → immediate reload → second inventory-listing turn inside the same process lifetime (no resume needed). Wording repaired after cell (b)'s self-defeating prompt lesson — agents read "do not invoke any tool" as forbidding `mcp_list_tools` itself and correctly refuse; the repaired wording explicitly authorizes the listing capability while forbidding only the slp_ tools.

**Results — the decisive positive evidence of this spike.** Verbatim timeline of agent4 (slp-devin-peer/smart, single continuous process lifetime, times UTC 2026-11-30):

- 22:33:37 — pre-reload `mcp_list_tools` for server `paseo` **[completed]**. The listing overflowed to file `devin.exe-overflows/ee177781` (24,005 bytes) and contains the **complete peer-role set of 12 slp tools**, verified against `SLP_ROLE_TOOL_NAMES.peer` in server/plugin/hooks.ts: `slp_desk_status, slp_assignment_list, slp_assignment_get, slp_handoff_submit, slp_candidate_register, slp_snapshot_compute, slp_review_submit, slp_incident_record, slp_capability_gap_record, slp_human_needed_declare, slp_dependency_declare, slp_probe_echo`. (An independent second pre-reload sample at 22:10:43, overflow `fa69a536`, shows the identical set.)
- Reload executed in between (wallclock **7,957ms** — third consistent sample).
- 22:35:52 — post-reload `mcp_list_tools` for server `paseo` **[completed]**, same process, no resume. This listing produced **no overflow file at all** — it was small enough to fit inline, itself corroborating evidence.
- The agent's verbatim reasoning at 22:35:56, unprompted:

> "It's strange that the second tool listing only shows four items, while the first had many `slp_` tools. The output doesn't mention truncation, and only browser tools are listed."

**Every slp_ tool vanished from the live MCP surface of a warm, continuously-running session when the plugin reloaded — inventory-level, positive, untruncated, within one process lifetime.** Residual core tools were the browser family only (consistent with the provider's disabledTools config suppressing other daemon tools). This directly confirms KI-17's central claim in daemon 0.17.4 and directly contradicts the documented platform contract (§1): the rerun-on-reload self-heal either does not exist or fails silently for ACP-native devin sessions in 0.17.4 — reconciliation **R1/R2, not R3**. The vanishing is not a confabulation artifact: correctly-named tools were present before, absent after, verified by positive listing rather than invocation failure.
- The two differing listings within one process additionally answer the caching question: the inventory reflects live daemon state, not a spawn-time cache.
- The agent process itself survived the reload and continued its turn (further consistent with docs L606 "a running turn continues without interruption") — the process lives on; the tools do not.

### 2e. Cell (c) — closed/terminated seat resumed post-reload

Blocked by Confound 2 identically to cell (a) — the environment cannot resume any session, so the closed-seat binding behavior is untestable here. **Honest unknown U2** covers both.

---

## 3. KI-17 register correction (draft)

Proposed replacement framing for the KI-17 entry — not self-ratified, for Lead/Human decision:

> **KI-17 (corrected) — Plugin-reload tool-binding vanishing: CONFIRMED at inventory level in 0.17.4; mechanism contradicts the documented platform contract and remains unresolved.** This spike independently reproduced the vanishing on a disposable 0.17.4 daemon (§2d): all 12 slp_* tools present pre-reload, zero present post-reload, same live process, positive untruncated listings both sides. The vanishing is real, current-version, and not a confabulation artifact. **However** the platform contract (paseo.sh/docs/plugins/hooks.md `### Attach tools to agents`, verified in the public docs as of 2026-11-30) states that plugin reload **reruns `agent.open.before` for every open session** with `reason:"refresh"`, that replacement is atomic even mid-turn, and that in-flight calls during reload **wait** for the plugin rather than failing. The register's previous root-cause claim ("no hook fires for existing sessions; the daemon has no implementation to route") **asserts a specific mechanism that contradicts the documented contract and is unproven either way** — the observed vanishing is equally consistent with (i) the rerun machinery not existing/failing silently in 0.17.4 for ACP-native devin sessions, (ii) the documented throw/timeout/collision paths (hooks.md L611-614: "tools stay off") activating on every rerun, or (iii) a daemon-side routing drop specific to MCP-transported plugin tools. The correction: retire the mechanism assertion, keep the confirmed behavioral fact. **The confabulation episode's lesson is load-bearing for all future probing:** the 2026-11-29 incident showed this exact failure class — a confabulated tool name (`slp_merge_queue_enqueue` for `slp_integration_enqueue`) produced tool-not-found failures that were misdiagnosed as binding mortality, and a full incident narrative was built on the misdiagnosis while the discriminator (`slp_desk_status` succeeding throughout) was visible. Binding probe discipline, absorbing the KI-30 caveat into one rule: **no binding-loss diagnosis is speakable until (1) the exact tool name is verified against live inventory, (2) a known-good cheap tool (`slp_desk_status`) is probed in the same window, (3) reload history is checked, and (4) inventory-level presence/absence is distinguished from invocation-level failure.** Restoration guidance stands as evidenced: session resume re-injects (production watcher experiment, application-level confirmed) — but note the platform contract claims even this should be unnecessary, since rerun-on-reload should heal live sessions without resume; the need for resume restoration is itself evidence the contract is not fully delivered in 0.17.4. Operational procedures keyed to the vanishing (post-reload seat re-prompting, reload-cost amortization) remain correct as practiced — they are priced on confirmed behavior, not on the retired mechanism.

The retracted-confabulation lesson as a register candidate of its own (KI-13 family addition): **inventory-truncation and name-confabulation are the first-link causes in both observed phantom cascades; every post-reload tool-failure report must carry the live-inventory verification or be treated as unverified.**

---

## 4. Reload-timing doctrine evaluation

Measured on the disposable daemon, two independent samples: **9,067ms** and **8,063ms** wallclock end-to-end (CLI invoke to RELOAD_OK); plugin-internal stop→ready ~7.7s per daemon logs. Plugin load-from-scratch is similar (~7s initial load). These are small-plugin numbers on a fast local machine; production reloads of slp-room should cost the same order (same plugin, same host class).

Honest evaluation of the ratified doctrine (AGENTS.md, reload immediately for runtime-protection repairs, batch-defer for truth/rendering repairs to amortize "KI-17 session-orphaning cost"):

- The **direct cost** of a reload is ~8-9s of plugin unavailability — trivially cheap by itself.
- The **doctrine's cost model** is not the reload but the orphaning aftermath: every seat needing desk tools must be re-prompted/resumed, which costs seat-turns, dispatch coordination, and — per KI-14/KI-32 — risks delivery failures. That cost is real in production today regardless of this spike.
- **But** if the platform contract (§1) were fully delivered, the orphaning cost would be near-zero — reloads would self-heal. The doctrine's batch-deferral half is priced on a platform behavior that the docs say should not exist. This does **not** mean the doctrine is wrong — production evidence says the cost is real today — it means the doctrine is priced on a platform defect rather than a platform fact, and should carry a sunset trigger: if upstream fixes the rerun machinery (or a paseo upgrade delivers the documented behavior), batch-deferral loses its justification and reload-immediately becomes universal.
- No self-ratification: whether to amend the doctrine text now (add the sunset trigger) is a Lead/Human decision. The measurement itself (8-9s) argues the direct-cost leg of the doctrine was never the binding constraint.

---

## 5. Production episode correlates (tonight, 2026-11-30)

- **Heartbeat wake rescue (A1-phase-2b lineage):** the bounded-heartbeat doctrine exists because seats cannot self-perpetuate — turn-end without a continuation source is a stall seed. Correlate: the reload-lifecycle question has the same shape — continuity after interruption is never automatic, it is machinery plus discipline. The heartbeat firings that rescue idle seats are the operational analog of resume-reinjection: both are *external continuity injections* into a process that cannot continue itself.
- **Confabulation cascade + correction (2026-11-29, KI-13 second instance):** the Lead confabulated `slp_merge_queue_enqueue`, misdiagnosed the tool-not-found as KI-30 binding mortality, and built an accepted incident narrative on it — with the discriminator (`slp_desk_status` green throughout) visible in real time. Direct correlate for KI-17 recalibration: the same failure surface (tool-not-found post-reload) is exactly where confabulation, orphaning, and binding mortality are indistinguishable without disciplined probing — the probe discipline in §3 is the correction.
- **Compaction-continuation succession cycles (this session):** this very spike was executed across compaction boundaries via external state banking (`C:\slp-tmp\A3P1-STATE.md`) — the session's continuity was reconstructed, never automatic. The pattern generalizes the KI-17 lesson one level up: **every continuity mechanism in this system — resume re-injection, heartbeat wake, compaction banking — is explicit machinery compensating for the absence of intrinsic persistence.** Corollary worth carrying: continuity claims should always be tested end-to-end rather than inferred from architecture, because the platform's documented contract and its delivered behavior demonstrably diverge.

---

## 6. Honest unknowns (mandatory section)

- **U1 — invocation transport hang mechanism.** slp_* tool invocation hangs in the disposable environment pre-reload with a healthy plugin, while listing works and production invocation works. Same daemon version both sides. Mechanism undetermined; prime suspect is the scrubbed daemon env interacting with the ACP bridge, but no direct evidence discriminates.
- **U2 — resume-path binding behavior.** Neither idle-resume nor closed-resume cells could execute — the environment kills resume itself (`Session not found`). Whether resume re-injects in 0.17.4 generally (not just in the one production watcher experiment) remains evidenced-but-thin.
- **U3 — docs-vs-0.17.4 divergence point.** The docs may describe a newer platform than 0.17.4, or the documented machinery may exist-but-fail in 0.17.4. No version dating on the docs; the daemon's changelog not consulted in this spike. The single strongest evidence that the contract is undelivered in production: resume restoration was *needed* at all.
- **U4 — RESOLVED within this spike's evidence:** the devin CLI's inventory reflects live daemon state — two `mcp_list_tools` calls within one process lifetime returned different content exactly across the reload boundary, which a spawn-time cache cannot produce.
- **U5 — production reproduction.** Everything in §2 is disposable-daemon evidence. Production reloads tonight were zero (evidence-only constraint) — no production-fresh matrix cell exists. The 2026-11-27/28 production incidents remain the only production data points.
- **U6 — the 45ms coincidence.** The baseline invoke's retirement exactly 45ms after plugin-ready is suggestive of platform lifecycle processing but is a single sample with no mechanism attached.

---

## Appendix — experiment artifacts

- Capture bundle: `C:\slp-tmp\a3p1-capture.json` (verbatim timeline excerpts, statuses, messages); experiment scripts `C:\slp-tmp\a3p1-*.mjs`/`.cjs`; bank `C:\slp-tmp\A3P1-STATE.md`.
- Docs verbatim region archived at `C:\slp-tmp\a3p1-docs-region.txt`; KI-17 entry verbatim at `C:\slp-tmp\a3p1-ki17-verbatim.txt`.
- Daemon ids: listen 127.0.0.1:60846, version 0.17.4, temp root `C:\slp-tmp\a3p1-e2e` (destroyed at stop per harness semantics).
