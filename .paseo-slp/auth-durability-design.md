# Auth-durability design for the grok family — C-phase-0 decision-ready analysis

**Assignment:** `assignment-45f4b535-f5bc-4123-9366-785d24967ced` · **Date:** 2026-12-01 · **Evidence base:** grok-validation-evidence.md (B3P3, auth-death three layers), spike-b3-grok-native-posture.md (U1), capability-gap-95536a1a (copy-on-activate disqualified), grok 2.0.5 shipped docs (`02-authentication.md` verbatim), read-only local probes. **Zero live-auth dependency: no logins, no copying, no production mutations.**

---

## 0. The recommendation up front

**Adopt static-key auth as the durable mechanism — per-model `api_key` (or `XAI_API_KEY` fallback) — and retire auth.json copying entirely.** This is grok's docs-sanctioned automation path ("For CI/CD, automation, or environments without browser access" — L46), it sits at the *top* of the documented auth precedence, it has zero refresh tokens and therefore zero rotation races by construction, and it requires exactly one Human action (mint a key at console.x.ai, distribute it once). The OIDC browser session remains the operator's personal interactive path; seat infrastructure should never depend on it again. Migration steps in §5; coexistence test matrix in §3; honest unknowns in §6.

## 1. The decisive documented facts (verbatim, `02-authentication.md` 2.0.5)

**Auth precedence (L307–321):** credentials resolve per request, highest to lowest: **(1) per-model `api_key` or `env_key` under `[model.<name>]` — "Wins whenever present"**; (2) active session token (browser/OIDC/external-provider, stored in `~/.grok/auth.json`); (3) `XAI_API_KEY` — "fallback when no session token is active." During a session the active method handles all mid-session refreshes.

**API key path (L44–53):** `export XAI_API_KEY="xai-..."` — explicitly intended "for CI/CD, automation, or environments without browser access." Caveat verbatim: "If you have already signed in interactively, the stored session token takes precedence" — key-as-fallback only unless no session exists.

**Refresh mechanics (L281–297):** proactive refresh ~5 minutes before expiry (tunable `GROK_AUTH_EARLY_INVALIDATION_SECS`, default 300), refresh-on-401 retry, silent OIDC refresh when a refresh_token exists.

**Hot reload (L301–303):** external `auth.json` writes are picked up automatically — the multi-process coordination primitive.

**The docs' own warning (L22):** "Do not copy `auth.json` … into shared directories" — the room's copy-on-activate pattern is a documented anti-pattern, not merely an empirically fragile one.

**External auth provider (L104–182):** a configured `auth_provider_command` binary whose stdout emits token JSON (with optional refresh_token); re-run ~5 minutes before expiry — automation-native delegated auth, takes precedence over all other login flows (L317).

## 2. The three options analyzed

### (a) Independent per-home logins — viable but operationally poor

Each role home gets its own interactive login, its own refresh lineage, no sharing — races impossible by construction. Costs: N independent interactive logins to establish (device-code per home), N independent decay schedules to monitor, and every operator-password/IdP reset invalidates N lineages separately. The coexistence question — can multiple concurrent independent x.ai sessions even exist per account — is genuinely undocumented; the test matrix in §3 answers it in minutes post-re-login. Even if coexistence works, this option prices as N-times the operational surface for a benefit static keys deliver for free. **Verdict: fallback option only.**

### (b) Gateway-keyed auth — correct shape, currently dead infrastructure, and a mistaken diagnosis corrected

Two distinct sub-shapes, both leverage precedence-rule-1 (per-model `api_key` wins whenever present):

- **(b1) Direct static key** — x.ai API key set as per-model `api_key`/`env_key` or `XAI_API_KEY`. Zero moving parts, no gateway dependency. This is the recommended core (§0).
- **(b2) Gateway-routed** — the existing `omniroute` pattern: per-model `api_key` pointing at a local gateway that holds upstream keys. Decouples seats from x.ai entirely, but adds a service to operate.

**Layer-3 diagnosis (acceptance-critical).** The B3P3 layer-3 blockage — background-service wait, 150s silence — was **not auth-caused**, because precedence-rule-1 means omniroute-routed inference never consults OIDC state at all. Read-only probes this tranche establish the actual causes as a two-layer infrastructure failure: (i) **nothing listens on 127.0.0.1:20128** (connection refused; netstat confirms no listener) — the gateway is simply down; (ii) the installation is **months-stale**: omniroute storage last written 2026-09-16, 9router catalog 2026-10-06 — the gateway layer has not been the fleet's live inference path for over two months. The grok CLI's own background-service wait is a *separate* defect layered on top (never reached the gateway at all; cause undiagnosed — see §6).

