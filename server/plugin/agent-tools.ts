import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import { defineAgentTool, type AgentToolContext, type AgentToolDefinition, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  AssignmentCreateInputSchema,
  AssignmentGetInputSchema,
  AssignmentListInputSchema,
  AssignmentUpdateInputSchema,
  CandidateRegisterInputSchema,
  CapabilityGapInputSchema,
  HumanNeededDeclareInputSchema,
  DependencyDeclareInputSchema,
  HandoffInputSchema,
  IncidentRecordInputSchema,
  IncidentTransitionInputSchema,
  IntegrationAttemptInputSchema,
  IntegrationEnqueueInputSchema,
  ReviewSubmitInputSchema,
  VerdictRecordInputSchema,
  type Assignment,
  type AssignmentSummary,
} from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes, isDeskError } from "../desk/index.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { deriveDeskActor, type TrustedSlpActor } from "./actors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { PluginRoomRuntime, PaseoRoomApi } from "./room-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSnapshotComputeTool } from "./snapshot-compute.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  admitDispatch,
  expectationStoreFor,
  MAX_DISPATCH_METADATA_KEYS,
  MAX_DISPATCH_TEXT_CHARS,
  type DispatchPaseoLike,
} from "./dispatch.ts";

export interface SlpDeskToolsOptions {
  readonly deskRuntime: DeskRuntime;
  readonly roomRuntime?: PluginRoomRuntime;
  readonly workspaceCwdForAgent?: (agent: AgentToolContext["agent"]) => Promise<string | null> | string | null;
}

const EmptyInputSchema = z.strictObject({});
const ProbeEchoInputSchema = z.strictObject({ message: z.string().min(1).max(4096) });
const AssignmentUpdateToolInputSchema = z.strictObject({
  assignmentId: z.string().min(1).max(128),
  update: AssignmentUpdateInputSchema,
});
const PeerAssignInputSchema = z.strictObject({
  roomId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(256),
  assignmentId: z.string().min(1).max(128).optional(),
});
// WS4-02a: the dispatch input surface is exactly recipient seat + text +
// bounded optional metadata. There is deliberately no caller messageId,
// no activeTurnBehavior and no steer control: the wrapper generates the
// messageId itself and queue semantics are fixed explicitly inside it.
const DispatchSendInputSchema = z.strictObject({
  recipientSeat: z.string().min(1).max(128),
  text: z.string().min(1).max(MAX_DISPATCH_TEXT_CHARS),
  metadata: z
    .record(z.string().min(1).max(64), z.string().max(256))
    .refine((value) => Object.keys(value).length <= MAX_DISPATCH_METADATA_KEYS, { message: `metadata is bounded to ${MAX_DISPATCH_METADATA_KEYS} keys` })
    .optional(),
});

