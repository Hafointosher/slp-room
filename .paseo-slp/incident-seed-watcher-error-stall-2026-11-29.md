# Incident seed — watcher error-state stall (2026-11-29, post-reload verification)

For next governance batch registration. Facts, witnessed live by Lead:

## Sequence
- 11:56:16Z watcher turn errored: "A foreground turn is already active" (KI-08 host-lane transient class). The error fired when my queued probe prompt (b4fff1c2) arrived while a watcher sweep turn was mid-flight — probe never consumed.
- 11:56:33Z re-probe (8f96a4e0) admitted: deliveryStatus queued, guidance said "idle, starts a turn in about 2 seconds".
- NO TURN STARTED. State frozen: updatedAt stuck at 11:57:22 for minutes, status error, activeTurn null, no state progression whatsoever.
- `paseo agent stop` returned stoppedCount 0 — no interruptible turn existed. Wake-on-send does NOT fire from error state: the admission guidance ("idle, starts a turn") was wrong about actual behavior.
- 11:59:28Z recovery via documented path: short follow-up with activeTurnBehavior "interrupt" (d4a14239) — guidance text itself prescribes this. Turn 72f8e98b started immediately. Pickup verified.

## Doctrine-relevant truths
1. **Error state is a silent-stall trap**: admission reports success+queued, but the turn never starts. No error surface reaches the sender after admission. This is exactly the invisible-stall class WS4 machinery exists to catch — caught here by the verification probe, not by any platform signal.
2. **Wake-on-send does not fire from error state** despite admission guidance claiming it will. The correct recovery is interrupt-behavior follow-up; stop is a no-op (stoppedCount 0) because no interruptible turn exists.
3. Interrupt was safe precisely because visible state had activeTurn null — nothing real to destroy. This judgment must be made on evidence, not habit.
4. The platform guidance string itself is the correct authority: "starts a turn in about 2 seconds" for queue-on-idle is FALSE for error-state agents; only interrupt forces the fresh turn.

## Registration target
Candidate KI for next batch: error-state wake-on-send failure + silent post-admission stall; recovery doctrine = interrupt follow-up after verifying activeTurn null. Relates to KI-08 (transient), KI-32 (invisible in-flight), continuation-source rule.
