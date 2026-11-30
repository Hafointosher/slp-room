// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskActorSchema, type Assignment, type Candidate, type DeskActor } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "./errors.ts";

function parseActor(actor: DeskActor): DeskActor {
  const parsed = DeskActorSchema.safeParse(actor);
  if (!parsed.success) {
    throw new DeskError(DeskErrorCodes.SCHEMA_VALIDATION_FAILED, "desk actor failed schema validation", {
      issues: parsed.error.issues.map((issue) => ({ path: issue.path, code: issue.code, message: issue.message })),
    });
  }
  return parsed.data;
}

function requireLead(actor: DeskActor): void {
  if (actor.role !== "lead") {
    throw new DeskError(DeskErrorCodes.AUTHORITY_LEAD_REQUIRED, "only a Lead actor may perform this mutation", {
      actorId: actor.id,
      role: actor.role,
    });
  }
}

export function assertCanMutateAssignment(actorInput: DeskActor): void {
  requireLead(parseActor(actorInput));
}

export function assertCanRecordVerdict(actorInput: DeskActor): void {
  requireLead(parseActor(actorInput));
}

export function assertCanEnqueueIntegration(actorInput: DeskActor): void {
  requireLead(parseActor(actorInput));
}

// WS5-01b: declaration authority is Lead or Peer - the seats whose
// judgment outputs these declarations are. Every other role is a typed refusal.
export function assertCanDeclare(actorInput: DeskActor): void {
  const actor = parseActor(actorInput);
  if (actor.role !== "lead" && actor.role !== "peer") {
    throw new DeskError(DeskErrorCodes.AUTHORITY_LEAD_REQUIRED, "only a Lead or Peer actor may submit a declaration", {
      actorId: actor.id,
      role: actor.role,
    });
  }
}

export function assertCanSubmitHandoff(actorInput: DeskActor, assignment: Assignment): void {
  const actor = parseActor(actorInput);
  if (actor.role !== "peer") {
    throw new DeskError(DeskErrorCodes.AUTHORITY_PEER_REQUIRED, "only a Peer actor may submit a handoff", {
      actorId: actor.id,
      role: actor.role,
    });
  }
  if (assignment.owner.agentId !== actor.id) {
    throw new DeskError(DeskErrorCodes.AUTHORITY_OWNER_REQUIRED, "only the owning Peer may submit this handoff", {
      actorId: actor.id,
      ownerAgentId: assignment.owner.agentId,
      assignmentId: assignment.id,
    });
  }
}

export function assertCanRegisterCandidate(actorInput: DeskActor, assignment: Assignment): void {
  const actor = parseActor(actorInput);
  if (actor.role === "lead") {
    return;
  }
  if (actor.role !== "peer") {
    throw new DeskError(
      DeskErrorCodes.AUTHORITY_OWNER_REQUIRED,
      "only the Lead or owning Peer may register a candidate",
      { actorId: actor.id, role: actor.role, assignmentId: assignment.id },
    );
  }
  if (assignment.owner.agentId !== actor.id) {
    throw new DeskError(DeskErrorCodes.AUTHORITY_OWNER_REQUIRED, "only the owning Peer may register this candidate", {
      actorId: actor.id,
      ownerAgentId: assignment.owner.agentId,
      assignmentId: assignment.id,
    });
  }
}

export function assertCanSubmitReview(actorInput: DeskActor, candidate: Candidate): void {
  const actor = parseActor(actorInput);
  if (actor.id === candidate.createdBy) {
    throw new DeskError(DeskErrorCodes.SELF_REVIEW_FORBIDDEN, "the writer of a candidate cannot review it", {
      actorId: actor.id,
      candidateId: candidate.id,
    });
  }
  if (actor.role === "reviewer") {
    return;
  }
  if (actor.role === "peer" && actor.reviewerFor?.includes(candidate.assignmentId)) {
    return;
  }
  throw new DeskError(
    DeskErrorCodes.AUTHORITY_REVIEWER_REQUIRED,
    "only a Reviewer or a Peer with reviewerFor authority may submit a review",
    { actorId: actor.id, role: actor.role, assignmentId: candidate.assignmentId },
  );
}
