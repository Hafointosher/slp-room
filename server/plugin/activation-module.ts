// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  canonicalMutationSet,
  commitConfigActivation,
  computeResetProviderIds,
  hashMutationSet,
  planConfigActivation,
  prepareConfigActivation,
  type ActivationConsentToggles,
  type NarrowConfigApi,
  type PreparedActivation,
} from "../activation/config-activation.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { buildIsolatedHomePlan, defaultProviderHomeRoot, prepareIsolatedProviderHome } from "../provider/isolated-homes.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { parseSlpProviderId, SLP_PROVIDER_IDS } from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { SlpActivationModule } from "./rpc-handlers.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function configApiFrom(input: Record<string, unknown>): NarrowConfigApi {
  const paseo = input.paseo;
  if (!isRecord(paseo) || !isRecord(paseo.config)) {
    throw new Error("Paseo config API is unavailable in this activation context");
  }
  const config = paseo.config;
  if (typeof config.get !== "function" || typeof config.patch !== "function") {
    throw new Error("Paseo config API does not expose the narrow get/patch activation surface");
  }
  return { config: config as NarrowConfigApi["config"] };
}

function consentFrom(input: Record<string, unknown>): Record<string, unknown> {
  return isRecord(input.consent) ? input.consent : {};
}

function togglesFrom(input: Record<string, unknown>): ActivationConsentToggles {
  const consent = consentFrom(input);
  return {
    writeRoutingConfig: consent.writeRoutingConfig !== false,
    createHomes: consent.createHomes === true,
    enableProviders: consent.enableProviders === true,
  };
}

export type MutationStage =
  | "conflict-refused"
  | "validation-failed"
  | "consent-refused"
  | "homes-failed"
  | "config-patch-failed"
  | "completed";

export interface MutationOutcome {
  stage: MutationStage;
  homesCreated: boolean;
  configPatched: boolean;
}

function mutationOutcome(stage: MutationStage, homesCreated: boolean, configPatched: boolean): MutationOutcome {
  return { stage, homesCreated, configPatched };
}

