# slp-room — Windows-first SLP plugin for Paseo

## Verification commands
- **Performance numbers:** any perf claim (before/after, regression, library/config choice) must satisfy `docs/benchmark-checklist.md` — evidence from runs not guesses, limiter named, 5+ alternating runs with median/range, errors counted, work confirmed inside the timed region. Binding for all seats; a perf claim without the checklist answers is not evidence.
- Tests: `npm test` (node --test, strip-types; no build step)
- Typecheck: `npm run typecheck`
- Source verification: `npm run verify:source` (typecheck + tests)
- Environment check: `npm run doctor`
- Isolated smoke: `npm run smoke` (start + install + reload + slp_ping on a disposable daemon; never touches production)
- Live read-only verification: `npm run verify:live -- --home <paseo-home> --host <host:port> --workspace <cwd>` (never apply, explicit target required)
- Focused: `node --test tests/plugin/attention-bridge.test.ts`

## Windows shell gotchas on this machine
- NEVER use inline `node -e` — cmd quoting mangles it into shell-redirection artifacts (zero-byte junk files like `{x`). Write a script file and run that instead. Binding for all room agents.
- Never `.trim()` captured `git status --porcelain` output — the leading status space of the first line is significant; trimming creates false "staged" positives.
- Python file IO: always pass `encoding="utf-8"` (cp1252 default fails).
- PowerShell `$_` gets mangled by bash expansion — use node for process probes.
- Windows 8.3 short paths (HAFOCR~1) alias long paths; canonicalize with `realpathSync.native`.
- Plugin reload: `paseo plugin reload slp-room` — never reinstall (ID exists).
- **Reload-timing doctrine (ratified 2026-11-28, tuition: incident-e7cebd36 chain fork):** does the repair protect the room's own RUNTIME operations (locking, durability, corruption handling, desk write path)? Then reload IMMEDIATELY after integration — every minute deferred is a minute production runs unprotected, and the incident proved the hazard window is real. Truth/semantics/rendering repairs may batch-defer to amortize KI-17 session-orphaning cost. Binding for all seats making or advising reload decisions. **Sunset trigger (ratified 2026-11-30, evidence: A3-phase-1 spike verdict-2c51553e):** the batch-deferral half is priced on a platform defect, not a platform fact — measured reload cost is only 8-9s (x3 samples, disposable 0.17.4); the real cost is the orphaning aftermath, which the documented platform contract says should not exist. If a paseo upgrade delivers the documented rerun-on-reload self-heal (verify by inventory-level test, never by docs alone), batch-deferral loses its justification and reload-immediately becomes universal for all repair classes.
- **Review reachability doctrine (ratified 2026-11-28, tuition: FIX-08 dead operator RPC, production-live decorative wiring):** independent review must verify not only that contract handlers are semantically correct but that every defined contract is registered and reachable — the contract→registration wiring is part of the review surface (KI-16k applied to wiring, not just new code). A handler without its `server.handle` line is dead code passing review. Binding for all review verdicts.
- **Dispatch-confirmation discipline:** every Lead→peer dispatch requires pickup verification (assignment transition or active-turn evidence) before the Lead ends its turn; mid-task turn-ends need explicit re-prompt. Fire-and-forget has no error surface (KI-15 family).
- **Continuation-source rule (ratified 2026-11-29, tuition: 15-hour overnight stall):** never end your turn without at least one pending continuation source — an armed notifyOnFinish chain, an explicit in-flight prompt, or a scheduled wake. Turn-end with intent but no continuation source is the stall seed; the room has no self-perpetuation, self-intent generates no notification. Implementer seats: turns end only at evidence-chain completion, reopen submission, or explicit blockage.

## Production Paseo on this machine
- Daemon home `C:\Users\Hafo Creative\.paseo`, listen `127.0.0.1:6767`, version 0.17.4.
- Devin session storage CANNOT be redirected (DEVIN_SESSIONS_DIR/APPDATA): the CLI resolves its canonical per-user store inconsistently and resume breaks with "Session not found". Python tooling in seats uses the real user-site (pytest is installed there).
- Live E2E evidence fixture: `%TEMP%/slp-prod-e2e-fMm0Qm` (kept as evidence bundle; `evidence-ui/` holds app screenshots).

