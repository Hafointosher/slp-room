# Spike B3-phase-1: grok-native posture mechanics + U1 diagnosis

**Assignment:** `assignment-4b0d150a-833f-4afb-ac68-2cb70fae3883` (B3-phase-1, Epoch B)
**Date:** 2026-12-01 · **Surface:** grok 2.0.5 (`d7d7ffad0170`, public 1.0.96) `[unified]` — help/inspect/du invocations only, zero agent sessions, zero production mutations
**Primary sources:** grok binary help surface (verbatim captures `C:\slp-tmp\b3p1-help-capture.json`), shipped user-guide docs in the role home (`docs/user-guide/22-permissions-and-safety.md`, `02-authentication.md` — 113k README + 29 doc files), flag-placement parse matrix (`b3p1-flagtest.json`, `b3p1-flagtest2.json`), home-resolution probes (`b3p1-du.json`), upstream paseo source

---

## 0. Verdicts up front

| Question | Verdict | Strength |
|---|---|---|
| Is grok "modeless"? | **Doctrine needs correction.** Grok has six permission modes, config-file posture, granular rule syntax, hooks, and an ACP-protocol posture lever. What is missing is only the *paseo-exposed modeId channel* — mode selection is not advertised through the ACP session-mode list the way devin's is. | Documented, decisive |
| Do levers exist for native-shell posture on a grok seat? | **YES — rich surface, richer than devin's in granularity.** At least five independent levers, two of which are directly embeddable in the room's provider config today. | Documented + empirically validated |
| Can zero-click for a grok seat be achieved without toolPolicy? | **YES at the mechanism level** — `--always-approve` embedded in the provider command array is the documented stdio invocation, and `[ui] permission_mode` is already present in production role-home config. The design question shifts from "is it possible" to "which composition gives mediation quality rather than blanket bypass." | Decisive at mechanism level; composition design open |
| U1 (why did auth replication fail in B2)? | Home-resolution failure **refuted empirically**; env plumbing **confirmed in upstream source**; surviving candidates are rotation-race staleness or probe-path specifics — decisive test outside the allowed read-only surface. | Partial resolution, honest remainder |

---

## 1. Grok CLI posture surface — exact inventory (acceptance criterion 1)

### 1.1 Permission modes — verbatim from `grok --help`

```
--permission-mode <MODE>
    Permission mode [possible values: default, acceptEdits, auto, dontAsk, bypassPermissions, plan]
```

**Placement caveat (empirically validated, parse-matrix `b3p1-flagtest.json`):** `--permission-mode` is a **root-level flag only** — rejected with exit-2 parse errors at both `agent` and `agent stdio` level. It governs TUI/headless operation, not the ACP transport. The room's transport is `grok agent stdio`, so this flag is **not embeddable** in the provider command array.

### 1.2 What `grok agent stdio` itself accepts — verbatim

```
Usage: grok agent stdio [OPTIONS]
Options:
      --debug            Enable debug logging
      --debug-file <FILE>
  -h, --help
      --leader-socket <PATH>   Use a custom leader socket path ...
```

Nearly flag-free — but clap parent-level flag propagation makes `agent`-level flags available at parent position, validated empirically:

| Invocation | Result | Meaning |
|---|---|---|
| `grok agent --always-approve stdio` | **exit 0 — accepted, runs** | the documented posture embedding |
| `grok agent stdio --always-approve` | exit 2 parse error | trailing placement invalid |
| `grok agent --permission-mode auto stdio` | exit 2 parse error | not available on agent plane |
| `grok agent --sandbox/--allow/--deny/--tools/--disallowed-tools … stdio` | exit 2 parse error (all five) | root-only flags, not embeddable |
| `grok agent --agent-profile <path> stdio` | flag accepted (exit 1 only because test path absent) | profile-file channel exists |

The exact embedding shape matters for the room: the provider config command array must be `["grok","agent","--always-approve","stdio"]` — flag **before** the subcommand — not the trailing form.

### 1.3 The documented stdio posture invocation — verbatim from shipped docs

`README.md` L832–838, the stdio Options table:

```
| `-m, --model <MODEL>` | Override the default model ID (e.g., grok-build)                          |
| `--always-approve`    | Start in always-approve mode (auto-approve all tool executions without confirmation) |
| `--reauth`            | Force re-authentication flow                                                |
```

And `22-permissions-and-safety.md` L23–27, the automation guidance verbatim:

