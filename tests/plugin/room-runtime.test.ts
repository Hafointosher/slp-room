import assert from "node:assert/strict";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { PaseoAgentLauncher, type PaseoRoomApi } from "../../server/plugin/room-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { postureForRole, type LaunchRequest } from "../../server/room/orchestrator.ts";

// WS6-02 launcher pins: the creation-time posture wire. Spike evidence row R6
// (tests/activation/permission-spike-evidence.md) proved config.modeId at
// creation reaches the provider verbatim; these pins lock the adapter that
// puts it there.

interface CapturedCreate {
  readonly options: Record<string, unknown>;
}

function fakePaseo(agentId = "agent-1"): { paseo: PaseoRoomApi; captured: CapturedCreate[] } {
  const captured: CapturedCreate[] = [];
  const paseo = {
    workspaces: {
      ref(workspaceId: string) {
        return {
          agents: {
            async create(options: Record<string, unknown>) {
              captured.push({ options: structuredClone(options) });
              return { id: agentId };
            },
          },
        };
      },
    },
    agents: {
      ref() {
        return {
          async refresh() {
            return null;
          },
        };
      },
    },
  } as unknown as PaseoRoomApi;
  return { paseo, captured };
}

function launchRequest(overrides: Partial<LaunchRequest> = {}): LaunchRequest {
  return {
    workspaceId: "ws-1",
    cwd: "C:/Users/Test User/demo repo",
    provider: "slp-devin-lead",
    model: "swe-2-1-medium",
    thinkingOption: "max",
    title: "Lead",
    prompt: "prompt",
    metadata: { "slp/role": "lead" },
    labels: ["slp"],
    posture: postureForRole("lead"),
    ...overrides,
  };
}

test("launch wires the resolved posture modeId into the creation config verbatim", async () => {
  const { paseo, captured } = fakePaseo();
  const launcher = new PaseoAgentLauncher(paseo);
  await launcher.launch(launchRequest({ posture: postureForRole("lead") }));
  assert.equal(captured.length, 1);
  const config = captured[0]!.options.config as Record<string, unknown>;
  assert.equal(config.modeId, "smart", "working-seat posture reaches the daemon as config.modeId at creation");
});

test("launch wires the read-only posture for oversight roles — ask, never bypass", async () => {
  const { paseo, captured } = fakePaseo();
  const launcher = new PaseoAgentLauncher(paseo);
  await launcher.launch(launchRequest({ posture: postureForRole("watcher") }));
  const config = captured[0]!.options.config as Record<string, unknown>;
  assert.equal(config.modeId, "ask");
  assert.notEqual(config.modeId, "bypass");
});

test("creation config keeps provider composite and thinking option alongside the posture", async () => {
  const { paseo, captured } = fakePaseo();
  const launcher = new PaseoAgentLauncher(paseo);
  await launcher.launch(launchRequest());
  const config = captured[0]!.options.config as Record<string, unknown>;
  assert.equal(config.provider, "slp-devin-lead/swe-2-1-medium");
  assert.equal(config.thinkingOptionId, "max");
});

test("posture wiring does not disturb the existing pass-through surface", async () => {
  const { paseo, captured } = fakePaseo();
  const launcher = new PaseoAgentLauncher(paseo);
  await launcher.launch(
    launchRequest({
      parentAgentId: "parent-1",
      env: { KEEP: "yes" },
      metadata: { "slp/role": "lead", extra: "kept" },
      labels: ["slp", "slp-role-lead"],
    }),
  );
  const options = captured[0]!.options;
  assert.equal(options.parent, "parent-1");
  assert.deepEqual(options.env, { KEEP: "yes" });
  assert.deepEqual(options.metadata, { "slp/role": "lead", extra: "kept" });
  assert.deepEqual(options.labels, { slp: "true", "slp-role-lead": "true" });
  assert.equal(options.title, "Lead");
  assert.equal(options.prompt, "prompt");
});

test("launch still refuses a handle without an id", async () => {
  const { paseo } = fakePaseo("");
  const launcher = new PaseoAgentLauncher(paseo);
  await assert.rejects(() => launcher.launch(launchRequest()), /without an id/);
});