**Fleet-level significance (supervisor-scoped question):** if omniroute/9router was *intended* as the auth-bypass for the whole fleet, that intention has been silently non-functional for months — meaning every seat family currently runs on direct provider auth, and there is no evidence the gateway path ever carried production load recently. Reviving it is a separate operational decision with its own cost center; it is not a prerequisite for grok auth durability under (b1). **Verdict: (b1) recommended; (b2) optional orthogonal infrastructure decision, not blocking.**

### (c) Rotation-aware periodic re-copying — disqualified by race arithmetic, burden of proof unmet

The arithmetic is structural, not probabilistic. Observed access-token lifetime: 6h (11:46Z→17:46Z empirical). With plausibly single-use rotating refresh tokens, each copy is an independent refresh lineage; the first lineage to refresh invalidates every other lineage's stored refresh token. N copies therefore have a half-life of one refresh cycle, not N independent lifetimes — and the empirically observed death was total within ≤13h even before the fleet scaled. "Rotation-aware timing" cannot fix this: the race is not schedulable because refresh timing is driven by token expiry ( issuer-controlled ) plus 401-retry events (load-dependent), neither of which the room controls. Re-copying after death is useless because nothing live exists to copy (B3P3 §2). Even in the best case the mechanism requires a recurring Human-adjacent copy ritual every few hours forever. **Verdict: operational debt by construction; rejected as durable design. The burden of proof on any advocate is to demonstrate issuer-side multi-lineage refresh coexistence — no evidence for that exists anywhere in the docs.**

### The fourth shape — shared-auth-home — honest assessment

One `GROK_HOME` shared by all seats (no copying, one lineage). The race arithmetic inverts versus copies: even if two concurrent processes race a refresh write, there is only one lineage — the last writer wins, and all processes hot-reload the winner (documented L301–303). Self-healing rather than self-destructing. Cost: the home is a single point of failure and a single blast radius (one corrupted write affects all seats); concurrent-write corruption tolerance is undocumented; session/conversation state also shares the home (seat isolation weakens — state collision surface unassessed). **Verdict: viable secondary mechanism where session-token features are needed; inferior to static keys on blast-radius and isolation grounds, superior to copies on every axis.**

## 3. Coexistence TEST MATRIX — executable in minutes post-re-login

Purpose: answer the questions that determine final mechanism selection with empirical rather than documented evidence. All cells use `grok usage` (zero-inference, authenticated control-plane read) as the probe unless noted. Total cost: minutes, zero inference tokens except cell T5.

| Cell | Setup | Probe | Decision rule | Cost |
|---|---|---|---|---|
| T1 — re-login health | Human completes `grok login` in main home | `grok usage` exit 0? | exit 0 = lineage live; anything else = re-login incomplete, stop | 1 min |
| T2 — concurrent independent login coexistence | second home (`GROK_HOME` scratch), device-code login there | `grok usage` in BOTH homes, then again after 10 min | both exit 0 at both probes = coexistence confirmed, option (a) mechanically viable; either home failing = coexistence refuted, option (a) dead | 5 min |
| T3 — API-key precedence | `XAI_API_KEY` set in env of a scratch shell, main home | `grok usage` with env key | exit 0 = key path live end-to-end; then unset and compare | 1 min |
| T4 — key-vs-session interaction | T3 with a *dead* session token present in the test home | `grok usage` | exit 0 = dead session does not shadow the key (precedence benign); failure = seats must carry key-only homes with no auth.json, a design constraint | 2 min |
| T5 — static-key inference | per-model `api_key` on a scratch config, no auth.json | `grok -p "reply ok" --model <keyed-model>` single inference | response = full static-key path validated incl. inference; auth error = control-plane-only validity, design adjusts | 1 inference, trivial |
| T6 — shared-home concurrency | two concurrent `grok usage` processes, same `GROK_HOME` scratch | both exit 0, auth.json mtime stability | stable = hot-reload coordination works as documented; corruption/instability = shared-home disqualifying evidence | 3 min |
| T7 — ACP transport smoke | after T3/T4 pass: create ONE loose grok agent in production via plain provider with env-keyed config | creation succeeds + `curl.exe --version` executes unpended (the original E1) | the blocked validation unblocks — hands off to the B3 validation tranche proper | 5 min |

