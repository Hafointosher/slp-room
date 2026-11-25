/**
 * Attention core barrel: Paseo-independent event-driven attention
 * primitives — doorbell model, enqueue/debounce collector, watcher
 * output contract, fingerprint suppression, routing policy and
 * heartbeat fallback policy. No I/O, no timers, no Paseo imports.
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
  ATTENTION_MAX_ITEMS,
  CANONICAL_REF_REGEX,
  EVIDENCE_REFS_MAX,
  MAX_INPUT_TEXT_CHARS,
  QUOTE_HARD_MAX_CHARS,
  QUOTE_MAX_CHARS,
  QUOTE_MAX_COUNT,
  QUOTE_MAX_LINES,
  attentionItemSchema,
  coverageSchema,
  parseWatcherOutputText,
  quoteSchema,
  truncateQuoteText,
  validateWatcherOutput,
  watcherOutputSchema,
  type AttentionClass,
  type AttentionItem,
  type Confidence,
  type Coverage,
  type DiagnosticCode,
  type Quote,
  type ValidationDiagnostic,
  type WatcherOutput,
  type WatcherValidation,
} from "./watcher-output.ts";
export {
  DEFAULT_FINGERPRINT_TTL_MS,
  FingerprintFilter,
  fingerprintAttentionItem,
  type FingerprintFilterOptions,
  type FingerprintSnapshot,
  type FingerprintSnapshotEntry,
} from "./fingerprint.ts";
export {
  AttentionRouter,
  DEFAULT_BATCH_WINDOW_MS,
  DEFAULT_JOURNAL_CAPACITY,
  DIRECT_VERIFICATION_MARK,
  MAX_BATCH_WINDOW_MS,
  MIN_BATCH_WINDOW_MS,
  type AttentionRouterOptions,
  type BatchedReportItem,
  type DirectDoorbellEnvelope,
  type IngestResult,
  type JournalEntry,
  type ReportBatchEnvelope,
  type RouteReportResult,
  type RoutedLogRecord,
  type RoutedUrgent,
  type SuppressedRecord,
} from "./router.ts";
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
