import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import path from "node:path";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { IntegrationAttempt, IntegrationAttestation, MergeQueueItem as DeskMergeQueueItem } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { GateCommand, GateEvidence, GateRunInput } from "../integration/gate-runner.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { MergeQueueItem } from "../integration/merge-queue.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { writeFileAtomic } from "../util/atomic-write.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";

export interface MergeGateRunner {
  run(input: GateRunInput): Promise<GateEvidence>;
}

export interface MergeIntegrationAdapterOptions {
  readonly deskRuntime: DeskRuntime;
  readonly gateRunner: MergeGateRunner;
  readonly clock?: () => number;
}

export interface MergeWorkspaceRef {
  readonly workspaceId: string | null;
  readonly cwd: string;
  readonly key: string;
}

export interface MergeAdapterCapabilityGap {
  readonly code: "CAPABILITY_GAP";
  readonly family: "host";
  readonly capability: string;
  readonly missingPrimitive: string;
  readonly neededBy: string;
  readonly ownerAction: string;
}

export type MergeGateRunResult =
  | {
      readonly status: "completed";
      readonly workspace: MergeWorkspaceRef;
      readonly commandSource: "explicit-input" | "workspace-protocol";
      readonly evidencePath: string;
      readonly evidence: GateEvidence;
      readonly mergeExecuted: false;
      readonly pushed: false;
      readonly integrationAttemptRecorded: false;
    }
  | {
      readonly status: "capability_gap";
      readonly workspace: MergeWorkspaceRef;
      readonly capabilityGap: MergeAdapterCapabilityGap;
      readonly mergeExecuted: false;
      readonly pushed: false;
    }
  | {
      readonly status: "error";
      readonly workspace: MergeWorkspaceRef;
      readonly error: { code: string; message: string; command?: GateCommand };
      readonly mergeExecuted: false;
      readonly pushed: false;
    };

