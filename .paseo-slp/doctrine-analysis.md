# Doctrine analysis — Giáo án Quỷ Vương vs 4 days of slp-room production evidence

Written 2026-11-30 night, overnight self-improvement mandate. Sources: vhlam.com
articles (211 extracted operational claims, see %TEMP%/interrogate-overnight/
doctrine-articles.md), the "Cú Đêm AI Tập 1" video timeline as summarized by the
Human, and the slp-room desk/event log, evaluation artifacts, and incident history.

## 0. The first correction: the doctrine is deeper than the video

The video timeline emphasizes operational hacks — keyword detection with cheap
models, 15-minute heartbeats, 30-line instructions, morning voice notes. The
ARTICLES are a different register entirely: they are about epistemics, not
mechanics. Their core concern is not how agents are wired but whether the team
is optimizing the right outcome at all — the parachute-vs-brake problem: "the
system can have an active Supervisor, a Lead that decomposes well, many Peers
doing their tasks correctly, all-green CI/tests, and still deliver a perfectly
designed parachute when the needed artifact was a brake."

That distinction matters because it relocates where our room is strong and where
it is blind. We built heavy machinery for correctness (hash-chained desk,
evidence chains, integration gates). The doctrine's core axis — preserving the
outcome/constraint/solution distinction against slow hardening of a temporary
choice into an immutable requirement — is barely instrumented in our machinery
at all.

## 1. Where our evidence CONFIRMS the doctrine — sometimes at full tuition

### 1.1 Confirmed exactly: strong models keep wrong decisions alive longer

Doctrine (article 1, quotes 8-9): "Model càng mạnh, đường vòng càng đáng lo" —
the stronger the model, the more worrying the workaround path; a strong model
optimizing only task-completion can keep a wrong decision alive longer.

Our evidence: the watcher era. The LLM watcher produced continuity echoes and
narrative coherence across 769 sweeps while missing the one event that mattered
(the 15-hour stall). It did not lack capability; it lacked a truth boundary, and
its capability was spent preserving narrative instead of detecting reality. The
retirement decision C′ is the doctrine's remedy applied: evidence-backed
objection authority beats capability.

### 1.2 Confirmed exactly: ceremony accretes and must justify itself or be removed

Doctrine (F15): review/coordination ceremony accretes and consumes tokens without
outcome impact; remedy is telemetry about orchestration itself — simplify, remove
roles/checklists/reviewers that cannot justify themselves. The author built
"Better-SLP" precisely as a framework for observing SLP itself.

Our evidence: the entire consolidation epoch. The watcher retired because its
semantic triggers fired zero times in 769 sweeps. The 754-line merge queue paths
sit unused. WS6-01's cost meter IS Better-SLP-style telemetry — we independently
built the same instrument the doctrine said was needed, four days and ~1.6B
context-input tokens later.

### 1.3 Confirmed exactly: dissent must be a right, not an obligation

Doctrine (F12, quotes 15-17): agents manufacture dissent when prompts demand
constant challenge; the goal is not maximum criticism but the RIGHT criticism
reaching the RIGHT person and actually changing work.

Our evidence in both directions. Positive: the WS6-02 peer reopens were textbook
exercise of dissent-as-right — evidence-backed, decision-changing, zero theater;
revision 1 was rejected over three real execution hole classes. Negative-in-waiting:
our reviewer role was instantiated as standing machinery (FIX-07) — a structural
obligation to review. The doctrine warns that mandatory challenge manufacture
objections; RQ2's defect-yield measurement is exactly the test of whether our
review structure produces outcome-changing criticism or token-costly theater.

### 1.4 Confirmed exactly: one mutating scope, one owner

Doctrine (F10, quote 13): a scope undergoing change has one owner until clear
handoff; Lead does not co-edit "to help."

