import { runAcpProvider, type RunAcpProviderOptions } from "@getpaseo/plugin/server/acp";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  SLP_ROLES,
  type SlpProviderFamily,
  type SlpRole,
} from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createSlpAcpTransformer } from "./acp-transformers.ts";

export type SlpProviderRegistration = ProviderRegistration & { launchWrap?: boolean };

function assertAcpFamily(family: SlpProviderFamily): asserts family is "devin" | "grok" {
  if (family !== "devin" && family !== "grok") {
    throw new Error(`ACP registration is only defined for Devin or Grok, got: ${family}`);
  }
}

function displayName(value: string): string {
  return value[0]!.toUpperCase() + value.slice(1);
}

export interface SlpAcpRegistrationInput {
  family: SlpProviderFamily;
  role: SlpRole;
}

export function buildSlpAcpProviderOptions(
  input: SlpAcpRegistrationInput,
): RunAcpProviderOptions {
  assertAcpFamily(input.family);
  const command = (input.family === "devin" ? ["devin", "acp"] : ["grok", "agent", "stdio"]) as [
    string,
    ...string[],
  ];
  const transformer = createSlpAcpTransformer(input);
  return {
    id: `slp-${input.family}-${input.role}`,
    label: `SLP ${displayName(input.family)} ${displayName(input.role)}`,
    description:
      "Managed by slp-room. English-only role provider. ACP role prompt delivery is best-effort and capability-gapped until live-verified.",
    command,
    transformers: [transformer],
  };
}

export function createSlpAcpProviderRegistration(
  input: SlpAcpRegistrationInput,
): SlpProviderRegistration {
  return runAcpProvider(buildSlpAcpProviderOptions(input)) as SlpProviderRegistration;
}

export function createSlpAcpProviderRegistrations(): SlpProviderRegistration[] {
  return (["devin", "grok"] as const).flatMap((family) =>
    SLP_ROLES.map((role) => createSlpAcpProviderRegistration({ family, role })),
  );
}

export function registerSlpAcpProviders(registrar: {
  registerProvider(provider: SlpProviderRegistration): void;
}): SlpProviderRegistration[] {
  const registrations = createSlpAcpProviderRegistrations();
  for (const registration of registrations) {
    registrar.registerProvider(registration);
  }
  return registrations;
}
