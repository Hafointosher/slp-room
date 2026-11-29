import type { ProviderOverride } from "@getpaseo/protocol/provider-config";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  ROLE_PROVIDER_MATRIX,
  type SlpProviderFamily,
  type SlpRole,
} from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { buildIsolatedHomePlan } from "./isolated-homes.ts";

export interface ProviderModelProfile {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  thinkingOptions?: Array<{
    id: string;
    label: string;
    description?: string;
    isDefault?: boolean;
  }>;
}

export interface PaseoToolsPolicyProfile {
  enabled: boolean;
  disabledTools?: string[];
}

export interface SlpProviderProfile extends ProviderOverride {
  extends: "codex" | "claude" | "acp";
  label: string;
  description: string;
  command?: string[];
  env?: Record<string, string>;
  options?: Record<string, unknown>;
  models?: ProviderModelProfile[];
  additionalModels?: ProviderModelProfile[];
  paseoTools: PaseoToolsPolicyProfile;
  enabled: boolean;
}

export interface ProviderCatalogGap {
  code: string;
  capability: "paseo-tool-ceiling" | "provider-registration";
  status: "capability_gap";
  summary: string;
}

const CORE_PASEO_TOOLS = [
  "list_hosts",
  "create_workspace",
  "list_workspaces",
  "archive_workspace",
  "create_agent",
  "send_agent_prompt",
  "get_agent_status",
  "list_agents",
  "cancel_agent",
  "archive_agent",
  "kill_agent",
  "update_agent",
  "rename_workspace",
  "list_workspace_scripts",
  "start_workspace_script",
  "stop_workspace_script",
  "list_terminals",
  "create_terminal",
  "kill_terminal",
  "capture_terminal",
  "send_terminal_keys",
  "create_schedule",
  "subscribe_change_request",
  "unsubscribe_change_request",
  "create_heartbeat",
  "delete_heartbeat",
  "list_schedules",
  "inspect_schedule",
  "pause_schedule",
  "resume_schedule",
  "delete_schedule",
  "update_schedule",
  "schedule_logs",
  "run_schedule_once",
  "list_providers",
  "list_models",
  "list_profiles",
  "inspect_provider",
  "get_agent_activity",
  "set_agent_mode",
  "list_pending_permissions",
  "respond_to_permission",
] as const;

const BROWSER_PASEO_TOOLS = [
  "browser_list_hosts",
  "browser_list_tabs",
  "browser_new_tab",
  "browser_snapshot",
  "browser_click",
  "browser_fill",
  "browser_wait",
  "browser_type",
  "browser_keypress",
  "browser_navigate",
  "browser_screenshot",
  "browser_upload",
  "browser_select",
  "browser_drag",
  "browser_logs",
  "browser_evaluate",
  "browser_scroll",
  "browser_resize",
  "browser_close_tab",
] as const;

export const KNOWN_BUILTIN_PASEO_TOOLS: readonly string[] = Object.freeze([
  ...CORE_PASEO_TOOLS,
  ...BROWSER_PASEO_TOOLS,
]);

export const PEER_PASEO_DISABLED_TOOLS: readonly string[] = Object.freeze([
  ...KNOWN_BUILTIN_PASEO_TOOLS,
]);

export const WATCHER_PASEO_ALLOWED_TOOLS: readonly string[] = Object.freeze([
  "get_agent_activity",
  "get_agent_status",
  "list_agents",
  "list_workspaces",
]);

const WATCHER_DISABLED_TOOLS = KNOWN_BUILTIN_PASEO_TOOLS.filter(
  (tool) => !WATCHER_PASEO_ALLOWED_TOOLS.includes(tool),
);

const LEAD_ALLOWED_TOOLS = new Set([
  "send_agent_prompt",
  "get_agent_status",
  "list_agents",
  "get_agent_activity",
  "list_workspaces",
  "list_providers",
  "list_models",
  "list_profiles",
  "inspect_provider",
  "list_pending_permissions",
  "respond_to_permission",
  // WS4-01: exactly the six bounded wake primitives - create/delete/list/
  // inspect only. pause/resume/update/run/logs remain denied because they
  // mutate or replay opaque platform scheduling state.
  "create_schedule",
  "create_heartbeat",
  "delete_schedule",
  "delete_heartbeat",
  "list_schedules",
  "inspect_schedule",
]);
const LEAD_DISABLED_TOOLS = KNOWN_BUILTIN_PASEO_TOOLS.filter((tool) => !LEAD_ALLOWED_TOOLS.has(tool));

