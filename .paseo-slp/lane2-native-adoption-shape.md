# Lane 2 revised — NATIVE-ADOPTION mission shape (Human-approved, supervisor dispatch 2026-11-30)

Sequence AFTER the WS6 batch completes; exception: item 1 MAY interleave if the tranche shape is cheap. Docs citations are grounding evidence already on record — verify wire-level details before implementation, do not re-litigate findings.

## ITEM 1 — heartbeat continuation insurance (highest priority)
create_heartbeat/delete_heartbeat are native daemon-level recurring prompts targeting the SAME agent; documented pattern: create with cron + maxRuns + expiresIn, delete when task completes. Currently DISABLED in every seat's paseoTools policy — the room locked the exact primitive whose absence it paid the 15h-stall tuition for. Work: enable heartbeats for lead+supervisor provider policies (evaluate peer), doctrine: when a seat ends a turn with uncertain continuation, arm a BOUNDED heartbeat (maxRuns + expiresIn mandatory, never unbounded), delete when continuation secured. Acceptance: a seat survives error-state/failed-wake in a disposable room without Human rescue; zero unbounded heartbeats possible; heartbeats visible in room state or desk so they cannot silently accumulate.

## ITEM 2 — permission self-mediation
list_pending_permissions + respond_to_permission native, enabled for lead/supervisor, never used. Define which permission classes seats may self-mediate (must compose with WS6-02, never weaken — destructive/sensitive still Human). Acceptance: disposable-room evidence a straggler whitelist class mediated without Human click; destructive still reaches Human.

## ITEM 3 — steer channel for delivery machinery
steer joins running turn (provider-capable), carries queued messages in order; unread steers LOST if turn stops. Evaluate where escalation/correction delivery should use steer vs queue; encode into doctrine/machinery. Verify devin-provider steer capability first.

## ITEM 4 — re-examine toolPolicy decision
orchestrator.ts ~line 47 records toolPolicy.preapproved deliberately absent. SDK documents config.toolPolicy exact preapproval rules for MCP tools at creation. Spike whether native toolPolicy simplifies/strengthens WS6-02 posture composition. "Keep current decision" is legitimate — deliverable is the evidence.

## ITEM 5 — register upstream gaps in desk
(a) SDK lacks schedules/heartbeats namespaces though MCP+CLI expose them; (b) Devin provider no usage report in paseo usage; (c) lastUsage CostUsd uncomputed (0) for this provider. Correct the record: WS4-03's capability-gap framing should note gap is typed-SDK-only while CLI+MCP expose the capability.

## ITEM 6 — KI-17 belief recalibration
Docs: reload marks sessions stale, each reopens before next idle prompt WITHOUT interrupting a running turn. Verify against production whether idle seats self-heal on next prompt (room's incident experience was mid-turn orphaning). Corrects KI register, possibly relaxes reload-timing doctrine for truth/semantics repairs. Evidence-based either way.

## ITEM 7 — platform-docs-first doctrine
Before registering any capability gap or building machinery against a perceived platform absence, the gap report MUST cite the docs/SDK reference section checked. Add to review/doctrine surface.

## CONSTRAINTS
(a) nothing weakens WS6-02 posture or WS6-03 authority closure — items compose on top; (b) no standing LLM machinery — dormant-native-capability adoption plus doctrine; (c) desk-recorded shaping decisions as usual; (d) outputSchema+autoArchive for episodic workers noted for Phase 3 only — no work now.

Report shape + sequencing decision when batch closes or earlier if item 1 interleaves.