function refusalStage(prepared: PreparedActivation): MutationStage {
  return prepared.plan.conflicts.length > 0 ? "conflict-refused" : "validation-failed";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

export function createConfigActivationModule(overrides: { homeRoot?: string } = {}): SlpActivationModule {
  const homeRoot = overrides.homeRoot ?? defaultProviderHomeRoot();

  function activationOptions(input: Record<string, unknown>) {
    const consent = consentFrom(input);
    if (consent.copyAuth === true) {
      throw new Error("copy-auth activation is unsupported: slp-room never copies credential material");
    }
    return {
      homeRoot,
      enableBaseCodexClaude: togglesFrom(input).enableProviders,
    };
  }

  function plannedProviderHomes(): string[] {
    const homes: string[] = [];
    for (const providerId of SLP_PROVIDER_IDS) {
      const parsed = parseSlpProviderId(providerId);
      if (parsed === null) continue;
      homes.push(buildIsolatedHomePlan({ family: parsed.family, role: parsed.role, root: homeRoot }).homePath);
    }
    return homes;
  }

  async function createProviderHomes(): Promise<string[]> {
    const homes: string[] = [];
    for (const providerId of SLP_PROVIDER_IDS) {
      const parsed = parseSlpProviderId(providerId);
      if (parsed === null) continue;
      const plan = await prepareIsolatedProviderHome({ family: parsed.family, role: parsed.role, root: homeRoot });
      homes.push(plan.homePath);
    }
    return homes;
  }

  function refusalResult(input: {
    refusalCode: string;
    errors: string[];
    plan: unknown;
    rollback: unknown;
    stage: MutationStage;
  }): Record<string, unknown> {
    return asRecord({
      applied: false,
      noop: false,
      changedProviderIds: [],
      errors: input.errors,
      refusalCode: input.refusalCode,
      plan: input.plan,
      rollback: input.rollback,
      activationScope: "paseo-config-provider-overrides",
      homesCreated: false,
      providerHomes: [],
      credentialsCopied: false,
      mutationOutcome: mutationOutcome(input.stage, false, false),
    });
  }

  return {
    async plan(input) {
      const api = configApiFrom(input);
      const options = activationOptions(input);
      const toggles = togglesFrom(input);
      const current = await api.config.get();
      const plan = planConfigActivation(current.config, options);
      const providerHomes = plannedProviderHomes();
      const resetProviderIds = computeResetProviderIds(current.config, plan, options);
      const mutationSet = canonicalMutationSet({ plan, resetProviderIds, providerHomes, toggles });
      return asRecord({
        ...plan,
        resetProviderIds,
        activationScope: "paseo-config-provider-overrides",
        providerHomeRoot: homeRoot,
        providerHomes,
        credentialsCopied: false,
        consentToggles: toggles,
        planHash: hashMutationSet(mutationSet),
        warnings: [
          "Activation writes only plugin-owned slp-* provider overrides through the Paseo config API; credential material is never copied by this RPC.",
        ],
      });
    },

    async apply(input) {
      const api = configApiFrom(input);
      const options = activationOptions(input);
      const toggles = togglesFrom(input);
      const consent = consentFrom(input);
      const reviewedPlanHash = typeof consent.reviewedPlanHash === "string" ? consent.reviewedPlanHash : null;

      const prepared = await prepareConfigActivation(api, options);
      if (!prepared.ok) {
        return refusalResult({
          refusalCode: prepared.plan.conflicts.length > 0 ? "conflict" : "validation",
          errors: prepared.errors,
          plan: prepared.plan,
          rollback: prepared.rollback,
          stage: refusalStage(prepared),
        });
      }
      if (reviewedPlanHash === null) {
        return refusalResult({
          refusalCode: "consent-required",
          errors: ["activation apply requires consent.reviewedPlanHash from a reviewed slp_activation_plan response"],
          plan: prepared.plan,
          rollback: prepared.rollback,
          stage: "consent-refused",
        });
      }
      if (!toggles.writeRoutingConfig && !toggles.createHomes) {
        return refusalResult({
          refusalCode: "no-mutation-consented",
          errors: ["activation apply has nothing to do: every mutation toggle is off"],
          plan: prepared.plan,
          rollback: prepared.rollback,
          stage: "consent-refused",
        });
      }

      const providerHomes = plannedProviderHomes();
      const mutationSet = canonicalMutationSet({
        plan: prepared.plan,
        resetProviderIds: prepared.resetProviderIds,
        providerHomes,
        toggles,
      });
      const actualHash = hashMutationSet(mutationSet);
      if (actualHash !== reviewedPlanHash) {
        return refusalResult({
          refusalCode: "plan-drift",
          errors: ["the activation plan changed after review; reload the plan and review it again before applying"],
          plan: prepared.plan,
          rollback: prepared.rollback,
          stage: "consent-refused",
        });
      }

      // The plan and patch are fully validated and hash-bound before any mutation.
      // Homes are created before the config patch because empty directories are inert
      // while a dangling provider entry is active; both halves are idempotent so a
      // retry converges.
      let homes: string[] = [];
      let homesCreated = false;
      if (toggles.createHomes) {
        try {
          homes = await createProviderHomes();
          homesCreated = true;
        } catch (error) {
          return asRecord({
            applied: false,
            noop: false,
            changedProviderIds: [],
            errors: [`provider home creation failed: ${errorMessage(error)}`],
            refusalCode: null,
            plan: prepared.plan,
            rollback: prepared.rollback,
            activationScope: "paseo-config-provider-overrides",
            homesCreated: false,
            providerHomes: homes,
            credentialsCopied: false,
            mutationOutcome: mutationOutcome("homes-failed", false, false),
          });
        }
      }

      let configPatched = false;
      if (toggles.writeRoutingConfig) {
        try {
          await commitConfigActivation(api, prepared);
          configPatched = !prepared.noop;
        } catch (error) {
          return asRecord({
            applied: false,
            noop: false,
            changedProviderIds: [],
            errors: [`config patch failed after provider homes were prepared: ${errorMessage(error)}`],
            refusalCode: null,
            plan: prepared.plan,
            rollback: prepared.rollback,
            activationScope: "paseo-config-provider-overrides",
            homesCreated,
            providerHomes: homes,
            credentialsCopied: false,
            mutationOutcome: mutationOutcome("config-patch-failed", homesCreated, false),
          });
        }
      }

      const applied = configPatched || homesCreated;
      return asRecord({
        applied,
        noop: prepared.noop && !homesCreated,
        changedProviderIds: configPatched ? [...prepared.plan.changedProviderIds] : [],
        errors: [],
        refusalCode: null,
        plan: prepared.plan,
        rollback: prepared.rollback,
        activationScope: "paseo-config-provider-overrides",
        homesCreated,
        providerHomes: homes,
        credentialsCopied: false,
        planHash: actualHash,
        mutationOutcome: mutationOutcome("completed", homesCreated, configPatched),
      });
    },
  };
}
