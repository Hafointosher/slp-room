/**
 * Typed room state. A room belongs to exactly one workspace/repo and
 * binds a provider family, model and thinking option to its seats:
 * supervisor, lead and watcher are core seats planned by the
 * orchestrator; peers are dynamic and only ever enter the room through
 * an explicit Lead-authorized request. Paseo agent ids are stored as
 * opaque references - their presence in this state is never proof of
 * liveness. All runtime/machine text is English; no credential material
 * is ever part of the persisted state.
 */
import { z } from "zod";

export const ROOM_SCHEMA_VERSION = 1;

export const ROOM_LIMITS = {
  id: 128,
  text: 1024,
  path: 1024,
  incidents: 256,
  priorAgentIds: 32,
  seats: 64,
  label: 256,
} as const;

const boundedString = (max: number) => z.string().min(1).max(max);

export const RoomProviderFamilySchema = z.enum(["codex", "claude", "devin", "grok"]);
export type RoomProviderFamily = z.infer<typeof RoomProviderFamilySchema>;

export const RoomRoleSchema = z.enum(["supervisor", "lead", "watcher", "peer"]);
export type RoomRole = z.infer<typeof RoomRoleSchema>;

export const CORE_SEAT_ROLES: readonly RoomRole[] = ["supervisor", "lead", "watcher"];

/** Defaults required for the Devin E2E path; overridable per room. */
export const ROOM_DEFAULTS = {
  providerFamily: "devin" as RoomProviderFamily,
  model: "swe-2-1-medium",
  thinkingOption: "max",
} as const;

/** Metadata keys aligned with plugin conventions for seat binding. */
export const METADATA_KEYS = {
  role: "slp/role",
  providerFamily: "slp/providerFamily",
  seatId: "slp/seatId",
  roomId: "slp/roomId",
  authorities: "slp/authorities",
  parentLeadId: "slp/parentLeadId",
} as const;

/**
 * Authority tokens encoded into seat metadata and prompts. The Human
 * always retains final acceptance; it is deliberately absent from every
 * seat's authority list.
 */
export const ROLE_AUTHORITIES: Record<RoomRole, readonly string[]> = {
  lead: ["decompose", "create-peers", "verdict", "integrate"],
  peer: ["implement", "handback"],
  watcher: ["observe"],
  supervisor: ["question", "escalate"],
};

export const RoomSeatStatusSchema = z.enum(["planned", "live", "dead"]);
export type RoomSeatStatus = z.infer<typeof RoomSeatStatusSchema>;

export const IsoDateTimeSchema = z.iso.datetime();

export const RoomSeatSchema = z
  .strictObject({
    seatId: boundedString(ROOM_LIMITS.id),
    role: RoomRoleSchema,
    providerFamily: RoomProviderFamilySchema,
    providerId: boundedString(ROOM_LIMITS.id),
    model: boundedString(ROOM_LIMITS.id),
    thinkingOption: boundedString(ROOM_LIMITS.id),
    agentId: boundedString(ROOM_LIMITS.id).nullable(),
    status: RoomSeatStatusSchema,
    incarnation: z.number().int().positive(),
    priorAgentIds: z.array(boundedString(ROOM_LIMITS.id)).max(ROOM_LIMITS.priorAgentIds),
    parentLeadAgentId: boundedString(ROOM_LIMITS.id).nullable(),
    launchedAt: IsoDateTimeSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type RoomSeat = z.infer<typeof RoomSeatSchema>;

export const RoomIncidentKindSchema = z.enum([
  "seat-dead",
  "launch-failed",
  "liveness-check-failed",
  "capability-gap",
  // UX-16: lead replacement reparents peer records; the incident carries the
  // honest caveat that live peers stay host-parented to the prior lead until
  // their own relaunch — never silent, never misclassified as a capability gap.
  "lead-replaced-peers-reparented",
]);
export type RoomIncidentKind = z.infer<typeof RoomIncidentKindSchema>;

export const RoomIncidentSchema = z
  .strictObject({
    id: boundedString(ROOM_LIMITS.id),
    kind: RoomIncidentKindSchema,
    seatId: boundedString(ROOM_LIMITS.id).nullable(),
    detail: boundedString(ROOM_LIMITS.text),
    at: IsoDateTimeSchema,
  })
  .strict();
export type RoomIncident = z.infer<typeof RoomIncidentSchema>;

export const RoomStateSchema = z
  .strictObject({
    schemaVersion: z.literal(ROOM_SCHEMA_VERSION),
    roomId: boundedString(ROOM_LIMITS.id),
    workspaceId: boundedString(ROOM_LIMITS.id),
    cwd: boundedString(ROOM_LIMITS.path),
    providerFamily: RoomProviderFamilySchema,
    model: boundedString(ROOM_LIMITS.id),
    thinkingOption: boundedString(ROOM_LIMITS.id),
    seats: z.record(z.string(), RoomSeatSchema),
    incidents: z.array(RoomIncidentSchema).max(ROOM_LIMITS.incidents),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((room, ctx) => {
    for (const [key, seat] of Object.entries(room.seats)) {
      if (key !== seat.seatId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["seats", key],
          message: "seat record key must match seatId",
        });
      }
    }
    if (Object.keys(room.seats).length > ROOM_LIMITS.seats) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["seats"],
        message: "room seat count exceeds the bound",
      });
    }
  });
export type RoomState = z.infer<typeof RoomStateSchema>;

export const RoomRegistrySchema = z
  .strictObject({
    schemaVersion: z.literal(ROOM_SCHEMA_VERSION),
    rooms: z.record(z.string(), RoomStateSchema),
  })
  .strict()
  .superRefine((registry, ctx) => {
    for (const [key, room] of Object.entries(registry.rooms)) {
      if (key !== room.roomId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rooms", key],
          message: "registry record key must match roomId",
        });
      }
    }
  });
export type RoomRegistry = z.infer<typeof RoomRegistrySchema>;

/** Actor invoking room operations; role decides authority, never the prompt. */
export interface RoomActor {
  readonly id: string;
  readonly role: "supervisor" | "lead" | "watcher" | "peer" | "reviewer" | "human" | "system";
}

export type LivenessAnswer = "alive" | "dead" | "unknown";
