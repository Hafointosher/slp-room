// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DESK_SCHEMA_VERSION, type Assignment, type Candidate, type CandidateInvalidation, type DeskEvent, type DeskSnapshot, type MergeQueueStatus } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes } from "./errors.ts";

function invariant(condition: boolean, message: string, details?: unknown): asserts condition {
  if (!condition) {
    throw new DeskError(DeskErrorCodes.INVALID_EVENT, message, details);
  }
}

export function createEmptySnapshot(): DeskSnapshot {
  return {
    schemaVersion: DESK_SCHEMA_VERSION,
    lastSequence: 0,
    eventLogHeadHash: null,
    assignments: {},
    candidates: {},
    reviews: {},
    verdicts: {},
    handoffs: {},
    incidents: {},
    integrationAttempts: {},
    integrationAttestations: {},
    mergeQueue: {},
    capabilityGaps: {},
  };
}

function requireAssignment(snapshot: DeskSnapshot, assignmentId: string): Assignment {
  const assignment = snapshot.assignments[assignmentId];
  invariant(assignment !== undefined, "event references a missing assignment", { assignmentId });
  return assignment;
}

function requireCandidate(snapshot: DeskSnapshot, candidateId: string): Candidate {
  const candidate = snapshot.candidates[candidateId];
  invariant(candidate !== undefined, "event references a missing candidate", { candidateId });
  return candidate;
}

function assertDependenciesExist(snapshot: DeskSnapshot, assignment: Assignment): void {
  invariant(!assignment.dependencies.includes(assignment.id), "assignment cannot depend on itself", {
    assignmentId: assignment.id,
  });
  for (const dependency of assignment.dependencies) {
    invariant(snapshot.assignments[dependency] !== undefined, "assignment dependency is missing", {
      assignmentId: assignment.id,
      dependency,
    });
  }
}

function applyInvalidations(snapshot: DeskSnapshot, invalidations: CandidateInvalidation[]): void {
  for (const invalidation of invalidations) {
    const candidate = requireCandidate(snapshot, invalidation.candidateId);
    invariant(candidate.status === "active", "invalidation references a non-active candidate", {
      candidateId: candidate.id,
      status: candidate.status,
    });
    candidate.status = "stale";
    candidate.invalidatedAt = invalidation.invalidatedAt;
    candidate.invalidationReason = invalidation.reason;
  }
}

function nextCandidateRevision(snapshot: DeskSnapshot, assignmentId: string): number {
  let revision = 0;
  for (const candidate of Object.values(snapshot.candidates)) {
    if (candidate.assignmentId === assignmentId) {
      revision = Math.max(revision, candidate.revision);
    }
  }
  return revision + 1;
}

function nextQueuePosition(snapshot: DeskSnapshot, lane: string): number {
  let position = 0;
  for (const item of Object.values(snapshot.mergeQueue)) {
    if (item.lane === lane) {
      position = Math.max(position, item.position);
    }
  }
  return position + 1;
}

function assertCandidateExactAndActive(snapshot: DeskSnapshot, candidateId: string, candidateRevision: number): Candidate {
  const candidate = requireCandidate(snapshot, candidateId);
  invariant(candidate.revision === candidateRevision, "candidate revision does not match exactly", {
    candidateId,
    expectedRevision: candidate.revision,
    suppliedRevision: candidateRevision,
  });
  const assignment = requireAssignment(snapshot, candidate.assignmentId);
  invariant(candidate.assignmentRevision === assignment.revision, "candidate was invalidated by an assignment revision", {
    candidateId,
    candidateAssignmentRevision: candidate.assignmentRevision,
    assignmentRevision: assignment.revision,
  });
  invariant(candidate.status === "active", "candidate is not active", {
    candidateId,
    status: candidate.status,
  });
  return candidate;
}

function terminalQueueStatusForAttempt(status: string): MergeQueueStatus {
  if (status === "running") {
    return "running";
  }
  if (status === "succeeded") {
    return "completed";
  }
  if (status === "interrupted" || status === "conflicted") {
    return "interrupted";
  }
  return "failed";
}