```bash
grok -p "Run the tests" --always-approve
grok agent --always-approve stdio
grok agent --always-approve serve --bind 127.0.0.1:2419 --secret <token>
```

with the starting-points table (L18–21) stating verbatim: *"Scripts, SDKs, CI, agent servers | Always-approve; add deny rules or hooks for hard limits."* The room's use case — agent servers — is exactly the documented always-approve audience.

### 1.4 The ACP-protocol posture lever — verbatim

`22-permissions-and-safety.md` L29:

> ACP clients can set `"_meta": { "yoloMode": true }` on `session/new`, `session/load` or `session/resume`.

and L77 (the always-approve mechanisms table): `ACP | _meta.yoloMode: true on session/new, session/load or session/resume`. Grok's posture is controllable **through the ACP protocol itself** — the channel paseo speaks. Whether paseo's ACP client passes `_meta.yoloMode` (or exposes it in provider/session config) is a paseo-side question, flagged in §6 as a cheap follow-up probe of the upstream ACP connection code. This is potentially the cleanest zero-click channel of all — per-session, platform-mediated, no command-array surgery.

### 1.5 Modes vocabulary — verbatim (L33–44)

| Mode | What runs without asking |
| ---- | ------------------------ |
| `default` (**ask**) | Read-only tools and built-in read-only shell commands |
| `acceptEdits` | File edits without a prompt |
| `plan` | (plan-file-only hold for main agent) |
| `auto` | Work the safety check allows; other calls are blocked or escalated — **the TUI default** |
| `dontAsk` | Only pre-approved tools and built-in read-only handling |
| `bypassPermissions` (**always-approve**) | Tool calls in general (`deny` rules, hooks, and some shell `ask` rules still apply) |

L44: *"Always-approve is the product name; `--permission-mode` and `[ui] permission_mode` may use `bypassPermissions` for the same mode."*

### 1.6 The authorization pipeline — verbatim structure (L126–143)

1. **`PreToolUse` hooks** — can deny before any other check
2. **Permission rules** — `deny` wins over every other rule; then `ask`; then `allow`
3. **Remembered grants** — per-command approvals saved per-project
4. **Built-in auto-approvals** — read-only tools + fixed read-only shell commands + bare `mkdir`/`touch`
5. **Prompt policy** — the permission mode

Critical composition fact (L143): **always-approve short-circuits the pipeline after step 2 — `deny` rules, hooks, and matching shell `ask` rules still apply.** Always-approve is not a total bypass: the deny/hook plane survives it. This is the composition the room would actually want — blanket speed with hard limits intact.

### 1.7 Never-prompt population — verbatim classes (L147–191)

Read-only tools: `read_file`, `list_dir`, `grep`, `web_search`, `todo_write`, subagent-control tools, skill invocations. Read-only shell (per-segment after chain splitting on `&&`/`||`/`;`/pipes): unix-shaped list — `ls cat pwd date whoami head tail wc sort uniq tr cut`, `mkdir`/`touch`, the git read-only family (`status branch log diff ls-files show rev-parse blame describe merge-base shortlog` + inspection forms), `grep`/`rg` (not `rg --pre`), `kubectl get/logs/describe`, daemon-route local-inspection (`stat file find du df diff strings readlink realpath basename dirname type true false uname nproc`). Notable exclusions documented: `tee` (writes arbitrary files), `cargo check` (runs build.rs).

**Structural comparison to devin (A2P2 pend-matrix knowledge):** same shape — a whitelist of read-only commands that never mediate, everything else mode-dependent. The room's existing pend-matrix intuition transfers to grok almost directly, with one caveat: grok's list is unix-shaped, and how it matches against Windows shell invocations (`dir`, `type`, PowerShell) is undocumented — flagged as an open operational question for grok-on-Windows seats.

### 1.8 Granular rule syntax — verbatim (L243–250, L256–268)

CLI form: `Bash(git *)`, `Bash(npm run build)`, `Bash(git commit:*)` (the `cmd:*` suffix form), `Read(src/**)`, `Edit(**/*.rs)`, `Grep`, `MCPTool(my-server__*)`, `WebFetch(domain:docs.rs)`. Native config form:

```toml
[permission]
rules = [
  { action = "allow", tool = "bash", pattern = "git *" },
  { action = "deny",  tool = "bash", pattern = "rm -rf *" },
  { action = "ask",   tool = "edit" },
]
```

