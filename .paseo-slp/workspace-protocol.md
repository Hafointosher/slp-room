# Workspace Protocol — slp-room

## 1. Mission and current outcome

slp-room is a Windows-first Supervisor-Lead-Peer room plugin for Paseo. The current program outcome is to harden the room's operating machinery while preserving truthful production behavior: complete the ratified cheap-wins batch, then proceed through the ratified framework order WS4, WS1, WS2, WS3, and WS5 unless the Human or Supervisor resequences work.

The Lead owns framing, decomposition, routing, ownership, integration, verification, and technical verdicts. The Human retains final acceptance, product direction, cost decisions, irreversible actions, credentials, push, deploy, publish, production mutation, and every other external effect.

## 2. Authority

- Human-reserved decisions: product direction, cost, external effects, irreversible actions, credentials, push, deploy, publish, production data changes, and production plugin reloads.
- Supervisor may decide/ask: evidence-seeking interventions, sequencing recommendations, malformed-channel escalation handling, and framework coordination within the role boundary.
- Lead may decide: framing, decomposition, routing, ownership, integration, verification, technical verdicts, and local integration mechanics after an accept verdict.
- Peers must escalate: missing authority, wrong premises, dependency conflicts, scope drift, unapproved trade-offs, impossible acceptance criteria, and verification gaps.
- No lifecycle status, silence, passing test, gate result, or agent claim is Human acceptance.

## 3. Module and ownership map

| Area | Owner rule | Notes |
|---|---|---|
| `shared/desk-schema.ts` | Lead-controlled shared contract | Schema changes are contract-boundary changes and require exact review. |
| `server/desk/` | Lead-controlled durable desk core | Event log, reducer, store, authority, repair, lock. Direct desk-file writes are forbidden; use daemon-mediated tools or sanctioned repair scripts. |
| `server/plugin/agent-tools.ts` | Lead-controlled agent tool surface | Tool inventory, input schemas, authority checks, and reachability are review surface. |
| `server/plugin/` other than `agent-tools.ts` | Assignment owner may write only when in scope | RPC handlers, desk runtime, activation, attention bridge/runtime, room runtime, merge adapter, hooks. |
| `server/room/` | Lead-controlled room orchestration contract | Room errors and typed refusals are shared contracts. |
| `server/integration/` | Lead-controlled integration machinery | Gate runner, merge queue, git runner, artifact stores. |
| `server/attention/` | Assignment owner may write only when in scope | Trigger catalog and heartbeat machinery. |
| `server/activation/`, `server/provider/`, `server/util/` | Assignment owner may write only when in scope | Activation, provider homes, canonical paths/process helpers. |
| `client/` | Assignment owner may write only when in scope | UI rendering truth is production-visible; fixture shape must match production envelopes. |
| `tests/` | Assignment owner may write only within scoped test files | Prefer non-vacuous pins tied to production behavior; do not add tautologies. |
| `docs/` | Lead-controlled governance/documentation unless assigned | Known-issue registration and doctrine updates are governance content. |
| `.paseo-slp/` | Runtime state and local governance; never commit | Desk state, workspace protocol, scratch handoff/plans. Do not edit `desk/` directly. |
| `.devin/skills/` | Local operator tooling; never commit unless explicitly reclassified | Not part of the production plugin contract. |

## 4. Shared contracts and invariants

Peers may not change these unilaterally:

- Desk event sourcing remains append-only; history is never edited. Corrections are new events or explicit governed repair.
- Durable desk mutations go through the daemon-mediated tool/RPC surface and the live store. Direct ledger/event manipulation is forbidden outside disaster repair.
- Lead authority is required for assignment creation/update, verdicts, integration enqueue/attempt recording, and privileged desk mutations. Peer authority is required for peer handoffs. Reviewer independence is required for independent review.
- Candidates must be stable, exact, inspectable, and evidence-bound. A ready handoff is not acceptance.
- Scope is exact-path hygiene. If implementation mechanically requires a path outside scope, stop before editing it and submit a reopen.
- Snapshot digest hygiene: candidate digest, base, changed paths, and post-commit digest must be independently reproducible when required.
- `npm run verify:source` is the single composite final gate. Assignment acceptance must not redundantly require `npm test` plus `npm run typecheck` when the composite gate is already required.
- Verification gates are run unpiped or with explicit exit-code capture. Evidence must be fresh after final edits.
- Integration is local-only unless the Human explicitly grants push, reload, deploy, publish, or another external effect.
- `replaceSeat` and other destructive/runtime-changing room operations are never used as tests against production.
- Agent-to-agent dispatch uses queue semantics by default. Never use steer on Devin/ACP unless interruption/replacement is intended. `success` plus `queued` is admission only, not pickup; verify pickup before ending the dispatching turn. If pickup fails, send a short escalation rather than resending the full payload. `notifyOnFinish` is continuation evidence, not proof of admission; keep an independent wake source when the critical path depends on it.
- Platform schedules are not self-describing and have no ownership field. The room must keep its own registry of schedule id, target agent, creating agent, room, and purpose for every schedule it creates.
- Room runtime communication is in English.

