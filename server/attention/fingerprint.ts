/**
 * Attention fingerprinting and duplicate suppression. Fingerprints are
 * content-based sha256 over the canonical substance of an attention
 * item (class, trigger, sorted unique agents/refs) — prose like the
 * summary is deliberately excluded so an LLM rephrasing the same
 * finding hashes identically. The filter suppresses re-reports within
 * a ttl window measured from first sighting (duplicate hits do not
 * extend it, so persistent issues re-alert after expiry), and its
 * state round-trips through a JSON snapshot so suppression survives
 * daemon restarts when the snapshot is persisted.
 */
import { createHash } from "node:crypto";
import type { Clock } from "./types.ts";
import type { AttentionItem } from "./watcher-output.ts";

export const DEFAULT_FINGERPRINT_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_MAX_FINGERPRINT_ENTRIES = 2048;
export const FINGERPRINT_SNAPSHOT_VERSION = 1;

const HEX_64 = /^[0-9a-f]{64}$/;

/** Stable content hash of one attention item; summary excluded. */
export function fingerprintAttentionItem(item: AttentionItem): string {
  const canonical = {
    a: [...new Set(item.agents.map((s) => s.trim()))].sort(),
    c: item.class,
    r: [...new Set(item.refs.map((s) => s.trim()))].sort(),
    t: item.trigger.trim(),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export interface FingerprintSnapshotEntry {
  readonly fingerprint: string;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
}

export interface FingerprintSnapshot {
  readonly version: number;
  readonly entries: readonly FingerprintSnapshotEntry[];
}

export interface FingerprintFilterOptions {
  readonly clock: Clock;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly snapshot?: FingerprintSnapshot;
}

interface MutableEntry {
  firstSeenAt: number;
  lastSeenAt: number;
}

function isValidSnapshotEntry(value: unknown): value is FingerprintSnapshotEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.fingerprint === "string" &&
    HEX_64.test(entry.fingerprint) &&
    typeof entry.firstSeenAt === "number" &&
    Number.isFinite(entry.firstSeenAt) &&
    entry.firstSeenAt >= 0 &&
    typeof entry.lastSeenAt === "number" &&
    Number.isFinite(entry.lastSeenAt) &&
    entry.lastSeenAt >= 0
  );
}

export class FingerprintFilter {
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, MutableEntry>();

  constructor(options: FingerprintFilterOptions) {
    if (typeof options?.clock !== "function") {
      throw new TypeError("FingerprintFilter requires an injected clock");
    }
    this.clock = options.clock;
    this.ttlMs = options.ttlMs ?? DEFAULT_FINGERPRINT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_FINGERPRINT_ENTRIES;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs <= 0) {
      throw new TypeError("ttlMs must be a positive finite number");
    }
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new TypeError("maxEntries must be a positive integer");
    }
    if (options.snapshot !== undefined) {
      this.restore(options.snapshot);
    }
  }

  /**
   * Record a sighting. Returns whether it is a duplicate: a sighting
   * of the same fingerprint within ttl of its FIRST sighting. An
   * expired fingerprint re-alerts and starts a fresh window.
   */
  mark(fingerprint: string): { readonly duplicate: boolean } {
    const now = this.clock();
    this.pruneExpired(now);
    const existing = this.entries.get(fingerprint);
    if (existing !== undefined) {
      existing.lastSeenAt = now;
      return { duplicate: true };
    }
    this.entries.set(fingerprint, { firstSeenAt: now, lastSeenAt: now });
    this.evictOverflow();
    return { duplicate: false };
  }

  /** Check duplicate status without recording a sighting. */
  has(fingerprint: string): boolean {
    const now = this.clock();
    this.pruneExpired(now);
    return this.entries.has(fingerprint);
  }

  size(): number {
    return this.entries.size;
  }

  /**
   * Serializable state for restart persistence: live entries only,
   * sorted by fingerprint for deterministic output, JSON-safe.
   */
  snapshot(): FingerprintSnapshot {
    const now = this.clock();
    this.pruneExpired(now);
    const entries: FingerprintSnapshotEntry[] = [...this.entries.entries()]
      .map(([fingerprint, entry]) => ({
        fingerprint,
        firstSeenAt: entry.firstSeenAt,
        lastSeenAt: entry.lastSeenAt,
      }))
      .sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0));
    return { version: FINGERPRINT_SNAPSHOT_VERSION, entries };
  }

  private restore(snapshot: FingerprintSnapshot): void {
    if (typeof snapshot !== "object" || snapshot === null) {
      throw new TypeError("fingerprint snapshot must be an object");
    }
    if (snapshot.version !== FINGERPRINT_SNAPSHOT_VERSION) {
      throw new TypeError(
        `unsupported fingerprint snapshot version: ${String((snapshot as { version?: unknown }).version)}`,
      );
    }
    if (!Array.isArray(snapshot.entries)) {
      throw new TypeError("fingerprint snapshot entries must be an array");
    }
    const now = this.clock();
    for (const raw of snapshot.entries) {
      if (!isValidSnapshotEntry(raw)) {
        continue; // malformed entries are dropped; structurally corrupt snapshots throw above
      }
      if (now - raw.firstSeenAt >= this.ttlMs) {
        continue; // already expired: restoring it would suppress a legitimate re-alert
      }
      this.entries.set(raw.fingerprint, { firstSeenAt: raw.firstSeenAt, lastSeenAt: raw.lastSeenAt });
    }
    this.evictOverflow();
  }

  private pruneExpired(now: number): void {
    for (const [fingerprint, entry] of this.entries) {
      if (now - entry.firstSeenAt >= this.ttlMs) {
        this.entries.delete(fingerprint);
      }
    }
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) {
      let oldestKey: string | undefined;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [fingerprint, entry] of this.entries) {
        if (entry.firstSeenAt < oldestAt) {
          oldestAt = entry.firstSeenAt;
          oldestKey = fingerprint;
        }
      }
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }
}
