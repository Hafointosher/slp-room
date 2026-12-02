This workspace runs an SLP room: a bounded multi-agent orchestration loop whose durable work-state lives in the desk, not in chat.
The seats are the Lead (framing, decomposition, verdicts, integration), peer implementers the Lead creates, and reviewer seats; oversight roles are retired and no longer spawned.
To message the Lead, use the room dispatch channel or address the lead seat agent directly; chat and timeline text are not the source of truth.
Non-seat agents cannot mutate the desk, dispatch through the room, register candidates, or exercise any seat authority — every mutation is authority-checked against seat metadata.
The desk lives in .paseo-slp/desk — a hash-chained append-only event ledger with derived state; the workspace protocol is .paseo-slp/workspace-protocol.md.
