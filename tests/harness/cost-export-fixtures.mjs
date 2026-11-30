// WS6-01 fixtures: deterministic rows and agent records for the cost exporter
// pins. No production data - every byte here is synthetic.

export const ASSIGNMENT_A = "assignment-11111111-2222-4333-8444-555555555555";
export const ASSIGNMENT_B = "assignment-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

// Builder for one usage-bearing message_nodes row shape (post-JSON-parse).
export function usageMessage({ messageId, requestId, input = 0, cacheRead = 0, cacheCreation = 0, output = 0 }) {
  const msg = {
    message_id: messageId,
    role: "assistant",
    metadata: {
      metrics: {
        input_tokens: input,
        cache_read_tokens: cacheRead,
        cache_creation_tokens: cacheCreation,
        output_tokens: output,
      },
    },
  };
  if (requestId !== undefined) msg.metadata.request_id = requestId;
  return msg;
}

export function userMessage(text) {
  return { message_id: "user-" + Math.abs(hashCode(text)), role: "user", content: text, metadata: { is_user_input: true } };
}

function hashCode(s) {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

// Row shapes as readSessionUsage consumes them: { rowId, chat_message(json), created_at }
export function dbRow(rowId, message, createdAt) {
  return { row_id: rowId, chat_message: JSON.stringify(message), created_at: createdAt };
}

// --- Session fixture: peer session -----------------------------------------
// Layout in row order:
//   rows 1-3: usage before any assignment reference (unattributed span)
//   row 4:    user dispatch carrying ASSIGNMENT_A
//   rows 5-8: usage in the ASSIGNMENT_A span, rows 7+8 byte-identical duplicates
//   row 9:    user dispatch carrying ASSIGNMENT_B
//   rows 10-12: usage in the ASSIGNMENT_B span; 11+12 distinct requests with
//               byte-identical usage signatures (must NOT dedupe together)
//   row 13:   usage with no request_id (message_id fallback)
//   row 14:   usage with neither id (row fallback)
export const PEER_ROWS = [
  dbRow(1, usageMessage({ messageId: "m1", requestId: "r1", input: 100, cacheRead: 900, cacheCreation: 50, output: 10 }), 1000),
  dbRow(2, usageMessage({ messageId: "m2", requestId: "r2", input: 100, cacheRead: 900, cacheCreation: 50, output: 10 }), 1001),
  dbRow(3, usageMessage({ messageId: "m3", requestId: "r3", input: 100, cacheRead: 900, cacheCreation: 50, output: 10 }), 1002),
  dbRow(4, userMessage("implement " + ASSIGNMENT_A + " per the desk"), 1003),
  dbRow(5, usageMessage({ messageId: "m5", requestId: "r5", input: 200, cacheRead: 1800, cacheCreation: 100, output: 20 }), 1004),
  dbRow(6, usageMessage({ messageId: "m6", requestId: "r6", input: 200, cacheRead: 1800, cacheCreation: 100, output: 20 }), 1005),
  // duplicate inference: same request_id, byte-identical usage
  dbRow(7, usageMessage({ messageId: "m7", requestId: "r7", input: 300, cacheRead: 2700, cacheCreation: 150, output: 30 }), 1006),
  dbRow(8, usageMessage({ messageId: "m7", requestId: "r7", input: 300, cacheRead: 2700, cacheCreation: 150, output: 30 }), 1006),
  dbRow(9, userMessage("follow-up: continue " + ASSIGNMENT_B + " now"), 1007),
  // distinct requests, identical usage signatures - must both survive dedupe
  dbRow(10, usageMessage({ messageId: "m10", requestId: "r10", input: 400, cacheRead: 3600, cacheCreation: 200, output: 40 }), 1008),
  dbRow(11, usageMessage({ messageId: "m11", requestId: "r11", input: 400, cacheRead: 3600, cacheCreation: 200, output: 40 }), 1009),
  dbRow(12, usageMessage({ messageId: "m12", input: 500, cacheRead: 4500, cacheCreation: 250, output: 50 }), 1010),
  dbRow(13, usageMessage({ messageId: undefined, input: 600, cacheRead: 5400, cacheCreation: 300, output: 60 }), 1011),
];

export const LEAD_ROWS = [
  dbRow(1, usageMessage({ messageId: "lm1", requestId: "lr1", input: 1000, cacheRead: 9000, cacheCreation: 500, output: 100 }), 2000),
  dbRow(2, usageMessage({ messageId: "lm2", requestId: "lr2", input: 1000, cacheRead: 9000, cacheCreation: 500, output: 100 }), 2001),
];

export const STRANGER_ROWS = [
  dbRow(1, usageMessage({ messageId: "sm1", requestId: "sr1", input: 7, cacheRead: 70, cacheCreation: 3, output: 1 }), 3000),
];

// message_id-only duplicate pair (requestId absent on both): same message_id
// with identical usage must dedupe even without a request id.
export const MESSAGE_ID_DUP_ROWS = [
  dbRow(1, usageMessage({ messageId: "dup-m", input: 42, cacheRead: 420, cacheCreation: 4, output: 2 }), 4000),
  dbRow(2, usageMessage({ messageId: "dup-m", input: 42, cacheRead: 420, cacheCreation: 4, output: 2 }), 4001),
];

export function fixtureSessions() {
  return [
    { id: "sess-peer", title: "peer seat", working_directory: "C:/repo", model: "m", created_at: 1, last_activity_at: 2 },
    { id: "sess-lead", title: "lead seat", working_directory: "C:/repo", model: "m", created_at: 1, last_activity_at: 2 },
    { id: "sess-stranger", title: "unrelated session", working_directory: "C:/other", model: "m", created_at: 1, last_activity_at: 2 },
  ];
}

export function fixtureAgentRecords() {
  return [
    { agentId: "agent-peer", role: "peer", roomId: "room-x", seatId: "peer-seat-fixture", sessionId: "sess-peer", archivedAt: null, createdAt: "2026-11-26T00:00:00Z", cwd: "C:/repo" },
    { agentId: "agent-lead", role: "lead", roomId: "room-x", seatId: "lead", sessionId: "sess-lead", archivedAt: null, createdAt: "2026-11-26T00:00:00Z", cwd: "C:/repo" },
  ];
}

// Conflict fixture: two divergent seats claiming one session.
export function fixtureConflictingRecords() {
  return [
    { agentId: "agent-1", role: "peer", roomId: "room-x", seatId: "s1", sessionId: "sess-shared", archivedAt: null, createdAt: null, cwd: null },
    { agentId: "agent-2", role: "watcher", roomId: "room-x", seatId: "s2", sessionId: "sess-shared", archivedAt: null, createdAt: null, cwd: null },
  ];
}
