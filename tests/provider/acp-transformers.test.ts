import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  buildSlpAcpSessionOpenMetadata,
  createSlpAcpTransformer,
} from "../../server/provider/acp-transformers.ts";

const prompt = "SLP ROLE TOKEN\nFollow the workspace protocol and report evidence in English.";

test("Grok metadata carries rules and systemPromptOverride without touching _paseo", () => {
  const built = buildSlpAcpSessionOpenMetadata({
    family: "grok",
    role: "peer",
    systemPrompt: prompt,
  });

  assert.deepEqual(built.metadata.rules, [prompt]);
  assert.equal(built.metadata.systemPromptOverride, prompt);
  assert.equal(Object.hasOwn(built.metadata, "_paseo"), false);
  assert.deepEqual(
    built.capabilityGaps.map((gap) => gap.code),
    ["grok-system-prompt-metadata-unverified"],
  );

  const hostMetadata = {
    _paseo: {
      systemPrompt: prompt,
      providerOptions: { nested: true },
      persist: true,
    },
  };
  const shallowMerged = { ...hostMetadata, ...built.metadata };
  assert.deepEqual(shallowMerged._paseo, hostMetadata._paseo);
});

test("Devin metadata forwards best-effort system prompt fields and encodes uncertainty", () => {
  const built = buildSlpAcpSessionOpenMetadata({
    family: "devin",
    role: "lead",
    systemPrompt: prompt,
  });

  assert.deepEqual(built.metadata.rules, [prompt]);
  assert.equal(built.metadata.systemPrompt, prompt);
  assert.equal(built.metadata.system_prompt, prompt);
  assert.equal(Object.hasOwn(built.metadata, "_paseo"), false);
  assert.deepEqual(
    built.capabilityGaps.map((gap) => gap.code),
    ["devin-system-prompt-metadata-unverified"],
  );
});

test("metadata construction omits prompt fields cleanly when Paseo supplied no system prompt", () => {
  const built = buildSlpAcpSessionOpenMetadata({
    family: "grok",
    role: "watcher",
    systemPrompt: undefined,
  });

  assert.equal(Object.hasOwn(built.metadata, "systemPromptOverride"), false);
  assert.deepEqual(built.metadata.rules, []);
  assert.equal(Object.hasOwn(built.metadata, "_paseo"), false);
});

test("transformer sessionOpen reads the Paseo systemPrompt and returns fresh metadata objects", () => {
  const transformer = createSlpAcpTransformer({ family: "grok", role: "peer" });
  const first = transformer.sessionOpen?.({ systemPrompt: prompt, agentMetadata: null });
  const second = transformer.sessionOpen?.({ systemPrompt: prompt, agentMetadata: null });

  assert.equal(first?.metadata?.systemPromptOverride, prompt);
  assert.notEqual(first?.metadata, second?.metadata);
  assert.notEqual(first?.metadata?.rules, second?.metadata?.rules);

  const before = JSON.stringify(prompt);
  assert.equal(JSON.stringify(prompt), before);
});

test("transformer exposes capability gap metadata without requiring an ACP process", () => {
  const devin = createSlpAcpTransformer({ family: "devin", role: "supervisor" });
  assert.deepEqual(devin.slpCapabilityGaps?.map((gap) => gap.code), [
    "devin-system-prompt-metadata-unverified",
  ]);
  const grok = createSlpAcpTransformer({ family: "grok", role: "watcher" });
  assert.deepEqual(grok.slpCapabilityGaps?.map((gap) => gap.code), [
    "grok-system-prompt-metadata-unverified",
  ]);
});
