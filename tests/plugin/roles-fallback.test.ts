import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { instructionFragmentsForRole, parseSlpProviderId, SLP_SCHEMA_VERSION } from "../../server/plugin/roles-fallback.ts";

test("parseSlpProviderId parses exact role provider ids and provider/model shorthand", () => {
  assert.deepEqual(parseSlpProviderId("slp-codex-lead"), {
    providerId: "slp-codex-lead",
    providerFamily: "codex",
    role: "lead",
  });
  assert.deepEqual(parseSlpProviderId("slp-claude-peer/claude-sonnet-5-5"), {
    providerId: "slp-claude-peer",
    providerFamily: "claude",
    role: "peer",
  });
  assert.equal(parseSlpProviderId("slp-devin-supervisor")?.providerFamily, "devin");
  assert.equal(parseSlpProviderId("slp-grok-watcher")?.providerFamily, "grok");
});

test("parseSlpProviderId rejects unrelated and malformed provider ids conservatively", () => {
  for (const provider of [
    "codex",
    "slp-codex",
    "slp-codex-chief",
    "slp-unknown-lead",
    "slp-codex-lead-extra",
    "SLP-CODEX-LEAD",
    "",
  ]) {
    assert.equal(parseSlpProviderId(provider), null, provider);
  }
});

test("role instruction fragments are bounded, English, and role-specific", () => {
  assert.equal(SLP_SCHEMA_VERSION, 1);
  for (const role of ["supervisor", "lead", "peer", "watcher", "reviewer"] as const) {
    const fragments = instructionFragmentsForRole(role);
    assert.equal(fragments.length >= 2, true, role);
    assert.equal(fragments.every((fragment) => fragment.length > 20 && fragment.length < 4_000), true, role);
    assert.equal(fragments.every((fragment) => !/[ắầấđềệơườư]/i.test(fragment)), true, `${role} must stay English-only`);
  }
  assert.match(instructionFragmentsForRole("peer").join("\n"), /Do not spawn or manage agents/);
  assert.match(instructionFragmentsForRole("peer").join("\n"), /orchestration tools/);
  assert.match(instructionFragmentsForRole("lead").join("\n"), /Own framing, decomposition, routing, ownership/);
  assert.match(instructionFragmentsForRole("watcher").join("\n"), /Observe and report only/);
});
