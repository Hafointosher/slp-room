import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { CapabilityGapSchema, IncidentSchema, IntegrationAttemptSchema, IntegrationAttestationSchema, MergeQueueItemSchema as DeskMergeQueueItemSchema } from "./desk-schema.ts";

const workspaceId = z.string().min(1).max(256);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const SlpWorkspaceSelectorSchema = z
  .strictObject({
    workspaceId: workspaceId.optional(),
    workspaceCwd: z.string().min(1).max(2048).optional(),
  })
  .strict()
  .refine((input) => input.workspaceId !== undefined || input.workspaceCwd !== undefined, {
    message: "workspaceId or workspaceCwd is required",
  });

const OptionalWorkspaceSelectorSchema = z
  .strictObject({
    workspaceId: workspaceId.optional(),
    workspaceCwd: z.string().min(1).max(2048).optional(),
  })
  .strict();

const WorkspaceIdentitySchema = z.strictObject({
  workspaceId: workspaceId.nullable(),
  cwd: z.string().min(1).max(2048),
  key: z.string().min(1).max(256),
});

const CountsSchema = z.strictObject({
  assignments: z.number().int().nonnegative(),
  candidates: z.number().int().nonnegative(),
  reviews: z.number().int().nonnegative(),
  verdicts: z.number().int().nonnegative(),
  handoffs: z.number().int().nonnegative(),
  incidents: z.number().int().nonnegative(),
  integrationAttempts: z.number().int().nonnegative(),
  mergeQueue: z.number().int().nonnegative(),
  capabilityGaps: z.number().int().nonnegative(),
});

const ErrorShapeSchema = z.strictObject({
  code: z.string().min(1).max(256),
  message: z.string().min(1).max(8192),
});

export const SlpCapabilityGapSchema = z.strictObject({
  code: z.literal("CAPABILITY_GAP"),
  family: z.enum(["codex", "claude", "devin", "grok", "host"]),
  capability: z.string().min(1).max(512),
  missingPrimitive: z.string().min(1).max(4096),
  neededBy: z.string().min(1).max(4096),
  ownerAction: z.string().min(1).max(4096),
});

const DeskStatusSchema = z.strictObject({
  workspaceCwd: z.string().min(1),
  workspaceKey: z.string().min(1),
  deskDir: z.string().min(1),
  protocolPath: z.string().min(1),
  deskExists: z.boolean(),
  protocolExists: z.boolean(),
  open: z.boolean(),
  lastSequence: z.number().int().nonnegative(),
  counts: CountsSchema,
  error: ErrorShapeSchema.nullable(),
});

const ActivationInfoSchema = z.strictObject({
  available: z.boolean(),
  reason: z.string().max(4096).optional(),
});

const AssignmentRefSchema = z.strictObject({
  id: z.string().min(1).max(256),
  status: z.string().min(1).max(64),
  revision: z.number().int().positive(),
});

const CandidateRefSchema = z.strictObject({
  id: z.string().min(1).max(256),
  assignmentId: z.string().min(1).max(256),
  revision: z.number().int().positive(),
  status: z.string().min(1).max(64),
  createdAt: z.string().min(1).max(128),
});

const VerdictRefSchema = z.strictObject({
  id: z.string().min(1).max(256),
  candidateId: z.string().min(1).max(256),
  decision: z.string().min(1).max(64),
  createdAt: z.string().min(1).max(128),
});

const MergeQueueDepthSchema = z.strictObject({
  depth: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
});

/**
 * Per-workspace desk operational truth. Tri-state status: ok means the
 * projection reflects a real desk snapshot; absent means no persistent
 * desk exists (never created by reading); unavailable means the desk
 * exists but could not be read - never silently empty in either case.
 */
const WorkspaceOperationsSchema = z.strictObject({
  status: z.enum(["ok", "absent", "unavailable"]),
  activeAssignment: AssignmentRefSchema.nullable(),
  latestCandidate: CandidateRefSchema.nullable(),
  latestVerdict: VerdictRefSchema.nullable(),
  mergeQueue: MergeQueueDepthSchema,
  notes: z.array(z.string().max(512)).max(8),
  // UX-17 A4 declared evolution: desk capability-gap records transport
  // verbatim (the FIX-05 reuse-the-desk-schema posture). The tri-state status
  // governs reading: ok means genuine (empty is true zero-recorded), absent
  // means no desk exists (true zero), unavailable means unknowable — the
  // empty state never carries a false negative alone.
  capabilityGaps: z.array(CapabilityGapSchema).max(256),
});

