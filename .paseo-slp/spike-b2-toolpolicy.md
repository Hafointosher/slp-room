# Spike B-phase-1: toolPolicy creation-time preapproval — evidence base

**Assignment:** `assignment-e09ace09-40fa-4e1c-813f-88a878eec7b6` (B-phase-1, Epoch B long pole)
**Date:** 2026-11-30 / 2026-12-01 · **Platform:** Paseo 0.17.x disposable daemon (identical version line to production 0.17.4) + upstream source checkout (`slp-research/upstream-repos/getpaseo__paseo`)
**Harness:** `C:\slp-tmp\b2p1-e2e` (destroyed after capture) · matrix capture: `C:\slp-tmp\b2p1-matrix-result.json`, `b2p1-groktest-result.json`

---

## 0. Verdicts up front

| Question | Verdict | Strength |
|---|---|---|
| Can toolPolicy attach to a **devin** seat at creation? | **NO — creation-time hard rejection**, verbatim error captured | Empirical, decisive |
| Can toolPolicy attach to a **grok** seat at creation? | **NO** — same contract class as devin (custom ACP), same gate; empirically auth-blocked in harness but source-chain decisive | Source-decisive + corroborating empirical |
| Does the preapproval mechanism exist and discriminate? | YES — claude accepts the identical config devin rejects (positive control) | Empirical, decisive |
| R5 prior claim (entries must reference same-request mcpServers) | **CONFIRMED empirically**, verbatim errors | Empirical, decisive |
| **B3-decisive: can toolPolicy alone deliver zero-click-to-first-assignment for a modeless grok seat?** | **NO — dead at two independent levels**: (1) creation wall, (2) even hypothetically, the schema cannot express native-tool classes at all | Decisive |

---

## 1. Docs-first citations (acceptance criterion 1)

### 1.1 The schema — verbatim from installed platform types

`node_modules/@getpaseo/protocol/dist/messages.d.ts` L2399–2405 (creation-config zod schema, verbatim):

```
toolPolicy: z.ZodOptional<z.ZodObject<{
    preapproved: z.ZodArray<z.ZodObject<{
        kind: z.ZodLiteral<"mcp">;
        server: z.ZodString;
        tool: z.ZodString;
    }, z.core.$strict>>;
}, z.core.$strict>>;
```

`node_modules/@getpaseo/protocol/dist/agent-types.d.ts` L493–494 (verbatim): `toolPolicy?: ToolPolicy;` and `mcpServers?: Record<string, McpServerConfig>;` sit as siblings of `modeId`, `model`, `systemPrompt` in the agent creation config. `mcpServers` entries are a discriminated union of `stdio` (command/args/env), `http` (url/headers), `sse` (url/headers), each with optional `alwaysLoad`.

**What shapes it can express — answered exactly:** preapproval is a list of exact `{kind: "mcp", server, tool}` triples. That is the *entire* vocabulary. No rule patterns, no globs, no tool classes, no native-tool references, no binary lists. The object is zod-strict: no other keys exist. `kind` is a literal type with exactly one inhabitant, `"mcp"` — the type system itself excludes non-MCP grants.

### 1.2 Upstream docs prose — verbatim

`docs/providers.md` L98–100 (upstream checkout):

> Exact MCP preapproval is a separate daemon-owned contract. A new provider must fail closed for Hub unattended execution until it can approve one exact injected MCP server and tool identity without approving native tools.

`docs/hub.md` L107–108 (upstream checkout):

> Its `hub-e2e` ACP provider accepts only exact tool names on the injected `hub` MCP server. Other custom ACP providers remain unsupported for unattended preapproval.

The second sentence is the room's exact situation: **every devin and grok provider in the room is a user-defined custom ACP provider** (production `config.json` → `agents.providers`: `devin` = `{"extends":"acp","command":["devin","acp"]}`, `grok` = `{"extends":"acp","command":["grok","agent","stdio"]}`, and all eight `slp-devin-*`/`slp-grok-*` seat providers likewise).

### 1.3 Docs-absence declaration (per A5 doctrine, binding on this report)

