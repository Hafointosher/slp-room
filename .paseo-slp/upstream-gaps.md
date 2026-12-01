# Upstream gaps — consolidated register

Epoch A close-out, 2026-11-30. This file is THE consolidated register of platform gaps the room routes around. Every entry carries: precise statement, evidence citations, docs-section citations where docs exist (docs-first doctrine — a gap claim without one is unverified prose), the upstream question as it should be asked, and the current room-side workaround. Each gap is also recorded in the desk as a capability-gap record; ids cross-referenced below.

## GAP-1 — Plugin-side schedule/heartbeat management: typed-SDK-only gap (CORRECTED framing)

**Desk record:** capability-gap-e112ced9-631b-46e3-a33a-229cd70f48e6 (supersedes the partial earlier records capability-gap-1f002a21 and capability-gap-7c24f49d, which predate the corrected framing)

**Precise statement.** The typed plugin-facing `PaseoApi` in 0.17.4 exposes no `schedules` or heartbeats namespace — the implementation object carries only `hosts`, `terminals`, `workspaces`, `projects`, `agents`, `providers`, `config`, `observeEvents`, `dispose`. **The capability is NOT platform-absent:** `DaemonClient` exposes `scheduleCreate`, `scheduleList`, `scheduleInspect`, `scheduleLogs`, pause/resume/delete/run/update, and the daemon wire protocol fully supports schedule operations. The gap is exactly and only the typed plugin SDK surface.

**WS4-03 correction, explicit.** The historical WS4-03 framing ("platform schedules are daemon-capable but absent", blocking the atomic plugin-side schedule-create-plus-registry wrapper) must not read as platform-absent. The platform capability exists at CLI+MCP+DaemonClient level. What is absent is the typed plugin-SDK path — which matters because building a parallel raw daemon websocket inside the plugin would bypass the plugin SDK boundary and duplicate authentication/connection ownership (ws4-02 spike §5 verdict: do not route around that way without explicit governance).

**Evidence citations:** `.paseo-slp/ws4-02-spike-2026-11-29.md` §5; `node_modules/@getpaseo/client/dist/daemon-client.d.ts:1569-1577` (DaemonClient schedule methods); `node_modules/@getpaseo/client/dist/index.d.ts:496-506` and `index.js:177-217` (typed surface absence); `.paseo-slp/lane2-native-adoption-shape.md` item 5a.

**Docs-section citations:** the heartbeat/schedule capability is documented at MCP level — the room's own AGENTS.md bounded-heartbeat doctrine cites `messages.d.ts schedule/create` schema fields (`maxRuns`/`expiresIn` as ZodOptional), confirming MCP-level exposure. No plugin-SDK docs section exists for schedules — that absence is the gap.

**Upstream question as it should be asked:** expose the schedules/heartbeats namespace on the typed plugin-facing PaseoApi, or document the sanctioned plugin-side path for schedule creation/enumeration.

**Room-side workaround:** manual room schedule registry discipline (workspace-protocol §4 — registry of schedule id, target agent, creating agent, room, purpose); heartbeat arming through MCP-level tools per the bounded-heartbeat doctrine.

## GAP-2 — Devin provider absent from platform usage reporting

**Desk record:** capability-gap-781eb07f-fa5e-48be-991d-1431ea72534c

**Precise statement.** The platform usage surface (`listProviderUsage`/`listUsageReports`, daemon-client.d.ts:1456-1464; agent `lastUsage`, index.d.ts:343) carries no usage report entries for the devin provider. Devin usage does not arrive through the provider reporting path, making per-seat token/cost attribution invisible to the platform for the provider family the room runs almost entirely.

**Evidence citations:** `.paseo-slp/lane2-native-adoption-shape.md` item 5b (the registration directive); `.paseo-slp/cost-reports/ws6-01-five-seat-report.md` — the room was forced to build its own exporter reading devin session storage directly; `node_modules/@getpaseo/client/dist/index.d.ts:343,431-471` (the usage surface shape that carries nothing for devin). **Evidence-depth honesty:** absence is registered from the lane2 directive plus the exporter's proven existence; no fresh 0.17.4 wire-level re-probe was performed in this tranche — a wire-level confirmation is cheap and should accompany any upstream report.

**Docs-section citations:** no docs section documenting per-provider usage-report coverage was located in this tranche — itself a docs gap; the SDK type surface is the strongest citation available.

**Upstream question as it should be asked:** is devin-provider usage reporting into the platform usage surface planned, or does the provider contract expect ACP-bridged CLIs to self-report (and devin simply does not)?

**Room-side workaround:** the WS6 cost exporter reads devin session storage directly — figures are token volumes, never billed cost (cost-honesty doctrine, ws6-01 report line 5).

## GAP-3 — CostUsd uncomputed for devin-provider usage

