import { z } from "zod";

export const DESK_SCHEMA_VERSION = 1;
export const DESK_EVENT_SCHEMA_VERSION = 1;

export const DESK_LIMITS = {
  id: 128,
  shortText: 512,
  text: 4096,
  longText: 8192,
  path: 1024,
  evidenceRef: 1024,
  evidenceRefs: 128,
  acceptance: 64,
  dependencies: 64,
  findings: 128,
  sourceRefs: 64,
  scopePaths: 256,
  quote: 8192,
  attemptIds: 64,
} as const;

const boundedString = (max: number) => z.string().min(1).max(max);

export const EntityIdSchema = boundedString(DESK_LIMITS.id);
export const IsoDateTimeSchema = z.iso.datetime();
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const CommitShaSchema = z.string().regex(/^[0-9a-f]{40}$/);
export const LaneSchema = z.string().min(1).max(128).regex(/^[^\r\n]+$/);

export const EvidenceKindSchema = z.enum([
  "command",
  "diff",
  "file",
  "test",
  "activity",
  "gate",
  "review",
  "integration",
  "other",
]);

export const EvidenceRefSchema = z
  .strictObject({
    kind: EvidenceKindSchema,
    ref: boundedString(DESK_LIMITS.evidenceRef),
    label: boundedString(DESK_LIMITS.shortText).optional(),
    sha256: Sha256HexSchema.optional(),
  })
  .strict();

export const EvidenceRefsSchema = z.array(EvidenceRefSchema).max(DESK_LIMITS.evidenceRefs);

export const DeskRoleSchema = z.enum([
  "lead",
  "peer",
  "reviewer",
  "supervisor",
  "watcher",
  "human",
  "system",
]);

export const DeskActorSchema = z
  .strictObject({
    id: EntityIdSchema,
    role: DeskRoleSchema,
    reviewerFor: z.array(EntityIdSchema).max(64).optional(),
  })
  .strict();

export const AssignmentStatusSchema = z.enum([
  "open",
  "in_progress",
  "blocked",
  "handoff_ready",
  "in_review",
  "accepted",
  "integrated",
  "cancelled",
]);

export const AssignmentScopeSchema = z
  .strictObject({
    paths: z.array(boundedString(DESK_LIMITS.path)).min(1).max(DESK_LIMITS.scopePaths),
    worktree: boundedString(DESK_LIMITS.path).optional(),
  })
  .strict();

export const AssignmentOwnerSchema = z
  .strictObject({
    agentId: EntityIdSchema,
    role: z.enum(["lead", "peer"]),
  })
  .strict();

const DependencyListSchema = z
  .array(EntityIdSchema)
  .max(DESK_LIMITS.dependencies)
  .refine((dependencies) => new Set(dependencies).size === dependencies.length, {
    message: "dependencies must be unique",
  });

export const AssignmentSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    title: boundedString(DESK_LIMITS.shortText),
    goal: boundedString(DESK_LIMITS.text),
    acceptance: z.array(boundedString(DESK_LIMITS.path)).min(1).max(DESK_LIMITS.acceptance),
    scope: AssignmentScopeSchema,
    owner: AssignmentOwnerSchema,
    dependencies: DependencyListSchema,
    status: AssignmentStatusSchema,
    revision: z.number().int().positive(),
    candidateRev: z.number().int().positive().nullable(),
    createdBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();

// CW-01: the control-plane summary projection is a contract shape, not a
// client-side pick — exactly these nine keys, strict in both directions, so a
// summary can never silently morph into (or drift from) the full object.
export const AssignmentSummarySchema = z
  .strictObject({
    id: EntityIdSchema,
    title: boundedString(DESK_LIMITS.shortText),
    status: AssignmentStatusSchema,
    revision: z.number().int().positive(),
    candidateRev: z.number().int().positive().nullable(),
    owner: AssignmentOwnerSchema,
    dependencies: DependencyListSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();

export const CandidateStatusSchema = z.enum(["active", "stale", "accepted", "rejected"]);

export const CandidateSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    assignmentId: EntityIdSchema,
    revision: z.number().int().positive(),
    assignmentRevision: z.number().int().positive(),
    worktree: boundedString(DESK_LIMITS.path),
    commitSha: CommitShaSchema.optional(),
    snapshotSha: Sha256HexSchema.optional(),
    evidenceRefs: EvidenceRefsSchema,
    createdBy: EntityIdSchema,
    status: CandidateStatusSchema,
    createdAt: IsoDateTimeSchema,
    invalidatedAt: IsoDateTimeSchema.nullable(),
    invalidationReason: boundedString(DESK_LIMITS.path).nullable(),
  })
  .strict()
  .superRefine((candidate, ctx) => {
    if (candidate.commitSha === undefined && candidate.snapshotSha === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["commitSha"],
        message: "candidate requires commitSha or snapshotSha",
      });
    }
  });