export const PROVIDER_CATALOG_CAPABILITY_GAPS: readonly ProviderCatalogGap[] = Object.freeze([
  {
    code: "peer-tool-ceiling-static-catalog-incomplete",
    capability: "paseo-tool-ceiling",
    status: "capability_gap",
    summary:
      "Peer policy denies the Paseo builtin tools known in the 0.17.4 static catalog, but Paseo has no allowlist or catalog snapshot negotiation; newly added builtin tools require a live probe and catalog review.",
  },
  {
    code: "watcher-read-only-ceiling-static-catalog-incomplete",
    capability: "paseo-tool-ceiling",
    status: "capability_gap",
    summary:
      "Watcher read-only behavior is expressed as broad denials around a small read-only allow outcome; newly added Paseo tools are not covered until reviewed.",
  },
  {
    code: "plugin-acp-registration-shadowed-by-extends-config",
    capability: "provider-registration",
    status: "capability_gap",
    summary:
      "Paseo 0.17.4 shadows a plugin-registered provider when config for the same id uses extends; config catalog entries and plugin-owned ACP registrations must not be activated for the same id without an explicit integration decision.",
  },
]);

function policyForRole(role: SlpRole): PaseoToolsPolicyProfile {
  if (role === "peer" || role === "reviewer") {
    // Reviewer shares the peer ceiling (FIX-07): observe-plus-review authority
    // needs no orchestration — examination happens in the workspace directly.
    return { enabled: true, disabledTools: [...PEER_PASEO_DISABLED_TOOLS] };
  }
  if (role === "watcher") {
    return { enabled: true, disabledTools: [...WATCHER_DISABLED_TOOLS] };
  }
  if (role === "lead" || role === "supervisor") {
    return { enabled: true, disabledTools: [...LEAD_DISABLED_TOOLS] };
  }
  return { enabled: true, disabledTools: [] };
}

function commandFor(family: SlpProviderFamily): string[] | undefined {
  if (family === "devin") return ["devin", "acp"];
  if (family === "grok") return ["grok", "agent", "stdio"];
  return undefined;
}

function displayOption(id: string): string {
  return id[0]!.toUpperCase() + id.slice(1);
}

function modelsFor(
  family: SlpProviderFamily,
  defaults: BuildProviderCatalogOptions["familyModelDefaults"],
): ProviderModelProfile[] | undefined {
  const selected = defaults?.[family];
  if (!selected) {
    return family === "devin"
      ? [
          {
            id: "swe-2-1-medium",
            label: "SWE 2.1 Medium",
            isDefault: true,
            thinkingOptions: [{ id: "max", label: "Max", isDefault: true }],
          },
        ]
      : undefined;
  }
  return [
    {
      id: selected.modelId,
      label: selected.label ?? selected.modelId,
      isDefault: true,
      ...(selected.thinkingOptionId
        ? {
            thinkingOptions: [
              {
                id: selected.thinkingOptionId,
                label: selected.thinkingLabel ?? displayOption(selected.thinkingOptionId),
                isDefault: true,
              },
            ],
          }
        : {}),
    },
  ];
}

export interface SlpFamilyModelDefault {
  modelId: string;
  label?: string | undefined;
  thinkingOptionId?: string | undefined;
  thinkingLabel?: string | undefined;
}

export interface BuildProviderCatalogOptions {
  homeRoot: string;
  platform?: NodeJS.Platform;
  familyModelDefaults?: Partial<Record<SlpProviderFamily, SlpFamilyModelDefault>> | undefined;
}

export function buildSlpProviderCatalog(
  options: BuildProviderCatalogOptions,
): Record<string, SlpProviderProfile> {
  const entries = ROLE_PROVIDER_MATRIX.map((matrixEntry) => {
    const home = buildIsolatedHomePlan({
      family: matrixEntry.family,
      role: matrixEntry.role,
      root: options.homeRoot,
      platform: options.platform ?? process.platform,
    });
    const command = commandFor(matrixEntry.family);
    const profile: SlpProviderProfile = {
      extends: matrixEntry.family === "codex" || matrixEntry.family === "claude" ? matrixEntry.family : "acp",
      label: matrixEntry.label,
      description: `Managed by slp-room. ${matrixEntry.role} role for ${matrixEntry.family}; runtime contract is English-only.`,
      env: { ...home.env },
      paseoTools: policyForRole(matrixEntry.role),
      enabled: true,
      ...(command ? { command } : {}),
      ...(modelsFor(matrixEntry.family, options.familyModelDefaults)
        ? { additionalModels: modelsFor(matrixEntry.family, options.familyModelDefaults)! }
        : {}),
    };
    return [matrixEntry.providerId, profile] as const;
  });
  return Object.fromEntries(entries);
}
