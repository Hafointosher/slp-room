/**
 * Doorbell collector: the pure enqueue/debounce primitive hook paths
 * feed. Enqueue is O(1) normalization + coalescing into a pending
 * entry keyed by workspace+agent; drain releases entries whose quiet
 * period elapsed (trailing debounce), whose max delay cap expired, or
 * that were force-flushed by key overflow. No timers live here — the
 * caller decides when to drain and all time comes from the injected
 * clock, so behavior is deterministic under a fake clock.
 */
import type { Clock } from "./types.ts";
import {
  normalizeDoorbellInput,
  type Doorbell,
  type DoorbellEventKind,
  type DoorbellInput,
} from "./doorbell.ts";

export const DEFAULT_DEBOUNCE_MS = 2_000;
export const DEFAULT_MAX_DELAY_MS = 10_000;
export const DEFAULT_MAX_REFS_PER_BATCH = 32;
export const DEFAULT_MAX_DETAILS_PER_BATCH = 8;
export const DEFAULT_MAX_DOORBELL_IDS_PER_BATCH = 32;
export const DEFAULT_MAX_PENDING_KEYS = 256;

// Unit separator: cannot collide with printable workspace/agent text.
const KEY_SEPARATOR = String.fromCharCode(0x1f);

/** One flushed batch: the coalesced summary of a burst on one key. */
export interface CoalescedDoorbellBatch {
  readonly key: string;
  readonly workspaceId: string;
  readonly agentId: string | null;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly count: number;
  readonly events: Readonly<Partial<Record<DoorbellEventKind, number>>>;
  readonly refs: readonly string[];
  readonly details: readonly string[];
  readonly doorbellIds: readonly string[];
}

export interface DoorbellCollectorOptions {
  readonly clock: Clock;
  readonly debounceMs?: number;
  readonly maxDelayMs?: number;
  readonly maxRefsPerBatch?: number;
  readonly maxDetailsPerBatch?: number;
  readonly maxPendingKeys?: number;
  readonly idPrefix?: string;
}

interface PendingEntry {
  key: string;
  workspaceId: string;
  agentId: string | null;
  firstAt: number;
  lastAt: number;
  count: number;
  events: Map<DoorbellEventKind, number>;
  refs: string[];
  refSet: Set<string>;
  details: string[];
  detailSet: Set<string>;
  doorbellIds: string[];
  forceFlush: boolean;
}

export class DoorbellCollector {
  private readonly clock: Clock;
  private readonly debounceMs: number;
  private readonly maxDelayMs: number;
  private readonly maxRefsPerBatch: number;
  private readonly maxDetailsPerBatch: number;
  private readonly maxPendingKeys: number;
  private readonly idPrefix: string;
  private readonly pending = new Map<string, PendingEntry>();
  private sequence = 0;

  constructor(options: DoorbellCollectorOptions) {
    if (typeof options?.clock !== "function") {
      throw new TypeError("DoorbellCollector requires an injected clock");
    }
    this.clock = options.clock;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.maxRefsPerBatch = options.maxRefsPerBatch ?? DEFAULT_MAX_REFS_PER_BATCH;
    this.maxDetailsPerBatch = options.maxDetailsPerBatch ?? DEFAULT_MAX_DETAILS_PER_BATCH;
    this.maxPendingKeys = options.maxPendingKeys ?? DEFAULT_MAX_PENDING_KEYS;
    this.idPrefix = options.idPrefix ?? "db";
    if (!Number.isFinite(this.debounceMs) || this.debounceMs <= 0) {
      throw new TypeError("debounceMs must be a positive finite number");
    }
    if (!Number.isFinite(this.maxDelayMs) || this.maxDelayMs < this.debounceMs) {
      throw new TypeError("maxDelayMs must be a finite number >= debounceMs");
    }
    if (!Number.isInteger(this.maxPendingKeys) || this.maxPendingKeys < 1) {
      throw new TypeError("maxPendingKeys must be a positive integer");
    }
    if (!Number.isInteger(this.maxRefsPerBatch) || this.maxRefsPerBatch < 1) {
      throw new TypeError("maxRefsPerBatch must be a positive integer");
    }
    if (!Number.isInteger(this.maxDetailsPerBatch) || this.maxDetailsPerBatch < 1) {
      throw new TypeError("maxDetailsPerBatch must be a positive integer");
    }
  }

