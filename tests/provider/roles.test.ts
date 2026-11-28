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
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { KNOWN_BUILTIN_PASEO_TOOLS, PEER_PASEO_DISABLED_TOOLS, PROVIDER_CATALOG_CAPABILITY_GAPS } from "../../server/provider/catalog.ts";

test("provider matrix covers five roles across four families with exact stable provider ids", () => {
  assert.deepEqual(SLP_PROVIDER_FAMILIES, ["codex", "claude", "devin", "grok"]);
  assert.deepEqual(SLP_ROLES, ["supervisor", "lead", "peer", "watcher", "reviewer"]);
  assert.equal(ROLE_PROVIDER_MATRIX.length, 20);
  assert.equal(SLP_PROVIDER_IDS.length, 20);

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
  });
  // FIX-07 (KI-16g/KI-16k): reviewerForCandidateId was removed — zero production
  // consumers ever existed; the live mechanism is the slp/reviewerFor creation
  // metadata enforced through actors.ts + authority.ts. Pin its absence so the
  // decorative constant cannot silently return.
  assert.equal("reviewerForCandidateId" in AUTHORITY_METADATA_KEYS, false);
});

// CONVERTED (FIX-05 KI-16k): the denial-intent constant was deep-equality pinned
// against a same-file literal while the real enforcement lives in
// server/provider/catalog.ts — decorative data free to drift. The production-
// truth test verifies the machinery implements exactly what the intent claims.
test("peer orchestration denial intent is implemented by the real catalog machinery, not merely declared", () => {
  // The claim: every known builtin Paseo tool is denied to peers.
  for (const tool of KNOWN_BUILTIN_PASEO_TOOLS) {
    assert.equal(PEER_PASEO_DISABLED_TOOLS.includes(tool), true, `builtin tool ${tool} must be denied to peers by the real catalog`);
  }
  // The intent constant cross-references the catalog's own capability gap —
  // the linkage is genuine rather than parallel decoration.
  assert.equal(PEER_ORCHESTRATION_DENIAL_INTENT.denyAllBuiltinPaseoCatalog, true);
  assert.equal(
    PROVIDER_CATALOG_CAPABILITY_GAPS.some((gap) => gap.code === PEER_ORCHESTRATION_DENIAL_INTENT.unresolvedGap),
    true,
    "the intent's declared unresolved gap must exist in the real catalog gap register",
  );
  // The static catalog is non-empty — a vacuous empty-denial pass is impossible.
  assert.ok(KNOWN_BUILTIN_PASEO_TOOLS.length > 20, "non-vacuity: the builtin catalog is substantial");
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
  assert.match(buildRoleSystemPrompt({ role: "reviewer" }), /^# Reviewer - /);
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

  const reviewer = buildRoleSystemPrompt({ role: "reviewer" });
  assert.match(reviewer, /independent Reviewer/i);
  assert.match(reviewer, /exact evidence/i);
  assert.match(reviewer, /never the verdict itself/i);
  assert.match(reviewer, /must not implement fixes/i);
  assert.match(reviewer, /record verdicts/i);
});

test("reviewer role is genuinely spawnable: exact parse, matrix presence, and honest capability semantics", () => {
  for (const family of SLP_PROVIDER_FAMILIES) {
    const parsed = parseSlpProviderId(`slp-${family}-reviewer`);
    assert.deepEqual(parsed, {
      providerId: `slp-${family}-reviewer`,
      family,
      role: "reviewer",
    });
    const entry = ROLE_PROVIDER_MATRIX.find((candidate) => candidate.providerId === `slp-${family}-reviewer`);
    assert.ok(entry !== undefined, `matrix must contain slp-${family}-reviewer`);
    assert.equal(entry.role, "reviewer");
    assert.ok(entry.instructionFragments.length >= 3);
  }

  // Capability honesty (FIX-07): the descriptive flags must match what the
  // enforcement layer actually honors — review accepted, everything else denied.
  const matrixEntry = ROLE_PROVIDER_MATRIX.find((entry) => entry.providerId === "slp-devin-reviewer");
  assert.ok(matrixEntry !== undefined);
  const capabilities = matrixEntry.capabilities;
  assert.equal(capabilities.canReview, true);
  assert.equal(capabilities.canImplement, false);
  assert.equal(capabilities.canRecordVerdict, false);
  assert.equal(capabilities.canSubmitHandoff, false);
  assert.equal(capabilities.canMutateDesk, false);
  assert.equal(capabilities.canEnqueueIntegration, false);
  assert.equal(capabilities.observeOnly, false);
  assert.equal(capabilities.paseoOrchestration, "denied");
});