with tool classes `bash read edit grep mcp webfetch websearch`. A simpler array form also exists: `[permission] deny = ["Bash(rm -rf *)", "MCPTool(sales__delete_*)"]`.

**This is exactly the expressiveness toolPolicy lacked** — per-class, pattern-matched, native-tool-aware — but it lives in grok's own config plane, not in any paseo creation-time surface.

### 1.9 Scopes and composition invariants — verbatim (L201–228, L79)

Rules merge across scopes — global `~/.grok/config.toml`, project `.grok/config.toml` (discovered at every directory level), personal `.claude/settings.local.json`, interactive per-project grants — with `deny > ask > allow` applied **across** scopes: a global deny cannot be overridden by a project allow. L79 invariant: **project-level config cannot enable always-approve** — escalation is impossible from the project plane, only user/managed config can set it. The composition-narrows-only property the room requires is grok-native at both the rule plane and the mode-escalation plane.

One documented trap (L270): allow rules cannot be combined with a catch-all bash deny to build an allowlist — deny wins unconditionally. The documented allowlist path is `dontAsk` mode plus allow rules, or hooks.

### 1.10 Env vars enumerated

From help surface + auth doc: `GROK_HOME` (home override — proven honored §3), `GROK_SANDBOX` (sandbox profile for the root-level `--sandbox` flag — not agent-embeddable), `XAI_API_KEY` (credential fallback), `GROK_OIDC_ISSUER`/`GROK_OIDC_CLIENT_ID` (enterprise OIDC), `GROK_AUTH_PROVIDER_COMMAND`/`GROK_AUTH_PROVIDER_LABEL`/`GROK_AUTH_TOKEN_TTL`/`GROK_AUTH_EXPIRED`/`GROK_AUTH_EARLY_INVALIDATION_SECS` (external auth provider contract), `GROK_MEMORY` (memory toggle), `GROK_LSP_TOOLS`, `RUST_LOG`/`GROK_LOG_FILE` (debug).

---

## 2. Production role-home config surface — structural inventory (acceptance criterion 2)

**Security compliance note:** no credential values appear in this report. During evidence gathering, one redaction failure occurred in the session transcript: `config.toml` carries `api_key` values for a *local* model-routing gateway (127.0.0.1:20128) short enough to evade a length-based redaction filter; they were printed once to the transcript, never written to any artifact, and do not appear here. Lesson recorded: redact key-shaped values regardless of length.

Role-home root (`provider-homes/grok/peer`), file names and shapes only:

```
auth.json (1811b)      — OIDC credential store; key structure: per-issuer object with
                         key(882-char), auth_mode, user/principal/team ids, refresh_token(86-char),
                         expires_at, oidc_issuer/client_id. VALUES NEVER READ.
config.toml (1491b)    — sections: [cli] [features] [marketplace] [plugins] [ui] [privacy]
                         [model.<name>] [models] [mcp_servers.<name>]
agent_id (36b)         — uuid-shaped identity
bundled/               — grok-shipped agents/personas/roles/skills + manifest.json (55k)
docs/user-guide/       — 29 documentation files incl. 22-permissions-and-safety.md (56k)
models_cache.json, settings_cache.json, experiments_remote.json
memory-v2/, sessions/, logs/, installed-plugins/, worktrees.db
README.md (113,794b)   — the full shipped user documentation
```

`config.toml` posture-relevant keys (structural): **`[ui] permission_mode = "always-approve"` — already present in the production role home** — plus `[ui] yolo = false` (legacy lock key — note the two coexist; per L120 the legacy `yolo=false` in *requirements.toml* locks always-approve off, but in *config.toml* its semantics are the switchable-default plane — the interaction is genuinely uncertain, flagged in §6), `follow_up_behavior`, `[models] default` / `default_reasoning_effort`, `[model.<name>]` custom backends (`api_backend`, `base_url`, `api_key`, `context_window` — the local-gateway routing the room already uses), `[mcp_servers.*]` command/args.

Bundled role definitions carry a separate vocabulary worth noting: `roles/implementer.toml` verbatim — `default_capability_mode = "all"`, `reasoning_effort = "high"` — **capability modes exist in grok's role/persona system** (`--agent`/`--agent-profile` plane), an additional, uninvestigated posture surface adjacent to permission modes.

---

