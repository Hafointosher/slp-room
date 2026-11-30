/**
 * Attention core barrel: Paseo-independent event-driven attention
 * primitives — doorbell model, enqueue/debounce collector and heartbeat
 * fallback policy. WS5-01b: the watcher output contract, fingerprint
 * suppression and routing policy are retired with the LLM watcher.
 * No I/O, no timers, no Paseo imports.
 */
export type { Clock } from "./types.ts";
export {
  MAX_DETAIL_CHARS,
  MAX_REFS_PER_DOORBELL,
  normalizeDoorbellInput,
  permissionEvent,
  turnAfterEvent,
  type DeskEventKind,
  type Doorbell,
  type DoorbellEventKind,
  type DoorbellInput,
  type LifecycleEventKind,
  type NormalizedDoorbellInput,
} from "./doorbell.ts";
export {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_MAX_PENDING_KEYS,
  DoorbellCollector,
  type CoalescedDoorbellBatch,
  type DoorbellCollectorOptions,
} from "./collector.ts";
export {
  ACTIVE_HEARTBEAT_MS,
  DEFAULT_HEARTBEAT_POLICY,
  IDLE_HEARTBEAT_MS,
  createHeartbeatPolicy,
  evaluateHeartbeat,
  type HeartbeatDecision,
  type HeartbeatInput,
  type HeartbeatPolicy,
} from "./heartbeat.ts";