The **public** docs surface (paseo.sh `/docs/plugins/reference.md`, fetched verbatim this tranche) contains **zero** mentions of `toolPolicy` or preapproval. The feature is documented only in the upstream repo's developer-facing `docs/` (providers.md, hub.md) and in the shipped type definitions. Where this report makes capability claims, the citations are the upstream repo docs sections above plus the installed type schemas; the public-docs gap is itself noted as a docs-coverage fact, not a capability gap.

### 1.4 Room prior art (must-verify, not rediscover)

`orchestrator.ts` L47–52 records the WS6-02 posture decision verbatim:

> toolPolicy.preapproved complements are deliberately absent: preapproval is MCP-only and validated against servers in the creation request (spike R5), while seat control-plane tools are plugin session-injected rather than request-carried — a preapproval entry would fail creation validation, and the zero-click harness evidence determines whether those tools need any complement at all.

This spike's matrix **confirms R5 empirically** (§2 cells D/E) and extends it: the prior-art claim was about *server-validation* failure; the matrix shows a second, earlier-cutting wall for the room's providers — the provider-capability gate (§2 cell A).

---

## 2. Platform reality matrix (acceptance criterion 2)

Creation-time validation matrix on the disposable daemon. Method note: validation fires at `agents.create` — before spawn, before auth-independent logic — so dead CLI auth does not confound creation-validation cells (except where auth gates first, which is itself measured, cell F). Positive control is structural to the matrix: the **same toolPolicy config** is offered to a true-contract provider (claude) and to custom-ACP providers in the same run — acceptance discrimination is the control.

| Cell | Config | Outcome (verbatim error where thrown) |
|---|---|---|
| **A** devin + valid grant, server present | `devin/swe-2-1-medium`, preapproved `[{kind:"mcp",server:"toy",tool:"ping"}]`, mcpServers `{toy: stdio node toy-mcp.cjs}` | **THREW**: `Provider 'devin' cannot preapprove exact MCP tools for unattended execution; select Claude, Codex, or OpenCode` |
| **B** grok + valid grant | `grok/grok-code-fast-1`, same grant/servers | THREW: `Authentication required` (auth gates first — see cell F) |
| **C** claude + valid grant — **POSITIVE CONTROL** | `claude/sonnet`, identical grant/servers | **CREATED** `161aa2e7-fb06-4723-8dff-66eda4f38af6` |
| **D** claude + grant referencing absent server | preapproved `[{kind:"mcp",server:"ghost",tool:"ping"}]`, mcpServers has only `toy` | **THREW**: `toolPolicy preapproval 'ghost.ping' requires MCP server 'ghost' in the same agent request` |
| **E** claude + grant, no mcpServers at all | preapproved `[{kind:"mcp",server:"toy",tool:"ping"}]` | **THREW**: `toolPolicy preapproval 'toy.ping' requires MCP server 'toy' in the same agent request` |
| **F** grok baseline, **no** toolPolicy | `grok/grok-code-fast-1` plain | THREW: `Authentication required` — auth wall is independent of toolPolicy |
| **G** devin + grant referencing absent server, no mcpServers | `devin/swe-2-1-medium` | **THREW**: `toolPolicy preapproval 'ghost.x' requires MCP server 'ghost' in the same agent request` — **ordering proof**: server-validation fires *before* the provider gate |
| **B2/F2** grok retest after `GROK_HOME` auth replication | role-home copied into temp root, env injected | both THREW: `Authentication required` — replication insufficient (see honest unknowns) |

**Validation ordering (empirically established):** auth check (provider-dependent) → same-request server validation → provider-capability gate. Proven by: G throws the server error not the provider error (server-validation first); A passes server validation and hits the provider gate; F shows auth precedes both for grok.

**Positive-control logic, stated explicitly:** the matrix's negative for devin is evidence *because* cell C accepts the byte-identical toolPolicy/mcpServers config on claude in the same run — the rejection is provider-specific, not a malformed-request artifact. The acceptance criterion's mandatory "should-still-pend" control was written anticipating runtime pend-matrix evidence; the actual negative is **creation-level**, one stage earlier — no runtime ever materializes for devin/grok, so there is no pend population to control for. The discrimination control at the creation level is cell C, and it is decisive.

