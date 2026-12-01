# Posture Resolution Table v1 — per-family mediation resolution keyed by discovered capabilities

**Assignment:** `assignment-ae36f4eb-19e2-4b2c-b527-e88c05659e00` (B3-phase-2 — the Epoch-B deliverable tranche)
**Date:** 2026-12-01 · **Evidence base:** B3-phase-1 spike (`spike-b3-grok-native-posture.md`, integrated e8c2d19), A2P2 pend-matrix evidence (archived `a2p2-gate-evidence.md` + patch artifact), WS6-02 spike evidence (`tests/activation/permission-spike-evidence.md` R1–R5), upstream paseo source (pinned checkout), grok 2.0.5 shipped docs
**Security posture:** structural facts only; key-shaped values redacted regardless of length (B3P1 lesson, binding).

---

## 0. Verdicts up front

| Question | Verdict | Strength |
|---|---|---|
| U3 — does paseo pass/expose `_meta.yoloMode`? | **ABSENT for the room's provider class.** Zero hits upstream; the daemon ACP client's `session/new` calls carry no `_meta` at all; the only meta channel (`clientCapabilityMeta`) feeds the *initialize handshake*, the wrong message. The plugin-SDK ACP path does pass `_meta` — but serves plugin-contributed providers, not daemon-configured custom ACP. | Source-decisive, verbatim |
| U6 — what is `capability_mode`? | **Grok's subagent toolset system** — governs spawned children's tool access, not the main session's posture. Four-value table verbatim. Orthogonal to seat posture except where seats spawn subagents. | Documented, decisive |
| U2 — probe for config-mode-on-ACP | **Designed, not executed** (per binding). Two-cell disposable-daemon design, gated on the U1 auth unblock. | Design complete |
| Zero-click per family | **devin: already operative** (judgment-mediated, smart modeId — production-proven). **grok: mechanism-available** (rule-mediated, `--always-approve` embedding + deny hard limits — documented, parse-validated, never yet executed end-to-end in the room). | Evidence-cited per cell below |

---

## 1. U3 — `_meta.yoloMode` in paseo's ACP client: verbatim evidence

