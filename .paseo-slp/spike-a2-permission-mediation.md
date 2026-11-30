# SPIKE A2-phase-1 — permission self-mediation evidence base

Assignment: assignment-1114f80d-2767-4915-ac43-81d088a23fa7, base 6ecf1b725b2666d5f1a7362f1351e7b5ea99a950.
Method: production contact strictly read-only (read-only loopback client, clientId slp-a2p1-readonly, fetchAgents only, connect/close within one probe); no disposable-daemon experiments needed — every question answered from type surfaces, verbatim ledger records, and one live read-only snapshot scan. Zero production mutation.

## THREAD 1 — the permission flow model

### The mode vocabulary, observed live (not aspirational)

Production carries three permission modes on the devin family right now — verbatim from the live read-only snapshot scan (23 agents, fetchAgents entries[].agent.runtimeInfo.modeId):

- **bypass** — the slp-room seats (lead e0b6459d, supervisor d7bbd201, peer 3311e665) and most pstack-devin seats
- **smart** — four pstack-devin peers (9b809ca4, 0a4773ce, 999f0d79, da41e6b1)
- **accept-edits** — seven seats across pstack-devin and the E2E fixture workspace

The mode is per-agent runtime state set at creation through the posture wire: room-runtime.ts:83-87 — "WS6-02: creation-time permission posture … modeId is the spike-proven wire" — request.posture.modeId passed into agent creation.

### The ledger evidence — requests arise and resolve continuously

~/.paseo/agent-requests/ holds 1,515 verbatim request records. Each record is thin — fingerprint, agentId, state — no timestamps, no class, no content. State distribution: 1,275 completed, 240 pending. Per-agent concentration:

- 08265345 (pstack writer lane): 584 completed + 165 pending
- f6410679 (pstack watcher, **currently bypass**): 429 completed + 58 pending
- d7bbd201 (room supervisor, bypass): 158 completed, newest completion 4.8h ago, only 5 pending (91.9h old — archaeological)
- e0b6459d (room lead, bypass): 11 completed, **newest completion 1.0h ago**, zero pending
- The drain-relevant heavy-penders are exactly the unwatched writer lanes the overnight drain schedule was built for.

### The bypass tension — the honest resolution

The central tension the assignment demanded honesty about: seats inspect as bypass, so do permissions even pend? The evidence-driven answer, in layers:

1. **Live truth: zero pendings anywhere.** All 23 production agents show pendingPermissions: [] in the snapshot scan — including smart-mode and accept-edits seats. Nothing pends in production right now; the overnight drain worked.
2. **Requests arise under bypass.** The room lead — bypass now and stably so per the activation posture — completed a request 1.0h before the scan. Request records are written continuously for bypass-mode seats. Therefore bypass does not suppress the daemon-level permission-request flow; requests arise, get resolved somehow, and the ledger records the resolution.
3. **What the evidence cannot discriminate — disclosed, not glossed:** the records are contentless, so two mechanisms cannot be separated for the completed population: (a) the plugin's hook-plane mediation (hooks.ts mediatePermissionIfReadOnly) answering whitelisted read-only shell requests — this definitely fires for room-attributed agents and produces exactly the observed complete-fast-never-pend pattern; (b) provider/platform auto-resolution under bypass. The daemon log carries zero permission lines (checked verbatim — no permission logging exists there), so no timing discrimination is available from logs either.
4. **Bypass is not categorical pending-immunity in observed production.** f6410679 — bypass now — accumulated 58 pendings 17.9–58.9h old. Either its mode drifted (unknowable — mode history is not recorded anywhere) or some request kinds escape bypass. Either reading proves the same operational point: a bypass posture did not prevent pending accumulation on an unwatched seat.
5. **The kind taxonomy explains why.** AgentPermissionRequestKind (agent-types.d.ts:423) = "tool" | "plan" | "question" | "mode" | "other". Modes govern tool execution; plan/question/mode kinds are interaction requests that no execution-bypass mode can meaningfully auto-answer — a question demands content only a responder can supply. Even under the most aggressive auto-allow posture, question-kind pendings are structurally possible.

