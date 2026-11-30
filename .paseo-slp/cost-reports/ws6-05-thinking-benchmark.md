# WS6-05 thinking-max benchmark — default vs max thinking on small bounded tasks

Generated: 2026-11-30T14:55:22.026Z | assignment-0d6d29d1-b7f2-4081-ab37-2c36e7ff7e20

## Verdict

- bugfix: wall time ranges overlap (30.4s–75.2s vs 42.9s–118.0s) — no measurable wall-time difference at this sample size; output tokens median 451 (default) vs 1,269 (max), ratio 2.81; correctness 5/5 vs 5/5
- readreport: wall time ranges overlap (22.8s–47.9s vs 21.8s–46.0s) — no measurable wall-time difference at this sample size; output tokens median 211 (default) vs 337 (max), ratio 1.60; correctness 5/5 vs 5/5

Both sides completed every run correctly — thinking max is not needed for correctness on tasks this small. The measurable differences are in token volume, not completion.

## Numbers

| shape / side | n | correct | errors | wall median (range) | uncached input med | cache-read med | output med | inferences med |
|---|---:|---:|---:|---|---:|---:|---:|---:|
| bugfix / default | 5 | 5 | 0 | 48.4s (30.4s–75.2s) | 67,670 | 29,184 | 451 | 3 |
| bugfix / max | 5 | 5 | 0 | 85.5s (42.9s–118.0s) | 30,299 | 126,688 | 1,269 | 6 |
| readreport / default | 5 | 5 | 0 | 29.0s (22.8s–47.9s) | 41,880 | 22,528 | 211 | 2 |
| readreport / max | 5 | 5 | 0 | 31.1s (21.8s–46.0s) | 22,822 | 22,272 | 337 | 2 |

Cost honesty: uncached input, cache-read, cache-creation and output are distinct quantities, never summed into a number labeled cost. Cache-creation registered zero in every run on this model family — the volume shows up as uncached input or cache-read instead.

## Method (reproducibility contract)

- Sides: `swe-2-1` (the bare model — records in sessions.db as `swe-2-1-medium`, i.e. default thinking) vs `swe-2-1-max`. Thinking is baked into the model variant; there is no separate thinking setting. Configuration truth verified per run by reading back `sessions.model` — every run recorded the intended variant.
- Tasks: two small bounded shapes, each in a fresh disposable fixture directory per run (zero cross-contamination, sessions identifiable by working_directory).
  - `bugfix`: a planted off-by-one in a 12-line moving-average helper with a test file; correct = `node test.js` exits 0 printing PASS after the run.
  - `readreport`: three small markdown files, answer requires joining facts across two of them (port arithmetic); correct = the derived number appears in the final response.
- 5 runs per side per shape, alternating sides with first-position alternating per rep (D,M,M,D,D,M,...) so drift and machine noise favor neither side. 20 runs total.
- Harness reuse: usage extraction reuses the ratified WS6-01 exporter core verbatim (`extractUsageRow`/`dedupeUsageRows`/`sumUsage` imported from `scripts/cost-export.mjs`); dedupe by request/message id, duplicates counted not summed.
- Wall time: external process wall clock of the `devin --print` invocation — the end-to-end path a user waits on, CLI startup included, symmetric across sides.
- Both sides identical except `--model`: `--permission-mode dangerous` (disposable fixture dirs only), `--respect-workspace-trust false`, DEVIN_MODEL env stripped. `--print` non-interactive, zero human input during runs.

## Checklist answers (docs/benchmark-checklist.md)

1. **Limiter**: LLM inference latency and token volume — the work is remote model generation, not local CPU/IO. Wall time is dominated by model response latency plus fixed CLI startup; both sides see the same startup floor.
2. **Tuned**: both sides run the production CLI path with production flags; the only delta is the model variant, verified per-run in sessions.model. No side runs untuned defaults — the bare model IS the production default.
3. **Limits**: output-token ratios are arithmetic-honest medians of 5; no unit conversions involved.
4. **Errors**: zero non-zero exits and zero correctness failures in the full matrix — counted per run, see the errors column.
5. **Reproduces**: 5 alternating runs per side; medians and ranges reported; wall-time ranges overlap heavily — run-to-run variation exceeds any median gap, so no wall-time difference is claimed.
6. **Matters**: the measured path IS the end-to-end path (full CLI session completing the task), not a microbenchmark.
7. **Happened**: correctness verification is mechanical and post-hoc (test exit code / derived answer in response) — the work ran inside the timed region; output tokens > 0 in every run.

Noise disclosure: other devin sessions (unrelated hzca workers) were active on this machine during the matrix. Machine load could not be stopped; alternating interleaving means both sides saw the same noise, and wall-time is not the primary measurement anyway — token volumes are noise-immune because they measure the model's work, not the machine's.

## Per-run evidence