/**
 * UX-10 room lifecycle truth. The phase enum is exactly what room state can
 * honestly evidence: absent (no room record), starting (seats planned, no
 * failure evidence yet), running (every seat live), partial-failed (failure
 * evidence with at least one live seat), failed (no live seats with failure
 * evidence). Declared additively — strictness unweakened per FIX-05 precedent.
 */
export const RoomPhaseSchema = z.enum(["absent", "starting", "running", "partial-failed", "failed"]);

const RoomIncidentWireSchema = z.strictObject({
  id: z.string().min(1).max(256),
  kind: z.string().min(1).max(64),
  seatId: z.string().max(256).nullable(),
  detail: z.string().max(8192),
  at: z.string().min(1).max(64),
});

const RoomProjectionSeatSchema = z.strictObject({
  seatId: z.string().min(1).max(256),
  role: z.string().min(1).max(64),
  status: z.enum(["planned", "live", "dead"]),
  agentId: z.string().max(256).nullable(),
});

export const RoomProjectionWireSchema = z.strictObject({
  phase: RoomPhaseSchema,
  seats: z.array(RoomProjectionSeatSchema).max(64),
  incidents: z.array(RoomIncidentWireSchema).max(256),
  lastError: z.string().max(8192).nullable(),
  // UX-17 A2 declared evolution: seat liveness is persisted last-write,
  // never re-validated on read — the wire declares exactly that basis so no
  // client ever renders unvalidated state as confident truth. A literal, not
  // an enum: anything else would be a claim the architecture cannot evidence
  // today; a validated basis is a future strict evolution, never a smuggled
  // value.
  livenessBasis: z.literal("last-known-write"),
});

const WorkspaceRoomSummarySchema = z.strictObject({
  requested: z.boolean(),
  phase: RoomPhaseSchema,
});

const WorkspaceStatusSchema = z.strictObject({
  workspace: WorkspaceIdentitySchema,
  enabled: z.boolean(),
  desk: DeskStatusSchema,
  operations: WorkspaceOperationsSchema,
  room: WorkspaceRoomSummarySchema.nullable(),
});

const GateCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("argv"), argv: z.array(z.string().min(1).max(2048)).min(1).max(64) }),
  z.strictObject({
    type: z.literal("shell"),
    command: z.string().min(1).max(4096),
    shell: z.enum(["powershell", "cmd", "sh"]).optional(),
  }),
]);

const GateErrorShapeSchema = ErrorShapeSchema.extend({
  command: GateCommandSchema.optional(),
}).strict();

const GateOutputRefSchema = z.strictObject({
  artifactRef: z.string().max(1024).optional(),
  artifactError: z.string().max(4096).optional(),
  sha256,
  bytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
  redactions: z.number().int().nonnegative(),
  excerpt: z.string().max(8192),
  excerptBytes: z.number().int().nonnegative(),
  excerptTruncated: z.boolean(),
});

const GateInvocationSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("argv"), argv: z.array(z.string()).min(1).max(64), commandHash: sha256 }),
  z.strictObject({ mode: z.literal("shell"), shell: z.enum(["powershell", "cmd", "sh"]), commandHash: sha256 }),
]);

const GateEvidenceSchema = z.strictObject({
  schemaVersion: z.literal(1),
  outcome: z.enum(["green", "red", "timeout", "error", "cancelled"]),
  invocation: GateInvocationSchema,
  cwd: z.string().min(1),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  stdout: GateOutputRefSchema,
  stderr: GateOutputRefSchema,
  timedOut: z.boolean(),
  killed: z.boolean(),
  signal: z.string().optional(),
  error: z.string().optional(),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1),
});

const AttentionDeliverySchema = z.strictObject({
  at: z.number(),
  kind: z.enum(["watcher-sweep", "direct-doorbells", "urgent-attention", "report-batch"]),
  role: z.enum(["watcher", "supervisor", "human-inbox"]),
  agentId: z.string().nullable(),
  outcome: z.enum(["sent", "dropped"]),
  error: z.string().nullable(),
});

const AttentionSendErrorSchema = z.strictObject({
  at: z.number(),
  target: z.string(),
  error: z.string(),
});

const AttentionWatcherSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("active"),
    mode: z.literal("watcher-verified"),
    agentId: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal("degraded"),
    mode: z.literal("direct-unverified"),
    reason: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal("capability_gap"),
    mode: z.literal("direct-unverified"),
    missingPrimitive: z.string().min(1),
  }),
]);

const AttentionPendingSchema = z.strictObject({
  keys: z.number().int().nonnegative(),
  doorbells: z.number().int().nonnegative(),
  reportItems: z.number().int().nonnegative(),
  outboundSends: z.number().int().nonnegative(),
});

const AttentionJournalSchema = z.strictObject({
  kind: z.string().min(1),
  at: z.number(),
  summary: z.string(),
});

const ActivationConsentTogglesSchema = z.strictObject({
  writeRoutingConfig: z.boolean(),
  createHomes: z.boolean(),
  enableProviders: z.boolean(),
});

const ActivationPlanConsentSchema = ActivationConsentTogglesSchema.extend({
  copyAuth: z.literal(false).optional(),
}).strict();

const ActivationApplyConsentSchema = ActivationConsentTogglesSchema.extend({
  copyAuth: z.literal(false).optional(),
  reviewedPlanHash: sha256,
}).strict();

const ActivationPlanInputSchema = SlpWorkspaceSelectorSchema.extend({
  options: z
    .strictObject({
      probeHomes: z.boolean().optional(),
      includeInstalledProviders: z.boolean().optional(),
    })
    .strict()
    .optional(),
  consent: ActivationPlanConsentSchema.optional(),
}).strict();

const ActivationApplyInputSchema = SlpWorkspaceSelectorSchema.extend({
  consent: ActivationApplyConsentSchema,
}).strict();

const ActivationDiffEntrySchema = z.strictObject({
  providerId: z.string().min(1),
  type: z.enum(["added", "updated", "unchanged", "conflict", "base-enabled"]),
});

const ActivationConflictSchema = z.strictObject({
  providerId: z.string().min(1),
  reason: z.string().min(1),
});

const ActivationPlanCoreSchema = z.strictObject({
  targetProviderIds: z.array(z.string()),
  changedProviderIds: z.array(z.string()),
  baseProviderChanges: z.array(z.string()),
  patch: z.strictObject({ providers: z.record(z.string(), z.unknown()) }),
  diff: z.array(ActivationDiffEntrySchema),
  conflicts: z.array(ActivationConflictSchema),
  summary: z.strictObject({
    added: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    conflicts: z.number().int().nonnegative(),
  }),
  canApply: z.boolean(),
});

const ActivationPlanPayloadSchema = z.strictObject({
  ...ActivationPlanCoreSchema.shape,
  resetProviderIds: z.array(z.string()),
  activationScope: z.literal("paseo-config-provider-overrides"),
  providerHomeRoot: z.string().min(1),
  providerHomes: z.array(z.string()),
  credentialsCopied: z.literal(false),
  consentToggles: ActivationConsentTogglesSchema,
  planHash: sha256,
  warnings: z.array(z.string()),
});

const ActivationRollbackSchema = z.strictObject({
  strategy: z.literal("preflight-validation-and-idempotent-patch"),
  notes: z.array(z.string()),
});

const ActivationMutationOutcomeSchema = z.strictObject({
  stage: z.enum(["conflict-refused", "validation-failed", "consent-refused", "homes-failed", "config-patch-failed", "completed"]),
  homesCreated: z.boolean(),
  configPatched: z.boolean(),
});

const ActivationApplyPayloadSchema = z.strictObject({
  applied: z.boolean(),
  noop: z.boolean(),
  changedProviderIds: z.array(z.string()),
  errors: z.array(z.string()),
  refusalCode: z.string().nullable(),
  plan: ActivationPlanCoreSchema,
  rollback: ActivationRollbackSchema,
  activationScope: z.literal("paseo-config-provider-overrides"),
  homesCreated: z.boolean(),
  providerHomes: z.array(z.string()),
  credentialsCopied: z.literal(false),
  planHash: sha256.optional(),
  mutationOutcome: ActivationMutationOutcomeSchema,
});

export type ActivationPlanPayload = z.infer<typeof ActivationPlanPayloadSchema>;
export type ActivationApplyPayload = z.infer<typeof ActivationApplyPayloadSchema>;

const ActivationResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), plan: ActivationPlanPayloadSchema }),
  z.strictObject({ status: z.literal("capability_gap"), capabilityGap: SlpCapabilityGapSchema }),
  z.strictObject({ status: z.literal("error"), error: ErrorShapeSchema }),
]);

const ActivationApplyResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), result: ActivationApplyPayloadSchema }),
  z.strictObject({ status: z.literal("capability_gap"), capabilityGap: SlpCapabilityGapSchema }),
  z.strictObject({ status: z.literal("error"), error: ErrorShapeSchema }),
]);

export const slpPingRpc = defineRpc({
  name: "slp_ping",
  input: z.strictObject({}),
  output: z.strictObject({
    ok: z.boolean(),
    pluginId: z.literal("slp-room"),
    schemaVersion: z.literal(1),
    runtime: z.literal("server"),
    capabilities: z.strictObject({
      desk: z.boolean(),
      attention: z.boolean(),
      activation: z.boolean(),
      mergeGate: z.boolean(),
      mergeExecution: z.literal(false),
    }),
    message: z.string().min(1).max(1024),
  }),
});

export const slpStatusRpc = defineRpc({
  name: "slp_status",
  input: OptionalWorkspaceSelectorSchema,
  output: z.strictObject({
    ok: z.boolean(),
    plugin: z.strictObject({
      id: z.literal("slp-room"),
      deskSchemaVersion: z.literal(1),
      deskEventSchemaVersion: z.literal(1),
    }),
    activation: ActivationInfoSchema,
    selectedWorkspace: WorkspaceStatusSchema.nullable(),
    // UX-17 A3 declared evolution: resolution failure is typed wire truth —
    // required-nullable, never optional. null carries no-failure (or no
    // selection requested); populated carries exactly why the selection
    // resolved to nothing, so no client ever has to guess at a silent null.
    selectionError: ErrorShapeSchema.nullable(),
    workspaces: z.array(WorkspaceStatusSchema).max(256),
  }),
});

export const slpWorkspaceEnableRpc = defineRpc({
  name: "slp_workspace_enable",
  input: SlpWorkspaceSelectorSchema,
  output: z.strictObject({
    status: z.enum(["enabled", "enabled_without_metadata", "error"]),
    workspace: WorkspaceIdentitySchema,
    metadataWritten: z.boolean(),
    warnings: z.array(z.string().max(4096)).max(64),
    created: z.strictObject({ protocolTemplate: z.boolean(), desk: z.boolean() }),
    paths: z.strictObject({ deskDir: z.string(), protocolPath: z.string() }),
    desk: DeskStatusSchema,
  }),
});

export const slpWorkspaceDisableRpc = defineRpc({
  name: "slp_workspace_disable",
  input: SlpWorkspaceSelectorSchema,
  output: z.strictObject({
    status: z.enum(["disabled", "error"]),
    workspace: WorkspaceIdentitySchema,
    metadataWritten: z.boolean(),
    warnings: z.array(z.string().max(4096)).max(64),
    deskOpen: z.boolean(),
  }),
});

export const slpActivationPlanRpc = defineRpc({
  name: "slp_activation_plan",
  input: ActivationPlanInputSchema,
  output: ActivationResultSchema,
});

export const slpActivationApplyRpc = defineRpc({
  name: "slp_activation_apply",
  input: ActivationApplyInputSchema,
  output: ActivationApplyResultSchema,
});

const AttentionItemQuoteSchema = z.strictObject({
  ref: z.string().max(1024),
  text: z.string().max(8192),
});

/**
 * One validated watcher attention item as delivered to the Human inbox,
 * re-projected from the durable journal. Semantic fields come from the
 * validated watcher output contract, never re-derived.
 */
const AttentionItemExposureSchema = z.strictObject({
  at: z.string().min(1).max(128),
  class: z.enum(["urgent", "report", "log"]),
  trigger: z.string().min(1).max(256),
  summary: z.string().min(1).max(1024),
  agents: z.array(z.string().max(256)).max(32),
  refs: z.array(z.string().max(1024)).max(32),
  asOf: z.string().max(64).nullable(),
  evidenceRefs: z.array(z.string().max(1024)).max(64),
  quotes: z.array(AttentionItemQuoteSchema).max(32),
});

