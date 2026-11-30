/**
 * Attention router: validates watcher output at the boundary, suppresses
 * duplicate fingerprints, and routes each attention item by class —
 * urgent dispatches immediately to Supervisor and Human inbox, report
 * items accumulate into a time-windowed batch for the Supervisor, log
 * items are recorded in the journal only. When the watcher is offline,
 * doorbell batches forward directly to the Supervisor explicitly marked
 * unverified. The router performs no I/O and owns no timers: it returns
 * dispatch envelopes for the adapter to deliver, batch flushing is
 * driven by caller-invoked flushDue() against the injected clock.
 */
import type { Clock } from "./types.ts";
import type { CoalescedDoorbellBatch } from "./collector.ts";
import { FingerprintFilter, fingerprintAttentionItem } from "./fingerprint.ts";
import {
  parseWatcherOutputText,
  type AttentionItem,
  type Quote,
  type ValidationDiagnostic,
  type WatcherOutput,
} from "./watcher-output.ts";

export const MIN_BATCH_WINDOW_MS = 30_000;
export const MAX_BATCH_WINDOW_MS = 120_000;
export const DEFAULT_BATCH_WINDOW_MS = 60_000;
export const DEFAULT_JOURNAL_CAPACITY = 500;
export const MAX_BATCH_QUOTES = 20;
export const DIRECT_VERIFICATION_MARK =
  "UNVERIFIED — watcher offline or unavailable; doorbell forwarded directly without validation";

export interface RoutedUrgent {
  readonly disposition: "dispatch-now";
  readonly mode: "watcher-verified";
  readonly verified: true;
  readonly recipients: readonly ["supervisor", "human-inbox"];
  readonly item: AttentionItem;
  readonly fingerprint: string;
  readonly evidenceRefs: readonly string[];
  readonly quotes: readonly Quote[];
  readonly at: number;
}

export interface RoutedLogRecord {
  readonly disposition: "record-only";
  readonly item: AttentionItem;
  readonly fingerprint: string;
  readonly at: number;
}

export interface SuppressedRecord {
  readonly disposition: "suppressed-duplicate";
  readonly item: AttentionItem;
  readonly fingerprint: string;
  readonly at: number;
}

export interface RouteReportResult {
  readonly urgent: readonly RoutedUrgent[];
  readonly batchedCount: number;
  readonly recorded: readonly RoutedLogRecord[];
  readonly suppressed: readonly SuppressedRecord[];
  readonly rejectedOffCatalog: number;
  readonly at: number;
}

export interface BatchedReportItem {
  readonly item: AttentionItem;
  readonly fingerprint: string;
}

export interface ReportBatchEnvelope {
  readonly kind: "report-batch";
  readonly mode: "watcher-verified";
  readonly verified: true;
  readonly recipients: readonly ["supervisor"];
  readonly items: readonly BatchedReportItem[];
  readonly evidenceRefs: readonly string[];
  readonly quotes: readonly Quote[];
  readonly windowStartedAt: number;
  readonly flushedAt: number;
}

export interface DirectDoorbellEnvelope {
  readonly kind: "direct-doorbell";
  readonly disposition: "dispatch-now";
  readonly mode: "direct-unverified";
  readonly verified: false;
  readonly verificationMark: string;
  readonly recipients: readonly ["supervisor"];
  readonly doorbell: {
    readonly workspaceId: string;
    readonly agentId: string | null;
    readonly count: number;
    readonly events: Readonly<Partial<Record<string, number>>>;
    readonly firstAt: number;
    readonly lastAt: number;
  };
  readonly evidenceRefs: readonly string[];
  readonly details: readonly string[];
  readonly reason: string | null;
  readonly at: number;
}

export type JournalEntry =
  | {
      readonly kind: "log-attention";
      readonly at: number;
      readonly item: AttentionItem;
      readonly fingerprint: string;
    }
  | {
      readonly kind: "validation-diagnostic";
      readonly at: number;
      readonly diagnostics: readonly ValidationDiagnostic[];
      readonly excerpt: string | null;
    }
  | {
      readonly kind: "duplicate-suppressed";
      readonly at: number;
      readonly fingerprint: string;
      readonly trigger: string;
      readonly class: AttentionItem["class"];
    }
  | {
      readonly kind: "off-catalog-rejected";
      readonly at: number;
      readonly trigger: string;
      readonly class: AttentionItem["class"];
    };