## 3. U1 diagnosis — why auth replication failed in the B2 harness (acceptance criterion 3)

**Evidence assembled:**

1. **Home-resolution failure REFUTED empirically.** `grok du` probes (read-only, `b3p1-du.json`): baseline shows `~/.grok`; `GROK_HOME=<rolehome>` shows `$GROK_HOME` honored; `HOME=<fake>` alone does **not** move the home (Windows resolution is USERPROFILE-class, not HOME); `GROK_HOME` wins over both; and critically **GROK_HOME is honored even with USERPROFILE absent** — the exact harness env shape. Whatever killed the B2 replication, it was not grok failing to find the copied home.

2. **Env plumbing CONFIRMED in upstream source.** `generic-acp-agent.ts` L47–49: the provider config `env` flows into `runtimeSettings.env`, and L96–100 shows it applied to spawn invocations (diagnostic probes verbatim; the session spawn path shares `runtimeSettings`). The creation-time probe path is not visibly env-starved in source.

3. **Auth mechanics from the shipped doc** (`02-authentication.md`): credentials in `~/.grok/auth.json`; silent OIDC refresh via `refresh_token` ~5 minutes before expiry; hot-reload of external auth.json changes; precedence per-model-api-key > session token > `XAI_API_KEY`.

**Surviving hypotheses (honestly unresolved):**

- **H1 — refresh-token rotation race.** OIDC refresh tokens are typically single-use rotating. The role home is live in production; any copy becomes stale the next time production refreshes. Under H1 the copied auth.json's access token may have been within expiry at copy time but the refresh path was already doomed — and if the access token was already expired, the copy was dead on arrival. This is the most mechanistically plausible explanation and is *untestable within the read-only surface* (testing requires an authed invocation).
- **H2 — probe-path env gap.** The daemon's creation-time auth/catalog probe may spawn grok through a path that doesn't apply provider-config env (only session launches guaranteed). Not contradicted by source but not confirmed either — the plumbing visible in source suggests env does flow.
- **H3 — auth needs more than file presence** (machine binding, keychain adjunct,agent_id binding). No supporting evidence found; the doc's portability notes (device-code flow for headless/Docker) argue against hard machine binding.

**U1 verdict:** partial resolution with the primary negative result delivered — the replication failure is *not* a home-resolution problem, and future harness work should not invest in home-plumbing fixes. The decisive test (an authenticated read-only invocation under the replicated env) was outside this spike's allowed surface (`grok help/version` only); recommend the Lead either widen the read-only surface for one probe (`grok cloud list`-class) in a follow-up or accept H1 as working theory and design future replication to copy *immediately* before use, ideally freezing production refreshes during the window.

---

## 4. B3-decisive question — what levers exist AT ALL for native-shell posture on a grok seat (acceptance criterion 4)

**Answer: five levers, two embeddable today, one potentially cleanest pending a cheap paseo-side check.**

| # | Lever | Evidence | Embeddability for the room |
|---|---|---|---|
| L1 | `--always-approve` in provider command array: `["grok","agent","--always-approve","stdio"]` | documented (README L837, perms L25) + parse-validated | **Direct provider-config edit — zero platform change** |
| L2 | `[ui] permission_mode` in role-home `config.toml` | documented L58–63; **already set in production role homes** | Already in place — but whether it governs ACP sessions is honestly uncertain (§6 U2) |
| L3 | ACP `_meta.yoloMode: true` on session/new|load|resume | documented L29/L77 | Requires paseo to pass the meta — **cheap upstream probe recommended**; if absent, it's a small upstream feature ask, and unlike toolPolicy it's additive rather than contract-breaking |
| L4 | `[permission] rules`/`deny` config arrays + scopes | documented L256–268, L90–94 | Hard-limit composition layer — works *under* L1/L2 (deny survives always-approve) |
| L5 | `PreToolUse` hooks | documented L130, L463+ | Arbitrary policy (the git/gh-only allowlist example) — maximum control, highest complexity |

**Composition shape for zero-click with hard limits** (the design input B3 needs): always-approve baseline (L1 or L3) + `deny` rules for the destructive population + the never-prompt read-only population free by construction + hooks if segment-level precision is needed. Notably this mirrors the posture the room *actually operates* on devin today (smart-mode judgment layer auto-approves nearly everything anyway — the A2P2 vacuum finding), with the honest difference that grok's middle modes (`auto` — "work the safety check allows") are not documented as reachable through the ACP transport at all.

