import type { AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { SlpProviderFamily, SlpRole } from "../../shared/roles.ts";

export interface SlpAcpCapabilityGap {
  code: string;
  family: "devin" | "grok";
  capability: "system-prompt-delivery";
  status: "capability_gap";
  summary: string;
  requiredEvidence: string;
}

export interface SlpAcpSessionOpenMetadataResult {
  metadata: Record<string, JsonValue>;
  capabilityGaps: SlpAcpCapabilityGap[];
}

export interface SlpAcpTransformer extends AcpTransformer {
  readonly slpCapabilityGaps: readonly SlpAcpCapabilityGap[];
}

function assertAcpFamily(family: SlpProviderFamily): asserts family is "devin" | "grok" {
  if (family !== "devin" && family !== "grok") {
    throw new Error(`ACP transformer is only defined for Devin or Grok, got: ${family}`);
  }
}

function promptDeliveryGap(family: "devin" | "grok"): SlpAcpCapabilityGap {
  return {
    code: `${family}-system-prompt-metadata-unverified`,
    family,
    capability: "system-prompt-delivery",
    status: "capability_gap",
    summary:
      family === "grok"
        ? "Grok receives role text as best-effort rules/systemPromptOverride extension metadata, but honoring it is unverified; metadata is not proven prompt injection."
        : "Devin receives role text as best-effort rules and system-prompt extension metadata, but honoring it is unverified; metadata is not proven prompt injection.",
    requiredEvidence:
      "Launch a disposable non-credential ACP session and inspect the provider's visible active instructions or behavior; if metadata is ignored, use a verified first-prompt proxy instead.",
  };
}

export interface BuildSlpAcpSessionOpenMetadataInput {
  family: SlpProviderFamily;
  role: SlpRole;
  systemPrompt?: string | undefined;
}

export function buildSlpAcpSessionOpenMetadata(
  input: BuildSlpAcpSessionOpenMetadataInput,
): SlpAcpSessionOpenMetadataResult {
  assertAcpFamily(input.family);
  const metadata: Record<string, JsonValue> = {
    rules: input.systemPrompt ? [input.systemPrompt] : [],
  };
  if (input.systemPrompt) {
    if (input.family === "grok") {
      metadata.systemPromptOverride = input.systemPrompt;
    } else {
      metadata.systemPrompt = input.systemPrompt;
      metadata.system_prompt = input.systemPrompt;
    }
  }
  return {
    metadata,
    capabilityGaps: [promptDeliveryGap(input.family)],
  };
}

const TRANSFORMER_CACHE = new Map<string, SlpAcpTransformer>();

export function createSlpAcpTransformer(input: {
  family: SlpProviderFamily;
  role: SlpRole;
}): SlpAcpTransformer {
  assertAcpFamily(input.family);
  const key = `${input.family}:${input.role}`;
  const cached = TRANSFORMER_CACHE.get(key);
  if (cached) return cached;
  const capabilityGaps = Object.freeze([promptDeliveryGap(input.family)]);
  const transformer: SlpAcpTransformer = {
    slpCapabilityGaps: capabilityGaps,
    sessionOpen(context) {
      const built = buildSlpAcpSessionOpenMetadata({
        family: input.family,
        role: input.role,
        ...(context.systemPrompt === undefined ? {} : { systemPrompt: context.systemPrompt }),
      });
      return { metadata: built.metadata };
    },
  };
  TRANSFORMER_CACHE.set(key, transformer);
  return transformer;
}