export type IngestResult =
  | { readonly ok: false; readonly diagnostics: readonly ValidationDiagnostic[] }
  | {
      readonly ok: true;
      readonly diagnostics: readonly ValidationDiagnostic[];
      readonly routing: RouteReportResult;
    };

export interface AttentionRouterOptions {
  readonly clock: Clock;
  readonly batchWindowMs?: number;
  readonly filter?: FingerprintFilter;
  readonly journalCapacity?: number;
  // R2/WS5-01a: when a trigger catalog is injected, items whose trigger is
  // outside it are rejected at the routing boundary - raw doorbells and
  // invented triggers never route as validated attention. A router built
  // without a catalog has nothing to check membership against, so the
  // policy is the embedding system's explicit choice, never silent default.
  readonly triggerCatalog?: readonly { readonly trigger: string }[];
}

interface PendingReportEntry {
  readonly item: AttentionItem;
  readonly fingerprint: string;
  readonly evidenceRefs: readonly string[];
  readonly quotes: readonly Quote[];
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export class AttentionRouter {
  private readonly clock: Clock;
  private readonly batchWindowMs: number;
  private readonly filter: FingerprintFilter;
  private readonly journalCapacity: number;
  private batch: PendingReportEntry[] = [];
  private batchStartedAt: number | null = null;
  private readonly journalEntries: JournalEntry[] = [];
  private readonly triggerCatalog: readonly { readonly trigger: string }[] | undefined;

  constructor(options: AttentionRouterOptions) {
    if (typeof options?.clock !== "function") {
      throw new TypeError("AttentionRouter requires an injected clock");
    }
    this.clock = options.clock;
    this.batchWindowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
    if (
      !Number.isFinite(this.batchWindowMs) ||
      this.batchWindowMs < MIN_BATCH_WINDOW_MS ||
      this.batchWindowMs > MAX_BATCH_WINDOW_MS
    ) {
      throw new TypeError(
        `batchWindowMs must be within the spec range ${MIN_BATCH_WINDOW_MS}..${MAX_BATCH_WINDOW_MS} ms`,
      );
    }
    this.filter = options.filter ?? new FingerprintFilter({ clock: this.clock });
    this.triggerCatalog = options.triggerCatalog;
    this.journalCapacity = options.journalCapacity ?? DEFAULT_JOURNAL_CAPACITY;
    if (!Number.isInteger(this.journalCapacity) || this.journalCapacity < 1) {
      throw new TypeError("journalCapacity must be a positive integer");
    }
  }

  /**
   * Route one validated watcher report. Duplicates are suppressed
   * before classification; evidence attached to each envelope is the
   * deduped union of item-level refs and the report-level pool, all
   * already size-bounded by the output contract.
   */
  routeWatcherReport(output: WatcherOutput): RouteReportResult {
    const now = this.clock();
    const urgent: RoutedUrgent[] = [];
    const recorded: RoutedLogRecord[] = [];
    const suppressed: SuppressedRecord[] = [];
    let batchedCount = 0;
    let rejectedOffCatalog = 0;
    for (const item of output.attention) {
      // R2/WS5-01a: the routing boundary rejects trigger names outside the
      // catalog before classification - a raw doorbell or invented trigger
      // never reaches the Supervisor or the batch as validated attention.
      if (this.triggerCatalog !== undefined && !this.triggerCatalog.some((entry) => entry.trigger === item.trigger)) {
        rejectedOffCatalog += 1;
        this.journalPush({ kind: "off-catalog-rejected", at: now, trigger: item.trigger.slice(0, 120), class: item.class });
        continue;
      }
      const fingerprint = fingerprintAttentionItem(item);
      if (this.filter.mark(fingerprint).duplicate) {
        suppressed.push({ disposition: "suppressed-duplicate", item, fingerprint, at: now });
        this.journalPush({
          kind: "duplicate-suppressed",
          at: now,
          fingerprint,
          trigger: item.trigger,
          class: item.class,
        });
        continue;
      }
      const evidenceRefs = dedupe([...item.refs, ...output.evidenceRefs]);
      if (item.class === "urgent") {
        urgent.push({
          disposition: "dispatch-now",
          mode: "watcher-verified",
          verified: true,
          recipients: ["supervisor", "human-inbox"],
          item,
          fingerprint,
          evidenceRefs,
          quotes: output.quote,
          at: now,
        });
      } else if (item.class === "report") {
        if (this.batchStartedAt === null) {
          this.batchStartedAt = now;
        }
        this.batch.push({ item, fingerprint, evidenceRefs, quotes: output.quote });
        batchedCount += 1;
      } else {
        recorded.push({ disposition: "record-only", item, fingerprint, at: now });
        this.journalPush({ kind: "log-attention", at: now, item, fingerprint });
      }
    }
    return { urgent, batchedCount, recorded, suppressed, rejectedOffCatalog, at: now };
  }

  /**
   * Full ingest boundary for raw watcher text. Malformed or
   * schema-violating output never routes: it returns typed
   * diagnostics and records them in the journal.
   */
  ingestWatcherText(text: string): IngestResult {
    const validation = parseWatcherOutputText(text);
    if (!validation.ok) {
      this.journalPush({
        kind: "validation-diagnostic",
        at: this.clock(),
        diagnostics: validation.diagnostics,
        excerpt: typeof text === "string" ? text.slice(0, 240) : null,
      });
      return { ok: false, diagnostics: validation.diagnostics };
    }
    const routing = this.routeWatcherReport(validation.output);
    return { ok: true, diagnostics: validation.diagnostics, routing };
  }

  /**
   * Direct mode: the watcher is offline, so a coalesced doorbell batch
   * forwards to the Supervisor immediately, explicitly marked
   * unverified. Never batched, never claimed validated.
   */
  routeDirect(batch: CoalescedDoorbellBatch, options: { readonly reason?: string } = {}): DirectDoorbellEnvelope {
    if (typeof batch !== "object" || batch === null || typeof batch.count !== "number") {
      throw new TypeError("routeDirect requires a coalesced doorbell batch");
    }
    return {
      kind: "direct-doorbell",
      disposition: "dispatch-now",
      mode: "direct-unverified",
      verified: false,
      verificationMark: DIRECT_VERIFICATION_MARK,
      recipients: ["supervisor"],
      doorbell: {
        workspaceId: batch.workspaceId,
        agentId: batch.agentId,
        count: batch.count,
        events: { ...batch.events },
        firstAt: batch.firstAt,
        lastAt: batch.lastAt,
      },
      evidenceRefs: dedupe(batch.refs),
      details: [...batch.details],
      reason: typeof options.reason === "string" && options.reason.length > 0 ? options.reason : null,
      at: this.clock(),
    };
  }

  /**
   * Release the report batch when its window elapsed. The window opens
   * at the first batched item after an empty state; no timers live
   * here — callers invoke this when they wake (doorbell, heartbeat or
   * shutdown) and pass/rely on the injected clock.
   */
  flushDue(now?: number): ReportBatchEnvelope | null {
    const at = now ?? this.clock();
    if (this.batch.length === 0 || this.batchStartedAt === null) {
      return null;
    }
    if (at - this.batchStartedAt < this.batchWindowMs) {
      return null;
    }
    return this.drainBatch(at);
  }

  /** Force-release the current batch regardless of window (shutdown). */
  flushPending(): ReportBatchEnvelope | null {
    if (this.batch.length === 0 || this.batchStartedAt === null) {
      return null;
    }
    return this.drainBatch(this.clock());
  }

  pendingReportCount(): number {
    return this.batch.length;
  }

  /** Bounded journal copy, oldest first. */
  journal(): readonly JournalEntry[] {
    return [...this.journalEntries];
  }

  private drainBatch(flushedAt: number): ReportBatchEnvelope {
    const entries = this.batch;
    const windowStartedAt = this.batchStartedAt ?? flushedAt;
    this.batch = [];
    this.batchStartedAt = null;
    const evidenceRefs = dedupe(entries.flatMap((entry) => entry.evidenceRefs));
    const quoteSeen = new Set<string>();
    const quotes: Quote[] = [];
    for (const entry of entries) {
      for (const quote of entry.quotes) {
        if (quotes.length >= MAX_BATCH_QUOTES) break;
        const key = JSON.stringify([quote.ref, quote.text]);
        if (!quoteSeen.has(key)) {
          quoteSeen.add(key);
          quotes.push(quote);
        }
      }
    }
    return {
      kind: "report-batch",
      mode: "watcher-verified",
      verified: true,
      recipients: ["supervisor"],
      items: entries.map((entry) => ({ item: entry.item, fingerprint: entry.fingerprint })),
      evidenceRefs,
      quotes,
      windowStartedAt,
      flushedAt,
    };
  }

  private journalPush(entry: JournalEntry): void {
    this.journalEntries.push(entry);
    while (this.journalEntries.length > this.journalCapacity) {
      this.journalEntries.shift();
    }
  }
}
