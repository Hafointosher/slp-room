# Grok zero-click validation evidence — B3-phase-3 (E1–E3)

**Assignment:** `assignment-71de533c-75ad-4f1a-9fc9-23a96f092ceb` · **Date:** 2026-12-01 · **Design authority:** `.paseo-slp/grok-validation-escalation.md` @ a584778
**Outcome class: BLOCKED-BEFORE-POSTURE — total auth blockage, three independent layers, family-wide.** E1 never reached creation; the posture question is untouched by this tranche, but the blockage itself is decisive evidence about the grok family's production operability and resolves U1's remaining core.

---

## 0. Verdicts up front

| Question | Verdict | Strength |
|---|---|---|
| Can the E1–E3 validation run in current production state? | **NO — total blockage.** No grok agent can be created by any provider; no grok CLI inference or control-plane call works in any home. | Decisive, verbatim, three independent layers |
| Is the blockage posture-related? | **NO — it is auth-layer, strictly below posture.** The permission system was never reached; nothing in this tranche bears on U2/U7 either way. | Decisive |
| Is the grok family operable in production right now? | **NO — auth-dead family-wide** until interactive re-login. Human-needed declared (`human-needed-8e8b3990-b13c-48e1-84f8-4b43f434212c`). | Decisive, both homes tested verbatim |
| U1 (why did B2's auth replication fail)? | **Substantially resolved: copied auth dies completely within at most ~13 hours** (rotation or expiry — mechanism between the two still open, operational conclusion decisive). The disposable-harness replication path is fundamentally fragile by construction. | Strong-negative plus operational-decisive |
| The escalation doc's core premise | **Refuted in practice for the current state**: production-adjacent validation "never copies auth material at all" — but production's own auth was already dead, so the premise's advantage is moot until re-login. Either way validation requires fresh auth first. | Decisive for current state |

## 1. The three-layer blockage — verbatim evidence

**Layer 1 — daemon creation (the E1 vehicle itself).** `paseo run --provider grok --cwd <scratch> --no-wait` → exit 1, verbatim: `Error: Failed to create agent: Authentication required`. The plain grok provider (verified in production config as `extends acp`, command `[grok,agent,stdio]`, no env — matching the assignment's verified facts) cannot create. Incidental CLI defect noted: the same command with `--json` exits 0 printing only the daemon version string — the error is swallowed entirely, a silent-failure surface worth an upstream note.

**Layer 2 — control-plane.** `grok usage` (authenticated API read, zero inference cost) → exit 1, verbatim: `Error: Not signed in. To authenticate without a browser, run: grok login --device-code`. Identical verbatim result in **both** the main `~/.grok` home and the peer role home (`GROK_HOME`-redirected) — the blockage is uniform across the family, not home-specific. `auth.json` mtime unchanged before/after — no refresh was even attempted-and-written.

**Layer 3 — direct inference through the local-gateway model.** `grok -p "…" --model omniroute` (the room's own local-gateway routing, which in principle bypasses x.ai inference auth) never reaches execution: the CLI waits on its background service (`still waiting for Grok's background service to start` at 5s/20s), silent past a 150-second kill. Even the gateway path is non-functional in the current state.

## 2. Structural auth facts (no credential values, shapes only)

- `~/.grok/auth.json` exists; the single auth entry carries `expires_at` **2026-11-30T17:46:49Z** — expired ~7 hours before the experiment window — plus a refresh token (len 86, redacted), OIDC issuer/client metadata, and `create_time` 2026-11-30T11:46:49Z.
- Main-home and peer-role-home `auth.json` mtimes are **identical to the millisecond** (2026-11-30T11:46:49.753Z) — the copy moment. No refresh has been written in *either* home since. If auto-refresh-on-use worked anywhere, the mtimes would have diverged.
- Interpretation boundary: whether the refresh tokens died of single-use rotation (another consumer refreshed first) or simple expiry cannot be distinguished from outside — but both produce the same operational fact: **the copied auth material is dead everywhere, and re-copying cannot help because there is nothing live to copy.**

## 3. Independently confirmed premise facts

- `permission_mode = "always-approve"` is verbatim-present in the main home's `config.toml` `[ui]` section — the Lead's verified fact independently confirmed structurally this tranche. The U2 cell remains correctly constructed; it simply cannot run while auth is dead.
- `[ui] yolo = false` coexists with the always-approve mode in the same file (the U5 interaction question from B3P1 remains open and now more relevant — if re-login revives the family, U5 should be resolved before relying on the config plane).
- The only custom model in main config is `omniroute` → local gateway `127.0.0.1:20128` (api_key redacted); no `[models] default` line in the read region, so default model resolution likely targets x.ai-routed models — consistent with creation-time auth sensitivity.

## 4. What this means for the program — honest assessment

1. **The validation experiment is correctly designed but currently unexecutable.** Every layer of the grok stack in production is auth-dead. Re-login is a Human action (`grok login` with browser, or `--device-code` headless) — declared via the desk.
2. **Re-login alone does not durably fix the room's grok family.** The role homes run on *copies* of the main auth; the copy-decay cycle (this tranche's evidence: dead within ≤13h of copying) means seat auth dies on every rotation. Structural options for the Lead/Human: (a) independent interactive login per role home (each home its own refresh chain — does grok support concurrent independent sessions? unknown), (b) a gateway-keyed auth path that bypasses x.ai OIDC for inference entirely (the omniroute direction — but layer 3 shows even that path is currently non-functional, cause undiagnosed), (c) accepting periodic re-copying as an operational cost with rotation-aware timing.
3. **U2/U7 remain exactly as open as before this tranche** — nothing here bears on them. The E1–E3 design stands ready; execution is purely auth-gated.
4. **The escalation doc's hazard-inversion argument survives** (production-adjacent does avoid copy-race creation) — but its implicit premise that production auth is live did not hold. Future validation planning should verify auth liveness (`grok usage` exit 0) as a precondition gate before any tranche is dispatched.

## 5. Cleanup evidence (acceptance-critical)

- **Zero agents created** — the only creation attempt failed before creation; `paseo ls --json` confirms no probe agents exist (23 agents, all pre-existing room/infrastructure seats, zero plain-grok entries, zero scratch-cwd entries).
- **Zero production mutations** — no config files touched in any home; the only writes were inside the scratch tree and the untracked side channel. Role homes untouched, daemon untouched, repos untouched.
- **Scratch tree destroyed** after evidence capture (see side-channel reference); the project-plane `.grok/config.toml` test rules never influenced anything because no session ever started.
- Token cost of the tranche: zero inference tokens — no inference ever executed.

## 6. Honest unknowns carried

- Rotation-vs-expiry mechanism inside the refresh-token death (operationally moot, scientifically open).
- Why the background-service wait blocks even local-gateway inference (undiagnosed — possibly service-auth-dependent, possibly environmental; the 150s silence may also be a Windows service-start defect worth its own upstream note).
- Whether independent per-home interactive logins can coexist (untested — requires re-login first).
- U2, U4, U5, U7 — untouched by this tranche, exactly as open as before.

## 7. Evidence inventory

| Artifact | Location |
|---|---|
| Verbatim command captures (creation error, both usage errors, inference-wait log, doctor/inspect dumps) | untracked side channel `C:\slp-tmp\b3p3-*.txt` + session bank `C:\slp-tmp\B3P3-STATE.md` |
| Human-needed declaration | desk `human-needed-8e8b3990-b13c-48e1-84f8-4b43f434212c` |
| Escalation design doc | `.paseo-slp/grok-validation-escalation.md` @ a584778 |
| Posture resolution table v1 (U2 design this experiment implements) | `.paseo-slp/posture-resolution-v1.md` |
