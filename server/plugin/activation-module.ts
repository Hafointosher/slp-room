// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  applyConfigActivation,
  planConfigActivation,
  type NarrowConfigApi,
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

function activationOptions(input: Record<string, unknown>) {
  const consent = consentFrom(input);
  if (consent.copyAuth === true) {
    throw new Error("copy-auth activation is unsupported: slp-room never copies credential material");
  }
  return {
    homeRoot: defaultProviderHomeRoot(),
    enableBaseCodexClaude: consent.enableProviders === true,
  };
}


async function createProviderHomesWhenConsented(input: Record<string, unknown>): Promise<{ created: boolean; homes: string[] }> {
  if (consentFrom(input).createHomes !== true) {
    return { created: false, homes: [] };
  }
  const root = defaultProviderHomeRoot();
  const homes: string[] = [];
  for (const providerId of SLP_PROVIDER_IDS) {
    const parsed = parseSlpProviderId(providerId);
    if (parsed === null) continue;
    const plan = await prepareIsolatedProviderHome({ family: parsed.family, role: parsed.role, root });
    homes.push(plan.homePath);
  }
  return { created: true, homes };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

export function createConfigActivationModule(): SlpActivationModule {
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
                : buildIsolatedHomePlan({ family: parsed.family, role: parsed.role, root: defaultProviderHomeRoot() }).homePath;
            }),
          }
        : { created: false, homes: [] };
      return asRecord({
        ...plan,
        activationScope: "paseo-config-provider-overrides",
        providerHomeRoot: defaultProviderHomeRoot(),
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
      const homes = await createProviderHomesWhenConsented(input);
      const result = await applyConfigActivation(api, activationOptions(input));
      return asRecord({
        ...result,
        activationScope: "paseo-config-provider-overrides",
        homesCreated: homes.created,
        providerHomes: homes.homes,
        credentialsCopied: false,
      });
    },
  };
}
