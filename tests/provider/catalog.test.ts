import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { SLP_PROVIDER_IDS } from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  PEER_PASEO_DISABLED_TOOLS,
  PROVIDER_CATALOG_CAPABILITY_GAPS,
  WATCHER_PASEO_ALLOWED_TOOLS,
  buildSlpProviderCatalog,
} from "../../server/provider/catalog.ts";

const homeRoot = "C:\\Users\\Test User\\.paseo-slp\\provider-homes";

test("catalog emits exactly twenty deterministic role provider entries", () => {
  const options = { homeRoot, platform: "win32" } as const;
  const catalog = buildSlpProviderCatalog(options);
  assert.deepEqual(Object.keys(catalog), SLP_PROVIDER_IDS);
  assert.deepEqual(catalog, buildSlpProviderCatalog(options));

  for (const providerId of SLP_PROVIDER_IDS) {
    const entry = catalog[providerId]!;
    assert.equal(entry.enabled, true, providerId);
    assert.match(entry.label, /^SLP (Codex|Claude|Devin|Grok) (Supervisor|Lead|Peer|Watcher|Reviewer)$/);
    assert.match(entry.description, /Managed by slp-room/);
    assert.equal(entry.paseoTools?.enabled, true, providerId);
  }
});

test("Codex and Claude entries extend their native families and carry isolated-home env", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  const codexPeer = catalog["slp-codex-peer"]!;
  const claudeLead = catalog["slp-claude-lead"]!;

  assert.equal(codexPeer.extends, "codex");
  assert.equal(claudeLead.extends, "claude");
  assert.match(codexPeer.env?.CODEX_HOME ?? "", /codex[\\/]peer$/);
  assert.match(claudeLead.env?.CLAUDE_CONFIG_DIR ?? "", /claude[\\/]lead$/);
  assert.equal(codexPeer.command, undefined);
  assert.equal(claudeLead.command, undefined);
});

test("Devin and Grok entries use ACP commands and Devin defaults to SWE 2.1 medium with max thinking", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });

  for (const role of ["supervisor", "lead", "peer", "watcher", "reviewer"] as const) {
    const devin = catalog[`slp-devin-${role}`]!;
    assert.equal(devin.extends, "acp");
    assert.deepEqual(devin.command, ["devin", "acp"]);
    const model = devin.additionalModels?.find((candidate) => candidate.id === "swe-2-1-medium");
    assert.ok(model, `missing SWE model for ${role}`);
    assert.equal(model.isDefault, true);
    assert.deepEqual(model.thinkingOptions, [{ id: "max", label: "Max", isDefault: true }]);
  }

  assert.equal(catalog["slp-grok-peer"]!.extends, "acp");
  assert.deepEqual(catalog["slp-grok-peer"]!.command, ["grok", "agent", "stdio"]);
});

test("selected family model defaults are represented as schema-valid additional models", () => {
  const catalog = buildSlpProviderCatalog({
    homeRoot,
    platform: "win32",
    familyModelDefaults: {
      devin: { modelId: "swe-2-1-high", label: "SWE 2.1 High", thinkingOptionId: "max" },
      grok: { modelId: "grok-code-fast", thinkingOptionId: "high" },
    },
  });

  const devinModel = catalog["slp-devin-peer"]!.additionalModels?.find(
    (model) => model.id === "swe-2-1-high",
  );
  assert.ok(devinModel);
  assert.equal(devinModel.isDefault, true);
  assert.deepEqual(devinModel.thinkingOptions, [{ id: "max", label: "Max", isDefault: true }]);
  assert.equal(
    catalog["slp-devin-peer"]!.additionalModels?.some((model) => model.id === "swe-2-1-medium"),
    false,
  );

  const grokModel = catalog["slp-grok-lead"]!.additionalModels?.find(
    (model) => model.id === "grok-code-fast",
  );
  assert.equal(grokModel?.isDefault, true);
  assert.deepEqual(grokModel?.thinkingOptions, [{ id: "high", label: "High", isDefault: true }]);
});