function errorShape(error: unknown): Record<string, unknown> {
  if (isDeskError(error)) {
    const shaped: Record<string, unknown> = { code: error.code, message: error.message };
    if (error.details !== undefined) shaped.details = error.details;
    return shaped;
  }
  const candidate = error as { code?: unknown; message?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : "SLP_PLUGIN_TOOL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

function ok(content: Record<string, unknown>, text: string): AgentToolResult {
  return { text, structuredContent: { ok: true, ...content }, isError: false };
}

function fail(error: unknown): AgentToolResult {
  const shaped = errorShape(error);
  return {
    text: `${String(shaped.code)}: ${String(shaped.message)}`,
    structuredContent: { ok: false, error: shaped },
    isError: true,
  };
}

class ToolAuthorizationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// FIX-05 KI-16h implementable slice — evidence artifact binding under
// honest-but-confused assumptions. A sha256 claim is a binding claim: the
// artifact must exist inside the candidate worktree and hash-match, verified at
// registration time. Refs WITHOUT sha256 remain free-text self-report — the
// documented residual boundary, since determining their truth requires
// adversarial-seat threat modeling (parked KI-16e). Containment within the
// worktree is required for determinability: a binding claim pointing outside
// the claimed worktree is not verifiable in this trust domain.
async function verifyEvidenceArtifactBinding(input: { worktree: string; evidenceRefs: Array<{ kind: string; ref: string; sha256?: string | undefined }> }, workspaceCwd: string): Promise<void> {
  const worktreeAbs = isAbsolute(input.worktree) ? input.worktree : resolve(workspaceCwd, input.worktree);
  for (const ref of input.evidenceRefs) {
    if (ref.sha256 === undefined) continue;
    const artifactPath = resolve(worktreeAbs, ref.ref);
    const rel = relative(worktreeAbs, artifactPath);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new ToolAuthorizationError(
        "SLP_EVIDENCE_ARTIFACT_UNRESOLVABLE",
        `evidence ref ${ref.ref} escapes the candidate worktree — artifact binding is only verifiable within the claimed worktree`,
      );
    }
    let content: Buffer;
    try {
      content = await readFile(artifactPath);
    } catch {
      throw new ToolAuthorizationError(
        "SLP_EVIDENCE_ARTIFACT_UNRESOLVABLE",
        `evidence ref ${ref.ref} carries a sha256 binding claim but no such artifact exists in the worktree`,
      );
    }
    const actual = createHash("sha256").update(content).digest("hex");
    if (actual !== ref.sha256) {
      throw new ToolAuthorizationError(
        "SLP_EVIDENCE_ARTIFACT_MISMATCH",
        `evidence ref ${ref.ref} sha256 mismatch: claimed ${ref.sha256.slice(0, 16)}… but the worktree artifact hashes ${actual.slice(0, 16)}…`,
      );
    }
  }
}

// CW-01: the summary projection is constructed key-by-key — exactly the nine
// contract keys, never a spread-then-delete that could silently leak future
// full-object fields into the control-plane projection.
function assignmentSummary(assignment: Assignment): AssignmentSummary {
  return {
    id: assignment.id,
    title: assignment.title,
    status: assignment.status,
    revision: assignment.revision,
    candidateRev: assignment.candidateRev,
    owner: assignment.owner,
    dependencies: assignment.dependencies,
    createdAt: assignment.createdAt,
    updatedAt: assignment.updatedAt,
  };
}

function requireTrustedRole(trusted: TrustedSlpActor, role: "lead" | "peer" | "reviewer", code: string): void {
  if (trusted.trust !== "slp-metadata" || trusted.actor.role !== role) {
    throw new ToolAuthorizationError(code, `only a trusted ${role} actor may perform this mutation`);
  }
}

function requirePeerOrReviewAuthority(trusted: TrustedSlpActor): void {
  if (trusted.trust !== "slp-metadata" || (trusted.actor.role !== "peer" && trusted.actor.role !== "reviewer")) {
    throw new ToolAuthorizationError("SLP_DESK_AUTHORITY_REVIEWER_REQUIRED", "only a trusted reviewer-capable actor may perform this mutation");
  }
}

// WS6-03 authority closure: incident, capability-gap, human-needed and dependency
// records are working-seat mutations. The WS5-01b schema already documents these as
// Lead/Peer-declared judgments; the guard was never wired. Ledger evidence across the
// room's history shows every recorded incident/capability-gap/human-needed/dependency
// write is lead or peer — oversight roles observe and report to the Human, they never
// mutate the desk. Typed refusal happens before any side effect.
function requireWorkingSeatAuthority(trusted: TrustedSlpActor): void {
  if (trusted.trust !== "slp-metadata" || (trusted.actor.role !== "lead" && trusted.actor.role !== "peer")) {
    throw new ToolAuthorizationError(
      "SLP_DESK_AUTHORITY_WORKING_SEAT_REQUIRED",
      "only a trusted lead or peer actor may perform this mutation",
    );
  }
}

// WS4-02a: dispatch authority is lead or supervisor only. Peers,
// watchers and reviewers are typed-refused before any side effect -
// no send, no expectation record, no desk mutation.
function requireDispatchAuthority(trusted: TrustedSlpActor): void {
  if (trusted.trust !== "slp-metadata" || (trusted.actor.role !== "lead" && trusted.actor.role !== "supervisor")) {
    throw new ToolAuthorizationError(
      "SLP_DISPATCH_AUTHORITY_LEAD_OR_SUPERVISOR_REQUIRED",
      "only a trusted lead or supervisor actor may dispatch through the room wrapper",
    );
  }
}

export function createSlpDeskTools(options: SlpDeskToolsOptions): AgentToolDefinition[] {
  const workspaceCwdForAgent = options.workspaceCwdForAgent ?? ((agent: AgentToolContext["agent"]) => agent.cwd);

  async function prepare(context: AgentToolContext) {
    const cwd = await workspaceCwdForAgent(context.agent);
    if (cwd === null || cwd.trim().length === 0) {
      throw new ToolAuthorizationError("SLP_PLUGIN_WORKSPACE_UNRESOLVED", "the agent workspace could not be resolved");
    }
    return { cwd, trusted: deriveDeskActor(context.agent) };
  }

  async function mutation<T>(
    context: AgentToolContext,
    run: (prepared: { cwd: string; trusted: TrustedSlpActor }) => Promise<T>,
    successText: (result: T) => string,
    contentKey: string,
  ): Promise<AgentToolResult> {
    try {
      const prepared = await prepare(context);
      const result = await run(prepared);
      return ok({ [contentKey]: result, actor: prepared.trusted.actor, actorTrust: prepared.trusted.trust }, successText(result));
    } catch (error) {
      return fail(error);
    }
  }

  async function store(cwd: string) {
    return await options.deskRuntime.open(cwd);
  }

  return [
    defineAgentTool({
      name: "slp_desk_status",
      title: "SLP desk status",
      description: "Read the durable SLP desk status for the current workspace.",
      input: EmptyInputSchema,
      async execute(_input, context) {
        try {
          const prepared = await prepare(context);
          const status = await options.deskRuntime.status(prepared.cwd);
          return ok({ status, actor: prepared.trusted.actor, actorTrust: prepared.trusted.trust }, "SLP desk status read.");
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineAgentTool({
      name: "slp_assignment_list",
      title: "List SLP assignments",
      description: "List durable SLP assignments for the current workspace. Defaults to the full projection; the optional summary projection returns exactly the nine control-plane keys per assignment.",
      input: AssignmentListInputSchema,
      async execute(input, context) {
        try {
          const prepared = await prepare(context);
          const snapshot = await (await store(prepared.cwd)).getSnapshot();
          const assignments = Object.values(snapshot.assignments).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
          const projected = input.projection === "summary" ? assignments.map(assignmentSummary) : assignments;
          return ok({ assignments: projected, actor: prepared.trusted.actor, actorTrust: prepared.trusted.trust }, `Listed ${projected.length} assignments.`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineAgentTool({
      name: "slp_assignment_get",
      title: "Get SLP assignment",
      description: "Read one durable SLP assignment by exact id. Read-only: no desk mutation and no sequence advance. Unknown ids are typed-refused.",
      input: AssignmentGetInputSchema,
      async execute(input, context) {
        try {
          const prepared = await prepare(context);
          const snapshot = await (await store(prepared.cwd)).getSnapshot();
          const assignment = snapshot.assignments[input.assignmentId];
          if (assignment === undefined) {
            throw new DeskError(DeskErrorCodes.ASSIGNMENT_NOT_FOUND, "assignment does not exist", { assignmentId: input.assignmentId });
          }
          return ok({ assignment, actor: prepared.trusted.actor, actorTrust: prepared.trusted.trust }, `Assignment ${assignment.id} read.`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineAgentTool({
      name: "slp_assignment_create",
      title: "Create SLP assignment",
      description: "Create one bounded assignment in the SLP desk. Lead authority is required.",
      input: AssignmentCreateInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireTrustedRole(trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
            return await (await store(cwd)).createAssignment(trusted.actor, input);
          },
          (assignment) => `Assignment ${assignment.id} created.`,
          "assignment",
        );
      },
    }),
    defineAgentTool({
      name: "slp_assignment_update",
      title: "Update SLP assignment",
      description: "Update assignment framing or lifecycle state in the SLP desk. Lead authority is required.",
      input: AssignmentUpdateToolInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireTrustedRole(trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
            return await (await store(cwd)).updateAssignment(trusted.actor, input.assignmentId, input.update);
          },
          (assignment) => `Assignment ${assignment.id} updated.`,
          "assignment",
        );
      },
    }),
    defineAgentTool({
      name: "slp_peer_assign",
      title: "Launch and assign an SLP peer",
      description: "Launch one controlled peer seat for the current room and optionally bind it to an existing assignment. Lead authority is required.",
      input: PeerAssignInputSchema,
      async execute(input, context) {
        try {
          const prepared = await prepare(context);
          requireTrustedRole(prepared.trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
          if (options.roomRuntime === undefined) {
            throw new ToolAuthorizationError("SLP_ROOM_RUNTIME_UNAVAILABLE", "room runtime is not registered");
          }
          const workspaceId = context.agent.workspaceId;
          if (typeof workspaceId !== "string" || workspaceId.trim().length === 0) {
            throw new ToolAuthorizationError("SLP_PLUGIN_WORKSPACE_UNRESOLVED", "the agent is not bound to a workspace");
          }
          let roomId = input.roomId;
          if (roomId === undefined) {
            const room = await options.roomRuntime.findRoomForWorkspace(prepared.cwd, workspaceId, context.paseo as unknown as PaseoRoomApi);
            roomId = room?.roomId;
          }
          if (roomId === undefined) {
            throw new ToolAuthorizationError("SLP_ROOM_NOT_FOUND", "no SLP room exists for this workspace");
          }
          const peer = await options.roomRuntime.launchPeer({
            cwd: prepared.cwd,
            roomId,
            actor: { id: context.agent.id, role: "lead" },
            title: input.title,
            paseo: context.paseo as unknown as PaseoRoomApi,
          });
          let assignment = null;
          if (input.assignmentId !== undefined) {
            // UX-16: bind-first is semantically impossible — the owner binding
            // references the launch-created seat identity. So the honest shape
            // is compensation: a bind failure must never strand silently. The
            // peer stays room-tracked, and the typed error carries the exact
            // actionable identity the Lead needs to rebind or recover.
            try {
              assignment = await (await store(prepared.cwd)).updateAssignment(prepared.trusted.actor, input.assignmentId, {
                owner: { agentId: peer.seatId, role: "peer" },
                status: "in_progress",
              });
            } catch (bindError) {
              throw new ToolAuthorizationError(
                "SLP_PEER_ASSIGN_BIND_FAILED",
                `peer launched and room-tracked but assignment bind failed — peer agentId ${String(peer.agentId)}, seatId ${String(peer.seatId)}, roomId ${roomId}: rebind the assignment to this seat or replace the seat; cause: ${bindError instanceof Error ? bindError.message : String(bindError)}`,
              );
            }
          }
          return ok({ peer, assignment, roomId, actor: prepared.trusted.actor, actorTrust: prepared.trusted.trust }, `Peer ${peer.agentId} launched.`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineAgentTool({
      name: "slp_dispatch_send",
      title: "Dispatch a room-mediated message",
      description:
        "Send one room-mediated dispatch to a recipient seat through the wrapper: the messageId is generated inside the wrapper, queue semantics are explicit, sender and recipient seats resolve to live platform agents through durable room state, and pickup is tracked as a durable expectation. Admission is never pickup - verify before acting.",
      input: DispatchSendInputSchema,
      async execute(input, context) {
        try {
          const prepared = await prepare(context);
          requireDispatchAuthority(prepared.trusted);
          if (options.roomRuntime === undefined) {
            throw new ToolAuthorizationError("SLP_ROOM_RUNTIME_UNAVAILABLE", "room runtime is not registered");
          }
          const workspaceId = context.agent.workspaceId;
          if (typeof workspaceId !== "string" || workspaceId.trim().length === 0) {
            throw new ToolAuthorizationError("SLP_PLUGIN_WORKSPACE_UNRESOLVED", "the agent is not bound to a workspace");
          }
          const room = await options.roomRuntime.findRoomForWorkspace(prepared.cwd, workspaceId, context.paseo as unknown as PaseoRoomApi);
          if (room === null) {
            throw new ToolAuthorizationError("SLP_ROOM_NOT_FOUND", "no SLP room exists for this workspace");
          }
          const store = expectationStoreFor(join(options.deskRuntime.deskDirFor(prepared.cwd), "dispatch-expectations.json"));
          const result = await admitDispatch({
            room,
            senderSeatRef: prepared.trusted.actor.id,
            recipientSeatRef: input.recipientSeat,
            text: input.text,
            workspaceId,
            paseo: context.paseo as unknown as DispatchPaseoLike,
            store,
            ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
          });
          return ok(
            {
              expectationId: result.expectationId,
              messageId: result.messageId,
              recipientSeat: result.recipientSeat,
              recipientAgentId: result.recipientAgentId,
              admissionOnly: true,
              actor: prepared.trusted.actor,
              actorTrust: prepared.trusted.trust,
            },
            `Dispatch admitted to ${result.recipientSeat} - queue admission only, never delivery or pickup. messageId ${result.messageId}; expectation ${result.expectationId}; the attention pump scans for exact pickup evidence. Verify pickup before treating the payload as received.`,
          );
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineAgentTool({
      name: "slp_handoff_submit",
      title: "Submit SLP handoff",
      description: "Submit an evidence-backed handoff for an owned assignment.",
      input: HandoffInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireTrustedRole(trusted, "peer", "SLP_DESK_AUTHORITY_PEER_REQUIRED");
            return await (await store(cwd)).submitHandoff(trusted.actor, input);
          },
          (handoff) => `Handoff ${handoff.id} submitted.`,
          "handoff",
        );
      },
    }),
    defineAgentTool({
      name: "slp_candidate_register",
      title: "Register SLP candidate",
      description: "Register a stable candidate revision with inspectable evidence.",
      input: CandidateRegisterInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            if (trusted.trust !== "slp-metadata" || (trusted.actor.role !== "peer" && trusted.actor.role !== "lead")) {
              throw new ToolAuthorizationError("SLP_DESK_AUTHORITY_OWNER_REQUIRED", "only a trusted Lead or owning Peer may register a candidate");
            }
            await verifyEvidenceArtifactBinding(input, cwd);
            return await (await store(cwd)).registerCandidate(trusted.actor, input);
          },
          (candidate) => `Candidate ${candidate.id} registered.`,
          "candidate",
        );
      },
    }),
    createSnapshotComputeTool({
      prepare,
      openStore: store,
    }),
    defineAgentTool({
      name: "slp_review_submit",
      title: "Submit SLP review",
      description: "Submit an independent exact-candidate review with evidence-bound findings.",
      input: ReviewSubmitInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requirePeerOrReviewAuthority(trusted);
            return await (await store(cwd)).submitReview(trusted.actor, input);
          },
          (review) => `Review ${review.id} submitted.`,
          "review",
        );
      },
    }),
    defineAgentTool({
      name: "slp_verdict_record",
      title: "Record SLP verdict",
      description: "Record the Lead's evidence-bound candidate verdict. This never merges or pushes.",
      input: VerdictRecordInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireTrustedRole(trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
            return await (await store(cwd)).recordVerdict(trusted.actor, input);
          },
          (verdict) => `Verdict ${verdict.id} recorded.`,
          "verdict",
        );
      },
    }),
    defineAgentTool({
      name: "slp_integration_enqueue",
      title: "Enqueue SLP integration",
      description: "Enqueue an accepted candidate for explicit gated integration. This never auto-merges or pushes.",
      input: IntegrationEnqueueInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireTrustedRole(trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
            return await (await store(cwd)).enqueueIntegration(trusted.actor, input);
          },
          (queueItem) => `Integration ${queueItem.id} queued.`,
          "queueItem",
        );
      },
    }),
    defineAgentTool({
      name: "slp_integration_attempt_record",
      title: "Record SLP integration attempt",
      description: "Record one integration attempt outcome in the durable SLP desk. This records desk state only and never runs shell commands, mutates git, merges, or pushes.",
      input: IntegrationAttemptInputSchema,
      async execute(input, context) {
        try {
          const prepared = await prepare(context);
          requireTrustedRole(prepared.trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
          const deskStore = await store(prepared.cwd);
          const attempt = await deskStore.recordIntegrationAttempt(prepared.trusted.actor, input);
          const snapshot = await deskStore.getSnapshot();
          const queueItem = snapshot.mergeQueue[attempt.queueItemId];
          if (queueItem === undefined) {
            throw new Error("recorded integration attempt queue item missing from desk snapshot");
          }
          return {
            structuredContent: {
              ok: true,
              attempt,
              queueItem,
              actor: prepared.trusted.actor,
              actorTrust: prepared.trusted.trust,
            },
            isError: false,
          };
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineAgentTool({
      name: "slp_incident_record",
      title: "Record SLP incident",
      description: "Record a bounded evidence-backed incident in the SLP desk.",
      input: IncidentRecordInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireWorkingSeatAuthority(trusted);
            return await (await store(cwd)).recordIncident(trusted.actor, input);
          },
          (incident) => `Incident ${incident.id} recorded.`,
          "incident",
        );
      },
    }),
    defineAgentTool({
      name: "slp_incident_transition",
      title: "Transition SLP incident",
      description:
        "Transition an incident through its lifecycle (open to acknowledged/resolved/noise; acknowledged to resolved/noise; resolved and noise are terminal). Requires Lead or system authority and carries reason plus evidence provenance. Never edits history — transitions are append-only events.",
      input: IncidentTransitionInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireTrustedRole(trusted, "lead", "SLP_DESK_AUTHORITY_LEAD_REQUIRED");
            return await (await store(cwd)).transitionIncident(trusted.actor, input);
          },
          (incident) => `Incident ${incident.id} transitioned to ${incident.state}.`,
          "incident",
        );
      },
    }),
    defineAgentTool({
      name: "slp_capability_gap_record",
      title: "Record SLP capability gap",
      description: "Record a missing host or provider capability with evidence and required owner action.",
      input: CapabilityGapInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireWorkingSeatAuthority(trusted);
            return await (await store(cwd)).recordCapabilityGap(trusted.actor, input);
          },
          (capabilityGap) => `Capability gap ${capabilityGap.id} recorded.`,
          "capabilityGap",
        );
      },
    }),
    defineAgentTool({
      name: "slp_human_needed_declare",
      title: "Declare Human-needed",
      description:
        "Declare as durable desk truth that the Human's attention or decision is needed, with evidence. Routed mechanically to the Human escalation path - judgment travels as structured desk truth, never as restated inference.",
      input: HumanNeededDeclareInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireWorkingSeatAuthority(trusted);
            return await (await store(cwd)).declareHumanNeeded(trusted.actor, input);
          },
          (declaration) => `Human-needed declaration ${declaration.id} recorded; the pump routes it mechanically to the Human.`,
          "declaration",
        );
      },
    }),
    defineAgentTool({
      name: "slp_dependency_declare",
      title: "Declare dependency",
      description:
        "Declare as durable desk truth a dependency affecting the room's work, with evidence and an optional dependency assignment reference. Routed mechanically - judgment travels as structured desk truth, never as restated inference.",
      input: DependencyDeclareInputSchema,
      async execute(input, context) {
        return await mutation(
          context,
          async ({ cwd, trusted }) => {
            requireWorkingSeatAuthority(trusted);
            return await (await store(cwd)).declareDependency(trusted.actor, input);
          },
          (declaration) => `Dependency declaration ${declaration.id} recorded.`,
          "declaration",
        );
      },
    }),
    defineAgentTool({
      name: "slp_probe_echo",
      title: "Probe SLP identity",
      description: "Echo probe input and trusted SLP actor facts without mutating desk state.",
      input: ProbeEchoInputSchema,
      async execute(input, context) {
        try {
          const prepared = await prepare(context);
          const identity = options.deskRuntime.identityFor(prepared.cwd);
          return ok(
            {
              input,
              actor: prepared.trusted.actor,
              actorTrust: prepared.trusted.trust,
              actorWarnings: prepared.trusted.warnings,
              workspaceKey: identity.key,
            },
            "SLP probe echo complete.",
          );
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}