  /**
   * Normalize and coalesce one doorbell. O(1) amortized, bounded
   * allocations — safe for the hook hot path.
   */
  enqueue(input: DoorbellInput): Doorbell {
    const normalized = normalizeDoorbellInput(input);
    this.sequence += 1;
    const doorbell: Doorbell = {
      id: `${this.idPrefix}-${this.sequence}`,
      event: normalized.event,
      workspaceId: normalized.workspaceId,
      agentId: normalized.agentId,
      refs: normalized.refs,
      detail: normalized.detail,
      at: this.clock(),
    };
    const key = `${normalized.workspaceId}${KEY_SEPARATOR}${normalized.agentId ?? ""}`;
    let entry = this.pending.get(key);
    if (entry === undefined) {
      if (this.pending.size >= this.maxPendingKeys) {
        this.forceFlushOldest();
      }
      entry = {
        key,
        workspaceId: normalized.workspaceId,
        agentId: normalized.agentId,
        firstAt: doorbell.at,
        lastAt: doorbell.at,
        count: 0,
        events: new Map<DoorbellEventKind, number>(),
        refs: [],
        refSet: new Set<string>(),
        details: [],
        detailSet: new Set<string>(),
        doorbellIds: [],
        forceFlush: false,
      };
      this.pending.set(key, entry);
    }
    entry.lastAt = doorbell.at;
    entry.count += 1;
    entry.events.set(doorbell.event, (entry.events.get(doorbell.event) ?? 0) + 1);
    for (const ref of doorbell.refs) {
      if (!entry.refSet.has(ref) && entry.refs.length < this.maxRefsPerBatch) {
        entry.refSet.add(ref);
        entry.refs.push(ref);
      }
    }
    if (
      doorbell.detail !== null &&
      !entry.detailSet.has(doorbell.detail) &&
      entry.details.length < this.maxDetailsPerBatch
    ) {
      entry.detailSet.add(doorbell.detail);
      entry.details.push(doorbell.detail);
    }
    if (entry.doorbellIds.length < DEFAULT_MAX_DOORBELL_IDS_PER_BATCH) {
      entry.doorbellIds.push(doorbell.id);
    }
    return doorbell;
  }

  /**
   * Release every entry that is due: quiet for debounceMs since its
   * last doorbell, older than maxDelayMs since its first, or
   * force-flushed by overflow. Drained entries leave the queue.
   * Deterministic order: ascending firstAt, key as tiebreak.
   */
  drain(now?: number): CoalescedDoorbellBatch[] {
    const at = now ?? this.clock();
    const due: PendingEntry[] = [];
    for (const entry of this.pending.values()) {
      const quietElapsed = at - entry.lastAt >= this.debounceMs;
      const maxDelayElapsed = at - entry.firstAt >= this.maxDelayMs;
      if (entry.forceFlush || quietElapsed || maxDelayElapsed) {
        due.push(entry);
      }
    }
    due.sort((a, b) => (a.firstAt - b.firstAt) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const batches: CoalescedDoorbellBatch[] = [];
    for (const entry of due) {
      this.pending.delete(entry.key);
      const events: Partial<Record<DoorbellEventKind, number>> = {};
      for (const [event, count] of entry.events) {
        events[event] = count;
      }
      batches.push({
        key: entry.key,
        workspaceId: entry.workspaceId,
        agentId: entry.agentId,
        firstAt: entry.firstAt,
        lastAt: entry.lastAt,
        count: entry.count,
        events,
        refs: [...entry.refs],
        details: [...entry.details],
        doorbellIds: [...entry.doorbellIds],
      });
    }
    return batches;
  }

  pendingKeyCount(): number {
    return this.pending.size;
  }

  pendingDoorbellCount(): number {
    let total = 0;
    for (const entry of this.pending.values()) {
      total += entry.count;
    }
    return total;
  }

  /**
   * Capacity guard: when keys overflow, the oldest entry becomes
   * immediately drainable instead of dropping doorbells silently.
   */
  private forceFlushOldest(): void {
    let oldest: PendingEntry | undefined;
    for (const entry of this.pending.values()) {
      if (oldest === undefined || entry.firstAt < oldest.firstAt) {
        oldest = entry;
      }
    }
    if (oldest !== undefined) {
      oldest.forceFlush = true;
    }
  }
}