const AttentionItemsSourceSchema = z.strictObject({
  state: z.enum(["ok", "absent", "unavailable"]),
  coverage: z.literal("human-inbox-urgent"),
  parseErrors: z.number().int().nonnegative(),
  notes: z.array(z.string().max(512)).max(8),
});

export const slpAttentionListRpc = defineRpc({
  name: "slp_attention_list",
  input: SlpWorkspaceSelectorSchema.extend({ limit: z.number().int().min(1).max(100).optional() }).strict(),
  output: z.strictObject({
    ok: z.boolean(),
    workspaceId: z.string().nullable(),
    watcher: AttentionWatcherSchema,
    pending: AttentionPendingSchema,
    deliveries: z.array(AttentionDeliverySchema).max(200),
    sendErrors: z.array(AttentionSendErrorSchema).max(200),
    suppressedControlPlaneDoorbells: z.number().int().nonnegative(),
    unroutableDoorbells: z.number().int().nonnegative(),
    journal: z.array(AttentionJournalSchema).max(500),
    incidents: z.array(IncidentSchema).max(100),
    items: z.array(AttentionItemExposureSchema).max(100),
    itemsSource: AttentionItemsSourceSchema,
  }),
});

const IntegrationAdmissionSchema = z.strictObject({
  kind: z.enum(["lead", "human"]),
  actorId: z.string().min(1).max(256),
  verdictId: z.string().min(1).max(256),
  admittedAt: z.string().min(1).optional(),
});

const IntegrationIncidentSchema = z.strictObject({
  id: z.string().min(1).max(256),
  kind: z.enum(["merge_conflict", "merge_failed", "integration_interrupted"]),
  itemId: z.string().min(1).max(256),
  repoId: z.string().min(1).max(256),
  lane: z.string().min(1).max(256),
  at: z.string().min(1),
  message: z.string().max(8192),
});

const IntegrationMergeRecordSchema = z.strictObject({
  outcome: z.enum(["merged", "conflict", "failed", "cancelled"]),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1),
  durationMs: z.number().nonnegative(),
  sourceBranch: z.string().min(1).max(512),
  targetBranch: z.string().min(1).max(512),
  beforeRevision: z.string().max(256).optional(),
  afterRevision: z.string().max(256).optional(),
  conflicts: z.array(z.string().max(2048)).max(512).optional(),
  message: z.string().max(8192).optional(),
  localOnly: z.literal(true),
});

const IntegrationStoreItemSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().min(1).max(256),
  repoId: z.string().min(1).max(256),
  lane: z.string().min(1).max(256),
  candidateId: z.string().min(1).max(256),
  candidateRevision: z.string().min(1).max(256),
  sourceBranch: z.string().min(1).max(512),
  targetBranch: z.string().min(1).max(512),
  integrationCwd: z.string().min(1).max(2048),
  gate: z.strictObject({
    command: GateCommandSchema,
    timeoutMs: z.number().int().positive().max(3_600_000),
    cwd: z.string().min(1).max(2048).optional(),
  }),
  admission: IntegrationAdmissionSchema,
  mergeMessage: z.string().max(4096),
  sequence: z.number().int().nonnegative(),
  status: z.enum([
    "queued",
    "gate_running",
    "merge_running",
    "merged",
    "gate_red",
    "gate_error",
    "gate_timeout",
    "merge_conflict",
    "merge_failed",
    "cancelled",
    "interrupted",
  ]),
  enqueuedAt: z.string().min(1),
  updatedAt: z.string().min(1),
  gateEvidence: GateEvidenceSchema.optional(),
  mergeRecord: IntegrationMergeRecordSchema.optional(),
  cancellation: z.strictObject({
    authority: z.strictObject({ kind: z.enum(["lead", "human"]), actorId: z.string().min(1).max(256) }),
    reason: z.string().max(4096).optional(),
    at: z.string().min(1),
  }).optional(),
  interruption: z.strictObject({
    at: z.string().min(1),
    reason: z.string().max(4096),
    previousStatus: z.string().min(1).max(64),
  }).optional(),
  incidents: z.array(IntegrationIncidentSchema).max(512).optional(),
  history: z.array(z.strictObject({
    at: z.string().min(1),
    from: z.string().min(1).max(64),
    to: z.string().min(1).max(64),
    reason: z.string().max(4096).optional(),
  })).max(1024).optional(),
});


