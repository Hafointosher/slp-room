/**
 * Room core barrel: Paseo-independent room orchestration - typed state,
 * durable registry, seat orchestration through narrow injected
 * interfaces, English role prompts and the attention send pipeline.
 */
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { RoomError, RoomErrorCodes, isRoomError, type RoomErrorCode } from "./errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export {
  CORE_SEAT_ROLES,
  METADATA_KEYS,
  ROLE_AUTHORITIES,
  ROOM_DEFAULTS,
  ROOM_LIMITS,
  ROOM_SCHEMA_VERSION,
  RoomIncidentSchema,
  RoomProviderFamilySchema,
  RoomRegistrySchema,
  RoomRoleSchema,
  RoomSeatSchema,
  RoomSeatStatusSchema,
  RoomStateSchema,
  type LivenessAnswer,
  type RoomActor,
  type RoomIncident,
  type RoomIncidentKind,
  type RoomProviderFamily,
  type RoomRegistry,
  type RoomRole,
  type RoomSeat,
  type RoomSeatStatus,
  type RoomState,
} from "./types.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { RoomStore, type RoomStoreOptions, type RoomStorePaths } from "./store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { buildRolePrompt, seatTitle, type RolePromptInput } from "./prompts.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export {
  liveSeatAgentId,
  RoomOrchestrator,
  type AgentLauncher,
  type LaunchPeerResult,
  type LaunchRequest,
  type LaunchResult,
  type ReplaceSeatResult,
  type RoomStartResult,
  type SeatAction,
  type SeatLiveness,
  type SeatOutcome,
  type StartRoomInput,
} from "./orchestrator.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export {
  RoomAttentionService,
  formatDirectDoorbells,
  formatReportBatch,
  formatSweepRequest,
  formatUrgentAttention,
  type FlushResult,
  type HumanInbox,
  type IngestWatcherResult,
  type PromptSender,
  type ResolveAgentId,
  type SendErrorEntry,
  type TickResult,
} from "./attention-service.ts";
