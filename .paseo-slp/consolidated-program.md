# SLP Consolidated Program — unified implementation map

Ratified by Human 2026-11-30. Supersedes lane-parallel framing: WS6 batch + Lane 2
NATIVE-ADOPTION + MP multi-provider are ONE program with explicit composition points.
Grounding: project-eval/de-xuat-cai-tien.md, lane2-native-adoption-shape.md, Paseo docs
study (paseo.sh/docs, /docs/mcp, /docs/cli, SDK reference) 2026-11-30.

## Standing constraints (binding for every tranche)

1. No standing LLM cognition for mechanical work — detection/escalation/lifecycle
   live in the plugin backend, which already holds full PaseoApi.
2. Nothing weakens WS6-02 posture or WS6-03 authority closure — everything composes on top.
3. Platform-docs-first doctrine: any capability-gap claim or new machinery against a
   perceived platform absence must cite the docs/SDK section checked.
4. Bounded-by-construction: every heartbeat/schedule/wake carries maxRuns + expiresIn.
   No unbounded recurring cost can exist.
5. Production room is not migrated — all provider/posture validations run on
   disposable rooms first.
6. Honest degradation: provider differences are surfaced in capability reports,
   never hidden behind abstractions.

## Epoch 0 — finishing now

- WS6-05 thinking-max benchmark (measurement-only, cost exporter as harness).
  Output feeds epoch-3 seat-budget decisions and the research pre-registration.

## Epoch A — native foundations (Lane 2 items, family-aware design)

Order matters; each item is one tranche unless Lead merges cheap ones.

- A1. Heartbeat continuation insurance — enable create/delete_heartbeat for
  lead+supervisor (check the WS4-01 code-vs-live-config divergence: source already
  allows six bounded wake primitives, live config still denies — reconcile and pin).
  DESIGN CONSTRAINT: heartbeat doctrine must be family-aware from birth (cadence,
  resume semantics differ per provider) so MP epoch does not rework it.
  Acceptance: disposable-room error-state recovery without Human rescue; zero
  unbounded heartbeats possible; heartbeats visible in desk/room state.
- A2. Permission self-mediation — native list/respond_to_permission for whitelisted
  classes on lead/supervisor; destructive/sensitive still reach Human.
- A3. KI-17 recalibration — verify idle-seat self-heal claim from official plugin
  docs against production behavior; correct KI register and possibly relax
  reload-timing doctrine for truth/semantics repairs.
- A4. Register upstream gaps: SDK lacks schedules namespace; Devin provider absent
  from usage reports; CostUsd field uncomputed. Correct WS4-03 record (gap is
  typed-SDK-only; CLI+MCP expose capability).
- A5. Docs-first doctrine into review surface (gap reports must cite docs sections).

## Epoch B — posture architecture unification (Lane 2 steer/toolPolicy + MP-1 merged)

These were two half-problems of one architecture; merge deliberately.

- B1. Steer channel evaluation — verify devin steer capability, then per-family;
  encode steer-vs-queue delivery doctrine for escalations/corrections.
- B2. toolPolicy spike — native creation-time preapproval rules vs WS6-02 modeId
  composition. Deliverable is evidence, not a predetermined change.
- B3. Per-family posture resolution — replace devin-only modeId literals with a
  resolution table keyed by discovered capabilities (inspect_provider/listModes):
  devin smart/ask (already spike-proven); grok modeless falls back to toolPolicy
  preapproval or human-mediation — honestly reported. (Claude/codex rows are
  parked with their auth, not deleted — the table must accommodate them when
  the subscription situation changes.) Grok gets WS6-02-method spike evidence
  on disposable rooms.
  Acceptance: grok passes zero-click-to-first-assignment with destructive
  operations still reaching the Human.

## Epoch C — provider expansion (MP-0..MP-3, rescoped 2026-11-30)

SCOPE AMENDMENT (Human ratified): the paid provider reality is **devin + grok
only**. Codex/claude are out of scope until the subscription situation changes
(codex login rejected 401, claude loggedIn:false — both parked, not pursued).
This sharpens rather than shrinks the epoch: grok is modeless (modes=0 per
diagnostic), which makes the B3 posture fallback path critical rather than
optional — grok seats CANNOT use modeId posture at all.

- C0. ~~Human-side auth~~ PARKED — no codex/claude work until Human decides otherwise.
- C1. Capability matrix artifact — for devin + grok: modes, models,
  persistence/resume semantics, steer support, thinking options, session quirks.
  Repo-resident, probed via inspect_provider + disposable evidence for semantics.
- C2. Model/thinking picker in activation UI — surface existing RPC params;
  populate from live list_models (devin 121, grok 6); additionalModels in
  catalog for grok family.
- C3. Single-family validation room (disposable): full-grok end-to-end
  (activation -> assignment -> review -> integration, no Human rescue).
  Validates continuation semantics + KI-17 behavior + posture fallback per family.
  Grok modelessness makes this the real test of B3.

## Epoch D — composition (MP-4 + heterogeneous review)

- D1. Mixed-family rooms: per-role family selection at creation
  (e.g. lead claude / peer codex / reviewer devin).
- D2. Heterogeneous review policy: reviewer family differs from implementer when
  risk demands true independence — this is the correct test of the review-value
  hypothesis (same-model review shares blind spots).
- D3. Cost-per-family economics via cost exporter — cross-family assignment cost
  comparison becomes measurable.

## Epoch E — strategic phases (from de-xuat-cai-tien.md, gated)

Unchanged, sequenced after A-D consolidate:
- E1. Deterministic attention kernel (decision objects, actionable cards).
- E2. Mechanics out of cognition (gate execution, integration executor, contract generation).
- E3. Episodic cognition — NOW CHEAPER: paseo run --output-schema + autoArchive +
  bounded schedules are native infrastructure; no build needed, only adoption.
- E4. External validation against single-agent baseline — the kill/continue gate.

## Forks — resolved 2026-11-30

1. Research-artifact vs production framing — RESOLVED: research artifact with
   pre-registered kill gate, per the supervisor's recommendation. The
   pre-registration document at .paseo-slp/research-preregistration.md is the
   binding artifact; Epoch E executes inside its frame.
2. Non-devin auth (C0) — RESOLVED as parked: devin + grok are the only paid
   providers. Codex/claude rows remain in the posture table design but no work
   is spent on them.

## Non-goals (unchanged)

- No 5th provider family until 3 validate. No SQLite migration, crypto hardening,
  multi-provider expansion beyond validated families, standing reviewer/watcher.
- No migration of the production devin room — it keeps running; new capabilities
  prove themselves on disposable rooms first.