const RoomFamilyInputSchema = z.enum(["codex", "claude", "devin", "grok"]);
const RoomSeatOutcomeSchema = z.strictObject({
  seatId: z.string().min(1),
  role: z.enum(["supervisor", "lead", "watcher", "peer"]),
  action: z.enum(["launched", "kept-live", "dead-recorded", "liveness-unknown", "launch-failed"]),
  agentId: z.string().min(1).nullable(),
});
const RoomStateWireSchema = z.record(z.string(), z.unknown());

export const slpRoomStartRpc = defineRpc({
  name: "slp_room_start",
  input: SlpWorkspaceSelectorSchema.extend({
    roomId: z.string().min(1).max(128).optional(),
    providerFamily: RoomFamilyInputSchema.optional(),
    model: z.string().min(1).max(128).optional(),
    thinkingOption: z.string().min(1).max(128).optional(),
  }).strict(),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      workspace: WorkspaceIdentitySchema,
      roomId: z.string().min(1),
      created: z.boolean(),
      seats: z.array(RoomSeatOutcomeSchema).max(64),
      room: RoomStateWireSchema.nullable(),
    }),
    z.strictObject({ status: z.literal("error"), workspace: WorkspaceIdentitySchema, error: ErrorShapeSchema }),
  ]),
});

const SeatPermissionItemSchema = z.strictObject({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  kind: z.string().min(1).max(64),
  title: z.string().max(512).nullable(),
});

const SeatPermissionsSchema = z.strictObject({
  state: z.enum(["ok", "unavailable"]),
  pending: z.array(SeatPermissionItemSchema).max(64),
  error: z.string().max(1024).nullable(),
});

const RoomSeatExposureSchema = z.strictObject({
  role: z.string().min(1).max(64),
  // UX-17 A6 ride-along declared evolution: collision-safe seat identity.
  // Role alone collides across peers (every peer shares role "peer"), which
  // forced duplicate React keys on the rendering surface.
  seatId: z.string().min(1).max(256),
  agentId: z.string().max(256).nullable(),
  permissions: SeatPermissionsSchema,
});

export const slpRoomStatusRpc = defineRpc({
  name: "slp_room_status",
  input: SlpWorkspaceSelectorSchema,
  output: z.strictObject({
    ok: z.boolean(),
    workspace: WorkspaceIdentitySchema,
    room: RoomStateWireSchema.nullable(),
    seats: z.array(RoomSeatExposureSchema).max(64),
    projection: RoomProjectionWireSchema,
  }),
});

/**
 * FIX-08 (KI-19): daemon-mediated operator mutation path. The operator
 * attestation operation is precision reconstruction truth — the daemon proxies
 * it into the SAME desk write path under its own lock (same tail-revalidation,
 * same fail-closed discipline as seat writes; no backdoor). Authority boundary:
 * the plugin RPC surface is operator-class by construction — it is reachable
 * through daemon operator access (CLI/UI), never injected into agent sessions;
 * the desk write carries the truthful provenance actor operator:daemon-rpc.
 * Retry safety is content-addressed convergence mirroring the idempotency-key
 * machinery semantics: an exact-content retry converges to the existing
 * attestation without mutating; conflicting content is typed-refused, never an
 * overwrite.
 */
export const slpOperatorAttestIntegrationRpc = defineRpc({
  name: "slp_operator_attest_integration",
  input: SlpWorkspaceSelectorSchema.extend({
    queueItemId: z.string().min(1).max(256).nullable(),
    assignmentId: z.string().min(1).max(256),
    candidateId: z.string().min(1).max(256),
    candidateRevision: z.number().int().positive(),
    lane: z.string().min(1).max(256),
    commitSha: z.string().regex(/^[0-9a-f]{40}$/),
    integratedAt: z.string().min(1).max(128),
    evidenceRefs: z
      .array(
        z.strictObject({
          kind: z.enum(["command", "diff", "file", "test", "activity", "gate", "review", "integration", "other"]),
          ref: z.string().min(1).max(1024),
          label: z.string().min(1).max(512).optional(),
          sha256: sha256.optional(),
        }),
      )
      .min(1)
      .max(128),
    note: z.string().min(1).max(4096).nullable(),
  }).strict(),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      workspace: WorkspaceIdentitySchema,
      attestation: IntegrationAttestationSchema,
      converged: z.boolean(),
    }),
    z.strictObject({
      status: z.literal("error"),
      workspace: WorkspaceIdentitySchema.nullable(),
      error: ErrorShapeSchema,
    }),
  ]),
});