## 5. Repository tactics

- Install: `npm ci`
- Build: no build step for server tests; source runs through Node strip-types
- Test fast: `node --test --experimental-strip-types <focused test file>`
- Test full: `npm test`
- Lint/typecheck: `npm run typecheck`
- Gate command: `npm run verify:source`
- Gate timeout ms: 600000
- Generated files: none committed by the test/build path
- Runtime/generated local state: `.paseo-slp/`, `.devin/skills/`, `.playwright-mcp/`; never commit these directories
- Files/areas never to edit without approval: `.paseo-slp/desk/` by direct file writes, production daemon home, credentials/secrets, git remotes containing credentials, and security/compliance configuration

Windows-specific tactics:

- Never use inline `node -e`; write a script file and run that instead.
- Use Python or script files for structured shell argument passing when cmd quoting is risky.
- Python file IO must pass `encoding="utf-8"`.
- Do not trim `git status --porcelain` output in a way that loses leading status columns.
- Windows 8.3 paths may alias long paths; canonicalize when identity matters.

## 6. External effects

No push, deploy, publish, database, cloud, credential, network, production plugin reload, or production data effect is authorized by this protocol. Those always require explicit Human grant. Local commits and local verification are not external effects, but production reload is.

## 7. Review policy

- Independent review is required when risk, contract impact, uncertainty, or the workspace protocol requires it.
- Contract-boundary review is required when a shared contract or invariant changes.
- The reviewer must not have written the candidate.
- Review must verify both semantics and reachability: a defined contract or handler without registration/wiring is dead code, not evidence.
- Review findings must be exact-candidate and evidence-bound. Reviewer claims are evidence to inspect, not acceptance.

## 8. Evidence policy

- Required proof for implementation: exact commands, actual results, stable candidate identity, exact base/head/porcelain hygiene, digest identity when applicable, and complete/missing/failed/unverified claims.
- Required proof for diagnosis: quoted source evidence and reproducible observations.
- Commands must be recorded with cwd, exact invocation, exit status, and relevant output artifacts.
- The final composite gate is `npm run verify:source`; report exact pass/fail arithmetic and exit status. Do not duplicate component commands in acceptance unless a component-specific defect is being isolated.
- Evidence must be fresh after final edits.
- CRLF/platform notes: record Windows-specific behavior explicitly.
- Tool absence claims require positive inventory or direct-call evidence; truncation is not absence.
- Platform-gap claims (capability-gap records, upstream registrations, machinery built against a perceived platform absence) must cite the documentation sections checked where documentation exists, mirroring the perf-claim benchmark discipline: a gap claim without a docs citation is unverified prose, and review must treat it as such. Where no docs section exists, the report must say so explicitly — that absence is part of the upstream question.
- Shell-evidence blindness classes (ratified 2026-12-01, adversary F2/F7 dispositions — registered as review doctrine, deliberately not machinery): (a) PowerShell-cited evidence invoking pure-cmdlet operations carries a known green-blindness class — `$LASTEXITCODE` null semantics mean a failing cmdlet followed by a succeeding statement can still report exit 0 through the FIX-02 propagation pattern; reviewers must check whether cited commands are native (npm/git/node — propagation correct) or pure-cmdlet (green is weaker evidence requiring corroboration). (b) cmd `/v:on` delayed expansion in gates is deliberate FIX-02 design, not a defect — the `!var!`/`%var%` divergence from vanilla cmd is a registered narrow residual; evidence is unaffected unless a cited command itself relies on expansion-timing semantics, which reviewers should treat as a red flag requiring exact justification.

## 9. Escalation thresholds

- Human immediately when: external effects, irreversible actions, credentials, cost, product direction, production reload, or final acceptance are involved.
- Supervisor when: authority, ownership, false premises, malformed governance channels, sequencing, or review quality are at risk.
- Lead when: scope, dependency, verification, integration, reopen, or ownership decisions are needed.
- Peers escalate immediately when an acceptance item mechanically requires out-of-scope edits or when evidence cannot be produced honestly.

## 10. Handback contract

Every handback must include exact candidate/base, changed paths, commands actually run, actual results, complete/missing/failed/unverified claims, assumptions, residual risk, ownership state, and downstream-usable inputs.

A peer turn may end only at evidence-chain completion, reopen submission, or explicit blockage. Before ending a turn, every seat must have at least one continuation source: an armed notification chain, an explicit in-flight prompt, a scheduled wake, or terminal blockage with escalation.