export const ReviewVerdictSchema = z.enum(["approve", "request_changes", "reject"]);
export const FindingSeveritySchema = z.enum(["blocking", "major", "minor", "question"]);
export const FindingStatusSchema = z.enum(["open", "resolved", "wontfix"]);

export const ReviewFindingSchema = z
  .strictObject({
    id: EntityIdSchema,
    candidateId: EntityIdSchema,
    severity: FindingSeveritySchema,
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
    status: FindingStatusSchema,
  })
  .strict();

export const ReviewerSchema = z
  .strictObject({
    agentId: EntityIdSchema,
    role: z.enum(["reviewer", "peer"]),
  })
  .strict();

export const ReviewSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    candidateId: EntityIdSchema,
    candidateRevision: z.number().int().positive(),
    reviewer: ReviewerSchema,
    verdict: ReviewVerdictSchema,
    findings: z.array(ReviewFindingSchema).max(DESK_LIMITS.findings),
    summary: boundedString(DESK_LIMITS.text),
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((review, ctx) => {
    for (const [index, finding] of review.findings.entries()) {
      if (finding.candidateId !== review.candidateId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["findings", index, "candidateId"],
          message: "finding must bind the exact review candidate",
        });
      }
    }
  });

export const HandoffTypeSchema = z.enum(["ready", "blocked", "reopen", "dependency"]);

export const HandoffSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    assignmentId: EntityIdSchema,
    type: HandoffTypeSchema,
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
    dependencyAssignmentId: EntityIdSchema.nullable(),
    createdBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((handoff, ctx) => {
    if (handoff.type === "dependency" && handoff.dependencyAssignmentId === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dependencyAssignmentId"],
        message: "dependency handoff requires dependencyAssignmentId",
      });
    }
  });

export const IncidentSeveritySchema = z.enum(["info", "warning", "urgent"]);
export const IncidentStateSchema = z.enum(["open", "acknowledged", "resolved", "noise"]);

export const IncidentSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    fingerprint: boundedString(DESK_LIMITS.path),
    severity: IncidentSeveritySchema,
    state: IncidentStateSchema,
    sourceRefs: z.array(EvidenceRefSchema).max(DESK_LIMITS.sourceRefs),
    quote: z
      .string()
      .min(1)
      .max(DESK_LIMITS.quote)
      .refine((quote) => quote.split(/\r?\n/).length <= 10, {
        message: "quote may contain at most ten lines",
      }),
    createdBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();

export const IntegrationAttemptStatusSchema = z.enum([
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "conflicted",
]);

export const IntegrationAttemptProvenanceSchema = z.enum(["witnessed-live", "reconstructed-historical"]);

export const IntegrationAttemptSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    queueItemId: EntityIdSchema,
    candidateId: EntityIdSchema,
    lane: LaneSchema,
    attemptNumber: z.number().int().positive(),
    status: IntegrationAttemptStatusSchema,
    gateEvidenceRefs: EvidenceRefsSchema,
    startedAt: IsoDateTimeSchema,
    finishedAt: IsoDateTimeSchema.nullable(),
    error: boundedString(DESK_LIMITS.text).nullable(),
    // FIX-04 additive-optional evolution (KI-12): absent on legacy records means
    // witnessed-live by documentation; reconstructed backfill MUST carry
    // "reconstructed-historical" so reconstructed history is schema-distinguishable
    // from witnessed-live forever.
    commitSha: CommitShaSchema.nullable().optional(),
    idempotencyKey: boundedString(DESK_LIMITS.shortText).optional(),
    provenance: IntegrationAttemptProvenanceSchema.optional(),
  })
  .strict();

export const IntegrationAttestationSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    // Nullable because most pre-machinery integrations have no queue item at all;
    // fabricating one would be synthetic truth. When the item genuinely exists
    // (the KI-01 monument) the attestation links it and completes it truthfully.
    queueItemId: EntityIdSchema.nullable(),
    assignmentId: EntityIdSchema,
    candidateId: EntityIdSchema,
    candidateRevision: z.number().int().positive(),
    lane: LaneSchema,
    commitSha: CommitShaSchema,
    integratedAt: IsoDateTimeSchema,
    provenance: IntegrationAttemptProvenanceSchema,
    evidenceRefs: EvidenceRefsSchema,
    note: boundedString(DESK_LIMITS.text).nullable(),
    createdBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();

