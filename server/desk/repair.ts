import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { stableStringify } from "./canonical.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  hashAtSequence,
  loadLedger,
  parseEventLog,
  quarantineFile,
  writeFileAtomic,
  type LedgerLoadResult,
} from "./store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { acquireDeskWriteLock } from "./lock.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "./errors.ts";

/**
 * Explicit-operator desk repair (KI-16f second half). NEVER automatic, never
 * agent-tool-triggered: the only invocation path is the operator script
 * scripts/slp-desk-repair.mjs.
 *
 * Truth ordering: events.jsonl is write-ordered ahead of ledger.json, so the
 * event chain is the strongest available truth. The chain is self-verifying —
 * every line's sequence, hash-link and content hash is proven as it parses, so
 * a corruption at line L cryptographically proves the prefix of L-1 events.
 *
 * Repairable classes:
 * - ledger-rebuild: events fully valid; ledger corrupt, missing, or stale.
 * - tail-truncate: events valid prefix with corruption strictly after it AND a
 *   valid ledger whose tip does not exceed the proven prefix — truncation then
 *   loses nothing the ledger committed. Never silent: originals are quarantined
 *   byte-exact first, the dropped tail is reported, and a repair report is
 *   written beside the backups.
 *
 * Terminal/refused classes (refuse with explanation, never guess):
 * - missing-event-log: events absent while the ledger carries committed truth.
 * - ledger-diverged: valid events but the valid ledger tip exceeds them.
 * - ledger-ahead-of-valid-prefix: corrupt events and the ledger proves more
 *   committed events than the cryptographically valid prefix shows.
 * - ambiguous-ledger-state: corrupt events without a fully valid ledger to
 *   bound the loss — the corrupt ledger might itself prove further committed
 *   events, so truncation could destroy truth.
 * - empty-valid-prefix: corruption at line 1 — nothing proven to rebuild from.
 *
 * Analysis is purely read-only: it creates nothing, mutates nothing, and never
 * touches the write lock (never-create-on-read is load-bearing).
 *
 * Repair is a WRITER and serializes like one: repairDesk acquires the desk
 * write lock after analysis and before ANY mutation, refuses with explanation
 * when a live holder is present (repair against a live desk is meaningless —
 * the store's in-memory truth would overwrite the repair), and re-analyzes
 * under the held lock so the mutation decision acts on the bytes as they are
 * now, closing the analyze-then-act window. The lock is released on every
 * path, success or failure; analysis never takes it.
 */

export type DeskRepairClass =
  | "healthy"
  | "pristine"
  | "ledger-rebuild"
  | "tail-truncate"
  | "missing-event-log"
  | "ledger-diverged"
  | "ledger-ahead-of-valid-prefix"
  | "ambiguous-ledger-state"
  | "empty-valid-prefix";

export interface DeskAnalysis {
  readonly classification: DeskRepairClass;
  readonly repairable: boolean;
  readonly explanation: string;
  readonly eventCount: number;
  readonly validPrefixLength: number;
  readonly corruptionLine: number | null;
  readonly ledgerTip: number | null;
}

