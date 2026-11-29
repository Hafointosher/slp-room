/**
 * Typed errors for the room core. Every failure a caller can act on
 * carries a stable machine-readable code; authority violations are
 * distinct from storage failures so plugin wiring can surface them
 * differently.
 */
export const RoomErrorCodes = {
  SCHEMA_VALIDATION_FAILED: "SLP_ROOM_SCHEMA_VALIDATION_FAILED",
  CORRUPT_ROOM_STATE: "SLP_ROOM_CORRUPT_ROOM_STATE",
  STORE_ALREADY_OPEN: "SLP_ROOM_STORE_ALREADY_OPEN",
  STORE_CLOSED: "SLP_ROOM_STORE_CLOSED",
  WRITE_FAILED: "SLP_ROOM_WRITE_FAILED",
  ROOM_NOT_FOUND: "SLP_ROOM_ROOM_NOT_FOUND",
  SEAT_NOT_FOUND: "SLP_ROOM_SEAT_NOT_FOUND",
  SEAT_STILL_LIVE: "SLP_ROOM_SEAT_STILL_LIVE",
  SEAT_LIVENESS_UNVERIFIED: "SLP_ROOM_SEAT_LIVENESS_UNVERIFIED",
  AUTHORITY_LEAD_REQUIRED: "SLP_ROOM_AUTHORITY_LEAD_REQUIRED",
  LEAD_SEAT_NOT_LIVE: "SLP_ROOM_LEAD_SEAT_NOT_LIVE",
} as const;

export type RoomErrorCode = (typeof RoomErrorCodes)[keyof typeof RoomErrorCodes];

export class RoomError extends Error {
  readonly code: RoomErrorCode;
  readonly details?: unknown;

  constructor(code: RoomErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "RoomError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export function isRoomError(error: unknown, code?: RoomErrorCode): error is RoomError {
  return error instanceof RoomError && (code === undefined || error.code === code);
}