| tag | sessionId | model recorded | wall | correct | uncached in | cache-read | output | inferences |
|---|---|---|---:|---|---:|---:|---:|---:|
| bugfix-default-r1 | dented-reason | swe-2-1-medium | 75.2s | yes | 98,038 | 1,536 | 533 | 4 |
| bugfix-max-r1 | valuable-surf | swe-2-1-max | 42.9s | yes | 30,299 | 80,896 | 954 | 4 |
| bugfix-max-r2 | jazzy-cheetah | swe-2-1-max | 100.9s | yes | 28,024 | 126,688 | 1,432 | 6 |
| bugfix-default-r2 | ethereal-haircut | swe-2-1-medium | 37.2s | yes | 23,251 | 45,216 | 377 | 3 |
| bugfix-default-r3 | tourmaline-cattle | swe-2-1-medium | 48.4s | yes | 68,062 | 2,048 | 562 | 3 |
| bugfix-max-r3 | glory-astronomy | swe-2-1-max | 59.9s | yes | 24,049 | 45,952 | 889 | 3 |
| bugfix-max-r4 | tidy-slider | swe-2-1-max | 85.5s | yes | 51,832 | 126,976 | 1,269 | 7 |
| bugfix-default-r4 | aspiring-flood | swe-2-1-medium | 62.6s | yes | 67,670 | 29,184 | 451 | 4 |
| bugfix-default-r5 | branch-meal | swe-2-1-medium | 30.4s | yes | 23,222 | 45,280 | 150 | 3 |
| bugfix-max-r5 | glamorous-chestnut | swe-2-1-max | 118.0s | yes | 50,628 | 184,832 | 1,636 | 9 |
| readreport-default-r1 | verbose-gram | swe-2-1-medium | 29.0s | yes | 44,952 | 512 | 211 | 2 |
| readreport-max-r1 | quill-catshark | swe-2-1-max | 31.1s | yes | 22,445 | 46,080 | 338 | 3 |
| readreport-max-r2 | dapper-cesium | swe-2-1-max | 21.8s | yes | 22,822 | 22,272 | 306 | 2 |
| readreport-default-r2 | wild-armchair | swe-2-1-medium | 22.8s | yes | 41,880 | 3,584 | 208 | 2 |
| readreport-default-r3 | exciting-porch | swe-2-1-medium | 47.9s | yes | 43,049 | 25,600 | 355 | 3 |
| readreport-max-r3 | lying-star | swe-2-1-max | 46.0s | yes | 44,574 | 1,024 | 338 | 2 |
| readreport-max-r4 | adhesive-baroness | swe-2-1-max | 40.4s | yes | 44,416 | 1,024 | 337 | 2 |
| readreport-default-r4 | palm-watercress | swe-2-1-medium | 23.7s | yes | 23,029 | 22,528 | 231 | 2 |
| readreport-default-r5 | ajar-paste | swe-2-1-medium | 31.7s | yes | 22,982 | 22,528 | 194 | 2 |
| readreport-max-r5 | uneven-ankle | swe-2-1-max | 23.3s | yes | 22,801 | 22,272 | 290 | 2 |

## Caveats

- Sample size is 5 per side per shape — a first measurement, not publication. Small effects below the run-to-run variance are invisible at this size.
- Both shapes are small and mechanically verifiable by construction; tasks large enough to stress thinking depth (multi-file reasoning, ambiguous design) may show a different picture. This measurement does not generalize to the room's real assignments — it prices the floor, not the ceiling.
- Output-token differences partly reflect response verbosity, not only thinking depth; the metrics surface does not separate thinking tokens from visible output.
- Cache-creation tokens are not reported by this model family (zero/null throughout) — cache-pricing conclusions need a family that reports them.

## Operational recommendation

On tasks this small, thinking max buys nothing operational and pays for itself twice over. Correctness was identical — 5/5 versus 5/5 on both shapes, zero errors anywhere — so the deeper reasoning changed no outcome. What changed was the cost shape: on the bugfix shape (the one with real edit-verify work) output-token ranges are disjoint — default 150–562, max 889–1636, a 2.8x median multiplier — and wall time shifted up with it (median 48s → 86s, ranges overlapping but three of five max runs slower than every default run). On the trivial read-and-report shape the differences compress (1.6x output, no wall-time separation): when there is almost nothing to reason about, max has little room to spend. The operational read for the room: keep seats on default thinking for small bounded mechanical work — dispatches with a known shape, a mechanical verifier, and a tight scope, which is most of the tranche work this room has run — and reserve thinking max for assignments where correctness is genuinely at risk: multi-file reasoning, ambiguous design space, adversarial review. This measurement prices the floor, not the ceiling: it says nothing about whether max prevents failures on hard tasks, only that on easy tasks it is pure cost. A follow-up measurement on a task class where default actually fails some runs would price the ceiling — that is the experiment worth doing before any room-wide thinking-policy decision.