**Grok, empirical honesty:** the grok cell could not reach the provider gate in this harness — an environmental auth wall (`Authentication required`) fires first and survived one replication attempt (copying the production role home `provider-homes/grok/peer` into the temp root with `GROK_HOME` env injected — the exact mechanism production seat providers use). The grok negative is therefore established by the *source chain* rather than direct empirical capture: grok extends `acp` → user-defined custom ACP providers resolve to `CUSTOM_ACP_PROVIDER_CONTRACT` (`supportsExactMcpPreapproval: false`, provider-registry.ts L173–176, verbatim in §3) → the identical gate devin empirically hit. The gate outcome is contract-determined, not binary-determined; devin and grok are the same contract class. This is inference with a verbatim-verified premise chain, flagged as such — not direct empirical capture.

---

## 3. Source chain behind the matrix (upstream, verbatim-verified)

`packages/server/src/server/agent/provider-registry.ts`:

```
L160  claude:   { supportsExactMcpPreapproval: true,  supportsLaunchWrap: true },
L161  codex:    { supportsExactMcpPreapproval: true,  supportsLaunchWrap: true },
L162  copilot:  { supportsExactMcpPreapproval: false, supportsLaunchWrap: true },
L163  opencode: { supportsExactMcpPreapproval: true,  supportsLaunchWrap: true },
L164  pi:       { supportsExactMcpPreapproval: false, supportsLaunchWrap: true },
L165  omp:      { supportsExactMcpPreapproval: false, supportsLaunchWrap: true },
L168-170  UNSUPPORTED_PROVIDER_CONTRACT = { supportsExactMcpPreapproval: false }
L173-176  CUSTOM_ACP_PROVIDER_CONTRACT = { supportsExactMcpPreapproval: false, supportsLaunchWrap: true }
```

`devin`/`grok` appear nowhere in the built-in table — as user-defined `extends:"acp"` providers they resolve to the custom-ACP contract. The error message cell A produced ("…select Claude, Codex, or OpenCode") exactly enumerates the three `true` rows — platform error text and source table corroborate each other.