**Desk record:** capability-gap-172fae03-f573-41c3-96c8-70981cfcb55d

**Precise statement.** The `lastUsage` CostUsd field is uncomputed (zero) for the devin provider even where usage rows exist, so token volumes cannot be priced through the platform without an external rate card.

**Evidence citations:** `.paseo-slp/lane2-native-adoption-shape.md` item 5c; `node_modules/@getpaseo/client/dist/index.d.ts:343` (lastUsage typed nullable); ws6-01 report line 5 cost-honesty disclaimer as corroborating circumstance. Same evidence-depth honesty as GAP-2.

**Docs-section citations:** none located; SDK type surface is the strongest citation.

**Upstream question as it should be asked:** is CostUsd computation provider-specific by design (requiring provider-supplied pricing), and should devin-family usage carry computed cost?

**Room-side workaround:** cost-honesty doctrine — report token volumes, never billed cost.

## GAP-4 — Plugin-reload tool-binding self-heal undelivered in 0.17.4 (rerun-on-reload question)

**Desk record:** capability-gap-e6fc11f2-e9aa-4746-b37f-c46250c7b4c0

**Precise statement.** The documented rerun-on-reload self-heal for session-injected agent tools is undelivered in production-identical 0.17.4. Confirmed at inventory level in the A3-phase-1 spike: 12/12 slp tools present pre-reload, 0 present post-reload, same continuously-live process, positive untruncated `mcp_list_tools` listings on both sides. Mechanism unresolved: rerun machinery absent/silently failing for ACP-native sessions, or documented exception paths (callback throw/timeout/collision → "tools stay off") engaging silently.

**Evidence citations:** `.paseo-slp/spike-a3-ki17-recalibration.md` (the full evidence base — verbatim timeline, overflow artifacts, docs citations); `docs/known-issues.md` KI-17 including the 2026-11-30 recalibration bullet.

**Docs-section citations:** `https://paseo.sh/docs/plugins/hooks.md`, section `## agent.open.before` → `### Attach tools to agents` — verbatim: reload "reruns that plugin's callback for each open session" with `reason:"refresh"`; "the tools the callback returns replace its old tools at once, also during a running turn"; "a tool call or prompt during the reload waits for the plugin to start, so the session does not lose the plugin's tools in between"; exception paths "tools stay off, and the session reopens before its next idle prompt. Paseo does not rerun it for the same plugin instance."