## Driving the Paseo app with agent-desktop (headless MCP)
- Ref-based clicks/types always fail `AMBIGUOUS_TARGET` — Electron renderer snapshots never complete, so identities are unprovable. `desktop_find` also times out on the full tree.
- What works: `desktop_list_windows` (find `Paseo.exe` window id), `desktop_restore`, `desktop_screenshot`, and `desktop_press` key combos (keyboard input does reach the app).
- Navigation recipe: `ctrl+k` opens the command palette → type query via single-key `press` combos → `tab` cycles scope tabs (All/Workspaces/Files/Actions) → `return` selects.
- Vietnamese IME/telex is active in palette input: `ee`→`ế`, so "peer" becomes "pế" and "refresh" becomes "rếh". Prefer queries without double vowels ("lead", "activation", "slp").
- Minimized windows return an empty Chromium a11y tree — restore first, snapshot after.
- A plugin reload can wedge the app's plugin surface into a black empty webview (a11y alive, zero text nodes, window title keeps the panel name). Recovery: close Paseo.exe and relaunch `AppData\Local\Programs\Paseo\Paseo.exe` — the daemon, plugins and agents are separate processes and unaffected. Use `desktop_focus_window` before `desktop_press` when SendInput reports a background target.
- `.tsx` files cannot load under `node --test` (ERR_UNKNOWN_FILE_EXTENSION) — keep testable logic in `.ts` modules (status-store, slash parser) and test those.
- Headless agent-desktop blocks ALL cursor-moving input (mouse-click, mouse-wheel, drag -> POLICY_DENIED); only keyboard `press` reaches the app. Scrolling inside a plugin webview is impossible headless - capture above-the-fold evidence only, or run agent-desktop with `--headed` when scroll/click is essential.
- Vietnamese text input: never type diacritics key-by-key (telex mangles). Use `desktop_clipboard_set` then `ctrl+v` - paste bypasses IME entirely.
- Plugin commands are workspace-scoped: they only appear in the command palette after a workspace is open (open one via palette: paste workspace name, return). The activation command is `Kich hoat SLP cho workspace` with keyword `activation`.

## Post-reload agent-tool restoration (KI-17, confirmed 2026-11-28)
- After every production plugin reload, all `slp_*` agent tools vanish from sessions opened before the reload (they bind per-session at open time; the new plugin process has never seen live sessions). Plugin RPC/dashboard surfaces are unaffected.
- Restoration mechanism — CONFIRMED by experiment: **session resume re-injects**. For closed/idle seats, simply prompting the agent respawns its process (resume) and the tools return. No manual process kill needed in the normal case.
- After a reload: expect the outage, prompt each seat that needs desk tools, and never interpret post-reload "tool not found" as a connectivity failure (KI-13 synergy — verify tool names against live inventory first).
- Seats whose sessions were opened AFTER the reload are unaffected. If a seat is mid-run during the reload its process keeps the orphaned bindings until its session resumes.

## Dispatch-confirmation discipline (binding 2026-11-28, KI-15 family)
- Every Lead→peer dispatch MUST be pickup-verified before the Lead ends its turn: evidence is a peer active turn (get_agent_status running) or an assignment transition — never fire-and-forget.
- Same for mid-task continuations: a peer that ends its turn mid-assignment needs an explicit re-prompt; nothing auto-continues it. Silent stalls have no error surface — the supervision loop only catches them late.

## Bounded-heartbeat arming doctrine (ratified 2026-11-30, A1-phase-2b; incorporation of the A1+C1 spike's busy-burns-maxRuns finding)

1. **When a seat arms**: exactly when ending a turn with uncertain continuation — no verified dispatch pickup, no in-flight prompt, no pending wake. A heartbeat is continuation insurance, not a metronome: never arm while another continuation source is live.
2. **When a seat deletes**: the moment continuation is secured (pickup verified, work complete, or the heartbeat itself fires and the seat re-establishes control). Deletion is part of arming — an armed heartbeat without a delete obligation is a doctrine violation.
3. **Mandatory bounding, zero exceptions**: every heartbeat carries maxRuns AND expiresIn at creation. The platform schema treats both as optional (messages.d.ts schedule/create — ZodOptional) — the room's doctrine is the only enforcement. Recommended sizing: cadence no faster than 5 minutes for continuation insurance.
4. **Busy-burn sizing (the consumable-by-busy rule)**: heartbeat firings on a busy seat are consumed-and-failed — they neither queue nor retry nor interrupt (spike evidence, verbatim: "Agent … already has an active run"). maxRuns budgets burn against busy minutes, not wake opportunities. Therefore: size maxRuns for the expected busy window plus the wake attempts — a heartbeat meant to outlast a 20-minute turn at 5-minute cadence needs maxRuns of at least 5-6 to yield even one genuine wake test, not 2-3. When unsure, prefer longer cadence over larger maxRuns: a 10-minute cadence halves burn rate for the same wall-clock coverage.
5. **Heartbeats rescue IDLE seats only**: a seat stuck in a continuous turn cannot be woken by any heartbeat. Do not arm heartbeats as busy-seat interrupts — they are decorative there. Stall recovery doctrine targets post-turn idleness (crashed, interrupted, completed-without-continuation).
6. **Visibility obligations**: armed heartbeats are enumerable in room state through the pump's projection ledger (`.paseo-slp/desk/heartbeats.json`) with mechanical accumulation detection (the heartbeat-anomaly escalation kind fires on unbounded or over-dense heartbeats) — silent accumulation is a doctrine violation even when bounded. A seat ending its turn with an armed heartbeat declares it in its handoff/status text.
7. **Family notes**: wake is same-session resume on both devin and grok (spike-confirmed); neither family supports steer — heartbeats never interrupt by design. Grok-family note corrected post-spike: the spike-era home-bound auth breakage (all four slp-grok providers in error state) was repaired when auth was copied into role homes — all five grok providers verified live read-only as available/Enabled in production on 2026-11-30, so this doctrine is live for grok seats exactly as for devin seats.