`packages/server/src/server/agent/agent-manager.ts` L6514–6537 (verbatim logic): `applyProviderConfiguration` calls `validateToolPolicyServers` first (throws the `requires MCP server … in the same agent request` error for any grant whose server is absent from the same request's `mcpServers`), then throws `Provider '<id>' cannot preapprove exact MCP tools for unattended execution` when the provider definition lacks `applyToolPolicy`. The only ACP-family exception is the synthetic `hub-e2e` cross-repo test provider (registry L178–200), which additionally enforces exact tool-name regex — irrelevant to the room but proof the gate is deliberately fail-closed.

---

## 4. Composition analysis vs modeId posture (acceptance criterion 3)

Since toolPolicy cannot attach to any room provider, in-room composition is moot — stated plainly. The criterion's analytical question still deserves a source-evidenced answer for the providers that do support it:

**How preapproval is consumed at runtime (verbatim):**

- Claude (`providers/claude/options.ts` L96–106): `applyClaudeToolPolicy` maps each grant to `` `mcp__${grant.server}__${grant.tool}` `` and appends it to the harness `allowedTools` array — additive only.
- OpenCode (`providers/opencode/v2/configuration.ts` L20–24): each grant becomes a permission-ruleset entry `{action: mcpToolName(server,tool), resource: "*", effect: "allow"}`, prepended before native permission rules.
- Codex (`providers/codex/options.ts` L74): same pattern, per-grant mapping into codex's permission config.

**Composition verdicts:**

1. **Preapproval cannot weaken mode posture over native tools — by schema, not by behavior.** Grants reference only `{kind:"mcp",server,tool}`; there is no syntax that names a native tool (shell/edit/read/fetch). The mode-posture plane (what the harness does with native tools) and the preapproval plane (exact MCP tools) are disjoint by construction.
2. **Preapproval is purely additive — it cannot narrow anything either.** There is no deny syntax. It carves zero-mediation exceptions for exact MCP tools, nothing else. The room's composition constraint ("composition may only narrow, never widen") is answered: preapproval *is* a widening mechanism within its exact MCP scope — that is its designed function — and it is inert outside it.
3. **modeId/toolPolicy conflict behavior:** no conflict validation exists anywhere in the creation path — the two fields validate independently (server-validation and provider-gate touch only toolPolicy; modeId resolution is a separate path). Both present = both applied, non-interacting planes. This is source evidence (absence of any cross-check in `applyProviderConfiguration` and the consumption sites), stated as such.
4. **The room-relevant hypothetical, answered anyway:** even if the provider gate did not exist, toolPolicy could not express "preapprove read-only shell" or "preapprove file reads" — the schema has no class vocabulary. The A2P2-proven mediation population (non-whitelisted shell pends; whitelisted/read never pend on devin) is entirely outside toolPolicy's reach.

---

## 5. B3-decisive analysis (acceptance criterion 4)

**Can toolPolicy alone deliver zero-click-to-first-assignment for a modeless grok seat on a disposable room? NO — dead at two independent levels:**

**Level 1 — the creation wall.** The seat cannot even be created with toolPolicy attached. Every grok provider is custom-ACP; the contract is fail-closed; the docs say so (hub.md), the source implements it (registry L173–176), the platform error names the supported set (claude/codex/opencode) and grok is not in it. This is not a tuning problem, a config problem, or a version problem — it is the platform's deliberate design boundary ("A new provider must fail closed … until it can approve one exact injected MCP server and tool identity **without approving native tools**", providers.md L98–100 — the doc sentence explains *why*: preapproval must never become a sideways native-tool approval channel).

**Level 2 — the expressiveness wall (hypothetical-independent).** Even if the creation wall were lifted tomorrow, toolPolicy's entire vocabulary is exact MCP `server.tool` pairs. A seat's first assignment requires, at minimum: shell execution for verification (`npm run verify:source` — non-whitelisted invocations *pend*, per the A2P2 pend matrix), git operations, file editing. These are native-tool mediation classes — outside the schema's expressive power. Meanwhile the MCP-delivered control-plane tools (the `slp_*` desk surface) may not even need preapproval: in the room's entire production history plus the A2P2 pend-matrix work, no MCP tool call has ever been observed surfacing as a permission request on devin — the zero-click blocker for seats was never MCP mediation, it is native-shell mediation.

**Remaining human-mediation classes, honestly enumerated** (what stands between a modeless grok seat and zero-click, assuming grok execution parity with devin):

1. **Non-whitelisted shell commands** — the proven pend population (curl, findstr captured verbatim in A2P2). Verification and git mutation flows live here. toolPolicy cannot touch this class (Level 2). The only platform-native posture lever for it is mode-based, and grok is modeless.
2. **Write/edit operations** — mode-gated on modeful providers; on a modeless seat they are governed only by the provider's own judgment layer. Whether grok's judgment layer mediates them is genuinely unknown (never measured — grok execution evidence does not exist in the room yet).
3. **MCP tool invocation** — no observed mediation on devin production or harness; whether grok's ACP harness mediates MCP calls is unknown for the same reason. toolPolicy is designed exactly for this class but is (a) creation-blocked and (b) possibly unnecessary.
4. **Session-resume / process-respawn mediation** — not a permission class at all, but a zero-click operational requirement the KI-17 line of evidence bears on; orthogonal to toolPolicy.

**Consequence for B3:** the grok posture fallback cannot be built on toolPolicy in any form. The fallback design space reduces to: (a) grok's own CLI-native permission/config flags (uninvestigated — see unknowns), (b) provider-level `env`/command-line shaping at provider-definition time, (c) accepting human mediation for the non-whitelisted shell class, or (d) upstream platform change (the fail-closed contract is deliberate — a feature request, not a bug). Recommendation carried to the Lead: B3's design should treat toolPolicy as **excluded by evidence**, and the next evidence investment belongs in grok-native posture mechanics (what `grok agent stdio` itself honors) — with the caveat that grok execution evidence in the harness is currently auth-blocked (§6 U1).

---

## 6. Honest unknowns (mandatory)

- **U1 — grok empirical creation-gate capture.** Blocked environmentally: `Authentication required` fires before the toolPolicy gate and survived one auth-replication attempt (`GROK_HOME` role-home copy — the production mechanism). Why replication failed was not diagnosed (candidate causes: auth material machine-locked, the daemon's auth probe not honoring provider env, grok CLI version/auth-format drift in the scrubbed env). The negative verdict for grok rests on the verbatim source chain plus the devin empirical capture of the identical contract class — strong, but the direct grok cell remains uncaptured. Unblocking path: diagnose the daemon's auth-probe mechanism upstream, or run the matrix on a daemon with working grok auth (production-adjacent, costlier).
- **U2 — runtime honoring on supporting providers.** Whether a preapproved MCP tool actually executes unpended (and a non-preapproved one pends) on claude/codex/opencode was not runtime-tested: creation succeeded (cell C) but claude spawn viability in the scrubbed harness was doubted in A2P2 (auth dead) and the question is tangential to B3 — the room's providers never reach runtime with toolPolicy. The consumption-mapping source evidence (§4) is strong but is not execution evidence.
- **U3 — whether MCP tools ever pend at all** (on any provider, any mode). The room has zero observed instances, but absence-of-evidence here is not proof-of-absence across all providers/modes — material to whether preapproval is even necessary for the control-plane class. This intersects the A2P2 vacuum finding and is arguably the more important open question for zero-click design.
- **U4 — grok-native posture mechanics.** What `grok agent stdio` honors for permission posture (CLI flags, config files, env) is completely uninvestigated — deliberately, as out of scope here, but it is now the load-bearing B3 unknown.
- **U5 — public-docs absence.** No public-docs section covers toolPolicy; whether upstream considers the feature stable/public or internal/hub-only is unread. The hub-centric doc framing ("Hub unattended execution") suggests the feature's intended consumer may be the Hub execution path rather than general agent creation — consistent with the fail-closed posture but not confirmed.

## 7. Harness facts for future tranches (proven this spike)

- **The creation-validation matrix is cheap and decisive** — no auth, no spawn, no execution needed for validation-level evidence: `wsref.agents.create` throws synchronously with verbatim platform errors. Future creation-semantics spikes should use exactly this shape.
- **Provider/model format mandatory**: `"devin/swe-2-1-medium"` style; bare provider ids throw `Expected config.provider in "provider/model" format`. Valid forms verified on the disposable daemon: `devin/swe-2-1-medium`, `grok/grok-code-fast-1`, `claude/sonnet`, `codex/gpt-5.1-codex`, `opencode/opencode`.
- **claude/sonnet creation succeeds in the scrubbed harness** (auth evidently not creation-gated for claude, unlike grok) — contradicts/updates the A2P2-era assumption that claude was uniformly dead in isolation; spawn-level viability untested here.
- **stop `--keep` preserves the temp root**; restart recipe: stop --keep → edit `paseo-home/config.json` → delete `isolated-paseo-state.json` → `start` same root — preseeded providers survive boot (verified twice).
- **Config preseed**: stock config is minimal (no `agents` key); custom providers inject as `agents.providers.<id>` verbatim from production config; stock claude/codex/opencode/pi exist with zero config.
- **Toy MCP server pattern**: 30-line stdio JSON-RPC server suffices for validation cells (creation does not probe/connect the server at validation time — server-presence validation is pure key-membership).
- Devin agents still spawn and authenticate fine in the scrubbed env (baseline cell from matrix probe: `devin/swe-2-1-medium` CREATED).

## 8. Evidence inventory

| Artifact | Location |
|---|---|
| Matrix capture (7 cells, verbatim errors) | `C:\slp-tmp\b2p1-matrix-result.json` |
| Grok auth-replication retest capture | `C:\slp-tmp\b2p1-groktest-result.json` |
| Matrix runner scripts | `C:\slp-tmp\b2p1-matrix2.mjs`, `b2p1-groktest.mjs` |
| Session state bank (full evidence chain) | `C:\slp-tmp\B2P1-STATE.md` |
| Upstream source citations | this file §1, §3, §4 — line numbers verbatim against the pinned upstream checkout |
