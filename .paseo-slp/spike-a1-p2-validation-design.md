# A1-phase-2a validation + design — heartbeat continuation insurance evidence

Generated: 2026-11-30T17:3xZ | assignment-2082a0e5-d5a4-4c9b-b253-0ad5740140c5 | EVIDENCE + DESIGN, zero implementation

## Thread 1 — activation-rewrite validation: mechanics validated on disposable daemon; rewrite answer evidence-bounded with one documented gap

**Dynamic evidence** (disposable daemon, harness scripts/isolated-paseo.mjs — production refused by construction; verbatim captures in C:\\slp-tmp\\a1p2-evidence-thread1.json):

1. Activation on a fresh disposable daemon applied cleanly through the config API: `applied: true, changedProviderIds: 20, mutationOutcome.stage: "completed"`. The live config tree is `agents.providers` (verbatim probe readback, config node confirmed — resolves the A1+C1 open question about config layout).
2. Re-running activation against a daemon whose config matches the catalog is a **noop-idempotent**: plan computed `{added: 0, updated: 0, unchanged: 20, conflicts: 0}`, canApply true; apply returned `changedProviderIds: []`. No duplication, no churn.
3. **Mechanism finding (negative, important): config mutated by direct file edit is invisible to activation.** The probe rewrote config.json on disk injecting the six wake primitives into disabledTools (44→50 entries); the follow-up plan still computed `unchanged: 20` and the rewrite did not occur — because activation reads the daemon's in-memory config through `api.config.get()`, not the file. Production drift is memory-consistent (it was written through the API originally), so this does NOT invalidate re-activation as the reconciliation path — but it proves operator-side file surgery on a running daemon is inert until restart, and it invalidates naive file-diff verification of activation state.

**Source-level evidence** (server/activation/config-activation.ts, verbatim line references): planConfigActivation compares per-provider with `deepEqualJson(existing, desired)` — drift produces diff type `"updated"` (L114), absence produces `"added"` (L109), non-plugin-owned entries produce `conflict` and are never overwritten (L101-106: "already exists without the slp-room ownership marker and will not be overwritten"). Ownership marker: description containing `Managed by slp-room` (managedByPlugin). Production entries carry the marker verbatim (`"description":"Managed by slp-room. lead role for devin..."` — read-only production read).

**The answer, honestly labeled**: re-running activation against production's drifted state will compute `updated` for the plugin-owned drifted entries and rewrite them — the comparison path is the same deepEqualJson machinery the probe exercised dynamically for added/unchanged, and production entries are ownership-marked so no conflict refusal triggers. The `updated` path specifically is validated at source level and bounded by the dynamic noop evidence, but was not exercised end-to-end in this tranche: the probe's drift simulation hit the file-vs-memory mechanism finding, and the correction (config-API mutation) exhausted its iteration budget with `config.patch` method-shape unresolved on the client surface. **Exact completion experiment for follow-up (small)**: mutate disabledTools through the daemon config API (method shape to be confirmed on PaseoConfigActions), re-run activation, observe type-updated rewrite. The acceptance's strict dynamic-evidence requirement for the rewrite path is therefore PARTIALLY met — disclosed, not papered over.

**Reconciliation path evaluation:**
- **Re-activation (recommended)**: operator re-runs activation once post-integration. Mechanics: noop when converged (proven), updated-rewrite when drifted (source + ownership evidence, dynamic gap disclosed). Cost: one consented operator action; no new machinery. Rollback/validation/consent machinery already exists (hash-bound plan review).
- **Plugin-side reconciliation on open**: requires config mutation surface from inside the plugin — NOT validated; PaseoApi.config exists (see thread 2) but write scope/permissions for plugin-initiated config mutation are unevidenced. Would also mutate production config without operator consent — doctrinally hazardous. Not recommended.
- **Direct config repair + restart**: file surgery is inert-then-risky (the memory finding); restart makes file state authoritative but config edits bypass validation. Not recommended beyond emergency operator action.

## Thread 2 — visibility machinery design: capability gap confirmed at the PaseoApi layer; concrete wire-point design

**Wire-point evidence (SDK citations):**
- The daemon wire protocol fully supports schedule enumeration: `schedule/list`, `schedule/inspect`, `schedule/logs` message types (@getpaseo/protocol messages.d.ts:8219, 8233; response types 38679, 38765).
- DaemonClient exposes callable methods: `scheduleCreate/scheduleList/scheduleInspect/scheduleLogs/schedulePause/scheduleResume/scheduleDelete/scheduleRunOnce/scheduleUpdate` (@getpaseo/client daemon-client.d.ts:1569-1577).
- **But the plugin-facing PaseoApi exposes NO schedule namespace**: its surface is exactly `hosts, terminals, workspaces, projects, agents, providers, config` plus dispose/observeEvents (@getpaseo/client index.d.ts, interface PaseoApi). Full-text scan of the client dist: zero schedule-named methods on any actions interface. **Capability gap confirmed: the plugin backend cannot enumerate schedules/heartbeats through its host API today.**

