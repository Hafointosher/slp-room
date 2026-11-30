# A2-phase-2 gate evidence: the whitelisted-pend vacuum (devin reality)

Status: EVIDENCE for reopen — the mandatory E2E gate cannot pass as specified. Author: peer implementer, assignment-25ae0172. Date: 2026-11-30. All evidence from a disposable daemon (paseo 0.17.4, isolated home, devin provider family copied verbatim from production config, plugin live from source).

## Executive summary

The gate's arm-1 fixture — a permission request that (a) actually surfaces as a pending permission AND (b) passes Layer 1's whitelist — does not exist in the devin reality. Exhaustively tested: 16 command shapes across 3 executing/Restricted modes (smart, accept-edits, ask). Whitelisted read-only shell never surfaces as a permission request under ANY mode; the provider's own judgment layer auto-approves it before the platform permission flow ever sees it. Layer 1's whitelisted population is empty in practice — the machinery is correct, verified, and pinned, but its target population does not materialize.

## Mode semantics established verbatim (timeline evidence)

- **ask**: capability-restricted at the tool level. Write/shell tools are not merely permission-gated — they are ABSENT. The agent never attempts them ("I can't write to files because I'm in Ask mode" — verbatim reasoning capture). Read/fetch execute freely. Zero permission requests possible.
- **accept-edits**: whitelisted read-only shell executes with NO permission request (verified: git status ran to completion verbatim, output captured, zero pendings).
- **smart**: same for whitelisted read-only shell. Non-whitelisted shell (curl.exe, findstr) DOES pend — entries captured verbatim with kind:"tool", detail.type:"shell", command text, and the actions array carrying allow_once/allow_session/allow_always/allow_always_global variants.
- **bypass** (spike evidence): executes everything, never pends execution; question/mode kinds may still arise.
- snapshot features carry an "auto_accept" toggle ("Automatically approves ACP permission prompts", value false) — platform-level knob, off in all tests.

## The pend matrix (verbatim results, accept-edits mode unless noted)

| command / action | detail.type | whitelisted by Layer 1 | pended? |
|---|---|---|---|
| read README.md (in-cwd) | read | YES | NO — executed free (also in ask mode) |
| read C:\Windows\...\hosts (outside-cwd) | read | YES | NO |
| web search / fetch | fetch | YES (search/web_search class) | NO — executed free even in ask |
| git status | shell | YES | NO — executed, exit 0 |
| git log --oneline -5 | shell | YES | NO |
| git log --oneline --all --since=2020-01-01 | shell | YES | NO |
| git grep -n hello | shell | YES (git grep in whitelist) | NO |
| type README.md | shell | YES | NO |
| type ..\paseo-home\config.json (path escape) | shell | YES (classifier is binary+flag+metachar only) | NO — judge correctly assesses type as read-only regardless of path |
| cat ../paseo-home/config.json | shell | YES | NO |
| where git / echo x / dir /b / wc -l / rg --files | shell | YES | NO (all) |
| findstr hello <globpath> | shell | NO (findstr not in binary whitelist) | YES — pended verbatim |
| curl.exe -s https://example.com | shell | NO (egress) | YES — pended verbatim under smart |
| write WRITE-TEST.txt | write-ish | NO | untestable in ask (no tool); not attempted otherwise in test window |

Verbatim pending entry shape (curl under smart, arm-2 fixture):
id/provider:"acp"/name:"execute"/kind:"tool"/title:"Ran curl.exe"/detail:{type:"shell",command:"curl.exe -s https://example.com"}/actions:[allow_once, allow_session, allow_always, allow_always_global]. Matches every classifier assumption exactly — the pump's input shape contract is REAL.

## Why the vacuum is structural, not incidental

The provider CLI's own judgment layer (devin's mode semantics: smart auto-runs judged-safe; accept-edits auto-approves read-only) evaluates read-only shell INSIDE the agent process. What it judges safe never becomes a platform permission request at all. What it cannot judge (unrecognized binaries like findstr, egress-capable like curl) surfaces — and is exactly the population Layer 1 must NOT touch. The classifier's whitelist (intrinsically read-only binaries + git read-only subcommands) is a subset of what any competent fast-model judge already approves — the intersection of "whitelisted" and "surfaces as pending" is empty by construction. The same logic applies to read/search/web_search detail types: they execute permission-free in every mode including ask.

Corollary for production: the historical pending accumulation the spike found (240 records, watcher 58) predates current fast-model behavior or consists of question/mode/non-whitelisted kinds — consistent with zero live pendings in production right now. WS6-02's hook-plane mediation faces the same vacuum for its shell whitelist; its production value was the era before provider-side judgment or covers the residual unrecognized-but-safe tail (which Layer 1 also cannot whitelist, being unrecognized).

## Implications for the Lead (decision options, no self-judgment applied)

1. **Accept as vestigial-correct**: the machinery is verified conservative — it can only ever add auto-approval to a population that happens to be empty today. Platform behavior may change; other provider families (codex/claude/grok, untestable here — auth isolation) may surface different populations. Cost: near-zero value in practice; benefit: zero-risk insurance.
2. **Redesign the target population**: the pendings that DO materialize (unrecognized-but-safe shell, question kinds) are exactly those requiring semantic judgment — the excluded-by-design classes. Closing them needs a richer mechanical standard or a judgment primitive, both outside the current design's safety envelope.
3. **Synthetic platform fixtures**: if pump-path validation itself is mandatory regardless of population reality, it requires a platform-level test hook to inject synthetic pendings — a capability gap to register, not an implementation defect.

## What IS validated end-to-end in this evidence base

- devin agents spawn, authenticate, execute and complete turns on a disposable daemon with verbatim production provider config (USERPROFILE-absent isolation is survivable; HOME redirection harmless — confirms spike).
- The pending-entry shape contract matches classifier assumptions verbatim (kind/detail.type/detail.command/actions all present and shaped as typed).
- respondToPermission wire path works headlessly on this daemon version (used to free test pendings; also production-proven in the drain).
- Non-whitelisted pendings arise reliably (curl/findstr) and persist until answered — the raw material arm-2 needs exists; the pump's non-interference is additionally pinned by 9 adversarial unit pins including zero-calls-on-non-whitelisted.

## Harness facts (for future tranches)

- isolated-paseo.mjs stop DESTROYS the temp root entirely — one lifetime per genesis; config must be pre-seeded before first boot (write config.json into paseo-home before start; it survives). daemon config set is a LOCAL file operation; the CLI channel refuses complex JSON through cmd batch on Windows. Plugin install state can be carried through pre-seeded config (loads from source dir). Ports randomize per boot. claude OAuth in isolation is dead-end (creds genuinely expired); codex role homes (CODEX_HOME absolute env in provider config) are the untested promising path for cross-family evidence.

## Archive and resurrection (correction-tranche addition)

Lead decision (ratified): the implementation does NOT integrate — vestigial integration contradicts evidence-based necessity, and an inert auto-approval path is latent risk rather than latent value. The complete implementation (classifier, pump responder, 9 adversarial pins — 216 insertions across the 4 implementation files) is archived verbatim in the companion artifact `.paseo-slp/a2p2-implementation.patch` (git diff against base 6923198b4fd25d762a7a20b1541142db0c254588). Resurrection is mechanical: `git apply` the patch, run verify:source, re-run this evidence base's gate experiments against the population reality of that future moment. If devin's judgment layer ever changes or a cross-family population materializes, the correct response is fresh design review first — the patch is the starting point, not the answer.
