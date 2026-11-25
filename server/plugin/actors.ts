import { createHash } from "node:crypto";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskActor, DeskRole, ProviderFamily } from "../../shared/desk-schema.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { parseSlpProviderId } from "./roles-fallback.ts";

export interface TrustedAgentLike {
  readonly id: string;
  readonly provider: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface TrustedSlpActor {
  readonly actor: DeskActor;
  readonly trust: "slp-metadata" | "fallback-system";
  readonly providerFamily: ProviderFamily | null;
  readonly schemaVersion: number | null;
  readonly warnings: string[];
}

const VALID_ROLES = new Set<DeskRole>(["lead", "peer", "reviewer", "supervisor", "watcher", "human", "system"]);
const VALID_FAMILIES = new Set<ProviderFamily>(["codex", "claude", "devin", "grok", "host"]);

function boundedId(value: string, prefix: string): string {
  const trimmed = value.trim();
  if (trimmed.length > 0 && trimmed.length <= 128) return trimmed;
  const digest = createHash("sha256").update(value, "utf8").digest("hex").slice(0, 32);
  return `${prefix}-${digest}`;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > 64) return null;
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length === 0 || entry.length > 128) return null;
    result.push(entry);
  }
  return result;
}

export function deriveDeskActor(agent: TrustedAgentLike): TrustedSlpActor {
  const warnings: string[] = [];
  const metadata = agent.metadata ?? {};
  const roleValue = metadata["slp/role"];
  const familyValue = metadata["slp/providerFamily"];
  const schemaValue = metadata["slp/schemaVersion"];
  const seatValue = metadata["slp/seatId"];
  const reviewerForValue = metadata["slp/reviewerFor"];
  const providerIdentity = parseSlpProviderId(agent.provider);

  const role = typeof roleValue === "string" && VALID_ROLES.has(roleValue as DeskRole) ? (roleValue as DeskRole) : null;
  const family = typeof familyValue === "string" && VALID_FAMILIES.has(familyValue as ProviderFamily) ? (familyValue as ProviderFamily) : null;
  const schemaVersion = typeof schemaValue === "number" && Number.isInteger(schemaValue) ? schemaValue : null;
  const consistentProvider =
    providerIdentity !== null && role === providerIdentity.role && family === providerIdentity.providerFamily;

  if (role === null) warnings.push("missing-or-invalid-slp-role");
  if (family === null) warnings.push("missing-or-invalid-slp-provider-family");
  if (schemaVersion !== 1) warnings.push("missing-or-unsupported-slp-schema-version");
  if (role !== null && family !== null && schemaVersion === 1 && !consistentProvider) {
    warnings.push("slp-metadata-provider-mismatch");
  }

  if (role !== null && family !== null && schemaVersion === 1 && consistentProvider) {
    const id = typeof seatValue === "string" && seatValue.trim().length > 0
      ? boundedId(seatValue, "seat")
      : boundedId(agent.id, "agent");
    const actor: DeskActor = { id, role };
    if ((role === "peer" || role === "reviewer") && reviewerForValue !== undefined) {
      const reviewerFor = stringArray(reviewerForValue);
      if (reviewerFor !== null && reviewerFor.length > 0) {
        actor.reviewerFor = reviewerFor;
      } else {
        warnings.push("invalid-slp-reviewer-for-ignored");
      }
    }
    return { actor, trust: "slp-metadata", providerFamily: family, schemaVersion, warnings };
  }

  return {
    actor: { id: boundedId(`system:unknown:${agent.id}`, "system"), role: "system" },
    trust: "fallback-system",
    providerFamily: family,
    schemaVersion,
    warnings,
  };
}