export interface MergeQueueAdapterStatus {
  readonly workspace: MergeWorkspaceRef;
  readonly integrationStore: {
    readonly exists: boolean;
    readonly root: string;
    readonly queueFile: string;
    readonly items: MergeQueueItem[];
    readonly error: { code: string; message: string } | null;
  };
  readonly deskItems: DeskMergeQueueItem[];
  // FIX-05 (KI-12 finding 5): integration truth exposure — attempts and
  // reconstruction attestations flow verbatim from the ledger so backfilled
  // truth is verifiable through the RPC surface, not merely recorded.
  readonly deskAttempts: IntegrationAttempt[];
  readonly deskAttestations: IntegrationAttestation[];
  readonly declaredGateCommand: { source: "workspace-protocol" | "none"; command: string | null } | null;
  readonly mergeExecution: { autoMerge: false; push: false };
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export function readDeclaredGateCommand(protocolText: string): GateCommand | null {
  const match = /^[\t ]*-[\t ]+Gate command:[\t ]*(.*?)[\t ]*$/im.exec(protocolText);
  const command = match?.[1]?.trim() ?? "";
  if (command.length === 0) return null;
  if (/^(?:not declared|none|n\/a|todo)$/i.test(command)) return null;
  return { type: "shell", command };
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function errorShape(error: unknown): { code: string; message: string } {
  const candidate = error as { code?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : "SLP_MERGE_ADAPTER_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

export class MergeIntegrationAdapter {
  private readonly deskRuntime: DeskRuntime;
  private readonly gateRunner: MergeGateRunner;
  private readonly clock: () => number;
  private evidenceCounter = 0;

  constructor(options: MergeIntegrationAdapterOptions) {
    this.deskRuntime = options.deskRuntime;
    this.gateRunner = options.gateRunner;
    this.clock = options.clock ?? Date.now;
  }

  workspaceRef(workspaceCwd: string, workspaceId: string | null = null): MergeWorkspaceRef {
    const identity = this.deskRuntime.identityFor(workspaceCwd);
    return { workspaceId, cwd: identity.canonicalPath, key: identity.key };
  }

  queueFileFor(workspaceCwd: string): string {
    return path.join(this.deskRuntime.integrationDirFor(workspaceCwd), "merge-queue.json");
  }

  async status(workspaceCwd: string, workspaceId: string | null = null): Promise<MergeQueueAdapterStatus> {
    const workspace = this.workspaceRef(workspaceCwd, workspaceId);
    const root = this.deskRuntime.integrationDirFor(workspace.cwd);
    const queueFile = this.queueFileFor(workspace.cwd);
    let items: MergeQueueItem[] = [];
    let readError: { code: string; message: string } | null = null;
    const queueExists = await exists(queueFile);
    if (queueExists) {
      try {
        const parsed = JSON.parse(await readFile(queueFile, "utf8")) as { items?: unknown };
        items = Array.isArray(parsed.items) ? (parsed.items as MergeQueueItem[]) : [];
      } catch (error) {
        readError = errorShape(error);
      }
    }

    let deskItems: DeskMergeQueueItem[] = [];
    let deskAttempts: IntegrationAttempt[] = [];
    let deskAttestations: IntegrationAttestation[] = [];
    const deskStatus = await this.deskRuntime.status(workspace.cwd);
    if (deskStatus.deskExists && deskStatus.error === null) {
      try {
        const snapshot = await (await this.deskRuntime.open(workspace.cwd)).getSnapshot();
        deskItems = Object.values(snapshot.mergeQueue);
        deskAttempts = Object.values(snapshot.integrationAttempts);
        deskAttestations = Object.values(snapshot.integrationAttestations);
      } catch {
        deskItems = [];
        deskAttempts = [];
        deskAttestations = [];
      }
    }

    const protocol = await this.deskRuntime.readWorkspaceProtocol(workspace.cwd);
    const declared = protocol === null ? null : readDeclaredGateCommand(protocol);
    return {
      workspace,
      integrationStore: { exists: queueExists, root, queueFile, items, error: readError },
      deskItems,
      deskAttempts,
      deskAttestations,
      declaredGateCommand: declared === null
        ? { source: "none", command: null }
        : { source: "workspace-protocol", command: declared.type === "shell" ? declared.command : declared.argv.join(" ") },
      mergeExecution: { autoMerge: false, push: false },
    };
  }

  async runGate(input: {
    workspaceCwd: string;
    workspaceId?: string | null;
    command?: GateCommand;
    timeoutMs: number;
  }): Promise<MergeGateRunResult> {
    const workspace = this.workspaceRef(input.workspaceCwd, input.workspaceId ?? null);
    let command = input.command;
    let commandSource: "explicit-input" | "workspace-protocol" = "explicit-input";
    if (command === undefined) {
      const protocol = await this.deskRuntime.readWorkspaceProtocol(workspace.cwd);
      command = protocol === null ? undefined : readDeclaredGateCommand(protocol) ?? undefined;
      commandSource = "workspace-protocol";
    }
    if (command === undefined) {
      return {
        status: "capability_gap",
        workspace,
        capabilityGap: {
          code: "CAPABILITY_GAP",
          family: "host",
          capability: "merge-gate-execution",
          missingPrimitive: "No gate command is declared in .paseo-slp/workspace-protocol.md and no explicit command was supplied",
          neededBy: "explicit integration gate execution",
          ownerAction: "Declare a gate command in the Workspace Protocol or pass one explicitly; the plugin will not infer or auto-merge",
        },
        mergeExecuted: false,
        pushed: false,
      };
    }

    let evidence: GateEvidence;
    try {
      evidence = await this.gateRunner.run({
        itemId: "manual-gate",
        artifactPrefix: `manual-gate-${workspace.key.slice(0, 24)}`,
        command,
        cwd: workspace.cwd,
        timeoutMs: input.timeoutMs,
      });
    } catch (error) {
      return {
        status: "error",
        workspace,
        error: { ...errorShape(error), command },
        mergeExecuted: false,
        pushed: false,
      };
    }

    this.evidenceCounter += 1;
    const commandHash = sha256Text(JSON.stringify(command)).slice(0, 16);
    const evidencePath = path.join(
      this.deskRuntime.integrationDirFor(workspace.cwd),
      "gate-evidence",
      `gate-${this.clock().toString(36)}-${this.evidenceCounter}-${commandHash}.json`,
    );
    await writeFileAtomic(
      evidencePath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          workspace,
          commandSource,
          evidence,
          mergeExecuted: false,
          pushed: false,
          integrationAttemptRecorded: false,
        },
        null,
        2,
      )}\n`,
    );
    return {
      status: "completed",
      workspace,
      commandSource,
      evidencePath,
      evidence,
      mergeExecuted: false,
      pushed: false,
      integrationAttemptRecorded: false,
    };
  }
}