**Upstream question as it should be asked:** does the rerun-on-reload machinery exist in 0.17.4 at all, and if yes, which exception path engages for ACP-native devin sessions — and with what observability when it does? (The documented behavior, if delivered, eliminates the room's entire reload-aftermath cost.)

**Room-side workaround:** post-reload operational procedure — expect the outage, re-prompt each seat needing desk tools (resume re-injects, production watcher experiment); reload-timing doctrine prices the orphaning cost; binding probe discipline per the KI-17 recalibration bullet.

## GAP-5 — Permission-required notification delivery has no durability/re-delivery guarantee

**Desk record:** capability-gap-89f1bd73-1591-40a6-8486-f10fc7b3c434

**Precise statement.** Permission-required notifications to the mediating parent agent can be lost outright with zero error surface. Regression boundary: 17/17 notifications delivered, then 0/2 within a single assignment — while completion notifications to the same recipient kept arriving. Consistent with type-specific routing (permission notifications possibly delivered with urgency/steer semantics subject to the documented "a steer the recipient has not read is lost if its turn stops or is interrupted" rule, while completion notifications queue). The permission pipeline itself stayed healthy — `respond_to_permission` accepted responses throughout the outage.

**Evidence citations:** `docs/known-issues.md` KI-15, including the line-84 regression-boundary bullet (17/17 → 0/2, the asymmetry clue, the type-specific routing hypothesis).

**Docs-section citations:** the steer-loss semantics are documented in the `send_agent_prompt` surface as cited in known-issues.md KI-15 line-77; no docs section found describing permission-notification delivery semantics specifically — that absence is part of the question.

**Upstream question as it should be asked:** by what delivery semantics are permission-required notifications delivered (queued vs steer/urgency), and is there re-delivery or durability when the recipient is mid-turn or interrupted?

**Room-side workaround:** Human manual-allow fallback for wedged seats; the attention bridge's `agent.permission.before`/`.after` doorbell machinery as partial redundancy; WS6-02's conservative posture composition minimizing the pendent population.

## GAP-6 — Daemon ACP client cannot thread provider-configurable session _meta

**Desk record:** capability-gap-f3aedd27-d83a-45e1-8535-b4d81f5b47f3

**Precise statement.** The daemon ACP client (the path all daemon-configured custom ACP providers — the room's entire seat class — resolve through) carries no `_meta` at all on `session/new`, `session/loadSession`, or `unstable_resumeSession`. The one meta-capable channel (`clientCapabilityMeta`) feeds the initialize handshake — the wrong message. This blocks grok's documented `_meta.yoloMode` zero-click lever for the room. The plugin-SDK ACP path does pass session `_meta` with a transformer seam — but serves plugin-contributed providers only.

**Evidence citations:** `.paseo-slp/posture-resolution-v1.md` §1 (verbatim citations: `acp-agent.ts` L2071–2074 `initializeNewSession`, L1825–1828 probe path, L316–331 capability-meta channel; `connection.ts` L612–650 the plugin-SDK contrast); Lead-replicated grep — zero `yoloMode` hits anywhere in upstream `packages/`.

**Docs-section citations:** grok `22-permissions-and-safety.md` L29/L77 (the documented `_meta.yoloMode` lever on session/new|load|resume). No paseo public-docs section covers session-meta — that absence is part of the question.

**Upstream question as it should be asked:** thread a provider-configurable `sessionMeta: Record<string, unknown>` field into the daemon ACP client's three session-establishing messages — additive-only, breaks no contract, generic across vendors (enables grok's yoloMode today and any future agent-specific session meta without per-vendor code).

**Room-side workaround:** L1 command-array embedding (`--always-approve`) plus L4 deny-rule hard limits — rule-mediated rather than judgment-mediated zero-click; or the plugin-contributed provider path if the room ever contributes its own provider plugin.

## GAP-7 — No rotation-safe auth-sharing mechanism for grok role homes

**Desk record:** capability-gap-95536a1a-cffe-4762-8a9f-6214f1985f6d

**Precise statement.** Grok OIDC auth material copied into role homes dies completely within at most ~13 hours of copying (B3-phase-3 evidence: zero refresh writes in any home since the copy moment; both homes dead family-wide at probe time). Copy-on-activate — the operational fix in production — is DISQUALIFIED as the durable mechanism (supervisor-corrected constraint): refresh tokens are plausibly single-use rotating, and any copy sharing token lineage creates a race where whichever side refreshes first may invalidate the other. Re-copying after death is useless because nothing live exists to copy.

**Evidence citations:** `.paseo-slp/grok-validation-evidence.md` §2 (mtime identity to the millisecond, expires_at arithmetic, interpretation boundary); `.paseo-slp/spike-b3-grok-native-posture.md` §3 (U1 analysis, hot-reload design evidence); Lead replication of the auth-death verbatim in both homes.

**Docs-section citations:** grok `02-authentication.md` (silent OIDC refresh ~5 minutes before expiry; hot-reload of external auth.json changes) — shipped docs in the role home; no paseo-side docs cover auth durability for role homes at all.

**Upstream question as it should be asked:** is concurrent independent interactive login per home supported (each its own refresh chain), or is an auth-delegation/gateway-keyed path the intended shape for multi-seat grok deployments?

**Room-side workaround:** none durable. Epoch-C decision narrowed to shared-auth-home vs upstream auth-delegation; rotation-aware periodic re-copying priced as operational cost only. Current state: family auth-dead until interactive re-login (`human-needed-8e8b3990`).

## GAP-8 — CLI JSON mode swallows agent-creation errors entirely

**Desk record:** capability-gap-041d9faa-7f0c-4530-b4af-aa374f92f793

**Precise statement.** `paseo run --json` swallows agent-creation errors: exit 0, output carries only the daemon version string, the failure never appears. The non-JSON path correctly exits 1 with the error verbatim. The machine-consumable path — the one automation relies on — is precisely where the error surface vanishes: the KI-15 silent-failure defect class in the platform's own tooling.

**Evidence citations:** `.paseo-slp/grok-validation-evidence.md` §1 layer 1 (verbatim capture — `Error: Failed to create agent: Authentication required` in the non-JSON path, absent in `--json`).

**Docs-section citations:** no docs section found specifying CLI `--json` error semantics — the absence is part of the question.

**Upstream question as it should be asked:** creation errors in `--json` mode must propagate — nonzero exit plus a structured error object. Is the swallow intentional (and if so, what is the sanctioned error-detection path) or a defect?

**Room-side workaround:** never trust exit 0 from CLI JSON creation paths — verify agent existence via ls/status after creation; prefer MCP-level creation in automation.

---

*Registration tranche: assignment-aa60d444 (A4+A5), peer seat peer-seat-a7d424fd-54ad-4662-bae0-25a56950d2a8. Sources re-read before writing per acceptance: ws4-02 spike, lane2 shape, KI-17 recalibration bullet, KI-15 line-84 region. Nothing registered from memory alone. GAP-6/7/8 appended Lead-direct 2026-12-01 from integrated B-epoch evidence (posture-resolution-v1, grok-validation-evidence), each desk-recorded before consolidation.*