export interface DeskRepairReport extends DeskAnalysis {
  readonly repaired: boolean;
  readonly quarantined: Array<{ path: string; backupPath: string }>;
  /**
   * Worst-case upper bound of committed sequences lost to truncation: the count
   * of non-empty tail lines dropped. The ledger tip inside the proven prefix
   * guarantees none of them were durably committed, but a dropped line MAY be a
   * partially-written committed event — overstating is the honest direction for
   * a forensic report, and the byte-exact quarantine preserves them regardless.
   */
  readonly sequencesDropped: number;
  readonly reportPath?: string | undefined;
  /**
   * Present exactly when the repair was refused despite a repairable analysis:
   * the desk write lock is held by a live process. Repair against a live desk
   * is meaningless — the store's in-memory truth would overwrite the repaired
   * bytes — so the operator stops the holder and re-runs. Nothing was mutated.
   */
  readonly refusal?: string | undefined;
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function ledgerTip(ledger: LedgerLoadResult): number | null {
  return ledger.status === "valid" ? ledger.snapshot.lastSequence : null;
}

/** Pure read-only corruption-class analysis. Creates nothing, mutates nothing, takes no lock. */
export async function analyzeDesk(deskDir: string): Promise<DeskAnalysis> {
  const eventsPath = join(deskDir, "events.jsonl");
  const ledgerPath = join(deskDir, "ledger.json");
  const eventsText = await readIfExists(eventsPath);
  const ledger = await loadLedger(ledgerPath);
  const tip = ledgerTip(ledger);

  if (eventsText === null) {
    if (tip !== null && tip > 0) {
      return {
        classification: "missing-event-log",
        repairable: false,
        explanation:
          "events.jsonl is missing while the ledger proves committed events; the append-only evidence chain is unrecoverable and the ledger snapshot alone cannot rebuild it",
        eventCount: 0,
        validPrefixLength: 0,
        corruptionLine: null,
        ledgerTip: tip,
      };
    }
    return {
      classification: "pristine",
      repairable: false,
      explanation: "no committed truth exists in this desk; there is nothing to repair",
      eventCount: 0,
      validPrefixLength: 0,
      corruptionLine: null,
      ledgerTip: tip,
    };
  }

  const parsed = parseEventLog(eventsText);
  if (parsed.parsed !== undefined) {
    const eventCount = parsed.parsed.events.length;
    const headMatches = tip !== null && tip <= eventCount && hashAtSequence(parsed.parsed.events, tip) !== undefined;
    if (tip !== null && tip > eventCount) {
      return {
        classification: "ledger-diverged",
        repairable: false,
        explanation:
          "the ledger tip exceeds the fully valid event chain; committed events the ledger proves are absent from the log — reconstruction would be ambiguous",
        eventCount,
        validPrefixLength: eventCount,
        corruptionLine: null,
        ledgerTip: tip,
      };
    }
    const ledgerCurrent =
      ledger.status === "valid" &&
      tip === eventCount &&
      stableStringify(ledger.snapshot) === stableStringify(parsed.parsed.snapshot);
    if (ledgerCurrent) {
      return {
        classification: "healthy",
        repairable: false,
        explanation: "events and ledger are consistent; there is nothing to repair",
        eventCount,
        validPrefixLength: eventCount,
        corruptionLine: null,
        ledgerTip: tip,
      };
    }
    void headMatches;
    return {
      classification: "ledger-rebuild",
      repairable: true,
      explanation:
        "the event chain is fully valid but the ledger is corrupt, missing, or stale; the ledger rebuilds losslessly from the strongest truth",
      eventCount,
      validPrefixLength: eventCount,
      corruptionLine: null,
      ledgerTip: tip,
    };
  }

  // Corrupt events: the parse failure line bounds a cryptographically proven prefix.
  const failure = parsed.failure;
  if (failure === undefined) {
    throw new Error("parseEventLog returned neither parsed nor failure");
  }
  const prefixLength = failure.line - 1;
  if (prefixLength === 0) {
    return {
      classification: "empty-valid-prefix",
      repairable: false,
      explanation: `corruption begins at line 1 (${failure.reason}); no proven events exist to rebuild from`,
      eventCount: 0,
      validPrefixLength: 0,
      corruptionLine: failure.line,
      ledgerTip: tip,
    };
  }
  if (ledger.status !== "valid") {
    return {
      classification: "ambiguous-ledger-state",
      repairable: false,
      explanation:
        "the event chain is corrupt and the ledger is not fully valid, so nothing bounds what committed truth the corrupt tail carried; truncation could destroy proven state — refusing",
      eventCount: 0,
      validPrefixLength: prefixLength,
      corruptionLine: failure.line,
      ledgerTip: tip,
    };
  }
  if (tip !== null && tip > prefixLength) {
    return {
      classification: "ledger-ahead-of-valid-prefix",
      repairable: false,
      explanation:
        `the ledger proves ${tip} committed events but only ${prefixLength} are cryptographically valid; truncating would destroy committed truth — refusing`,
      eventCount: 0,
      validPrefixLength: prefixLength,
      corruptionLine: failure.line,
      ledgerTip: tip,
    };
  }
  return {
    classification: "tail-truncate",
    repairable: true,
    explanation:
      `corruption at line ${failure.line} (${failure.reason}) with ${prefixLength} cryptographically proven events and a ledger tip within that prefix; explicit truncation loses nothing the ledger committed`,
    eventCount: 0,
    validPrefixLength: prefixLength,
    corruptionLine: failure.line,
    ledgerTip: tip,
  };
}

/**
 * Quarantine-first repair. Byte-exact copies of every mutated artifact land in
 * the quarantine directory BEFORE any mutation; a repair report is written
 * beside them. Refuses with explanation on every ambiguous class.
 */
export async function repairDesk(
  deskDir: string,
  options: { clock?: () => string; pidAlive?: (pid: number) => boolean } = {},
): Promise<DeskRepairReport> {
  const clock = options.clock ?? (() => new Date().toISOString());
  const baseFor = (analysis: DeskAnalysis): Omit<DeskRepairReport, "classification" | "repairable" | "explanation"> => ({
    repaired: false,
    quarantined: [],
    sequencesDropped: 0,
    eventCount: analysis.eventCount,
    validPrefixLength: analysis.validPrefixLength,
    corruptionLine: analysis.corruptionLine,
    ledgerTip: analysis.ledgerTip,
  });

  const analysis = await analyzeDesk(deskDir);
  if (!analysis.repairable) {
    // Terminal/healthy/pristine classes mutate nothing, so no lock is needed.
    return { ...analysis, ...baseFor(analysis) };
  }

  // Repair is a writer and serializes like one: the write lock is acquired
  // before ANY mutation. A live holder means repair is meaningless — the
  // holder's in-memory truth would overwrite the repaired bytes — so the
  // refusal carries the holder provenance and nothing is mutated.
  let writeLock;
  try {
    writeLock = await acquireDeskWriteLock(deskDir, options.pidAlive === undefined ? {} : { pidAlive: options.pidAlive });
  } catch (error) {
    if (error instanceof DeskError && error.code === DeskErrorCodes.STORE_ALREADY_OPEN) {
      const details = error.details as { holder?: { pid?: unknown; acquiredAt?: unknown } | null } | undefined;
      const holder = details?.holder ?? null;
      const holderText =
        holder !== null && typeof holder.pid === "number"
          ? `pid ${holder.pid} (acquired at ${String(holder.acquiredAt)})`
          : "a publish-racing or unparseable holder";
      return {
        ...analysis,
        ...baseFor(analysis),
        refusal:
          `desk write lock is held by a live process (${holderText}); repair against a live desk is meaningless — ` +
          "the store's in-memory truth would overwrite the repaired bytes. Stop the holder and re-run; nothing was mutated.",
      };
    }
    throw error;
  }

  try {
    // Close the analyze-then-act window: the mutation decision re-analyzes the
    // bytes as they are under the held lock. A writer that slipped in before
    // acquisition could have changed the corruption class — repairing from the
    // stale analysis could truncate truth the fresh ledger now proves.
    const fresh = await analyzeDesk(deskDir);
    if (!fresh.repairable) {
      return { ...fresh, ...baseFor(fresh) };
    }

    const eventsPath = join(deskDir, "events.jsonl");
    const ledgerPath = join(deskDir, "ledger.json");
    const quarantineDir = join(deskDir, "quarantine");
    const quarantined: Array<{ path: string; backupPath: string }> = [];

    // Forensics first: byte-exact copies before ANY mutation.
    const eventsBackup = await quarantineFile(eventsPath, quarantineDir, clock);
    quarantined.push({ path: eventsPath, backupPath: eventsBackup });
    if ((await readIfExists(ledgerPath)) !== null) {
      const ledgerBackup = await quarantineFile(ledgerPath, quarantineDir, clock);
      quarantined.push({ path: ledgerPath, backupPath: ledgerBackup });
    }

    const eventsText = (await readIfExists(eventsPath)) as string;
    const lines = eventsText.split("\n");
    let sequencesDropped = 0;
    let rebuiltEventsText = eventsText;
    if (fresh.classification === "tail-truncate") {
      // The valid prefix is exactly the first validPrefixLength newline-terminated lines.
      const kept = lines.slice(0, fresh.validPrefixLength);
      sequencesDropped = lines.filter((line) => line.length > 0).length - fresh.validPrefixLength;
      rebuiltEventsText = `${kept.join("\n")}\n`;
      await writeFileAtomic(eventsPath, rebuiltEventsText);
    }

    // Rebuild the ledger from the strongest truth: the (possibly truncated) event chain.
    const reparsed = parseEventLog(rebuiltEventsText);
    if (reparsed.parsed === undefined) {
      throw new Error("post-repair event chain failed to parse; refusing to report success");
    }
    await writeFileAtomic(ledgerPath, `${stableStringify(reparsed.parsed.snapshot)}\n`);

    const report = {
      repairedAt: clock(),
      deskDir,
      classification: fresh.classification,
      validPrefixLength: fresh.validPrefixLength,
      sequencesDropped,
      quarantined,
      corruptionLine: fresh.corruptionLine,
    };
    await mkdir(quarantineDir, { recursive: true });
    const reportPath = join(quarantineDir, `repair-report.${clock().replace(/[^0-9A-Za-z_-]/g, "-")}.json`);
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    return {
      ...fresh,
      ...baseFor(fresh),
      repaired: true,
      quarantined,
      sequencesDropped,
      reportPath,
    };
  } finally {
    await writeLock.release().catch(() => undefined);
  }
}
