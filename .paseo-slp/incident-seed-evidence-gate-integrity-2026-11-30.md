# Incident seed — evidence-gate integrity items (2026-11-30)

Source: supervisor verified-findings digests (overnight interrogate, adversaries 2+3).
Registered for the next governance batch; neither is in the critical path of the
in-flight FIX-escalation-closure tranche. Item 1's PRACTICE is adopted Lead-side
immediately (post-commit verification on every artifact-touching integration).

## Item 1 — integration evidence hole: tracked-only hygiene scan vs untracked-at-verify artifacts

Mechanism exactly understood: the repo hygiene test scans TRACKED files only.
Measurement/evidence artifacts are untracked during pre-commit verification
(gitignored .paseo-slp/), then force-added at integration commit — tracking
state changes test coverage across the commit boundary. The pre-commit green is
honestly run but structurally incapable of covering what gets committed.

Retroactive closure for tonight's chain: post-commit verify at HEAD 82dc59c
(both artifact commits tracked) — exit 0, 657/657/0. Both artifact integrations
are clean under the corrected lens.

Systemic fix candidate: post-commit verification recorded in the integration
attestation (rerun verify:source after commit, record result as gate evidence).
Cheap; doctrine-surface change. Candidate for the A5 review/doctrine tranche or
the governance batch. Until ratified, the Lead applies it as practice.

## Item 2 — PowerShell gate false-green

Verified by adversary-2 with a real GateRunner probe (evidence:
%TEMP%\interrogate-overnight\adv-2-findings.md findings 1-2): PowerShell records
green exit-0 for cmdlet/error-stream failures (Get-Item missing path,
Write-Error). Any evidence chain whose gates run PowerShell commands can carry
false-green attestations.

Exposure assessment needed in the governance batch: the room's own verify:source
gate is npm/node-based (not directly affected), but any evidence chain citing
PowerShell-invoked commands inherits the risk. Fix candidate: gate-integrity
doctrine (evidence citations must use shells with faithful exit semantics, or
PowerShell invocations must carry explicit error-stream capture) — same batch as
escalation-closure if capacity allows, per supervisor.
