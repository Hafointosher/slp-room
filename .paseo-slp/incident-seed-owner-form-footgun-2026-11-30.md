# Incident seed: assignment owner-form footgun (2026-11-30)

**What happened:** WS6-03's assignment was created with `owner.agentId` in paseo-uuid form (`3311e665-...`). Desk authority checks compare the seat-form actor id (`peer-seat-a7d424fd-...`). Exact-string mismatch meant the owning peer could not transition or register anything against its own assignment — blocked mid-chain with an otherwise-complete evidence chain. Resolved by Lead rebind to seat form.

**The defect:** `slp_assignment_create` accepts either form silently — no normalization, no rejection. Majority of ledger assignments carry seat-form owners and work; uuid-form creates a permanently stuck assignment. A footgun with zero error surface at creation time.

**Fix candidates (future governance batch):**
1. Normalize uuid-form to seat-form at creation when the uuid resolves to a room seat
2. Reject non-seat owner forms with a typed error at creation
3. Make the authority comparison form-aware (weaker — hides the ambiguity)

**Also still open from WS5-01b:** `slp_snapshot_compute` cannot digest deletion tranches (exact-set enforcement, no absent-sentinel encoding).

**Evidence:** peer log analysis 2026-11-30T08:4xZ; live rebind by Lead; peer observation of form distribution across the ledger.

## Addendum 2026-11-30: succession-cleanup capability gap (supervisor-recommended)

The copper-thyme incident root cause was simpler than routing ambiguity: the Nov-29 succession created a NEW paseo lead agent (e0b6459d) while the original agent 45cfd355 persisted as a zombie bound to the dead copper-thyme session. A self-addressed wake to the stale id reanimated it. Human approved deletion; both zombie agent and session deleted 2026-11-30.

CAPABILITY GAP for future batch: succession should archive/retitle/revoke predecessor agents and session bindings BY CONSTRUCTION, so the zombie class cannot recur. Related hygiene: leftover test-room agents exist in other room ids (0697d010 idle in room-0d26ad0a, two closed elsewhere) — cleanup candidate.

LESSON: summaries carried the pre-succession agent id across compactions; identity facts that can change at succession events must be re-verified against live state rather than trusted from continuity documents.