export const MergeQueueStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export const MergeQueueItemSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    assignmentId: EntityIdSchema,
    candidateId: EntityIdSchema,
    candidateRevision: z.number().int().positive(),
    lane: LaneSchema,
    position: z.number().int().positive(),
    status: MergeQueueStatusSchema,
    enqueuedBy: EntityIdSchema,
    enqueuedAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    attemptIds: z.array(EntityIdSchema).max(DESK_LIMITS.attemptIds),
  })
  .strict();

export const ProviderFamilySchema = z.enum(["codex", "claude", "devin", "grok", "host"]);
export const CapabilityGapStatusSchema = z.enum(["open", "acknowledged", "resolved"]);

export const CapabilityGapSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    family: ProviderFamilySchema,
    capability: boundedString(DESK_LIMITS.shortText),
    missingPrimitive: boundedString(DESK_LIMITS.text),
    neededBy: boundedString(DESK_LIMITS.text),
    ownerAction: boundedString(DESK_LIMITS.text),
    status: CapabilityGapStatusSchema,
    evidenceRefs: EvidenceRefsSchema,
    firstSeenAt: IsoDateTimeSchema,
    lastSeenAt: IsoDateTimeSchema,
  })
  .strict();

export const VerdictDecisionSchema = z.enum(["accept", "reject"]);

export const CandidateVerdictSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    candidateId: EntityIdSchema,
    candidateRevision: z.number().int().positive(),
    decision: VerdictDecisionSchema,
    inspectionEvidenceRefs: z.array(EvidenceRefSchema).min(1).max(DESK_LIMITS.evidenceRefs),
    unresolvedUncertainty: boundedString(DESK_LIMITS.text).nullable(),
    summary: boundedString(DESK_LIMITS.text),
    createdBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();

export const AssignmentCreateInputSchema = z
  .strictObject({
    title: boundedString(DESK_LIMITS.shortText),
    goal: boundedString(DESK_LIMITS.text),
    acceptance: z.array(boundedString(DESK_LIMITS.path)).min(1).max(DESK_LIMITS.acceptance),
    scope: AssignmentScopeSchema,
    owner: AssignmentOwnerSchema,
    dependencies: DependencyListSchema,
  })
  .strict();

export const AssignmentUpdateInputSchema = z
  .strictObject({
    title: boundedString(DESK_LIMITS.shortText).optional(),
    goal: boundedString(DESK_LIMITS.text).optional(),
    acceptance: z.array(boundedString(DESK_LIMITS.path)).min(1).max(DESK_LIMITS.acceptance).optional(),
    scope: AssignmentScopeSchema.optional(),
    owner: AssignmentOwnerSchema.optional(),
    dependencies: DependencyListSchema.optional(),
    status: AssignmentStatusSchema.optional(),
  })
  .strict()
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "assignment update requires at least one field",
  });

// CW-01: read-surface input contracts. Both are strict — actor injection and
// unknown keys are schema-refused, exactly like the mutation inputs.
export const AssignmentGetInputSchema = z
  .strictObject({
    assignmentId: EntityIdSchema,
  })
  .strict();

export const AssignmentProjectionSchema = z.enum(["full", "summary"]);

export const AssignmentListInputSchema = z
  .strictObject({
    projection: AssignmentProjectionSchema.optional(),
  })
  .strict();

export const HandoffInputSchema = z
  .strictObject({
    assignmentId: EntityIdSchema,
    type: HandoffTypeSchema,
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
    dependencyAssignmentId: EntityIdSchema.nullable(),
  })
  .strict();

export const CandidateRegisterInputSchema = z
  .strictObject({
    assignmentId: EntityIdSchema,
    worktree: boundedString(DESK_LIMITS.path),
    commitSha: CommitShaSchema.optional(),
    snapshotSha: Sha256HexSchema.optional(),
    evidenceRefs: EvidenceRefsSchema,
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.commitSha === undefined && input.snapshotSha === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["commitSha"],
        message: "candidate requires commitSha or snapshotSha",
      });
    }
    // FIX-05 KI-16h shape discipline: zero-evidence attestation is impossible.
    // Input-level only — entity/replay schemas are untouched, so historical
    // ledgers replay exactly.
    if (input.evidenceRefs.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["evidenceRefs"],
        message: "candidate registration requires at least one evidence ref — zero-verification attestation is not admissible",
      });
    }
  });

