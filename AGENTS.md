# slp-room — Windows-first SLP plugin for Paseo

## Verification commands
- Tests: `npm test` (node --test, strip-types; no build step)
- Typecheck: `npx tsc --noEmit -p tsconfig.json`
- Focused: `node --test tests/plugin/attention-bridge.test.ts`

## Windows shell gotchas on this machine
- Python file IO: always pass `encoding="utf-8"` (cp1252 default fails).
- PowerShell `$_` gets mangled by bash expansion — use node for process probes.
- Windows 8.3 short paths (HAFOCR~1) alias long paths; canonicalize with `realpathSync.native`.
- Plugin reload: `paseo plugin reload slp-room` — never reinstall (ID exists).

## Production Paseo on this machine
- Daemon home `C:\Users\Hafo Creative\.paseo`, listen `127.0.0.1:6767`, version 0.17.4.
- Isolated provider homes under `.paseo-slp/provider-homes/` also isolate Python user-site packages per role home.
- Live E2E evidence fixture: `%TEMP%/slp-prod-e2e-fMm0Qm` (kept as evidence bundle; `evidence-ui/` holds app screenshots).

## Driving the Paseo app with agent-desktop (headless MCP)
- Ref-based clicks/types always fail `AMBIGUOUS_TARGET` — Electron renderer snapshots never complete, so identities are unprovable. `desktop_find` also times out on the full tree.
- What works: `desktop_list_windows` (find `Paseo.exe` window id), `desktop_restore`, `desktop_screenshot`, and `desktop_press` key combos (keyboard input does reach the app).
- Navigation recipe: `ctrl+k` opens the command palette → type query via single-key `press` combos → `tab` cycles scope tabs (All/Workspaces/Files/Actions) → `return` selects.
- Vietnamese IME/telex is active in palette input: `ee`→`ế`, so "peer" becomes "pế" and "refresh" becomes "rếh". Prefer queries without double vowels ("lead", "activation", "slp").
- Minimized windows return an empty Chromium a11y tree — restore first, snapshot after.