export const slpMergeQueueStatusRpc = defineRpc({
  name: "slp_merge_queue_status",
  input: SlpWorkspaceSelectorSchema,
  output: z.strictObject({
    ok: z.boolean(),
    workspace: WorkspaceIdentitySchema,
    integrationStore: z.strictObject({
      exists: z.boolean(),
      root: z.string(),
      queueFile: z.string(),
      items: z.array(IntegrationStoreItemSchema).max(256),
      error: ErrorShapeSchema.nullable(),
    }),
    deskItems: z.array(DeskMergeQueueItemSchema).max(256),
    // FIX-05 (KI-12 finding 5): integration truth exposure. The contract EVOLVES
    // by declaring the fields — strictness is unweakened (unknown keys stay
    // rejected, pinned by test). The desk schemas are reused verbatim so the wire
    // truth is exactly the ledger truth: commitSha, true timestamps and
    // provenance included.
    deskAttempts: z.array(IntegrationAttemptSchema).max(1024),
    deskAttestations: z.array(IntegrationAttestationSchema).max(1024),
    declaredGateCommand: z
      .strictObject({ source: z.enum(["workspace-protocol", "none"]), command: z.string().nullable() })
      .nullable(),
    mergeExecution: z.strictObject({ autoMerge: z.literal(false), push: z.literal(false) }),
  }),
});

export const slpMergeGateRunRpc = defineRpc({
  name: "slp_merge_gate_run",
  input: SlpWorkspaceSelectorSchema.extend({
    command: GateCommandSchema.optional(),
    timeoutMs: z.number().int().min(1).max(3_600_000),
  }).strict(),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("completed"),
      workspace: WorkspaceIdentitySchema,
      commandSource: z.enum(["explicit-input", "workspace-protocol"]),
      evidencePath: z.string().min(1),
      evidence: GateEvidenceSchema,
      mergeExecuted: z.literal(false),
      pushed: z.literal(false),
      integrationAttemptRecorded: z.literal(false),
    }),
    z.strictObject({
      status: z.literal("capability_gap"),
      workspace: WorkspaceIdentitySchema,
      capabilityGap: SlpCapabilityGapSchema,
      mergeExecuted: z.literal(false),
      pushed: z.literal(false),
    }),
    z.strictObject({
      status: z.literal("error"),
      workspace: WorkspaceIdentitySchema,
      error: GateErrorShapeSchema,
      mergeExecuted: z.literal(false),
      pushed: z.literal(false),
    }),
  ]),
});

/**
 * UX-11: replaceSeat operator surface. Seat replacement is a recovery
 * mutation — operator/lead-class by construction, exactly the slp_room_start
 * authority posture: the plugin RPC surface is reachable through daemon
 * operator access (the UI operator acting on their own workspace), never
 * injected into agent sessions. The orchestrator enforces recovery-only
 * semantics server-side regardless (SEAT_STILL_LIVE refusal); the wire
 * carries that typed truth uncollapsed so the operator sees exactly why a
 * replacement was refused.
 */
export const slpSeatReplaceRpc = defineRpc({
  name: "slp_seat_replace",
  input: SlpWorkspaceSelectorSchema.extend({
    seatId: z.string().min(1).max(256),
  }).strict(),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      workspace: WorkspaceIdentitySchema,
      seatId: z.string().min(1).max(256),
      role: z.string().min(1).max(64),
      action: z.literal("replaced"),
      agentId: z.string().min(1).max(256),
    }),
    z.strictObject({
      status: z.literal("error"),
      workspace: WorkspaceIdentitySchema,
      error: ErrorShapeSchema,
    }),
  ]),
});

export const slpRpcContracts = [
  slpPingRpc,
  slpStatusRpc,
  slpWorkspaceEnableRpc,
  slpWorkspaceDisableRpc,
  slpActivationPlanRpc,
  slpActivationApplyRpc,
  slpAttentionListRpc,
  slpRoomStartRpc,
  slpRoomStatusRpc,
  slpMergeQueueStatusRpc,
  slpMergeGateRunRpc,
  slpSeatReplaceRpc,
] as const;