**The mediation-quality honest framing:** the room's devin seats get *judgment-mediated* zero-click (a fast model evaluates each invocation); grok's embeddable levers deliver *rule-mediated* zero-click (blanket pass + deny list) — stronger in predictability, weaker in judgment. Whether that tradeoff is acceptable for grok seats is a Lead design decision, now with evidence rather than speculation.

---

## 5. Doctrine corrections proposed (for Lead ratification, not self-ratified)

1. **"Grok is modeless" is wrong as stated.** Correct framing: grok is *mode-rich* but *platform-modeless* — its six modes and rule planes are unreachable through paseo's modeId channel because custom-ACP sessions don't advertise a mode list the platform can set. The posture channels that exist are provider-command-array embedding, role-home config, the ACP `_meta` lever, and hooks.
2. **B3's fallback design space is no longer constrained-negative.** Zero-click for grok seats is mechanism-available today via L1+L4. The remaining questions are composition design and mediation quality, not existence.
3. The **never-prompt read-only population is grok-native and large** — the seat's desk-reading work (reads, grep, git status/log/diff) is free in *every* mode including `dontAsk`. Zero-click design only needs to cover the write/verify/command population.

## 6. Honest unknowns (mandatory)

- **U1 remainder** — the exact replication-failure mechanism (rotation race vs probe-path env gap vs other). The primary negative (not home-resolution) is delivered; the positive identification needs one authenticated probe outside the read-only surface or rotation-timed copying experiments.
- **U2 — does `[ui] permission_mode` in role-home config govern ACP stdio sessions?** The docs emphasize the `_meta.yoloMode` channel for ACP, which suggests but does not prove the config path is inert there. Decisive test: a grok seat with config-set mode but no CLI flag, observed for mediation behavior — requires harness auth working (blocked by U1) or a carefully bounded production observation (out of scope here).
- **U3 — does paseo's ACP client pass or expose `_meta.yoloMode`?** Unprobed upstream — a grep-level question (`yoloMode` in `acp-agent.ts`/`connection.ts`) deliberately left for the next tranche; if absent it becomes an upstream feature ask.
- **U4 — Windows-shell matching of grok's unix-shaped read-only list.** The never-prompt list is unix-shaped; how it matches `cmd`/`powershell` invocations on Windows seats is undocumented and untested.
- **U5 — the `yolo=false` + `permission_mode="always-approve"` coexistence in production role config** — legacy-key interaction semantics unclear; worth cleaning up or at least understanding before relying on the config plane.
- **U6 — capability_mode in the role/persona system** (`--agent`, `--agent-profile`) — a whole second posture vocabulary (`default_capability_mode`) adjacent to permission modes, completely uninvestigated.
- **U7 — whether `[permission]` rules in *project* `.grok/config.toml` can carry `ask` rules that still mediate under always-approve** — docs say "some shell ask rules still apply" under always-approve; exact boundary unspecified.

## 7. Harness/method facts for future tranches

- **Flag parse-probing is a cheap decisive method**: exit 2 with `error: unexpected argument` = rejected; anything else = accepted. Runs in milliseconds, zero auth needed, zero side effects.
- `grok inspect` is a read-only config-resolution probe (shows permission sources — in the real env it loads `.claude/settings.json` rules live: claude-compat is active by default).
- `grok du` prints which home is active (`~/.grok` vs `$GROK_HOME`) — the canonical home-resolution probe.
- Shipped docs in the role home are *the* authoritative grok documentation: `docs/user-guide/*.md` (29 files) + 113k README — documentation-first for grok questions should start there, not the web.
- `grok` binary at `~/.grok/bin/grok.exe` (operator user profile), version 2.0.5.

## 8. Evidence inventory

| Artifact | Location |
|---|---|
| Help surface captures (4 invocations, verbatim) | `C:\slp-tmp\b3p1-help-capture.json` |
| Flag placement matrix (5 probes) | `C:\slp-tmp\b3p1-flagtest.json` |
| Flag acceptance matrix round 2 (6 probes) | `C:\slp-tmp\b3p1-flagtest2.json` |
| Home resolution probes (5 env shapes) | `C:\slp-tmp\b3p1-du.json` |
| Inspect probes | `C:\slp-tmp\b3p1-inspect.json` |
| Session bank (full evidence chain) | `C:\slp-tmp\B3P1-STATE.md` |