export function applyDeskEvent(snapshot: DeskSnapshot, event: DeskEvent): void {
  invariant(event.seq === snapshot.lastSequence + 1, "event sequence is not contiguous", {
    expected: snapshot.lastSequence + 1,
    actual: event.seq,
  });
  invariant(event.prevHash === snapshot.eventLogHeadHash, "event hash chain is broken", {
    seq: event.seq,
  });

  switch (event.type) {
    case "assignment_created": {
      invariant(event.actor.role === "lead", "assignment_created actor must be Lead", { actor: event.actor });
      const { assignment } = event.payload;
      invariant(snapshot.assignments[assignment.id] === undefined, "assignment id already exists", {
        assignmentId: assignment.id,
      });
      invariant(assignment.revision === 1, "new assignment must start at revision 1", { assignmentId: assignment.id });
      assertDependenciesExist(snapshot, assignment);
      snapshot.assignments[assignment.id] = structuredClone(assignment);
      break;
    }

    case "assignment_updated": {
      invariant(event.actor.role === "lead", "assignment_updated actor must be Lead", { actor: event.actor });
      const existing = requireAssignment(snapshot, event.payload.assignment.id);
      const assignment = event.payload.assignment;
      invariant(assignment.revision >= existing.revision, "assignment revision cannot move backwards", {
        assignmentId: assignment.id,
      });
      assertDependenciesExist(snapshot, assignment);
      applyInvalidations(snapshot, event.payload.invalidatedCandidates);
      snapshot.assignments[assignment.id] = structuredClone(assignment);
      break;
    }

    case "handoff_submitted": {
      const { handoff } = event.payload;
      invariant(event.actor.role === "peer", "handoff_submitted actor must be Peer", { actor: event.actor });
      invariant(snapshot.handoffs[handoff.id] === undefined, "handoff id already exists", { handoffId: handoff.id });
      const assignment = requireAssignment(snapshot, handoff.assignmentId);
      invariant(assignment.owner.agentId === event.actor.id, "handoff actor is not the assignment owner", {
        assignmentId: assignment.id,
        actorId: event.actor.id,
      });
      if (handoff.dependencyAssignmentId !== null) {
        requireAssignment(snapshot, handoff.dependencyAssignmentId);
      }
      applyInvalidations(snapshot, event.payload.invalidatedCandidates);
      snapshot.handoffs[handoff.id] = structuredClone(handoff);
      assignment.status = event.payload.assignmentStatus;
      assignment.updatedAt = handoff.createdAt;
      break;
    }

    case "candidate_registered": {
      const { candidate } = event.payload;
      invariant(event.actor.role === "lead" || event.actor.role === "peer", "candidate actor must be Lead or Peer", {
        actor: event.actor,
      });
      invariant(snapshot.candidates[candidate.id] === undefined, "candidate id already exists", {
        candidateId: candidate.id,
      });
      const assignment = requireAssignment(snapshot, candidate.assignmentId);
      if (event.actor.role === "peer") {
        invariant(assignment.owner.agentId === event.actor.id, "candidate actor is not the assignment owner", {
          assignmentId: assignment.id,
          actorId: event.actor.id,
        });
      }
      invariant(candidate.createdBy === event.actor.id, "candidate createdBy must match the event actor", {
        candidateId: candidate.id,
      });
      invariant(candidate.assignmentRevision === assignment.revision, "candidate does not bind current assignment revision", {
        candidateId: candidate.id,
        candidateAssignmentRevision: candidate.assignmentRevision,
        assignmentRevision: assignment.revision,
      });
      invariant(candidate.revision === nextCandidateRevision(snapshot, assignment.id), "candidate revision is not the next revision", {
        candidateId: candidate.id,
      });
      invariant(candidate.status === "active", "new candidate must be active", { candidateId: candidate.id });
      for (const supersededId of event.payload.supersededCandidateIds) {
        const superseded = requireCandidate(snapshot, supersededId);
        invariant(superseded.assignmentId === assignment.id, "superseded candidate belongs to another assignment", {
          supersededId,
          assignmentId: assignment.id,
        });
        invariant(superseded.status === "active", "superseded candidate is not active", {
          supersededId,
          status: superseded.status,
        });
        superseded.status = "stale";
        superseded.invalidatedAt = candidate.createdAt;
        superseded.invalidationReason = `superseded_by_candidate:${candidate.id}`;
      }
      snapshot.candidates[candidate.id] = structuredClone(candidate);
      assignment.candidateRev = candidate.revision;
      assignment.status = "in_review";
      assignment.updatedAt = candidate.createdAt;
      break;
    }

    case "review_submitted": {
      const { review } = event.payload;
      invariant(snapshot.reviews[review.id] === undefined, "review id already exists", { reviewId: review.id });
      invariant(review.reviewer.agentId === event.actor.id, "review reviewer must match the event actor", {
        reviewId: review.id,
      });
      invariant(event.actor.role === "reviewer" || event.actor.role === "peer", "review actor has no reviewer role", {
        actor: event.actor,
      });
      const candidate = requireCandidate(snapshot, review.candidateId);
      assertCandidateExactAndActive(snapshot, review.candidateId, review.candidateRevision);
      invariant(candidate.createdBy !== review.reviewer.agentId, "candidate writer cannot review it", {
        candidateId: candidate.id,
        reviewer: review.reviewer.agentId,
      });
      if (event.actor.role === "peer") {
        invariant(event.actor.reviewerFor?.includes(candidate.assignmentId) === true, "peer lacks reviewerFor authority", {
          actorId: event.actor.id,
          assignmentId: candidate.assignmentId,
        });
      }
      snapshot.reviews[review.id] = structuredClone(review);
      const assignment = requireAssignment(snapshot, candidate.assignmentId);
      assignment.status = "in_review";
      assignment.updatedAt = review.createdAt;
      break;
    }

    case "verdict_recorded": {
      const { verdict } = event.payload;
      invariant(event.actor.role === "lead", "verdict_recorded actor must be Lead", { actor: event.actor });
      invariant(snapshot.verdicts[verdict.id] === undefined, "verdict id already exists", { verdictId: verdict.id });
      invariant(verdict.createdBy === event.actor.id, "verdict createdBy must match the event actor", {
        verdictId: verdict.id,
      });
      invariant(
        Object.values(snapshot.verdicts).every((existing) => existing.candidateId !== verdict.candidateId),
        "candidate already has a verdict",
        { candidateId: verdict.candidateId },
      );
      const candidate = assertCandidateExactAndActive(snapshot, verdict.candidateId, verdict.candidateRevision);
      const assignment = requireAssignment(snapshot, candidate.assignmentId);
      snapshot.verdicts[verdict.id] = structuredClone(verdict);
      if (verdict.decision === "accept") {
        candidate.status = "accepted";
        assignment.status = "accepted";
        assignment.candidateRev = candidate.revision;
      } else {
        candidate.status = "rejected";
        assignment.status = "in_progress";
      }
      assignment.updatedAt = verdict.createdAt;
      break;
    }

    case "integration_enqueued": {
      const { item } = event.payload;
      invariant(event.actor.role === "lead", "integration_enqueued actor must be Lead", { actor: event.actor });
      invariant(snapshot.mergeQueue[item.id] === undefined, "merge queue item id already exists", { itemId: item.id });
      const candidate = requireCandidate(snapshot, item.candidateId);
      requireAssignment(snapshot, item.assignmentId);
      invariant(candidate.assignmentId === item.assignmentId, "queue item candidate/assignment mismatch", {
        itemId: item.id,
      });
      invariant(candidate.revision === item.candidateRevision, "queue item candidate revision mismatch", {
        itemId: item.id,
      });
      invariant(candidate.status === "accepted", "only an accepted candidate can enter integration", {
        candidateId: candidate.id,
        status: candidate.status,
      });
      invariant(item.enqueuedBy === event.actor.id, "queue item enqueuedBy must match the event actor", {
        itemId: item.id,
      });
      invariant(item.position === nextQueuePosition(snapshot, item.lane), "queue position is not deterministic FIFO", {
        itemId: item.id,
      });
      invariant(
        Object.values(snapshot.mergeQueue).every(
          (existing) =>
            existing.candidateId !== item.candidateId ||
            (existing.status !== "queued" && existing.status !== "running"),
        ),
        "candidate already has an active merge queue item",
        { candidateId: item.candidateId },
      );
      snapshot.mergeQueue[item.id] = structuredClone(item);
      break;
    }

    case "integration_attempt_recorded": {
      const { attempt, queueItemStatus } = event.payload;
      invariant(event.actor.role === "system" || event.actor.role === "lead", "integration attempt actor must be system or Lead", {
        actor: event.actor,
      });
      invariant(snapshot.integrationAttempts[attempt.id] === undefined, "integration attempt id already exists", {
        attemptId: attempt.id,
      });
      const item = snapshot.mergeQueue[attempt.queueItemId];
      invariant(item !== undefined, "integration attempt references a missing queue item", {
        queueItemId: attempt.queueItemId,
      });
      invariant(item.candidateId === attempt.candidateId, "integration attempt candidate mismatch", {
        attemptId: attempt.id,
      });
      invariant(item.lane === attempt.lane, "integration attempt lane mismatch", { attemptId: attempt.id });
      invariant(attempt.attemptNumber === item.attemptIds.length + 1, "integration attempt number is not contiguous", {
        attemptId: attempt.id,
      });
      invariant(queueItemStatus === terminalQueueStatusForAttempt(attempt.status), "queue item status mapping mismatch", {
        attemptId: attempt.id,
      });
      // FIX-04 terminal guard (KI-12): completed and cancelled are terminal — no
      // further attempt may ever be recorded, so queue status can never regress.
      // failed and interrupted stay retryable: the attemptNumber contiguity
      // invariant above is the multi-attempt design intent. Verified production-
      // conformant first-hand: zero violations across the ledger before pinning.
      invariant(
        item.status !== "completed" && item.status !== "cancelled",
        "a terminal merge queue item accepts no further attempts",
        { attemptId: attempt.id, queueItemId: item.id, status: item.status },
      );
      // Idempotency-key uniqueness: when a key is present it may appear at most
      // once per queue item — replay rebuilds the dedup surface exactly.
      if (attempt.idempotencyKey !== undefined) {
        invariant(
          item.attemptIds.every((existingId) => {
            const existing = snapshot.integrationAttempts[existingId];
            return existing === undefined || existing.queueItemId !== attempt.queueItemId || existing.idempotencyKey !== attempt.idempotencyKey;
          }),
          "idempotency key already used for this queue item with different content",
          { attemptId: attempt.id, idempotencyKey: attempt.idempotencyKey },
        );
      }
      snapshot.integrationAttempts[attempt.id] = structuredClone(attempt);
      item.attemptIds.push(attempt.id);
      item.status = queueItemStatus;
      item.updatedAt = attempt.finishedAt ?? attempt.startedAt;
      if (attempt.status === "succeeded") {
        const candidate = requireCandidate(snapshot, attempt.candidateId);
        const assignment = requireAssignment(snapshot, candidate.assignmentId);
        assignment.status = "integrated";
        assignment.updatedAt = attempt.finishedAt ?? attempt.startedAt;
      }
      break;
    }

    case "incident_transitioned": {
      invariant(event.actor.role === "lead" || event.actor.role === "system", "incident transition actor must be Lead or system", {
        actor: event.actor,
      });
      const { incidentId, from, to, transitionedAt } = event.payload;
      const incident = snapshot.incidents[incidentId];
      invariant(incident !== undefined, "incident transition references a missing incident", { incidentId });
      invariant(incident.state === from, "incident transition source state does not match current state", {
        incidentId,
        expected: incident.state,
        supplied: from,
      });
      const forward =
        (from === "open" && (to === "acknowledged" || to === "resolved" || to === "noise")) ||
        (from === "acknowledged" && (to === "resolved" || to === "noise"));
      invariant(forward, "incident transition is not a valid lifecycle step; resolved and noise are terminal", {
        incidentId,
        from,
        to,
      });
      incident.state = to;
      incident.updatedAt = transitionedAt;
      break;
    }

    case "integration_attested": {
      invariant(event.actor.role === "lead" || event.actor.role === "system", "integration attestation actor must be Lead or system", {
        actor: event.actor,
      });
      const { attestation } = event.payload;
      invariant(snapshot.integrationAttestations[attestation.id] === undefined, "integration attestation id already exists", {
        attestationId: attestation.id,
      });
      invariant(attestation.provenance === "reconstructed-historical", "integration attestation is reconstruction tooling; witnessed truth flows through attempts", {
        attestationId: attestation.id,
      });
      const candidate = requireCandidate(snapshot, attestation.candidateId);
      const assignment = requireAssignment(snapshot, attestation.assignmentId);
      invariant(candidate.assignmentId === assignment.id, "attestation candidate/assignment mismatch", {
        attestationId: attestation.id,
      });
      invariant(candidate.revision === attestation.candidateRevision, "attestation candidate revision mismatch", {
        attestationId: attestation.id,
      });
      // One attestation per queue item or assignment — reconstruction is idempotent
      // by uniqueness, never by overwrite.
      invariant(
        Object.values(snapshot.integrationAttestations).every(
          (existing) =>
            existing.assignmentId !== attestation.assignmentId &&
            (attestation.queueItemId === null || existing.queueItemId !== attestation.queueItemId),
        ),
        "integration already attested for this assignment or queue item",
        { attestationId: attestation.id, assignmentId: attestation.assignmentId },
      );
      invariant(
        attestation.evidenceRefs.length > 0,
        "integration attestation requires operator evidence — reconstruction without evidence is synthetic history",
        { attestationId: attestation.id },
      );
      snapshot.integrationAttestations[attestation.id] = structuredClone(attestation);
      if (attestation.queueItemId !== null) {
        const item = snapshot.mergeQueue[attestation.queueItemId];
        invariant(item !== undefined, "attestation references a missing queue item", { queueItemId: attestation.queueItemId });
        invariant(item.status !== "cancelled", "a cancelled queue item cannot be truthfully completed", {
          queueItemId: attestation.queueItemId,
        });
        item.status = "completed";
        item.updatedAt = attestation.integratedAt;
      }
      if (assignment.status !== "integrated") {
        assignment.status = "integrated";
        assignment.updatedAt = attestation.integratedAt;
      }
      break;
    }

    case "incident_recorded": {
      const { incident } = event.payload;
      invariant(snapshot.incidents[incident.id] === undefined, "incident id already exists", { incidentId: incident.id });
      snapshot.incidents[incident.id] = structuredClone(incident);
      break;
    }

    case "capability_gap_recorded": {
      const { capabilityGap } = event.payload;
      invariant(snapshot.capabilityGaps[capabilityGap.id] === undefined, "capability gap id already exists", {
        capabilityGapId: capabilityGap.id,
      });
      snapshot.capabilityGaps[capabilityGap.id] = structuredClone(capabilityGap);
      break;
    }

    case "human_needed_declared": {
      // WS5-01b: declarations are point-in-time desk truth consumed by the
      // pump escalation scan directly from the log; they never project into
      // the snapshot. The invariant still guards authority at fold time.
      invariant(
        event.actor.role === "lead" || event.actor.role === "peer",
        "declaration actor must be Lead or Peer",
        { actor: event.actor },
      );
      break;
    }

    case "dependency_declared": {
      invariant(
        event.actor.role === "lead" || event.actor.role === "peer",
        "declaration actor must be Lead or Peer",
        { actor: event.actor },
      );
      if (event.payload.declaration.dependencyAssignmentId !== null) {
        requireAssignment(snapshot, event.payload.declaration.dependencyAssignmentId);
      }
      break;
    }

    case "candidate_invalidated": {
      invariant(event.actor.role === "lead" || event.actor.role === "system", "candidate invalidation actor must be Lead or system", {
        actor: event.actor,
      });
      const candidate = requireCandidate(snapshot, event.payload.candidateId);
      invariant(candidate.assignmentId === event.payload.assignmentId, "candidate invalidation assignment mismatch", {
        candidateId: candidate.id,
      });
      applyInvalidations(snapshot, [event.payload]);
      break;
    }
  }

  snapshot.lastSequence = event.seq;
  snapshot.eventLogHeadHash = event.hash;
}