Decision cascade: T1 gates everything. T3+T4+T5 passing selects static-key as primary regardless of T2/T6. T2 is only decision-relevant if static keys fail. T6 only if session-dependent features ever become load-bearing.

## 4. Why static keys win — the comparison table

| Axis | static per-model/api key (b1) | per-home logins (a) | shared-auth-home | periodic re-copying (c) |
|---|---|---|---|---|
| Rotation races | none exist — no refresh tokens | none (independent lineages) | self-healing single lineage | self-destructing N lineages |
| Human actions to establish | 1 (mint + distribute key) | N interactive logins | 1 login + env reconfig | recurring forever |
| Decay schedule | none (static until revoked) | N independent | single lineage | ≤13h empirical |
| Docs sanction | explicit CI/CD path L46 | silent (T2 tests it) | silent; hot-reload implies tolerance | explicit anti-pattern warning L22 |
| Blast radius | key revocation = fleet-wide (mitigable: re-mint) | per-home | single home corruption | recurring total death |
| Seat isolation | full (env/config only) | full | weakened (shared state) | full but dead |
| Precedence position | top — wins whenever present | middle | middle | middle |

## 5. Migration steps when re-login happens (exactly specified)

1. **Human mints an x.ai API key** at console.x.ai (one minute; browser). Key handling: written only into provider/home config files, never into any artifact, transcript, or repo — the room's redaction doctrine applies at rest.
2. **Configure static-key auth in each grok role home**: either `XAI_API_KEY` in the provider definition's env block (preferred — no config-file secret, rides the daemon's existing env-injection plumbing verified in B3P1), or per-model `api_key`/`env_key` under `[model.<name>]`. Provider-config edit requires daemon restart — batch with the re-login window.
3. **Purge dead auth.json material from role homes** (it is inert but shadow-risk per T4's outcome — execute T4 first; if benign, purging is hygiene rather than necessity).
4. **Run test matrix T1–T7** (minutes; T7 is the validation handoff trigger).
5. **Do NOT copy the refreshed auth.json anywhere.** Copy-on-activate ends here. The interactive re-login the Human performs serves the operator's personal interactive use; seats never depend on it.
6. **Update the room doctrine**: the human-needed item `human-needed-8e8b3990` resolves not as "re-login to fix seats" but as "mint key to fix seats" — the re-login proper is optional for the room (needed only for T1-gated matrix completeness and the operator's own use).
7. Optional, separate decision: revive or formally retire the omniroute/9router gateway layer — but not as a dependency of the above.

## 6. Honest unknowns

- **Concurrent independent-login coexistence** (T2's question) — undocumented either way.
- **Dead-session-shadowing behavior** (T4) — precedence docs say "active" session token; whether a dead-but-present token still shadows the key is untested.
- **The grok CLI background-service wait defect** — never diagnosed (no read-only surface into it found; possibly Windows leader-socket semantics — `--leader-socket` exists as an override flag, untested). Even with perfect auth this may block `agent stdio` operation — T7 tests it end-to-end.
- **Whether x.ai API keys carry usage-tier/rate differences** versus session auth — no docs evidence read.
- **Whether `agent stdio` sessions honor per-model `api_key` exactly as print-mode does** — precedence is documented per-request; transport-specific deviation is conceivable, T5/T7 cover it.
- **OmniRoute's original intended role** in the fleet (the supervisor's question) — the installation predates this analysis; its months-stale state is fact, its intended role is operator knowledge.

## 7. Evidence inventory

| Artifact | Location |
|---|---|
| Auth death three layers + copy-decay evidence | `.paseo-slp/grok-validation-evidence.md` |
| U1 analysis, auth precedence initial evidence | `.paseo-slp/spike-b3-grok-native-posture.md` |
| Auth docs verbatim sections (L44–53, L281–321, L22) | shipped `docs/user-guide/02-authentication.md` in role home — quoted §1 |
| Gateway probes (netstat, connection-refused, staleness mtimes, install structure) | side-channel captures `C:\slp-tmp\cp0-*` + session bank `C:\slp-tmp\CP0-STATE.md` |
| Grok Bot.exe clarification (unrelated Electron app) | same side channel |