test("peer policy denies the known builtin orchestration catalog while preserving plugin desk tools by omission", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  const peer = catalog["slp-codex-peer"]!;
  const disabled = peer.paseoTools?.disabledTools ?? [];

  assert.deepEqual(disabled, PEER_PASEO_DISABLED_TOOLS);
  assert.equal(disabled.length, 61, "checked-in Paseo 0.17.4 builtin catalog snapshot has 61 non-speak tools");
  assert.equal(disabled.includes("speak"), false, "speak is exempt from paseoTools policy");
  assert.equal(new Set(disabled).size, disabled.length, "deny list must not duplicate tools");
  for (const tool of [
    "create_agent",
    "send_agent_prompt",
    "kill_agent",
    "cancel_agent",
    "archive_agent",
    "create_workspace",
    "create_schedule",
    "create_terminal",
    "set_agent_mode",
    "respond_to_permission",
    "get_agent_status",
    "list_agents",
    "get_agent_activity",
    "browser_new_tab",
    "browser_evaluate",
  ]) {
    assert.ok(disabled.includes(tool), `missing peer deny ${tool}`);
  }
  assert.equal(disabled.includes("slp_handoff_submit"), false);
  assert.equal(disabled.includes("slp_context_get"), false);

  assert.ok(
    PROVIDER_CATALOG_CAPABILITY_GAPS.some(
      (gap) => gap.code === "peer-tool-ceiling-static-catalog-incomplete",
    ),
  );
});

test("lead and supervisor keep distinct orchestration ceilings", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  const supervisorTools = catalog["slp-codex-supervisor"]!.paseoTools;
  const leadTools = catalog["slp-codex-lead"]!.paseoTools;

  assert.equal(supervisorTools?.enabled, true);
  assert.equal(supervisorTools?.disabledTools?.includes("create_agent"), true);
  assert.equal(supervisorTools?.disabledTools?.includes("kill_agent"), true);
  assert.equal(supervisorTools?.disabledTools?.includes("send_agent_prompt"), false);
  assert.equal(leadTools?.enabled, true);
  assert.equal(leadTools?.disabledTools?.includes("create_agent"), true);
  assert.equal(leadTools?.disabledTools?.includes("send_agent_prompt"), false);
  assert.equal(leadTools?.disabledTools?.includes("kill_agent"), true);
});

test("watcher policy is expressible as a small read-only allow outcome through broad denials", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  const watcher = catalog["slp-codex-watcher"]!;
  const disabled = watcher.paseoTools?.disabledTools ?? [];

  assert.deepEqual(WATCHER_PASEO_ALLOWED_TOOLS, [
    "get_agent_activity",
    "get_agent_status",
    "list_agents",
    "list_workspaces",
  ]);
  for (const allowed of WATCHER_PASEO_ALLOWED_TOOLS) {
    assert.equal(disabled.includes(allowed), false, `${allowed} must remain visible`);
  }
  for (const denied of [
    "create_agent",
    "send_agent_prompt",
    "create_terminal",
    "capture_terminal",
    "browser_click",
    "browser_new_tab",
    "respond_to_permission",
  ]) {
    assert.ok(disabled.includes(denied), `watcher must not receive ${denied}`);
  }
});

test("catalog env overlays contain no credential material and expose unresolved static-policy gaps", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  for (const entry of Object.values(catalog)) {
    for (const key of Object.keys(entry.env ?? {})) {
      assert.doesNotMatch(key, /(KEY|TOKEN|SECRET|PASSWORD)/i);
    }
  }

  assert.deepEqual(
    PROVIDER_CATALOG_CAPABILITY_GAPS.map((gap) => gap.code).sort(),
    [
      "peer-tool-ceiling-static-catalog-incomplete",
      "plugin-acp-registration-shadowed-by-extends-config",
      "watcher-read-only-ceiling-static-catalog-incomplete",
    ].sort(),
  );
});

// ---------------------------------------------------------------------------
// SLP-WS4-01: exactly six bounded wake primitives for Lead/Supervisor only
// ---------------------------------------------------------------------------

test("WS4-01: lead and supervisor admit exactly the six bounded wake primitives - no more", () => {
  const catalog = buildSlpProviderCatalog({ homeRoot, platform: "win32" });
  const granted = ["create_schedule", "create_heartbeat", "delete_schedule", "delete_heartbeat", "list_schedules", "inspect_schedule"];
  const excluded = ["pause_schedule", "resume_schedule", "update_schedule", "schedule_logs", "run_schedule_once"];
  for (const role of ["supervisor", "lead"] as const) {
    const disabled = catalog["slp-codex-" + role]!.paseoTools?.disabledTools ?? [];
    for (const tool of granted) {
      assert.equal(disabled.includes(tool), false, role + " must admit " + tool);
    }
    for (const tool of excluded) {
      assert.equal(disabled.includes(tool), true, role + " must NOT admit " + tool);
    }
  }
  for (const role of ["peer", "reviewer", "watcher"] as const) {
    const disabled = catalog["slp-codex-" + role]!.paseoTools?.disabledTools ?? [];
    for (const tool of [...granted, ...excluded]) {
      assert.equal(disabled.includes(tool), true, role + " must keep zero scheduling authority over " + tool);
    }
  }
});