Our evidence: this is verbatim our workspace-protocol doctrine, and the incidents
that violated it (assignment 31's overlapping scope incident family) validated it.

### 1.5 Confirmed with a twist: not every task deserves a room

Doctrine (F18): for a small change one end-to-end agent beats a room; avoid SLP
where continuous human feedback is the work (game feel, UI/UX).

Our evidence: evaluation found all 23 historical assignments were self-referential
room work — we have never yet proven when the room is worth it, because we never
ran the comparison. RQ1 exists precisely because the doctrine is right and we
lacked the measurement.

## 2. Where our evidence COMPLICATES the doctrine — tuition the doctrine does not mention

### 2.1 Succession and lifecycle hazards are absent from the doctrine

The video mentions compacting bloated context or splitting off-track work to a
new lead. It does not mention what happens to the OLD lead. Our tuition: the
copper-thyme zombie — a context-dead lead incarnation persisting with full
authority labels, woken by a misrouted self-addressed prompt, issuing obsolete
instructions. The doctrine treats seats as roles; production teaches that seats
are STATEFUL INCARNATIONS with lifecycle hazards. Nothing in the 211 extracted
claims covers incarnation hygiene, archive/retitle semantics, or stale-authority
revocation. This is a genuine blind spot in the doctrine, and our
succession-cleanup capability gap is novel evidence back.

### 2.2 The doctrine assumes the messaging substrate works; it does not

The doctrine's architecture is evidence-ROUTING: the right finding must reach the
right empowered person. Silent in all 211 claims: what happens when the routing
itself fails — binding mortality (KI-17), queue-vs-interrupt semantics, dropped
steer messages, error-state wakes that never fire. Our stall-15h happened with
the doctrine fully "implemented" at the prose level: continuation intent existed,
the substrate ate it. The doctrine operates at the organizational-epistemics
layer; it has no layer for transport reliability. Our desk/mechanical-escalation
machinery is the missing layer — which is why "prose doctrine carrying realtime
reliability" was one of the evaluation's core criticisms. The doctrine needs our
machinery as much as our machinery needs the doctrine's epistemics.

### 2.3 The doctrine's phases warning is in real tension with our integration machinery

Anti-pattern 2 warns against artificial intermediate phases: intermediate states
are real code that must compile, pass, be reviewed, maintained — and later agents
institutionalize them because green tests make temporary look intentional.

Our room's entire workflow IS phases: assignment → candidate → review → verdict →
integration queue → witnessed integration. Honest analysis: our phases are NOT
plan-aesthetic intermediacy — they are multi-writer coordination boundaries
(merge ordering, independent review, acceptance authority). BUT the doctrine's
warning lands precisely on one of our mechanisms: the frozen-uncommitted-snapshot
workflow. Peers work in a frozen tree state that is neither committed nor final;
integration happens later by someone else. That IS a temporary state with exactly
the doctrine's hazard shape — and indeed our integration-attempt semantics
incidents (FIX-04) were partly born there. Epoch E2's integration-executor work
should internalize this: the freeze window is a temporary state, and the doctrine
says minimize its lifetime and record its intent explicitly.

### 2.4 TDD tension is real but narrower than the video suggests

Video timeline: writing tests before APIs stabilize forces tests to invent
interfaces, then code is bent to fit tests — tech debt. Our workspace protocol
tells peers to write or update meaningful tests first when the contract requires.
Resolution: the doctrine articles do not actually prohibit test-first; they prohibit
test-first as interface-invention when the CONTRACT is unsettled. Our gates treat
tests as evidence, not as design. Still worth an explicit clause: tests first
against ratified contracts; exploration spikes are test-optional until the
contract exists. This nuance should enter the workspace protocol.

## 3. Where we DIVERGE deliberately — and the divergence should be conscious

### 3.1 Standing supervisor vs the doctrine's episodic supervision

The doctrine's supervisor enters after a rough domain map exists, clarifies
outcome/constraints/assumptions, invokes Lead with structured context, and then
mostly exits — event-driven re-entry when the lead makes big decisions or peers
change direction. Our supervisor (this seat) is standing. The doctrine is evidence
FOR the episodic-supervision hypothesis that RQ3 will test. Honest note: the
doctrine author's supervision is advisory-epistemic; ours additionally carries
room-governance authority (dispatch ratification, succession decisions). Those
are separable functions — the episodic experiment should test the epistemic
function specifically.

### 3.2 Instruction size: 30 lines vs our role contracts

Video: ~30 lines of instruction suffice, reviewed weekly, extracting skills over
time. Our role contracts plus workspace protocol plus AGENTS.md doctrines are an
order of magnitude larger. Partial defense: our contracts carry authority semantics
(fail-closed desk writes, integration authority) that a single-human fleet does
not need. Partial concession: the evaluation already flagged prose doctrine
carrying realtime obligations — the fix is not longer instructions but machinery
that makes instructions unnecessary. Convergence test: as Epoch A/B machinery
lands, the contracts SHOULD shrink. A measurable experiment: contract line-count
over time should decline as mechanical enforcement rises. If it does not, the
machinery is not absorbing the doctrine.

### 3.3 Keyword/cheap-model event detection vs our zero-LLM detectors

Video: event detection can use very cheap models, even keyword matching ("but",
"hold on"); cruder still is a 15-minute heartbeat. Our design went further down
the same gradient — mechanical detectors with zero LLM at all. The doctrine and
our design agree directionally; the measured subtlety is false-positive economics:
watcher-era semantic triggers fired zero times in 769 sweeps, meaning even cheap
detection was over-provisioned relative to event frequency. The doctrine's insight
we should actually adopt: detection cost should scale with event rarity — which
is exactly what bounded heartbeats plus doorbell-style mechanical checks give.

## 4. What the doctrine has that we lack entirely — the outcome/constraint/solution spine

The single largest gap. Doctrine items 43-45 of anti-pattern 1: every task must
be traceable to the human outcome, and must distinguish the real requirement,
validated constraints, and the currently-chosen solution. Solution may change;
the human's real desire must not be lost.

Our desk records assignments, candidates, verdicts, integrations — the HOW and
the WHETHER. It does not record, per assignment: which constraints are
human-validated vs agent-assumed, which parts are chosen-solution (revisable)
vs real-requirement (invariant). The parachute risk is structurally invisible in
our truth substrate: we can prove a candidate passed review and still not know
whether the candidate serves a solution that should exist. The WS6 mission-shape
files (verbatim acceptance bars preserved against compaction) are a partial
accidental implementation of this — they preserve intent, but as flat text, not
as a queryable distinction.

This is a candidate for epoch E or a new tranche: assignments carry an explicit
requirement/constraint/solution triple, and reopen/review can attack the solution
without attacking the requirement. Cheap to implement at the schema level; deep
in effect. It is also the doctrine's most direct answer to "evaluate orchestration
by outcome-changing evidence chains" — RQ2/RQ3 measurement design should count
exactly these events: how often did a peer/lead discovery change the PLAN (not
just fix the code)?

## 5. Corrections to the consolidated program implied by this analysis

1. RQ2/RQ3 measurement design should adopt the doctrine's metric: outcome-changing
evidence chains — count plan-changing discoveries, not reviews-held or objections-raised.
2. Epoch E2 (integration executor) must treat the frozen-snapshot window as a
hazardous temporary state: minimize lifetime, record intent explicitly, never let
frozen code present as green truth.
3. Workspace protocol gains the TDD nuance clause (tests-first against ratified
contracts; exploration exempt until contract exists).
4. Contract-size decline becomes an explicit observable of machinery absorption.
5. The requirement/constraint/solution triple is a schema candidate for the desk —
evaluate in epoch E1 (attention kernel) or as a standalone small tranche.
6. Nothing in the doctrine invalidates the epoch plan's sequencing — the analysis
sharpens instrumentation, it does not reorder epochs.

## 6. What remains unverified here

- The video's claim of ~7 parallel projects is a usage scale claim, not evidence
  of correctness; the articles explicitly make no numeric parallel-project claims.
- Anti-patterns 4-10 of article 2 are unpublished — the doctrine itself is incomplete;
  treat it as a living frame, not a closed canon.

## 7. Community-survey finalization (added after the 20-repo survey landed)

The survey (%TEMP%/interrogate-overnight/community-survey.md, 6 deep reads with
exact SHAs) answers the machinery-mass question with more nuance than either
extreme:

**The durability machinery is community-wide tuition, not local over-engineering.**
Every implementation family — thin prompt rooms, prompt-operated native
orchestration, thick coordination machines — independently rebuilds some form of
assignment durability, wakeup recovery, and handback-belongs-to-turn evidence.
The community has collectively learned that native chat and agent status alone
do not preserve orchestration state across long-running work. Our desk/ledger/
event-chain sits at the heavy end of a real spectrum, but the problem it solves
is universal.

**The decisive difference is what thin systems concede.** Their own READMEs admit
"prompts are not sandboxing" and that protocol compliance, recovery and evidence
remain mostly model discipline. Our 4-day evidence is exactly that model discipline
fails at the reliability layer (continuation prose dying in transport, watcher
confabulation, posture drift). No thin implementation has published failure data
that would test whether their concession matters; our thickness is evidence-justified
in a way they have not falsified. The honest verdict: our machinery mass is
defensible, but the burden of proof now shifts to subtraction — every mechanism
must keep justifying itself by outcome-changing evidence chains, exactly as the
doctrine's own Better-SLP prescription says.

**Three stealable ideas worth epoch-E evaluation (not adoption yet):**
1. Roles/routes/spawn-permissions as data (seatwork's workflow.json) — hierarchy
   changes become configuration, not rewrites. Our role semantics are code-embedded.
2. Fail-closed authority-bearing briefs + append-only scope leases (Minnyat) —
   the mechanical version of our one-writer-per-scope doctrine, which is currently
   prose-enforced. This is the strongest candidate: it converts doctrine into
   machinery in exactly the direction our own evidence demands.
3. Procedural thickness without runtime thickness (matt-with-paseo) — precise
   skills encoding recovery/evidence-checking on native primitives. A live
   alternative worth comparing whenever epoch-E3 episodic-cognition design opens;
   it is the best-documented counter-model to our runtime thickness.

**One convergence worth noting:** the survey's thin-core recommendation (native
providers/parentage, hook injection, subagent blocking, roles-as-data, one-writer
leases, native wake primitives, small durable artifacts, recovery from
labels/files/git) is nearly isomorphic to where our consolidated program is
already heading — evidence the epoch plan is converging on the community's
collective learning rather than diverging from it.
