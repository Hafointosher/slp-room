import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { SLP_ROLES } from "../../shared/roles.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  buildSlpAcpProviderOptions,
  createSlpAcpProviderRegistration,
  createSlpAcpProviderRegistrations,
  registerSlpAcpProviders,
} from "../../server/provider/registrations.ts";

test("ACP provider options are pure deterministic launch configuration", () => {
  const devin = buildSlpAcpProviderOptions({ family: "devin", role: "peer" });
  assert.equal(devin.id, "slp-devin-peer");
  assert.equal(devin.label, "SLP Devin Peer");
  assert.deepEqual(devin.command, ["devin", "acp"]);
  assert.equal(devin.transformers?.length, 1);

  const grok = buildSlpAcpProviderOptions({ family: "grok", role: "watcher" });
  assert.equal(grok.id, "slp-grok-watcher");
  assert.equal(grok.label, "SLP Grok Watcher");
  assert.deepEqual(grok.command, ["grok", "agent", "stdio"]);
  assert.equal(grok.transformers?.length, 1);
  assert.deepEqual(buildSlpAcpProviderOptions({ family: "grok", role: "watcher" }), grok);
});

test("runAcpProvider registration construction is configuration-only and launches nothing", () => {
  const registration = createSlpAcpProviderRegistration({ family: "devin", role: "lead" });
  assert.equal(registration.id, "slp-devin-lead");
  assert.equal(registration.label, "SLP Devin Lead");
  assert.deepEqual(registration.command, ["devin", "acp"]);
  assert.equal(registration.launchWrap, undefined);
  assert.equal(typeof registration.connect, "function");
});

test("registration set covers Devin and Grok roles only, never Codex or Claude", () => {
  const registrations = createSlpAcpProviderRegistrations();
  assert.equal(registrations.length, 10);
  assert.deepEqual(
    registrations.map((registration) => registration.id),
    ["devin", "grok"].flatMap((family) => SLP_ROLES.map((role) => `slp-${family}-${role}`)),
  );
  assert.equal(registrations.some((registration) => registration.id.includes("codex")), false);
  assert.equal(registrations.some((registration) => registration.id.includes("claude")), false);
});

test("registerSlpAcpProviders calls only the injected registrar and can be tested without Paseo", () => {
  const registered: Array<{ id: string }> = [];
  registerSlpAcpProviders({
    registerProvider(provider: { id: string }) {
      registered.push(provider);
    },
  });
  assert.equal(registered.length, 10);
  assert.equal(registered[0]?.id, "slp-devin-supervisor");
  assert.equal(registered.at(-1)?.id, "slp-grok-reviewer");
});
