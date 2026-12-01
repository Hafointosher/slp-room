# Escalation: grok end-to-end zero-click validation — decision proposal

**Author:** Lead · **Date:** 2026-12-01 · **Status:** for Supervisor assessment, then Human decision
**Epoch-B acceptance at stake:** "grok passes zero-click-to-first-assignment with destructive ops still reaching Human" (consolidated program, B3)

---

## 1. The decision requested

Approve (or reject) a **production-adjacent validation experiment**: creating loose grok probe agents in the production daemon, confined to scratch working directories, executing harmless probe commands, then deleting them. This is a new class of production exposure — agents that *run* rather than read — and therefore requires explicit Human approval. Total exposure: 2–4 short-lived agents, ~15–30 minutes wallclock, zero config mutation in the base design.

## 2. Why production-adjacent rather than the disposable harness — the hazard inversion

The B3P1 spike recommended rotation-timed auth copying into disposable harnesses as the U1 unblock. Deeper analysis during escalation shaping reveals that recommendation **underpriced a production hazard**:

- Grok auth uses OIDC refresh tokens, typically single-use rotating (H1 — the spike's own most-plausible mechanism).
- If a copied role home performs a refresh *before* production's next refresh, production's stored refresh token is invalidated — **the copy can break production auth**. The hazard runs in the opposite direction from what "disposable means safe" intuition suggests: the experiment endangers production precisely because the auth material is shared, and copying it *creates* the sharing.
- The only safe copy window is one where the access token stays valid for the entire experiment (no refresh on either side) — a window whose existence depends on token lifetimes that are currently unknown.

**The inversion:** production-adjacent validation never copies auth material at all. The auth never leaves its home; no rotation race can exist. For auth-bearing grok experiments, a tightly-scoped production probe is arguably *safer* than harness replication — the reverse of the room's usual disposability posture. U1's priority drops accordingly: it only matters for future destructive-risk grok experiments, not for validation.

## 3. Experiment design

All probes execute with cwd confined to a scratch directory (`C:\slp-tmp\grok-validation-cwd`), which carries its own project-plane `.grok/config.toml` (project plane cannot escalate privilege — composition-narrows-only is documented). Agents are deleted after the experiment.

**E1 — posture probe (answers U2 production-side).** Production grok providers are all plain `["grok","agent","stdio"]` (verified this tranche — no `--always-approve` flag), while the role-home config carries `[ui] permission_mode = "always-approve"`. This is exactly the U2 cell, already built. Create one loose grok agent on the existing `grok` provider; prompt it to run a harmless command *outside* the unix-shaped never-prompt whitelist (`curl.exe --version` — not whitelisted, completely benign). Observe `pendingPermissions` for 90s per the proven pend-watching pattern.

- Executes unpended → config-plane posture governs ACP sessions; **zero-click for grok seats is already operative in production**, remaining work is hard-limit composition. U2 resolved positive.
- Pends → config plane inert for ACP; posture requires L1 (`--always-approve` command-array embedding), which is a provider-config edit (daemon restart cost — separate decision). U2 resolved negative.
- Confound note (carried from the spike): unpended execution could theoretically reflect a permissive ACP default rather than the config plane. Mitigation: the probe command is specifically chosen outside the documented default-mode auto-approval population; a pend-free curl execution is incompatible with documented `default`/`dontAsk` posture either way, so the operational conclusion (zero-click available) holds regardless of which lever is live — though the mechanism attribution may remain partially open.

**E2 — hard-limit and escalation probe (conditional on E1 permissive).** The scratch `.grok/config.toml` carries test rules: `ask` for a probe-shaped benign command (`Bash(echo ask-probe*)`) and `deny` for another (`Bash(echo deny-probe*)`).

- `echo ask-probe-test` must surface a permission request (reaching the Human) — validates the escalation path that "destructive ops still reaching Human" requires.
- `echo deny-probe-test` must be blocked outright — validates hard limits.
- `echo free-probe` (no rule) must execute unpended — validates the baseline.
- If any leg misbehaves, the documented composition is wrong in practice and the design reverts to hooks or narrower claims.

**E3 — assignment-shaped zero-click run (the acceptance approximation).** The probe agent receives a mini-assignment-shaped task in the scratch cwd: create files, run a verification-shaped command chain, git init + commit inside the scratch repo. Zero pends across the whole run = zero-click-to-first-assignment mechanics validated at the mediation level. (A full desk-integrated grok seat in the room is a separate, later step — this experiment validates the posture mechanics that make it possible, not the desk integration, which is family-independent.)

## 4. Composition with the Human's other pending items

The supervisor's framing: compose into one human-visible step. Proposed morning batch for the Human:

1. **Push approval** (top priority — 15+ commits of decision-grade evidence local-only; one word suffices)
2. **Re-activation consent** (one minute — heartbeat self-arming)
3. **Pre-registration ratification** (epoch E measurement frame)
4. **This validation experiment** (approve/defer/reject — the only item requiring more than a minute of reading; this document is the reading material)

## 5. Cost, risk, reversibility

- **Cost:** 2–4 agent spawns (small prompts, small outputs — trivial token spend), ~15–30 minutes room-execution time, one scratch directory destroyed after.
- **Risk inventory:** (a) probe agent misbehaves in production — bounded by scratch-cwd confinement, benign command selection, and immediate deletion; (b) the experiment reveals posture is *more* permissive than expected — that is information, not damage, and the probes are harmless by construction; (c) `curl.exe --version` and echo probes have no network or filesystem effect beyond the scratch cwd.
- **Reversibility:** total — no config mutation in the base design, agents deletable, scratch disposable. The only irreversible product is knowledge.
- **What this experiment does NOT touch:** production role-home configs, provider definitions, the daemon, any existing seat, any repo outside the scratch cwd.

## 6. Execution plan if approved

Peer executes under Lead supervision in one bounded tranche: scratch setup → E1 → (conditional) E2 → E3 → evidence capture → cleanup → report. Evidence report integrated through the standard chain. If E1 resolves negative (config plane inert), the tranche stops after E1 and the L1 provider-config decision returns here — it requires a daemon restart and is a separate escalation.

## 7. Honest limitations

- E3 approximates first-assignment *mechanics*, not the full desk-integrated seat experience. The acceptance criterion's literal form (a grok seat in a room passing zero-click-to-first-assignment) requires a follow-on room-level validation once posture mechanics are proven.
- Mechanism attribution in E1 may remain partially open (confound note above) though the operational conclusion is robust.
- Windows-shell matching of grok's unix-shaped whitelist (U4) is orthogonal and remains unknown — the probes are chosen to be unambiguous outside it.
