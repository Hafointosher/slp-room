/**
 * Normalized doorbell model. A doorbell is the lightweight record hook
 * paths enqueue when something happens that may deserve attention:
 * lifecycle events (agent.turn.after completed/failed/canceled,
 * agent.permission.before/after), desk events (handoff/reopen/
 * dependency/blocker/verdict/integration) and heartbeat fallbacks.
 * Normalization is O(1) and allocation-bounded so the hook hot path
 * never does heavy work.
 */

export type LifecycleEventKind =
  | "agent.turn.completed"
  | "agent.turn.failed"
  | "agent.turn.canceled"
  | "agent.permission.requested"
  | "agent.permission.decided";

export type DeskEventKind =
  | "desk.handoff"
  | "desk.reopen"
  | "desk.dependency"
  | "desk.blocker"
  | "desk.verdict"
  | "desk.integration";

export type DoorbellEventKind = LifecycleEventKind | DeskEventKind | "heartbeat";

const KNOWN_EVENTS: ReadonlySet<string> = new Set<DoorbellEventKind>([
  "agent.turn.completed",
  "agent.turn.failed",
  "agent.turn.canceled",
  "agent.permission.requested",
  "agent.permission.decided",
  "desk.handoff",
  "desk.reopen",
  "desk.dependency",
  "desk.blocker",
  "desk.verdict",
  "desk.integration",
  "heartbeat",
]);

/** Bounds: hook-path inputs are untrusted in size, never in meaning. */
export const MAX_DETAIL_CHARS = 240;
export const MAX_REFS_PER_DOORBELL = 16;
export const MAX_REF_CHARS = 512;
export const MAX_ID_CHARS = 128;

/** A doorbell as stored in the collector: fully normalized, immutable. */
export interface Doorbell {
  readonly id: string;
  readonly event: DoorbellEventKind;
  readonly workspaceId: string;
  readonly agentId: string | null;
  readonly refs: readonly string[];
  readonly detail: string | null;
  readonly at: number;
}

/** Raw input accepted from hook/desk adapters before normalization. */
export interface DoorbellInput {
  readonly event: string;
  readonly workspaceId: string;
  readonly agentId?: string | null;
  readonly refs?: readonly unknown[];
  readonly detail?: string | null;
}

/** Input after validation/clamping; the collector stamps id and time. */
export interface NormalizedDoorbellInput {
  readonly event: DoorbellEventKind;
  readonly workspaceId: string;
  readonly agentId: string | null;
  readonly refs: readonly string[];
  readonly detail: string | null;
}

function clampString(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * Validate and normalize raw doorbell input. Structural problems
 * (unknown event kind, missing workspace) throw TypeError because they
 * are programmer errors in the adapter; size overages are clamped
 * because hook payloads are untrusted in size.
 */
export function normalizeDoorbellInput(input: DoorbellInput): NormalizedDoorbellInput {
  if (!input || typeof input !== "object") {
    throw new TypeError("doorbell input must be an object");
  }
  if (typeof input.event !== "string" || !KNOWN_EVENTS.has(input.event)) {
    throw new TypeError(`unknown doorbell event kind: ${String(input.event)}`);
  }
  if (typeof input.workspaceId !== "string" || input.workspaceId.trim().length === 0) {
    throw new TypeError("doorbell workspaceId must be a non-empty string");
  }
  let agentId: string | null = null;
  if (typeof input.agentId === "string" && input.agentId.trim().length > 0) {
    agentId = clampString(input.agentId.trim(), MAX_ID_CHARS);
  }
  const refs: string[] = [];
  if (Array.isArray(input.refs)) {
    for (const raw of input.refs) {
      if (refs.length >= MAX_REFS_PER_DOORBELL) break;
      if (typeof raw === "string" && raw.length > 0) {
        refs.push(clampString(raw, MAX_REF_CHARS));
      }
    }
  }
  let detail: string | null = null;
  if (typeof input.detail === "string" && input.detail.length > 0) {
    detail = clampString(input.detail, MAX_DETAIL_CHARS);
  }
  return {
    event: input.event as DoorbellEventKind,
    workspaceId: input.workspaceId.trim(),
    agentId,
    refs,
    detail,
  };
}

/** Map a raw agent.turn.after status to the normalized event kind. */
export function turnAfterEvent(status: string): LifecycleEventKind | null {
  switch (typeof status === "string" ? status.toLowerCase() : "") {
    case "completed":
      return "agent.turn.completed";
    case "failed":
      return "agent.turn.failed";
    case "canceled":
    case "cancelled":
      return "agent.turn.canceled";
    default:
      return null;
  }
}

/** Map an agent.permission hook phase to the normalized event kind. */
export function permissionEvent(phase: string): LifecycleEventKind | null {
  switch (typeof phase === "string" ? phase.toLowerCase() : "") {
    case "before":
      return "agent.permission.requested";
    case "after":
      return "agent.permission.decided";
    default:
      return null;
  }
}
