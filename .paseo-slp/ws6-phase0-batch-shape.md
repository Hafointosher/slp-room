# WS6 — Phase 0 consolidation batch shape (mission dispatch 2026-11-30, msg 2abe7447)

Human-ratified mission: execute remaining Phase 0 items 0.2–0.8 of `.paseo-slp/project-eval/de-xuat-cai-tien.md`. Push already done by Supervisor (origin synced at 2bd0122). Constraints: subtraction/measurement character — no new standing machinery, no Phase 1 scope (durable decision objects, UI cards, projection RPC). Reload doctrine per class. Post-dispatch report per precedent.

## Items and acceptance bars (verbatim-critical)

1. **COST INSTRUMENTATION (0.3)** — HIGHEST PRIORITY, every later decision needs it. Read-only dedupe-aware usage exporter over sessions.db: dedupe by request/message id (duplication ratios 2–2.8x measured); separate uncached input / cache-read / cache-creation / output — NEVER label cache-inclusive volume as billed cost. Per-seat and per-assignment attribution where possible. Reference: `%TEMP%\arena-eval\cand-3\` (token_audit.py, metric_duplication_audit.py), `%TEMP%\arena-eval\cand-1\` (cost_dedup.py family). ACCEPTANCE: reproduce five-seat table within small tolerance: Supervisor ~425–460M, Peer ~328M, Leads ~332M combined, watcher ~100M pre-retirement, deduped context-input. CONSTRAINT: lightweight exporter/report only — NO analytics platform or plugin-side subsystem (explicit non-goal).

2. **PERMISSION POSTURE (0.4)** — KI-21 path: spike FIRST on disposable room — smoke-test auto_accept, provider modeId, toolPolicy.preapproved surfaces; then implement per-role posture at creation (read-only/control-plane preapproved, shell/file mediated, destructive/external always Human). ACCEPTANCE: disposable room starts and reaches first assignment with ZERO human permission clicks. NO blanket bypass as the design.

3. **ORIENTATION (0.5)** — write `.paseo-slp/README.md` at workspace initialization: five lines — what the room is, who the seats are, how to message the Lead, what non-seat agents cannot do, where the desk lives. PLUS: Lead bootstrap asks for mission when mission unfilled rather than booting into void.

4. **FREEZE MULTI-SEAT CREATION (0.8)** — mark room mode experimental in UI; stop automatic creation of Supervisor/Watcher seats for new rooms. VERIFY FIRST what maximal retirement already changed about watcher spawn behavior — retire only what actually remains.

5. **AUTHORITY CLOSURE (0.2)** — verify what remains open post-retirement, then close: role-filter injected tool array at transformAgentOpenRequest (peer/lead/supervisor appropriate subsets); guard slp_incident_record + slp_capability_gap_record behind explicit authority or replace with structured handoff channels. Negative tests must prove unauthorized writes fail.

6. **THINKING-MAX BENCHMARK (0.7)** — measurement not code: identical small bounded tasks in fresh disposable sessions, thinking default vs max, measure input/cache/output tokens, wall time, correctness. Small sample fine — first measurement not publication. Numbers not vibes. If harness cost disproportionate, shape cheaper measurement and justify.

## Sequencing decision (Lead shaping)

- **WS6-01**: cost instrumentation (standalone, first — everything later needs it)
- **WS6-02**: permission posture spike+implement (largest)
- **WS6-03**: authority closure (verify-first, negative tests)
- **WS6-04**: freeze multi-seat + orientation (small verify/ops items batched — both creation-surface)
- **WS6-05**: thinking-max benchmark (measurement; shape after cost instrumentation exists — it IS the measurement tooling dependency)

Rationale: cost first per mission priority; permission posture second (independent); authority closure independent small; freeze+orientation batched as creation-surface items; benchmark LAST because the cost exporter from WS6-01 is its natural measurement harness — sequencing it before would force duplicate tooling.

## State

- [ ] WS6-01 assignment created/dispatched
- [ ] WS6-02..05 shaped+dispatched per dependency order
- [ ] Intake confirmed / post-dispatch report sent