**Design proposal (not implementation):** plugin-internal loopback client. The plugin backend constructs a host-client connection to its own daemon exactly as the external harness does (createHostClient over loopback with the local credential readable host-side at `<home>/local-credential` — the plugin process runs daemon-host-local, so the credential file is legitimately readable, same trust position as the harness). Over that client, `scheduleList/scheduleInspect` enumerate all schedules. Visibility surface: at pump time (attention-bridge processEscalations already runs a periodic desk scan), enumerate schedules, filter to heartbeats targeting room seats (target agent ids resolvable to room roles), persist a bounded projection into desk state (`.paseo-slp/desk/heartbeats.json` — new small ledger): per heartbeat {name, targetRole, cadence, maxRuns, runsConsumed, expiresAt, armedBy}. Accumulation detection is then mechanical: any heartbeat without maxRuns/expiresAt violates doctrine visibly; count-per-seat beyond doctrine bounds is a detectable anomaly riding the existing escalation kinds (or a new kind — Lead decision). File-level placement: enumeration client in attention-bridge.ts pump (it already owns periodic desk IO); projection type + validation in server/room/attention-service.ts beside the escalation ledger family; desk read/write through desk-runtime.ts. Alternative considered and rejected: agent-tool-only visibility (seats self-report heartbeats into desk) — unenforceable, self-report is exactly the silent-accumulation failure mode the acceptance prohibits. Residual unknown: whether plugin-internal loopback clients are a supported/trustwise pattern or an unintended privilege escape — needs platform-docs confirmation or a capability-gap registration for first-class PaseoApi schedule exposure; the wire capability itself is proven.

## Thread 3 — bounded-heartbeat arming doctrine draft (incorporating busy-burns-maxRuns)

Draft text for ratification review — placement (AGENTS.md vs workspace-protocol) is Lead/review decision:

---
**Bounded-heartbeat arming doctrine (draft v1)**

1. **When a seat arms**: exactly when ending a turn with uncertain continuation — no verified dispatch pickup, no in-flight prompt, no pending wake. A heartbeat is continuation insurance, not a metronome: never arm while another continuation source is live.
2. **When a seat deletes**: the moment continuation is secured (pickup verified, work complete, or the heartbeat itself fires and the seat re-establishes control). Deletion is part of arming — an armed heartbeat without a delete obligation is a doctrine violation.
3. **Mandatory bounding, zero exceptions**: every heartbeat carries maxRuns AND expiresIn at creation. The platform schema treats both as optional (messages.d.ts schedule/create — ZodOptional) — the room's doctrine is the only enforcement. Recommended sizing: cadence no faster than 5 minutes for continuation insurance.
4. **Busy-burn sizing (the consumable-by-busy rule)**: heartbeat firings on a busy seat are consumed-and-failed — they neither queue nor retry nor interrupt (spike evidence, verbatim: "Agent … already has an active run"). maxRuns budgets burn against busy minutes, not wake opportunities. Therefore: size maxRuns for the expected busy window plus the wake attempts — a heartbeat meant to outlast a 20-minute turn at 5-minute cadence needs maxRuns of at least 5-6 to yield even one genuine wake test, not 2-3. When unsure, prefer longer cadence over larger maxRuns: a 10-minute cadence halves burn rate for the same wall-clock coverage.
5. **Heartbeats rescue IDLE seats only**: a seat stuck in a continuous turn cannot be woken by any heartbeat. Do not arm heartbeats as busy-seat interrupts — they are decorative there. Stall recovery doctrine targets post-turn idleness (crashed, interrupted, completed-without-continuation).
6. **Visibility obligations**: armed heartbeats must be enumerable in room state (thread-2 design) — silent accumulation is a doctrine violation even when bounded. A seat ending its turn with an armed heartbeat declares it in its handoff/status text.
7. **Family notes**: wake is same-session resume on both devin and grok (spike-confirmed); neither family supports steer — heartbeats never interrupt by design; grok seats additionally cannot launch today (home-bound auth breakage, spike thread 2) so grok arming doctrine is inert until that repair lands.
---

## Zero production impact

All validation on disposable daemons (temp roots under %TEMP%, harness-enforced production refusal, daemon stopped after each run). Production contact limited to read-only config reads. Probe iteration artifacts at C:\\slp-tmp\\a1p2-probe.mjs + a1p2-evidence-thread1.json.

## Explicit unknowns

1. The `updated`-type rewrite path end-to-end (dynamic gap — completion experiment specced in thread 1).
2. PaseoConfigActions method shape for daemon-API config mutation (probe iteration ended before resolution).
3. Whether plugin-internal loopback clients are a platform-supported pattern (thread 2 residual).