**Thread-1 verdict:** native self-mediation is NOT moot under bypass — the premise survives honestly. Requests arise under every observed mode; pendings accumulate precisely on seats nobody watches; and the designed postures (WS6-02's smart for working seats) make mediation load-bearing regardless. The spike does not pretend bypass eliminates the problem, and it does not need to — the evidence shows the problem exists across all observed postures.

## THREAD 2 — the capability surface: INVERTED FINDING — no gap exists

The assignment expected gap citations for the mutable surface. The evidence inverts the expectation — the full mutable surface exists and is already in production use by the plugin itself:

1. **Wire protocol:** DaemonClient.respondToPermission(agentId, requestId, response) — daemon-client.d.ts:1468 — plus respondToPermissionAndWait (line 1518). Wire events agent_permission_request / agent_permission_resolved carry full AgentPermissionRequest/Response payloads (lines 101-108).
2. **Plugin-facing SDK:** PaseoAgentHandle.respondToPermission(options) — index.d.ts:367 inside interface PaseoAgentHandle (line 326) — taking PaseoAgentRespondToPermissionOptions { requestId, response } (index.d.ts:243-246). The response type is the full discriminated union: allow { selectedActionId?, updatedInput?, updatedPermissions? } | deny { message?, interrupt? } (agent-types.d.ts:445+).
3. **Plugin reach:** PluginHandlerContext.paseo IS the full PaseoApi — contracts.d.ts:9, one line, no narrowing. The plugin reaches the mutable surface natively: paseo.agents.ref(agentId).respondToPermission(...) — and hooks.ts:431-441 does exactly this in production today inside mediatePermissionIfReadOnly.
4. **Enumeration:** pendingPermissions is present per-agent in the fetchAgents snapshot entries (verified live — arrays on all 23 agents, empty everywhere today). WS4-01 established its readability; the live scan confirms the key exists seat-wide. Element shape when non-empty was not observable (zero pendings in production) — residual unknown, honestly disclosed, but the wire event agent_permission_request carries the full AgentPermissionRequest object, so enumeration-by-event is fully specified regardless.
5. **Request richness:** AgentPermissionRequest (agent-types.d.ts:432) carries id, provider, name, kind, title, description, input, detail (ToolCallDetail), suggestions, actions (AgentPermissionAction[] with behavior/variant/intent), metadata. ToolCallDetail (line 197) is a typed union — shell {command, cwd, output, exitCode}, read {filePath}, edit {filePath, oldString, newString, unifiedDiff}, write {filePath, content}, search {query, toolName}, and more — the complete substrate for class-level whitelist decisions.

**Thread-2 verdict:** no capability gap to register. The spike's capability question is answered in the affirmative — enumerate via snapshot pendingPermissions plus the wire event stream, respond via handle.respondToPermission, all reachable from the plugin context with zero platform change requests. If a gap candidate emerges in implementation it will be narrow (e.g. element-shape confirmation), not structural.

## THREAD 3 — composition design: hook-plane primary, seat-level for stragglers

### What already exists — the primary is real, not planned

WS6-02's deterministic mediation is implemented machinery, verbatim in hooks.ts:

- classifyShellPermission (line 371) — the mechanical read-only classifier: whitelist-only intrinsically-read-only single simple invocations; subcommand-aware shapes for multi-effect binaries (git whitelisted subcommands only); everything else falls through to the Human untouched. The classifier may only ever ADD auto-approval — documented invariant at lines 186-193.
- Adversarial hardening already ratified: LONG_FLAG_DENYLIST/SHORT_FLAG_DENY_CHARS (lines 289-303) — git --output=<file> overwrite paths and similar write-capable invocation shapes explicitly denylisted; tilde/caret revision syntax deliberately allowed with the reasoning documented in situ.
- mediatePermissionIfReadOnly (line 423) — strictly per-request one-shot allow, never persistent/always-allow; one retry absorbs the registration race; any failure falls through to the Human exactly as if the mediation layer did not exist.
- The audit discipline is already doctrinal: lines 264-287 — "whitelisted binaries carry documented execution and write-capable invocation shapes that a binary-granular whitelist never sees. Audit per whitelisted family."

### The composition architecture

Layer 0 (existing, primary, unchanged): hook-plane deterministic mediation. Handles read-only shell tool requests at the platform's permission hook — before the request becomes a decision anyone must make. Byte-untouched per the composition constraint.

Layer 1 (proposed, additive): native self-mediation for whitelisted stragglers — a seat-level responder inside the room that answers requests the hook plane cannot reach or does not cover. Stragglers are real and evidenced: non-shell tool kinds the shell classifier never sees (write-path tools with read-only semantics, search/web classes, MCP read tools); requests on seats whose hook-plane coverage has gaps; and per the thread-1 evidence, anything arising on postures the hook plane does not mediate.

Composition rules:
1. The seat-level responder mediates ONLY what a whitelist names — same invariant as the hook plane: may only ever add auto-approval, never deny, never modify inputs.
2. Anything outside the whitelist pends for the Human untouched — identical fallthrough semantics to the hook plane.
3. The responder never answers its own seat's requests without the same mechanical classification standard — no self-trust escalation.
4. One-shot allow only — never selectedActionId persistent actions, never updatedPermissions mutations. The response surface's powerful fields (updatedInput, updatedPermissions, interrupt) are excluded by design, not by capability.

### The whitelist taxonomy — grounded in the ToolCallDetail evidence

Safe seat-level classes (candidates for whitelisting, each independently auditable):
- shell read-only invocations that escape hook-plane coverage for structural reasons (same classifier standard, reused verbatim — classifyShellPermission is exported and pure)
- read/search kinds intrinsically: detail.type read, search including web_search — information ingress, no mutation
- question-kind requests where the question is answerable from room state mechanically — highest-value straggler class per the kind taxonomy, and the class no execution-mode can auto-answer

Always-Human classes (never whitelisted at any layer):
- write/edit detail types — mutation of any file content
- shell invocations outside the read-only whitelist — same boundary as the hook plane
- destructive operations: deletion, force-push, history rewrite, process termination
- credential-touching: any auth, token, key, or secret-adjacent input
- network-egress-capable shell shapes beyond whitelisted read-only queries — exfiltration surface
- mode-kind requests — posture changes are governance decisions
- anything carrying updatedPermissions suggestions — permission-system self-modification is always Human

### Design recommendation for A2-phase-2

Implement Layer 1 as a pump-integrated or event-driven responder inside the plugin: enumerate pendingPermissions per room seat (snapshot surface, verified live), classify against the whitelist reusing the exported classifier machinery, respond through paseo.agents.ref().respondToPermission one-shot-allow, fall through otherwise. Doorbell/attention events already exist for permission before/after (hooks.ts:148-177 — permissionEvent before/after doorbell inputs) so mediation actions are attention-visible by construction. Zero platform dependencies; zero WS6-02 contact; the straggler population is evidenced as real (the 240-strong pending archaeology and the drain schedule's reason for existing).

## Honest residuals

1. completed-vs-pending discrimination between mediation-auto-allow and platform-auto-resolution is impossible from contentless records — the two mechanisms are confounded for the historical population.
2. pendingPermissions element shape unverified (empty everywhere live) — wire-event shape is the specified fallback.
3. Mode history is not recorded anywhere — f6410679's pendings cannot be attributed to a posture with certainty.
4. No disposable-daemon experiments were needed; the active-experiment budget is unspent and available to phase-2 for end-to-end validation of the responder path.
