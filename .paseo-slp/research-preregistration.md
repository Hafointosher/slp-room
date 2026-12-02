# Research Pre-Registration — slp-room multi-agent coordination study

Status: DRAFT awaiting Human ratification. Once ratified, the criteria below are
frozen — they may be tightened with more data but never loosened retroactively.
Framing ratified 2026-11-30: slp-room is a RESEARCH ARTIFACT with a pre-registered
kill gate, not a production tool and not open-ended spending.

## Disclosure

This document was drafted by the room's supervisor seat — the most expensive seat
in the system being studied. Several experiments below measure the value of that
seat's own existence. The Human should weigh this conflict of interest; the
defense is that pre-registration itself is the protection: criteria fixed before
data cannot be rationalized after.

## Research questions

RQ1 — INVERSION: can a mechanical-kernel + episodic-cognition multi-agent
architecture coordinate work cost-competitively with a single-agent baseline on
real (non-self-referential) software tasks?

RQ2 — REVIEW-VALUE: does independent review (especially cross-family heterogeneous
review) catch defects that single-agent self-review misses, at a rate that
justifies the review cost?

RQ3 — SUPERVISION-VALUE: does a supervisor seat add measurable value beyond its
cost — interventions that prevent stalls, misrouting, or governance failures that
would otherwise reach the Human or waste seat-hours?

RQ4 — TRUTH-SUBSTRATE: what is the minimum truth machinery (event-sourced desk,
evidence chains, hash-linking) required for multi-agent correctness — and is the
current desk over- or under-provisioned relative to that minimum?

## Measurements and instruments (already existing or Epoch-planned)

- Cost exporter (WS6-01): per-seat, per-assignment ctx-in with dedupe correction
  and uncached/cache-read separation. All cost statements in token volumes,
  never billed dollars unless invoice data is supplied.
- WS6-05 thinking-max benchmark: harness for level-of-effort cost comparison.
- Epoch D heterogeneous review composition: the correct instrument for RQ2.
- Desk event log: full-fidelity record of interventions, stalls, escalations.

## Pre-registered pass/fail criteria

E4 external validation executes when Epoch E1 (attention kernel) lands or when
the outer timebound approaches, whichever comes first. Task battery: a fixed set
of real software tasks OUTSIDE the slp-room repo, run in two conditions:
(a) room-coordinated, (b) single-agent baseline on the same provider family.
Tasks and rubric to be frozen in an addendum BEFORE the battery is designed —
task selection after seeing pilot data would invalidate the gate.

RQ1 PASS: room completes >= 80% of battery tasks at <= 3x single-agent uncached
token cost per task, OR dominates on at least one axis (wall-clock time, defect
rate, Human interventions) without exceeding 5x cost. FAIL: neither.

RQ2 PASS: across the validation battery and Epoch-D heterogeneous review
operations, independent review catches at least one material defect per 5
reviewed candidates that the implementing agent's own final self-report claimed
was clean — evidence-bound findings, not style nits. FAIL: review adds only
process cost, no defect yield.

RQ3 PASS: supervision interventions documented in desk events prevent at least
one stall/misroute/governance failure per 40 seat-hours that independent evidence
shows would otherwise have cost more than the supervision cost. FAIL: supervisor
traffic is overwhelmingly relay/formatting. NOTE: a fail here means the
supervisor seat goes episodic or is retired — including the drafter of this
document. That is the point of pre-registering it.

RQ4 is descriptive, not gated: its deliverable is a documented minimum-machinery
analysis. No pass/fail.

## Kill gate

OVERALL PASS: RQ1 pass AND at least one of RQ2/RQ3 pass.
OVERALL FAIL (kill): RQ1 fail, or RQ2 and RQ3 both fail.

On kill: the room winds down to its transferable assets — desk, dispatch wrapper,
cost exporter, posture machinery, consolidated docs — which remain useful for
single-agent workflows. No shame in a measured negative result; an unmeasured
positive claim is the only failure mode that matters.

## Timebox

Outer bound: the external validation battery executes within 8 weeks of
ratification regardless of Epoch progress — perfection deferral is the
gold-plating trap cand-3 warned about. If Epoch E1 is not ready by then, the
battery runs against the then-current architecture and the result is recorded
honestly as a measurement of that architecture.

## What this document is not

- Not a commitment to any cost level — spending discipline is the standing
  constraint machinery (bounded wakes, no standing LLM cognition), independent
  of this gate.
- Not immutable: the Human can amend it prospectively at any time. Retroactive
  loosening after data is in is the one forbidden move.
