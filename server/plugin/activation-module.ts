// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  commitConfigActivation,
  planConfigActivation,
  prepareConfigActivation,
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

export type MutationStage =
  | "conflict-refused"
  | "validation-failed"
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

export function createConfigActivationModule(overrides: { homeRoot?: string } = {}): SlpActivationModule {
  const homeRoot = overrides.homeRoot ?? defaultProviderHomeRoot();

  function activationOptions(input: Record<string, unknown>) {
    const consent = consentFrom(input);
    if (consent.copyAuth === true) {
      throw new Error("copy-auth activation is unsupported: slp-room never copies credential material");
    }
    return {
      homeRoot,
      enableBaseCodexClaude: consent.enableProviders === true,
    };
  }

  async function createProviderHomes(): Promise<{ created: boolean; homes: string[] }> {
    const homes: string[] = [];
    for (const providerId of SLP_PROVIDER_IDS) {
      const parsed = parseSlpProviderId(providerId);
      if (parsed === null) continue;
      const plan = await prepareIsolatedProviderHome({ family: parsed.family, role: parsed.role, root: homeRoot });
      homes.push(plan.homePath);
    }
    return { created: true, homes };
  }

  function asRecord(value: unknown): Record<string, unknown> {
    return value as Record<string, unknown>;
  }

  return {
    async plan(input) {
      const api = configApiFrom(input);
      const current = await api.config.get();
      const plan = planConfigActivation(current.config, activationOptions(input));
      const homePlan = consentFrom(input).createHomes === true
        ? {
            created: true,
            homes: SLP_PROVIDER_IDS.map((providerId) => {
              const parsed = parseSlpProviderId(providerId);
              return parsed === null
                ? providerId
                : buildIsolatedHomePlan({ family: parsed.family, role: parsed.role, root: homeRoot }).homePath;
            }),
          }
        : { created: false, homes: [] };
      return asRecord({
        ...plan,
        activationScope: "paseo-config-provider-overrides",
        providerHomeRoot: homeRoot,
        homesCreated: homePlan.created,
        providerHomes: homePlan.homes,
        credentialsCopied: false,
        warnings: [
          "Activation writes only plugin-owned slp-* provider overrides through the Paseo config API; credential material is never copied by this RPC.",
        ],
      });
    },

    async apply(input) {
      const api = configApiFrom(input);
      const options = activationOptions(input);
      const prepared = await prepareConfigActivation(api, options);
      if (!prepared.ok) {
        return asRecord({
          applied: false,
          noop: false,
          changedProviderIds: [],
          errors: prepared.errors,
          plan: prepared.plan,
          rollback: prepared.rollback,
          activationScope: "paseo-config-provider-overrides",
          homesCreated: false,
          providerHomes: [],
          credentialsCopied: false,
          mutationOutcome: mutationOutcome(refusalStage(prepared), false, false),
        });
      }

      // The plan and patch are fully validated before any mutation. Homes are created
      // before the config patch because empty directories are inert while a dangling
      // provider entry is active; both halves are idempotent so a retry converges.
      let homes: string[] = [];
      let homesCreated = false;
      if (consentFrom(input).createHomes === true) {
        try {
          const created = await createProviderHomes();
          homes = created.homes;
          homesCreated = created.created;
        } catch (error) {
          return asRecord({
            applied: false,
            noop: false,
            changedProviderIds: [],
            errors: [`provider home creation failed: ${errorMessage(error)}`],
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

      try {
        await commitConfigActivation(api, prepared);
      } catch (error) {
        return asRecord({
          applied: false,
          noop: false,
          changedProviderIds: [],
          errors: [`config patch failed after provider homes were prepared: ${errorMessage(error)}`],
          plan: prepared.plan,
          rollback: prepared.rollback,
          activationScope: "paseo-config-provider-overrides",
          homesCreated,
          providerHomes: homes,
          credentialsCopied: false,
          mutationOutcome: mutationOutcome("config-patch-failed", homesCreated, false),
        });
      }

      return asRecord({
        applied: !prepared.noop,
        noop: prepared.noop,
        changedProviderIds: prepared.noop ? [] : [...prepared.plan.changedProviderIds],
        errors: [],
        plan: prepared.plan,
        rollback: prepared.rollback,
        activationScope: "paseo-config-provider-overrides",
        homesCreated,
        providerHomes: homes,
        credentialsCopied: false,
        mutationOutcome: mutationOutcome("completed", homesCreated, !prepared.noop),
      });
    },
  };
}
