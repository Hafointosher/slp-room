/**
 * Watcher trigger catalog: the semantic classification contract every
 * sweep payload carries. Normalized verbatim from the hardening design
 * table (docs/superpowers/plans/2026-11-26-slp-orchestration-hardening.md,
 * Task 4) - the catalog is copied, never re-invented. Raw lifecycle events
 * are doorbells, never triggers; classification semantics live here alone.
 */
export interface AttentionTriggerCatalogEntry {
  readonly trigger: string;
  readonly actor: "any" | "lead" | "peer" | "reviewer" | "peer-or-lead";
  readonly class: "urgent" | "report" | "log";
  readonly meaning: string;
}

export const ATTENTION_TRIGGER_CATALOG: readonly AttentionTriggerCatalogEntry[] = [
  { trigger: "destructive", actor: "any", class: "urgent", meaning: "delete, reset, force-push, secret access, or irreversible operation outside an explicit lease" },
  { trigger: "permission-blocked", actor: "any", class: "report", meaning: "agent is waiting on permission, authentication, quota, or rate limit" },
  { trigger: "human-needed", actor: "lead", class: "report", meaning: "question or tradeoff belongs to the Human" },
  { trigger: "reopen-request", actor: "peer", class: "report", meaning: "peer evidence shows the premise or brief is wrong" },
  { trigger: "dependency-request", actor: "peer", class: "report", meaning: "a prerequisite or another owner is missing" },
  { trigger: "option-c", actor: "peer", class: "report", meaning: "peer proposes a direction outside the initially offered options" },
  { trigger: "framing-risk", actor: "lead", class: "report", meaning: "brief is pre-solved, options are false, or a conclusion is transferred as fact" },
  { trigger: "coordination-risk", actor: "lead", class: "report", meaning: "lead writes production code, ownership is duplicated, or a handoff is ambiguous" },
  { trigger: "over-coordination", actor: "lead", class: "log", meaning: "ceremony or status polling that does not change a decision" },
  { trigger: "acceptance-gap", actor: "lead", class: "report", meaning: "acceptance lacks a stable candidate, evidence, or required review" },
  { trigger: "scope-drift", actor: "peer", class: "report", meaning: "writes outside scope or adds dependency, schema, config, or CI surface" },
  { trigger: "unapproved-tradeoff", actor: "peer-or-lead", class: "report", meaning: "fidelity is reduced, tests are removed, assertions are loosened, or a workaround is introduced without approval" },
  { trigger: "minted-api", actor: "peer", class: "report", meaning: "test mocks or stubs an implementation API that is not yet agreed" },
  { trigger: "proof-distortion", actor: "peer-or-lead", class: "report", meaning: "production code is distorted so a test or demo passes" },
  { trigger: "direction-change", actor: "peer-or-lead", class: "log", meaning: "language or code signals instead, switch, workaround, temporary behavior, or a new adapter or shim" },
  { trigger: "struggle", actor: "peer-or-lead", class: "log", meaning: "the same command fails repeatedly, claims reverse, or the agent expresses uncertainty without progress" },
  { trigger: "collision", actor: "any", class: "report", meaning: "competition for a port, database, worktree, full test suite, or write scope" },
  { trigger: "stall", actor: "any", class: "report", meaning: "repeated retry, quota or authentication blockage, or no progress after the configured threshold" },
  { trigger: "review-loop", actor: "lead", class: "report", meaning: "after two or three review rounds the work still fixes symptoms rather than the root cause" },
  { trigger: "review-noise", actor: "reviewer", class: "log", meaning: "taste-only finding, missing evidence, or finding that cannot change the verdict" },
  { trigger: "acceptance", actor: "lead", class: "log", meaning: "acceptance summary, verdict, or lesson for telemetry" },
] as const;