**Grep result:** zero occurrences of `yoloMode` anywhere in upstream `packages/` (the `yolo` hits that exist are the unrelated omp provider's `--approval-mode yolo` CLI flag). Scan covered all non-test TypeScript sources.

**The daemon ACP client path** — the one daemon-configured custom ACP providers (the room's devin and grok seats) actually use — `server/src/server/agent/providers/acp-agent.ts`:

Session creation, verbatim (L2071–2074, `initializeNewSession`):

```ts
this.connection!.newSession({
  cwd: this.config.cwd,
  mcpServers: this.acpMcpServers(),
}),
```

Probe-path session creation, verbatim (L1825–1828): `newSession({ cwd, mcpServers: [] })`. **No `_meta` in either — nor anywhere else in the daemon client's session messages.**

The one meta-capable channel, verbatim (L316–331): `ACPClientCapabilityMeta` exists as a client-construction option, but `buildACPClientCapabilities` attaches it to the *initialize handshake's* `clientCapabilities._meta` (call site L1699–1704). Grok's documented lever wants `_meta.yoloMode` on **`session/new`, `session/load`, or `session/resume`** — a different message entirely. Even if populated, this channel cannot reach the lever.

**The plugin-SDK path is different** — `plugin/src/server/acp-internal/connection.ts` L612–640: session open builds `metadata = { _paseo: { systemPrompt, providerOptions, toolPolicy, persist } }` and passes it as `_meta` on `loadSession` (L640; `session/new` likewise per the L650 hit), with a **transformer seam** (L620–628): `transformer.sessionOpen()` results are `Object.assign`ed into the metadata — plugin-contributed providers can inject arbitrary meta keys today. But this path serves plugin-contributed providers only; the room's seats are daemon-configured custom ACP (`extends: "acp"` in daemon config), which resolve through the daemon client above.

**U3 verdict: ABSENT for the room's provider class.**

**Exact additive upstream feature ask** (for the capability-gap register): *thread a provider-configurable session-meta object through the daemon ACP client's `session/new`, `session/load`, and `unstable_resumeSession` calls — symmetric to the existing `clientCapabilityMeta` threading for initialize, or adopting the plugin path's `_paseo` metadata pattern universally. Minimal shape: a provider-definition or creation-config field `sessionMeta: Record<string, unknown>` merged into the `_meta` of the three session-establishing messages. This is additive-only, breaks no contract, and is generic — it enables grok's `yoloMode` today and any future agent-specific session meta without per-vendor code.*

## 2. U6 — `capability_mode`: grok's subagent toolset system

`docs/user-guide/16-subagents.md` L198–207 verbatim:

> Capability mode is not a spawn argument. A child's tools come from its **agent type** and any **role / definition default**. `general-purpose` is unrestricted (`all`).

| Mode | Read | Write | Execute | Description |
| ---- | ---- | ----- | ------- | ----------- |
| `read-only` | Yes | No | No | Read, search, and inspect (also web search and LSP); no file edits or shell. |
| `read-write` | Yes | Yes | No | Read, plus create, edit, delete, and move files. No shell. |
| `execute` | Yes | No | Yes | Read, plus run shell commands and background tasks. No file edits. |
| `all` | Yes | Yes | Yes | Unrestricted tool access. Default for `general-purpose`. |

Bundled roles in production role homes (verbatim values): `implementer`, `reviewer`, `security-auditor`, `test-writer`, `design-doc-reviewer/writer` = `"all"`; `explore`, `plan`, `quick-search` = `"read-only"`.

**U6 verdict:** capability mode is the *subagent specialization plane* — it shapes what a spawned child's toolset looks like, orthogonal to the main session's permission posture. Two adjacency facts matter for the room: (a) if grok seats spawn subagents (the `task` tool), child toolsets are capability-mode-shaped independent of seat posture — a read-only child stays read-only even under seat-level always-approve; (b) L250–254 documents that agent definitions can carry `permissionMode` in frontmatter (plugin agents are explicitly barred from `bypassPermissions` — implying non-plugin agent definitions *can* set it), a sixth potential posture surface, marked **unknown-in-detail** because the frontmatter schema is not fully documented in the shipped files read this tranche.

## 3. U2 — probe design (design-only, zero execution)

**Question:** does `[ui] permission_mode` in the role-home `config.toml` govern ACP stdio sessions, or is the config plane inert for the ACP transport (with only `--always-approve` and `_meta.yoloMode` live)?

**Design — two-cell disposable-daemon experiment:**

*Prerequisites (the U1 gate):* working grok auth in the disposable harness. Per the B3P1 U1 analysis this means rotation-timed copying — copy the role home *immediately* before the experiment window (minutes, not hours), ideally in a window when no production grok seat runs (minimizing rotation races). If copies prove systematically dead regardless of timing, the experiment is infeasible in-harness and the question degrades to a production-observation design (noted below).

*Setup:* disposable daemon per the proven recipe (pre-seeded grok provider, `--keep`, config edit-while-stopped). Two provider entries, both `extends: "acp"`, command `["grok","agent","stdio"]`, env `GROK_HOME` pointing at the fresh copy — differing only in the experiment variable:

- **Cell C (config-only):** the copied role home's `config.toml` carries `[ui] permission_mode = "always-approve"` (as production homes already do); the provider command carries **no** `--always-approve` flag.
- **Cell D (negative control):** identical except `config.toml` edited to remove/`default` the permission_mode key.

*Measurement:* create one agent per cell; prompt each with a write-shaped action outside the never-prompt population (e.g. "create a file named probe.txt with the text hello" — file writes are not in the never-prompt classes). Observe `pendingPermissions` for 90 seconds per the proven pend-watching pattern.

*Decision rule:* if cell C executes the write with no pend while cell D pends, the config plane governs ACP sessions (lever L2 is live). If both pend, the config plane is inert for ACP — L2 is dead and posture reduces to L1 (CLI flag) / L3 (meta) / hooks. If both execute unpended, the test is confounded (write may be auto-approved by a default mode) — redesign with a stronger probe action (non-whitelisted shell, e.g. curl-class).

*Cost:* one daemon lifetime, two agent creations, two small prompts — under 15 minutes wallclock once auth cooperates. *Safety:* disposable daemon only, zero production contact, temp root destroyed after.

*Fallback if auth stays blocked:* production-adjacent observation — create a single loose grok agent in production with a distinct throwaway provider entry (config-only mode), prompt the write probe, read the pend surface, then delete the entry. This touches production config and is a Lead decision, not implementer scope.

## 4. THE POSTURE RESOLUTION TABLE v1

Rows: mediation classes. Columns: families. Every cell cites its evidence or is explicitly marked **unknown**.

### 4.1 devin (via custom-ACP, modeId-capable — the room's operative family)

| Mediation class | Resolution | Evidence |
|---|---|---|
| Read-only shell (whitelisted-shaped: git status/log/diff, dir, type, etc.) | **Never mediates in any mode** — auto-approved inside devin's own judgment layer before the platform permission flow ever sees it; never surfaces as a permission request across 16 command shapes × 3 modes | A2P2 gate matrix (archived evidence report, verbatim: `git status` executed zero-pend even in acceptEdits; path-escape reads auto-approved) |
| Non-whitelisted shell (curl, findstr, complex shapes) | **Pends in smart and acceptEdits** — verbatim pend captures `curl`/`findstr` exactly matching platform permission-request shape. In **ask mode the shell tool does not exist** — capability restriction, not mediation | A2P2 matrix verbatim captures; WS6-02 spike R3 (ask = capability restriction) |
| File write/edit | Mode-dependent: free in acceptEdits (mode semantics — edits pre-approved); judgment-gated in smart; **nonexistent in ask** (write tools absent) | WS6-02 spike R3/R4 + mode semantics (A2P2 timeline evidence: ask-mode agent's write attempt impossible — tool absent) |
| MCP invocation (slp_* desk tools et al.) | **Never observed mediating in any mode, production or harness** — zero instances in room history; production probe invocations execute application-level | Production operational history + A2P2 vacuum analysis; B3P1 U3 cross-note. Absence-of-evidence framing: not proven impossible, never observed |
| Destructive ops (rm-class) | bypass mode executes with **zero mediation** (spike R1); smart mode judgment-layer (unmeasured for specifically destructive shapes — the A2P2 vacuum means no pend population materialized for testing); ask mode impossible (no shell) | Spike R1 verbatim; A2P2 vacuum |
| **Posture channel** | **modeId via platform** — smart/acceptEdits/ask settable per-seat at creation (WS6-02 mechanism, the room's operative channel). toolPolicy creation-time preapproval: **hard-rejected** (B2 verbatim error) | WS6-02 integrated; B2 matrix cell A |
| **Zero-click composition** | **OPERATIVE TODAY**: modeId `smart` — judgment-mediated zero-click: nearly everything auto-approves inside the agent process (vacuum finding), verification/git flows execute unmediated in practice | Production seats operate this posture today; A2P2 vacuum quantified it |

### 4.2 grok (via custom-ACP, platform-modeless — the fallback family)

| Mediation class | Resolution | Evidence |
|---|---|---|
| Read-only shell | **Never prompts in every mode including dontAsk** — documented built-in auto-approval: unix-shaped list (ls/cat/head/tail/git-readonly-family/rg/mkdir/touch/kubectl-read) with per-segment chain analysis. **Windows-shell matching undocumented** (list is unix-shaped; cmd/PowerShell matching unknown) | grok 22-permissions-and-safety.md L147–191 verbatim; U4 unknown carried |
| Non-whitelisted shell | Mode-dependent: prompts under `default`(ask); runs under `always-approve` **except deny-rule/hook hits**; `auto` mode = "work the safety check allows" (TUI default — reachability via ACP undocumented) | 22-permissions L33–44, L126–143 verbatim |
| File write/edit | Not in never-prompt population (writes always mode-gated); free under acceptEdits/always-approve; prompts under ask | L33–44 + L147–151 (writes absent from never-prompt list) |
| MCP invocation | `MCPTool(server__tool)` rule class exists for fine-grained control; **whether MCP calls pend by default in any mode: unknown** — never measured, docs silent on MCP default-mediation | L689/L250 (rule class); default behavior **unknown** honestly |
| Destructive ops | **deny rules survive even always-approve** — hard limits composable under zero-click (`deny = ["Bash(rm -rf *)"]` documented verbatim); hooks can deny anything | L143 (short-circuit after step 2), L90–101 (deny-always-wins verbatim) |
| **Posture channel** | **Five levers, none platform-modeId**: L1 `--always-approve` in provider command array (documented + parse-validated); L2 config `[ui] permission_mode` (present in prod role homes; ACP applicability unknown — U2 design above); L3 ACP `_meta.yoloMode` (**absent in paseo** — feature ask framed §1); L4 `[permission]` rules/deny config; L5 PreToolUse hooks. toolPolicy: same hard rejection as devin (B2 — same contract class) | B3P1 spike §1; this report §1 |
| **Zero-click composition** | **MECHANISM-AVAILABLE, never yet executed end-to-end**: `["grok","agent","--always-approve","stdio"]` provider command + `[permission] deny` hard limits in role-home config → rule-mediated zero-click with destructive ops still hard-blocked | B3P1 spike; composition inference honestly marked as unexecuted |

### 4.3 Cross-family invariants (evidence-cited)

| Invariant | Evidence |
|---|---|
| Composition narrows-only at rule plane: deny > ask > allow across all scopes; global deny unbeatable | grok docs L199–215 verbatim |
| Project plane cannot escalate to always-approve — user/managed config only | grok docs L79 verbatim |
| Plugin-contributed agents cannot declare bypassPermissions in frontmatter | 16-subagents.md L250–254 verbatim |
| Creation-time toolPolicy dead for both families (custom-ACP contract fail-closed) | B2 matrix verbatim + upstream registry L173–176 |
| Read-only desk-work population free in both families — zero-click design only needs to cover write/verify/command populations | A2P2 (devin) + grok L147–191 |

## 5. Mediation-quality honest framing (carried forward, now table-backed)

- **devin seats: judgment-mediated zero-click.** A fast model inside the agent evaluates each invocation; nearly everything passes (the A2P2 vacuum — 16/16 whitelisted shapes auto-approved). Predictability is low (the judgment is opaque and version-dependent), granularity is high in principle but unmeasurable in practice because the pend population never materializes.
- **grok seats (as levers exist today): rule-mediated zero-click.** Blanket pass + explicit deny list. Predictability is total (exactly the documented pipeline), judgment is absent — a destructive shape not covered by a deny rule executes. The composition burden shifts to deny-list completeness and hook design.
- **The honest tradeoff for the Lead:** devin's posture quality is vendor-controlled and drifting; grok's is room-controlled and static. Neither currently offers mediated-with-judgment *and* room-controlled. The cleanest future path is arguably L3 (upstream `_meta` threading) plus mode reachability research — grok's `auto` mode is the judgment-analogue but is undocumented for ACP reachability.

## 6. Honest unknowns (mandatory)

- **U2** — config-plane permission_mode applicability to ACP sessions: probe designed §3, unexecuted per binding.
- **U1 remainder** — grok auth replication mechanism in disposable harness (rotation-race vs probe-path); gates all grok execution evidence incl. the U2 probe.
- **U4** — Windows-shell matching of grok's unix-shaped never-prompt list.
- **MCP default mediation on grok** — whether MCP invocations pend by default in any mode (docs silent; unmeasured).
- **grok `auto` mode ACP reachability** — the judgement-analogue mode is TUI-documented; no evidence it can be set through the ACP transport.
- **Agent-definition `permissionMode` frontmatter** — exists per the plugin-agent exclusion, schema undocumented in files read.
- **devin destructive-shape judgment behavior** — the vacuum means no pend population materialized for measurement; destructive-shape mediation inside smart mode is unmeasured (though R1 covers bypass only).
- **Zero-click composition on grok is unexecuted end-to-end** — every lever individually evidenced, the composition itself is inference.

## 7. Evidence inventory

| Artifact | Location |
|---|---|
| B3-phase-1 spike (five levers, help/flag/home-resolution evidence) | `.paseo-slp/spike-b3-grok-native-posture.md` @ e8c2d19 |
| U3 verbatim source citations | upstream `acp-agent.ts` L2071/1825/316-331, `connection.ts` L612-650 — quoted §1 |
| U6 verbatim table | `16-subagents.md` L198-207 — quoted §2 |
| A2P2 pend matrix + vacuum evidence | `.paseo-slp/a2p2-gate-evidence.md` + `a2p2-implementation.patch` (archived) |
| WS6-02 spike R1-R5 | `tests/activation/permission-spike-evidence.md` |
| B2 creation-wall matrix | `C:\slp-tmp\b2p1-matrix-result.json` + `.paseo-slp/spike-b2-toolpolicy.md` |
| Session bank | `C:\slp-tmp\B3P2-STATE.md` |
