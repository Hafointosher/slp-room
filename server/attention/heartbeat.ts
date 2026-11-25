/**
 * Heartbeat fallback policy as a pure function of explicit inputs.
 * The heartbeat is only a fallback for the event-driven design: it
 * fires when no signal (activity doorbell or previous heartbeat) has
 * been seen for the interval matching the room state — 15 minutes
 * while active, 60 minutes while idle. There are no timers in this
 * module; the caller evaluates the policy whenever it wakes and
 * enqueues a heartbeat doorbell itself when due.
 */

export const ACTIVE_HEARTBEAT_MS = 15 * 60 * 1000;
export const IDLE_HEARTBEAT_MS = 60 * 60 * 1000;

export interface HeartbeatPolicy {
  readonly activeMs: number;
  readonly idleMs: number;
}

export const DEFAULT_HEARTBEAT_POLICY: HeartbeatPolicy = Object.freeze({
  activeMs: ACTIVE_HEARTBEAT_MS,
  idleMs: IDLE_HEARTBEAT_MS,
});

export interface HeartbeatInput {
  readonly now: number;
  /** Caller-determined room state: work in flight / room engaged. */
  readonly active: boolean;
  /** Last activity signal (doorbell/turn/desk event), ms epoch or null. */
  readonly lastActivityAt: number | null;
  /** Last heartbeat firing, ms epoch or null. */
  readonly lastHeartbeatAt: number | null;
}

export interface HeartbeatDecision {
  readonly due: boolean;
  readonly state: "active" | "idle";
  readonly intervalMs: number;
  /** The signal the decision measured from: latest of activity/heartbeat. */
  readonly referenceAt: number | null;
  /** Projected deadline; when due now, one interval after firing now. */
  readonly nextDueAt: number | null;
  readonly reason: string;
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive finite number`);
  }
}

/** Build a validated policy; omitted fields fall back to spec defaults. */
export function createHeartbeatPolicy(
  overrides: { readonly activeMs?: number; readonly idleMs?: number } = {},
): HeartbeatPolicy {
  const activeMs = overrides.activeMs ?? ACTIVE_HEARTBEAT_MS;
  const idleMs = overrides.idleMs ?? IDLE_HEARTBEAT_MS;
  assertPositiveFinite(activeMs, "activeMs");
  assertPositiveFinite(idleMs, "idleMs");
  return Object.freeze({ activeMs, idleMs });
}

/**
 * Evaluate whether a heartbeat fallback is due. Pure: same inputs give
 * the same decision, nothing is mutated, no time is read ambiently.
 */
export function evaluateHeartbeat(
  input: HeartbeatInput,
  policy: HeartbeatPolicy = DEFAULT_HEARTBEAT_POLICY,
): HeartbeatDecision {
  assertPositiveFinite(policy.activeMs, "policy.activeMs");
  assertPositiveFinite(policy.idleMs, "policy.idleMs");
  if (!Number.isFinite(input.now)) {
    throw new TypeError("now must be a finite number");
  }
  const intervalMs = input.active ? policy.activeMs : policy.idleMs;
  const state = input.active ? "active" : "idle";
  const references = [input.lastActivityAt, input.lastHeartbeatAt].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  if (references.length === 0) {
    return {
      due: true,
      state,
      intervalMs,
      referenceAt: null,
      nextDueAt: input.now + intervalMs,
      reason: "bootstrap: no prior activity or heartbeat signal",
    };
  }
  const referenceAt = Math.max(...references);
  const elapsed = input.now - referenceAt;
  const due = elapsed >= intervalMs;
  return {
    due,
    state,
    intervalMs,
    referenceAt,
    nextDueAt: due ? input.now + intervalMs : referenceAt + intervalMs,
    reason: due
      ? `no signal for ${elapsed}ms in ${state} room (interval ${intervalMs}ms)`
      : `last signal ${elapsed}ms ago, within ${state} interval ${intervalMs}ms`,
  };
}
