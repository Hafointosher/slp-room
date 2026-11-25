import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  AUTHORITY_METADATA_KEYS,
  PEER_ORCHESTRATION_DENIAL_INTENT,
  ROLE_PROVIDER_MATRIX,
  SLP_PROVIDER_FAMILIES,
  SLP_PROVIDER_IDS,
  SLP_ROLES,
  buildRoleSystemPrompt,
  buildRoleSystemPromptFragments,
  parseSlpProviderId,
  resolveSlpProvider,
} from "../../shared/roles.ts";

test("provider matrix covers four roles across four families with exact stable provider ids", () => {
  assert.deepEqual(SLP_PROVIDER_FAMILIES, ["codex", "claude", "devin", "grok"]);
  assert.deepEqual(SLP_ROLES, ["supervisor", "lead", "peer", "watcher"]);
  assert.equal(ROLE_PROVIDER_MATRIX.length, 16);
  assert.equal(SLP_PROVIDER_IDS.length, 16);

  const expectedIds = SLP_PROVIDER_FAMILIES.flatMap((family) =>
    SLP_ROLES.map((role) => `slp-${family}-${role}`),
  );
  assert.deepEqual(SLP_PROVIDER_IDS, expectedIds);
  assert.deepEqual(
    ROLE_PROVIDER_MATRIX.map((entry) => entry.providerId),
    expectedIds,
  );

  for (const entry of ROLE_PROVIDER_MATRIX) {
    assert.equal(entry.providerId, `slp-${entry.family}-${entry.role}`);
    assert.equal(entry.authority.metadataKeys, AUTHORITY_METADATA_KEYS);
    assert.ok(entry.instructionFragments.length >= 3);
  }
});

test("provider id parsing resolves exact role and family and rejects lookalikes", () => {
  assert.deepEqual(parseSlpProviderId("slp-devin-peer"), {
    providerId: "slp-devin-peer",
    family: "devin",
    role: "peer",
  });
  assert.equal(resolveSlpProvider("slp-claude-watcher")?.family, "claude");
  assert.equal(resolveSlpProvider("slp-claude-watcher")?.role, "watcher");

  for (const invalid of [
    "slp-codex",
    "slp-codex-peer-extra",
    "slp-codex_reviewer",
    "SLP-codex-peer",
    "slp-openai-peer",
    "codex-peer",
    "slp--peer",
    "",
  ]) {
    assert.equal(parseSlpProviderId(invalid), null, invalid);
    assert.equal(resolveSlpProvider(invalid), undefined, invalid);
  }
});

test("authority metadata keys use the slp-room namespace object with stable structured fields", () => {
  assert.deepEqual(AUTHORITY_METADATA_KEYS, {
    namespace: "slp-room",
    roomId: "roomId",
    role: "role",
    family: "family",
    providerId: "providerId",
    assignmentId: "assignmentId",
    parentLeadId: "parentLeadId",
    homeId: "homeId",
    protocolHash: "protocolHash",
    capabilityProfileVersion: "capabilityProfileVersion",
    reviewerForCandidateId: "reviewerForCandidateId",
  });
});

test("role capabilities encode the authority boundary instead of relying on prompt text", () => {
  const supervisor = resolveSlpProvider("slp-codex-supervisor")!.capabilities;
  const lead = resolveSlpProvider("slp-codex-lead")!.capabilities;
  const peer = resolveSlpProvider("slp-codex-peer")!.capabilities;
  const watcher = resolveSlpProvider("slp-codex-watcher")!.capabilities;

  assert.equal(supervisor.canCreateLeads, true);
  assert.equal(supervisor.canCreateAgents, false);
  assert.equal(supervisor.canRecordVerdict, false);
  assert.equal(lead.canAssignPeers, true);
  assert.equal(lead.canCreateAgents, false);
  assert.equal(lead.canRecordVerdict, true);
  assert.equal(lead.canEnqueueIntegration, true);
  assert.equal(peer.canImplement, true);
  assert.equal(peer.canSubmitHandoff, true);
  assert.equal(peer.canCreateAgents, false);
  assert.equal(peer.canRecordVerdict, false);
  assert.equal(watcher.observeOnly, true);
  assert.equal(watcher.canImplement, false);
  assert.equal(watcher.canMutateDesk, false);
});

test("peer orchestration denial intent keeps plugin desk tools while denying the builtin catalog", () => {
  assert.deepEqual(PEER_ORCHESTRATION_DENIAL_INTENT, {
    enabled: true,
    denyAllBuiltinPaseoCatalog: true,
    keepPluginDeskTools: true,
    completeness: "best-effort-static-catalog",
    unresolvedGap: "peer-tool-ceiling-static-catalog-incomplete",
  });
});

test("role prompt fragments are compact, distinct, ASCII-only English runtime contracts", () => {
  for (const role of SLP_ROLES) {
    const fragments = buildRoleSystemPromptFragments({
      role,
      family: "devin",
      roomId: "room with spaces",
      assignmentId: role === "peer" ? "assignment-1" : undefined,
      workspaceProtocolPath: ".paseo-slp/workspace-protocol.md",
    });
    assert.ok(fragments.length >= 3);
    const text = fragments.map((fragment) => fragment.text).join("\n\n");
    assert.ok(text.length > 300, `${role} prompt is real rather than a placeholder`);
    assert.ok(text.length < 16 * 1024, `${role} prompt stays under the shared contract budget`);
    assert.match(text, /^[\x00-\x7F]*$/, `${role} prompt must remain ASCII English`);
    assert.match(text, /workspace protocol/i);
    assert.match(text, /English/i);
    assert.doesNotMatch(text, /tieng|Vietnamese|Vietnam/i);
  }

  assert.match(buildRoleSystemPrompt({ role: "supervisor" }), /^# Supervisor - /);
  assert.match(buildRoleSystemPrompt({ role: "lead" }), /^# Lead - /);
  assert.match(buildRoleSystemPrompt({ role: "peer" }), /^# Peer - /);
  assert.match(buildRoleSystemPrompt({ role: "watcher" }), /^# Watcher - /);
});

test("role system prompts carry role-specific authority and evidence duties", () => {
  const supervisor = buildRoleSystemPrompt({ role: "supervisor" });
  const lead = buildRoleSystemPrompt({ role: "lead" });
  const peer = buildRoleSystemPrompt({
    role: "peer",
    workspaceProtocolText: "Repo tactics: run npm test before handoff.",
  });
  const watcher = buildRoleSystemPrompt({ role: "watcher" });

  assert.match(supervisor, /intervene/i);
  assert.match(supervisor, /do not accept work/i);
  assert.match(lead, /acceptance/i);
  assert.match(lead, /exact candidate/i);
  assert.match(peer, /handoff/i);
  assert.match(peer, /evidence/i);
  assert.match(peer, /REOPEN_REQUEST/);
  assert.match(peer, /DEPENDENCY_REQUEST/);
  assert.match(peer, /BLOCKED/);
  assert.match(peer, /Repo tactics: run npm test before handoff\./);
  assert.match(watcher, /observe and report only/i);
  assert.match(watcher, /never implement/i);
  assert.match(watcher, /cursor past unread or failed evidence/i);
  assert.match(watcher, /exactly one JSON object/i);
});
