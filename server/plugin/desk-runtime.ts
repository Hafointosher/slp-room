import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskStore, type DeskStoreOptions } from "../desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { writeFileAtomic } from "../util/atomic-write.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { workspaceIdentity, type WorkspaceIdentity } from "../util/paths.ts";

export interface DeskRuntimeOptions {
  readonly clock?: () => string;
  readonly idFactory?: (kind: string) => string;
  readonly openStore?: (options: DeskStoreOptions) => Promise<DeskStore>;
}

export interface DeskCollectionCounts {
  readonly assignments: number;
  readonly candidates: number;
  readonly reviews: number;
  readonly verdicts: number;
  readonly handoffs: number;
  readonly incidents: number;
  readonly integrationAttempts: number;
  readonly mergeQueue: number;
  readonly capabilityGaps: number;
}

export interface DeskWorkspaceStatus {
  readonly workspaceCwd: string;
  readonly workspaceKey: string;
  readonly deskDir: string;
  readonly protocolPath: string;
  readonly deskExists: boolean;
  readonly protocolExists: boolean;
  readonly open: boolean;
  readonly lastSequence: number;
  readonly counts: DeskCollectionCounts;
  readonly error: { code: string; message: string } | null;
}

const EMPTY_COUNTS: DeskCollectionCounts = {
  assignments: 0,
  candidates: 0,
  reviews: 0,
  verdicts: 0,
  handoffs: 0,
  incidents: 0,
  integrationAttempts: 0,
  mergeQueue: 0,
  capabilityGaps: 0,
};

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function errorShape(error: unknown): { code: string; message: string } {
  const candidate = error as { code?: unknown; message?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : "SLP_PLUGIN_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

export function workspaceProtocolTemplate(projectName: string): string {
  const safeName = projectName.trim().length > 0 ? projectName.trim() : "workspace";
  return `# Workspace Protocol — ${safeName}

## 1. Mission and current outcome
Define the current outcome before orchestration.

## 2. Authority
- Human-reserved decisions: product direction, cost, external effects, irreversible actions, credentials, push, deploy, publish, and production data changes.
- Supervisor may decide/ask: evidence-seeking interventions within the role boundary.
- Lead may decide: framing, decomposition, routing, ownership, integration, verification, and technical verdicts.
- Peers must escalate: missing authority, wrong premises, dependency conflicts, scope drift, and unapproved trade-offs.

## 3. Module and ownership map
| Area | Owner rule | Notes |
|---|---|---|

## 4. Shared contracts and invariants
Name contracts that peers may not change unilaterally.

## 5. Repository tactics
- Install:
- Build:
- Test fast:
- Test full:
- Lint/typecheck:
- Gate command: not declared
- Gate timeout ms: 600000
- Generated files:
- Files/areas never to edit without approval:

## 6. External effects
No push, deploy, publish, database, cloud, credential, or network effect is authorized by this template.

## 7. Review policy
- Independent review required when: risk, contract impact, or uncertainty requires it.
- Contract-boundary review required when: a shared contract or invariant changes.
- Reviewer independence requirements: the reviewer did not write the candidate.

## 8. Evidence policy
- Required proof for implementation: exact commands, actual results, and stable candidate identity.
- Required proof for diagnosis: quoted source evidence and reproducible observations.
- Commands must be recorded with: cwd, exact invocation, exit status, and relevant output artifacts.
- CRLF/platform notes: record Windows-specific behavior explicitly.

## 9. Escalation thresholds
- Human immediately when: external effects, irreversible actions, credentials, cost, or product direction are involved.
- Supervisor when: authority, ownership, false premises, or review quality are at risk.
- Lead when: scope, dependency, verification, or integration decisions are needed.

## 10. Handback contract
Every handback must include exact candidate/base, changed paths, commands actually run, actual results, complete/missing/failed/unverified claims, assumptions, residual risk, ownership state and downstream-usable inputs.
`;
}

/**
 * Operator-facing path reporting uses the absolutized input form, not the
 * realpath-canonical identity form: identity keys are canonical (KI-16b repair)
 * so aliased opens unify, but reported paths preserve the operator-visible form
 * the runtime was given. Both forms address the same physical location; this is
 * a display boundary, never key computation.
 */
function reportingPathFor(workspaceCwd: string): string {
  return path.resolve(workspaceCwd);
}

export class DeskRuntime {
  private readonly clock: (() => string) | undefined;
  private readonly idFactory: ((kind: string) => string) | undefined;
  private readonly openStore: (options: DeskStoreOptions) => Promise<DeskStore>;
  private readonly stores = new Map<string, DeskStore>();
  private readonly opening = new Map<string, Promise<DeskStore>>();

  constructor(options: DeskRuntimeOptions = {}) {
    this.clock = options.clock;
    this.idFactory = options.idFactory;
    this.openStore = options.openStore ?? DeskStore.open;
  }

  identityFor(workspaceCwd: string): WorkspaceIdentity {
    return workspaceIdentity(workspaceCwd);
  }

  deskDirFor(workspaceCwd: string): string {
    return path.join(reportingPathFor(workspaceCwd), ".paseo-slp", "desk");
  }

  protocolPathFor(workspaceCwd: string): string {
    return path.join(reportingPathFor(workspaceCwd), ".paseo-slp", "workspace-protocol.md");
  }

  integrationDirFor(workspaceCwd: string): string {
    return path.join(this.deskDirFor(workspaceCwd), "integrations");
  }

  isOpen(workspaceCwd: string): boolean {
    return this.stores.has(this.identityFor(workspaceCwd).key);
  }

  openWorkspaceKeys(): string[] {
    return [...this.stores.keys()].sort();
  }

  async open(workspaceCwd: string): Promise<DeskStore> {
    const identity = this.identityFor(workspaceCwd);
    const existing = this.stores.get(identity.key);
    if (existing !== undefined) return existing;
    const pending = this.opening.get(identity.key);
    if (pending !== undefined) return pending;
    const opening = (async () => {
      const options: DeskStoreOptions = { deskDir: this.deskDirFor(workspaceCwd) };
      if (this.clock !== undefined) options.clock = this.clock;
      if (this.idFactory !== undefined) options.idFactory = this.idFactory;
      const store = await this.openStore(options);
      this.stores.set(identity.key, store);
      await this.writeOrientationReadme(workspaceCwd);
      return store;
    })();
    this.opening.set(identity.key, opening);
    try {
      return await opening;
    } finally {
      this.opening.delete(identity.key);
    }
  }

  // WS6-04 orientation: exactly five lines written once at workspace initialization
  // (first desk open). Never overwritten — an operator edit is truth, not drift.
  // Failure is non-fatal: orientation text must never block the desk write path.
  private async writeOrientationReadme(workspaceCwd: string): Promise<void> {
    const readmePath = path.join(reportingPathFor(workspaceCwd), ".paseo-slp", "README.md");
    try {
      await access(readmePath);
      return;
    } catch {
      // absent — write it
    }
    const lines = [
      "This workspace runs an SLP room: a bounded multi-agent orchestration loop whose durable work-state lives in the desk, not in chat.",
      "The seats are the Lead (framing, decomposition, verdicts, integration), peer implementers the Lead creates, and reviewer seats; oversight roles are retired and no longer spawned.",
      "To message the Lead, use the room dispatch channel or address the lead seat agent directly; chat and timeline text are not the source of truth.",
      "Non-seat agents cannot mutate the desk, dispatch through the room, register candidates, or exercise any seat authority — every mutation is authority-checked against seat metadata.",
      "The desk lives in .paseo-slp/desk — a hash-chained append-only event ledger with derived state; the workspace protocol is .paseo-slp/workspace-protocol.md.",
    ];
    try {
      await writeFileAtomic(readmePath, lines.join("\n") + "\n");
    } catch {
      // non-fatal by design
    }
  }

  async close(workspaceCwd: string): Promise<void> {
    const identity = this.identityFor(workspaceCwd);
    const pending = this.opening.get(identity.key);
    if (pending !== undefined) await pending.catch(() => undefined);
    const store = this.stores.get(identity.key);
    if (store === undefined) return;
    this.stores.delete(identity.key);
    await store.close();
  }

  async closeAll(): Promise<void> {
    const pending = [...this.opening.values()];
    if (pending.length > 0) await Promise.allSettled(pending);
    const entries = [...this.stores.entries()];
    this.stores.clear();
    const failures: unknown[] = [];
    await Promise.all(entries.map(async ([, store]) => {
      try {
        await store.close();
      } catch (error) {
        failures.push(error);
      }
    }));
    if (failures.length > 0) {
      const first = failures[0];
      throw first instanceof Error ? first : new Error(String(first));
    }
  }

  async status(workspaceCwd: string): Promise<DeskWorkspaceStatus> {
    const identity = this.identityFor(workspaceCwd);
    const deskDir = this.deskDirFor(workspaceCwd);
    const protocolPath = this.protocolPathFor(workspaceCwd);
    const eventsExist = await pathExists(path.join(deskDir, "events.jsonl"));
    const ledgerExist = await pathExists(path.join(deskDir, "ledger.json"));
    const protocolExists = await pathExists(protocolPath);
    const persistentDeskExists = eventsExist || ledgerExist;
    const base = {
      workspaceCwd: reportingPathFor(workspaceCwd),
      workspaceKey: identity.key,
      deskDir,
      protocolPath,
      deskExists: persistentDeskExists,
      protocolExists,
      open: this.isOpen(workspaceCwd),
      lastSequence: 0,
      counts: EMPTY_COUNTS,
      error: null,
    } satisfies DeskWorkspaceStatus;
    if (!persistentDeskExists) return base;

    try {
      const store = await this.open(workspaceCwd);
      const snapshot = await store.getSnapshot();
      return {
        ...base,
        open: true,
        lastSequence: snapshot.lastSequence,
        counts: {
          assignments: Object.keys(snapshot.assignments).length,
          candidates: Object.keys(snapshot.candidates).length,
          reviews: Object.keys(snapshot.reviews).length,
          verdicts: Object.keys(snapshot.verdicts).length,
          handoffs: Object.keys(snapshot.handoffs).length,
          incidents: Object.keys(snapshot.incidents).length,
          integrationAttempts: Object.keys(snapshot.integrationAttempts).length,
          mergeQueue: Object.keys(snapshot.mergeQueue).length,
          capabilityGaps: Object.keys(snapshot.capabilityGaps).length,
        },
      };
    } catch (error) {
      return { ...base, error: errorShape(error) };
    }
  }

  async ensureWorkspaceProtocol(workspaceCwd: string, projectName = "workspace"): Promise<{ path: string; created: boolean }> {
    const details = await stat(reportingPathFor(workspaceCwd)).catch(() => null);
    if (details?.isDirectory() !== true) {
      throw new Error(`workspace directory does not exist: ${reportingPathFor(workspaceCwd)}`);
    }
    const target = this.protocolPathFor(workspaceCwd);
    if (await pathExists(target)) return { path: target, created: false };
    await writeFileAtomic(target, workspaceProtocolTemplate(projectName));
    return { path: target, created: true };
  }

  async readWorkspaceProtocol(workspaceCwd: string): Promise<string | null> {
    try {
      return await readFile(this.protocolPathFor(workspaceCwd), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}
