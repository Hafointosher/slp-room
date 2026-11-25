// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DoorbellCollector, type CoalescedDoorbellBatch } from "../attention/collector.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { Doorbell, DoorbellInput } from "../attention/doorbell.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { AttentionRouter, type DirectDoorbellEnvelope, type ReportBatchEnvelope } from "../attention/router.ts";

export type PluginAttentionSetTimeout = (callback: () => void, ms: number) => unknown;
export type PluginAttentionClearTimeout = (handle: any) => void;

export interface PluginAttentionRuntimeOptions {
  readonly clock?: () => number;
  readonly autoStart?: boolean;
  readonly drainIntervalMs?: number;
  readonly maxDirectDispatches?: number;
  readonly setTimeoutFn?: PluginAttentionSetTimeout;
  readonly clearTimeoutFn?: PluginAttentionClearTimeout;
}

export interface PluginAttentionSnapshot {
  readonly watcher: {
    readonly status: "capability_gap";
    readonly mode: "direct-unverified";
    readonly missingPrimitive: string;
  };
  readonly pending: {
    readonly keys: number;
    readonly doorbells: number;
    readonly reportItems: number;
  };
  readonly droppedDirectDispatches: number;
  readonly directDispatches: readonly DirectDoorbellEnvelope[];
  readonly reportBatches: readonly ReportBatchEnvelope[];
  readonly journal: readonly { kind: string; at: number; summary: string }[];
}

const WATCHER_GAP = "Watcher model invocation is not implemented in this plugin server slice";

export class PluginAttentionRuntime {
  private readonly clock: () => number;
  private readonly collector: DoorbellCollector;
  private readonly router: AttentionRouter;
  private readonly drainIntervalMs: number;
  private readonly maxDirectDispatches: number;
  private readonly setTimeoutFn: PluginAttentionSetTimeout;
  private readonly clearTimeoutFn: PluginAttentionClearTimeout;
  private readonly directDispatches: DirectDoorbellEnvelope[] = [];
  private readonly reportBatches: ReportBatchEnvelope[] = [];
  private droppedDirectCount = 0;
  private timer: unknown | null = null;
  private closed = false;

  constructor(options: PluginAttentionRuntimeOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.collector = new DoorbellCollector({ clock: this.clock });
    this.router = new AttentionRouter({ clock: this.clock });
    this.drainIntervalMs = options.drainIntervalMs ?? 500;
    if (!Number.isFinite(this.drainIntervalMs) || this.drainIntervalMs <= 0) {
      throw new TypeError("drainIntervalMs must be a positive finite number");
    }
    this.maxDirectDispatches = options.maxDirectDispatches ?? 128;
    if (!Number.isInteger(this.maxDirectDispatches) || this.maxDirectDispatches < 1) {
      throw new TypeError("maxDirectDispatches must be a positive integer");
    }
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
    if (options.autoStart !== false) this.schedule();
  }

  enqueue(input: DoorbellInput): Doorbell | null {
    if (this.closed) return null;
    try {
      return this.collector.enqueue(input);
    } catch {
      return null;
    }
  }

  tick(now?: number): void {
    if (this.closed) return;
    const at = now ?? this.clock();
    const batches = this.collector.drain(at);
    for (const batch of batches) this.recordDirectBatch(batch);
    const report = this.router.flushDue(at);
    if (report !== null) this.reportBatches.push(report);
  }

  snapshot(): PluginAttentionSnapshot {
    return {
      watcher: {
        status: "capability_gap",
        mode: "direct-unverified",
        missingPrimitive: WATCHER_GAP,
      },
      pending: {
        keys: this.collector.pendingKeyCount(),
        doorbells: this.collector.pendingDoorbellCount(),
        reportItems: this.router.pendingReportCount(),
      },
      droppedDirectDispatches: this.droppedDirectCount,
      directDispatches: [...this.directDispatches],
      reportBatches: [...this.reportBatches],
      journal: this.router.journal().map((entry) => ({
        kind: entry.kind,
        at: entry.at,
        summary: journalSummary(entry),
      })),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
  }

  private schedule(): void {
    if (this.closed || this.timer !== null) return;
    const handle = this.setTimeoutFn(() => {
      this.timer = null;
      if (this.closed) return;
      try {
        this.tick();
      } finally {
        this.schedule();
      }
    }, this.drainIntervalMs);
    this.timer = handle;
    const unref = (handle as { unref?: () => unknown }).unref;
    if (typeof unref === "function") unref.call(handle);
  }

  private recordDirectBatch(batch: CoalescedDoorbellBatch): void {
    const envelope = this.router.routeDirect(batch, { reason: WATCHER_GAP });
    this.directDispatches.push(envelope);
    while (this.directDispatches.length > this.maxDirectDispatches) {
      this.directDispatches.shift();
      this.droppedDirectCount += 1;
    }
  }
}

function journalSummary(entry: { kind: string }): string {
  switch (entry.kind) {
    case "log-attention":
      return "watcher log-class attention recorded";
    case "validation-diagnostic":
      return "watcher output failed validation";
    case "duplicate-suppressed":
      return "duplicate attention fingerprint suppressed";
    default:
      return entry.kind;
  }
}
