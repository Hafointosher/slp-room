import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { createConfigActivationModule } from "../../server/plugin/activation-module.ts";

function fakeConfigApi(initialProviders: Record<string, unknown> = {}) {
  const current = { version: 1, providers: initialProviders };
  const patchCalls: unknown[] = [];
  return {
    patchCalls,
    paseo: {
      config: {
        async get() {
          return { requestId: "get", config: current };
        },
        async patch(patch: unknown) {
          patchCalls.push(structuredClone(patch));
          return { requestId: "patch", config: current };
        },
      },
    },
  };
}

test("config activation module plans only bounded provider overrides without credential copying or home creation", async () => {
  const { paseo } = fakeConfigApi({ "user-custom": { extends: "claude", env: { TOKEN: "sentinel" } } });
  const activation = createConfigActivationModule();

  const plan = await activation.plan({ paseo });

  assert.equal(plan.activationScope, "paseo-config-provider-overrides");
  assert.equal(plan.credentialsCopied, false);
  assert.equal(plan.homesCreated, false);
  const patch = plan.patch as { providers: Record<string, unknown> };
  assert.equal(Object.keys(patch.providers).length, 16);
  assert.equal(patch.providers["user-custom"], undefined);
  assert.equal(patch.providers.codex, undefined);
  assert.equal(patch.providers.claude, undefined);
});

test("config activation apply uses the narrow host config patch and copy-auth is refused before mutation", async () => {
  const { paseo, patchCalls } = fakeConfigApi();
  const activation = createConfigActivationModule();

  const applied = await activation.apply({ paseo });
  assert.equal(applied.applied, true);
  assert.equal(patchCalls.length, 1);
  assert.equal(applied.credentialsCopied, false);

  const beforeCopyAuth = patchCalls.length;
  await assert.rejects(
    async () => await activation.apply({ paseo, consent: { copyAuth: true } }),
    /never copies credential material/,
  );
  assert.equal(patchCalls.length, beforeCopyAuth);
});