export const ReviewFindingInputSchema = z
  .strictObject({
    severity: FindingSeveritySchema,
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
  })
  .strict();

export const ReviewSubmitInputSchema = z
  .strictObject({
    candidateId: EntityIdSchema,
    verdict: ReviewVerdictSchema,
    findings: z.array(ReviewFindingInputSchema).max(DESK_LIMITS.findings),
    summary: boundedString(DESK_LIMITS.text),
  })
  .strict();

export const VerdictRecordInputSchema = z
  .strictObject({
    candidateId: EntityIdSchema,
    candidateRevision: z.number().int().positive(),
    decision: VerdictDecisionSchema,
    inspectionEvidenceRefs: z.array(EvidenceRefSchema).min(1).max(DESK_LIMITS.evidenceRefs),
    unresolvedUncertainty: boundedString(DESK_LIMITS.text).nullable(),
    summary: boundedString(DESK_LIMITS.text),
  })
  .strict();

export const IntegrationEnqueueInputSchema = z
  .strictObject({
    candidateId: EntityIdSchema,
    lane: LaneSchema,
  })
  .strict();

export const IntegrationAttemptInputSchema = z
  .strictObject({
    queueItemId: EntityIdSchema,
    status: IntegrationAttemptStatusSchema,
    gateEvidenceRefs: EvidenceRefsSchema,
    error: boundedString(DESK_LIMITS.text).nullable(),
    // FIX-04 additive-optional (KI-12): operator-supplied truth for backfill and
    // linearization. commitSha links the real integration commit; startedAt/
    // finishedAt carry true timestamps instead of zero-duration synthetics;
    // idempotencyKey makes ambiguous-outcome retries converge instead of
    // duplicating. Reconstructed history requires all three truth fields plus
    // explicit provenance so it stays schema-distinguishable from witnessed-live.
    commitSha: CommitShaSchema.nullable().optional(),
    startedAt: IsoDateTimeSchema.optional(),
    finishedAt: IsoDateTimeSchema.optional(),
    idempotencyKey: boundedString(DESK_LIMITS.shortText).optional(),
    provenance: IntegrationAttemptProvenanceSchema.optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.provenance !== "reconstructed-historical" ||
      (typeof input.commitSha === "string" &&
        typeof input.startedAt === "string" &&
        typeof input.finishedAt === "string" &&
        input.gateEvidenceRefs.length > 0),
    {
      message:
        "reconstructed-historical backfill requires commitSha, startedAt, finishedAt and evidence refs — reconstruction without structural truth links is synthetic history",
    },
  );

export const IncidentTransitionInputSchema = z
  .strictObject({
    incidentId: EntityIdSchema,
    to: IncidentStateSchema,
    reason: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
  })
  .strict();

export const IntegrationAttestationInputSchema = z
  .strictObject({
    queueItemId: EntityIdSchema.nullable(),
    assignmentId: EntityIdSchema,
    candidateId: EntityIdSchema,
    candidateRevision: z.number().int().positive(),
    lane: LaneSchema,
    commitSha: CommitShaSchema,
    integratedAt: IsoDateTimeSchema,
    evidenceRefs: EvidenceRefsSchema,
    note: boundedString(DESK_LIMITS.text).nullable(),
  })
  .strict();

export const IncidentRecordInputSchema = z
  .strictObject({
    fingerprint: boundedString(DESK_LIMITS.path),
    severity: IncidentSeveritySchema,
    sourceRefs: z.array(EvidenceRefSchema).max(DESK_LIMITS.sourceRefs),
    quote: z.string().min(1).max(DESK_LIMITS.quote),
  })
  .strict();

export const CapabilityGapInputSchema = z
  .strictObject({
    family: ProviderFamilySchema,
    capability: boundedString(DESK_LIMITS.shortText),
    missingPrimitive: boundedString(DESK_LIMITS.text),
    neededBy: boundedString(DESK_LIMITS.text),
    ownerAction: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
  })
  .strict();

// WS5-01b (spec item 3/e): structured declaration records. Lead/Peer-declared
// human-needed and dependency judgments travel as hash-chained desk truth,
// never as LLM inference restated by a watcher. Point-in-time facts: they do
// not project into the snapshot (the log is the truth); the pump escalation
// scan consumes them directly from the event ledger.
export const HumanNeededDeclarationSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
    declaredBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();

export const DependencyDeclarationSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    id: EntityIdSchema,
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
    dependencyAssignmentId: EntityIdSchema.nullable(),
    declaredBy: EntityIdSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();

export const HumanNeededDeclareInputSchema = z
  .strictObject({
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
  })
  .strict();

export const DependencyDeclareInputSchema = z
  .strictObject({
    summary: boundedString(DESK_LIMITS.text),
    evidenceRefs: EvidenceRefsSchema,
    dependencyAssignmentId: EntityIdSchema.nullable(),
  })
  .strict();

export const CandidateInvalidationSchema = z
  .strictObject({
    candidateId: EntityIdSchema,
    reason: boundedString(DESK_LIMITS.path),
    invalidatedAt: IsoDateTimeSchema,
  })
  .strict();

const eventBase = {
  schemaVersion: z.literal(DESK_EVENT_SCHEMA_VERSION),
  seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  id: EntityIdSchema,
  at: IsoDateTimeSchema,
  actor: DeskActorSchema,
  prevHash: Sha256HexSchema.nullable(),
  hash: Sha256HexSchema,
} as const;

export const DeskEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...eventBase,
    type: z.literal("assignment_created"),
    payload: z.strictObject({ assignment: AssignmentSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("assignment_updated"),
    payload: z.strictObject({
      assignment: AssignmentSchema,
      invalidatedCandidates: z.array(CandidateInvalidationSchema),
    }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("handoff_submitted"),
    payload: z.strictObject({
      handoff: HandoffSchema,
      assignmentStatus: AssignmentStatusSchema,
      invalidatedCandidates: z.array(CandidateInvalidationSchema),
    }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("candidate_registered"),
    payload: z.strictObject({
      candidate: CandidateSchema,
      supersededCandidateIds: z.array(EntityIdSchema),
    }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("review_submitted"),
    payload: z.strictObject({ review: ReviewSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("verdict_recorded"),
    payload: z.strictObject({ verdict: CandidateVerdictSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("integration_enqueued"),
    payload: z.strictObject({ item: MergeQueueItemSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("integration_attempt_recorded"),
    payload: z.strictObject({
      attempt: IntegrationAttemptSchema,
      queueItemStatus: MergeQueueStatusSchema,
    }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("incident_recorded"),
    payload: z.strictObject({ incident: IncidentSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("incident_transitioned"),
    payload: z.strictObject({
      incidentId: EntityIdSchema,
      from: IncidentStateSchema,
      to: IncidentStateSchema,
      reason: boundedString(DESK_LIMITS.text),
      evidenceRefs: EvidenceRefsSchema,
      transitionedAt: IsoDateTimeSchema,
    }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("integration_attested"),
    payload: z.strictObject({ attestation: IntegrationAttestationSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("capability_gap_recorded"),
    payload: z.strictObject({ capabilityGap: CapabilityGapSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("human_needed_declared"),
    payload: z.strictObject({ declaration: HumanNeededDeclarationSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("dependency_declared"),
    payload: z.strictObject({ declaration: DependencyDeclarationSchema }),
  }),
  z.strictObject({
    ...eventBase,
    type: z.literal("candidate_invalidated"),
    payload: CandidateInvalidationSchema.extend({
      assignmentId: EntityIdSchema,
    }).strict(),
  }),
]);

export const DeskSnapshotSchema = z
  .strictObject({
    schemaVersion: z.literal(DESK_SCHEMA_VERSION),
    lastSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    eventLogHeadHash: Sha256HexSchema.nullable(),
    assignments: z.record(z.string(), AssignmentSchema),
    candidates: z.record(z.string(), CandidateSchema),
    reviews: z.record(z.string(), ReviewSchema),
    verdicts: z.record(z.string(), CandidateVerdictSchema),
    handoffs: z.record(z.string(), HandoffSchema),
    incidents: z.record(z.string(), IncidentSchema),
    integrationAttempts: z.record(z.string(), IntegrationAttemptSchema),
    integrationAttestations: z.record(z.string(), IntegrationAttestationSchema),
    mergeQueue: z.record(z.string(), MergeQueueItemSchema),
    capabilityGaps: z.record(z.string(), CapabilityGapSchema),
  })
  .strict()
  .superRefine((snapshot, ctx) => {
    const collections = [
      ["assignments", snapshot.assignments],
      ["candidates", snapshot.candidates],
      ["reviews", snapshot.reviews],
      ["verdicts", snapshot.verdicts],
      ["handoffs", snapshot.handoffs],
      ["incidents", snapshot.incidents],
      ["integrationAttempts", snapshot.integrationAttempts],
      ["mergeQueue", snapshot.mergeQueue],
      ["capabilityGaps", snapshot.capabilityGaps],
    ] as const;
    for (const [collectionName, collection] of collections) {
      for (const [key, entity] of Object.entries(collection)) {
        if (key !== entity.id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [collectionName, key],
            message: "snapshot record key must match entity id",
          });
        }
      }
    }
  });

export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;
export type DeskRole = z.infer<typeof DeskRoleSchema>;
export type DeskActor = z.infer<typeof DeskActorSchema>;
export type AssignmentStatus = z.infer<typeof AssignmentStatusSchema>;
export type AssignmentScope = z.infer<typeof AssignmentScopeSchema>;
export type AssignmentOwner = z.infer<typeof AssignmentOwnerSchema>;
export type Assignment = z.infer<typeof AssignmentSchema>;
export type CandidateStatus = z.infer<typeof CandidateStatusSchema>;
export type Candidate = z.infer<typeof CandidateSchema>;
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type Review = z.infer<typeof ReviewSchema>;
export type HandoffType = z.infer<typeof HandoffTypeSchema>;
export type Handoff = z.infer<typeof HandoffSchema>;
export type Incident = z.infer<typeof IncidentSchema>;
export type IntegrationAttemptStatus = z.infer<typeof IntegrationAttemptStatusSchema>;
export type IntegrationAttemptProvenance = z.infer<typeof IntegrationAttemptProvenanceSchema>;
export type IntegrationAttempt = z.infer<typeof IntegrationAttemptSchema>;
export type IntegrationAttestation = z.infer<typeof IntegrationAttestationSchema>;
export type MergeQueueStatus = z.infer<typeof MergeQueueStatusSchema>;
export type MergeQueueItem = z.infer<typeof MergeQueueItemSchema>;
export type ProviderFamily = z.infer<typeof ProviderFamilySchema>;
export type CapabilityGapStatus = z.infer<typeof CapabilityGapStatusSchema>;
export type CapabilityGap = z.infer<typeof CapabilityGapSchema>;
export type CandidateVerdict = z.infer<typeof CandidateVerdictSchema>;
export type CandidateInvalidation = z.infer<typeof CandidateInvalidationSchema>;
export type AssignmentCreateInput = z.infer<typeof AssignmentCreateInputSchema>;
export type AssignmentUpdateInput = z.infer<typeof AssignmentUpdateInputSchema>;
export type AssignmentGetInput = z.infer<typeof AssignmentGetInputSchema>;
export type AssignmentListInput = z.infer<typeof AssignmentListInputSchema>;
export type AssignmentProjection = z.infer<typeof AssignmentProjectionSchema>;
export type AssignmentSummary = z.infer<typeof AssignmentSummarySchema>;
export type HandoffInput = z.infer<typeof HandoffInputSchema>;
export type CandidateRegisterInput = z.infer<typeof CandidateRegisterInputSchema>;
export type ReviewFindingInput = z.infer<typeof ReviewFindingInputSchema>;
export type ReviewSubmitInput = z.infer<typeof ReviewSubmitInputSchema>;
export type VerdictRecordInput = z.infer<typeof VerdictRecordInputSchema>;
export type IntegrationEnqueueInput = z.infer<typeof IntegrationEnqueueInputSchema>;
export type IntegrationAttemptInput = z.infer<typeof IntegrationAttemptInputSchema>;
export type IntegrationAttestationInput = z.infer<typeof IntegrationAttestationInputSchema>;
export type IncidentTransitionInput = z.infer<typeof IncidentTransitionInputSchema>;
export type IncidentRecordInput = z.infer<typeof IncidentRecordInputSchema>;
export type CapabilityGapInput = z.infer<typeof CapabilityGapInputSchema>;
export type HumanNeededDeclaration = z.infer<typeof HumanNeededDeclarationSchema>;
export type DependencyDeclaration = z.infer<typeof DependencyDeclarationSchema>;
export type HumanNeededDeclareInput = z.infer<typeof HumanNeededDeclareInputSchema>;
export type DependencyDeclareInput = z.infer<typeof DependencyDeclareInputSchema>;
export type DeskEvent = z.infer<typeof DeskEventSchema>;
export type DeskSnapshot = z.infer<typeof DeskSnapshotSchema>;
