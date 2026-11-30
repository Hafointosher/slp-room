import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { defineAgentTool, type PluginHookAgent, type PluginSessionOpenRequest } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  permissionAfterDoorbellInput,
  permissionBeforeDoorbellInput,
  transformAgentCreateRequest,
  transformAgentOpenRequest,
  turnAfterDoorbellInput,
} from "../../server/plugin/hooks.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { makeMsClock } from "./test-helpers.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { RoomAttentionService } from "../../server/room/attention-service.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { FakeHumanInbox, FakePromptSender } from "../room/test-helpers.ts";

const noopTool = defineAgentTool({
  name: "slp_probe_echo",
  description: "test probe",
  input: z.strictObject({}),
  execute: () => ({ structuredContent: { ok: true }, isError: false }),
});

function openRequest(overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  return {
    agentId: "agent-1",
    workspaceId: "workspace-1",
    provider: "slp-codex-peer",
    cwd: "C:\\Users\\Test User\\demo repo",
    reason: "create",
    purpose: "interactive",
    title: "Peer",
    background: false,
    labels: { "existing/label": "yes" },
    metadata: { "unrelated/value": { preserved: true } },
    appendSystemPrompt: ["existing instruction"],
    tools: [],
    env: { EXISTING_ENV: "1" },
    mcpServers: { existing: { type: "http", url: "https://example.invalid/mcp" } },
    ...overrides,
  } as PluginSessionOpenRequest;
}

function hookAgent(overrides: Partial<PluginHookAgent> = {}): PluginHookAgent {
  return {
    id: "agent-1",
    workspaceId: "workspace-1",
    parentAgentId: null,
    provider: "slp-codex-peer",
    cwd: "C:\\Users\\Test User\\demo repo",
    title: "Peer",
    background: false,
    metadata: {},
    ...overrides,
  };
}

test("agent.create.before injects trusted SLP metadata without touching cwd, workspace, config, env, or unrelated metadata", () => {
  const config = {
    provider: "slp-claude-lead",
    cwd: "C:\\Users\\Test User\\demo repo",
    model: "claude-sonnet-5-5",
    providerOptions: { preserve: true },
  };
  const env = { KEEP: "yes" };
  const metadata = { "unrelated/value": { preserved: true }, "slp/role": "peer" };
  const request = { config, env, metadata, workspaceId: "workspace-1" };

  const result = transformAgentCreateRequest(request);

  assert.notEqual(result, request);
  assert.equal(result.config, config, "config object is preserved rather than rewritten");
  assert.equal(result.env, env, "env object is preserved");
  assert.equal(result.workspaceId, "workspace-1");
  assert.deepEqual(result.metadata, {
    "unrelated/value": { preserved: true },
    "slp/role": "lead",
    "slp/providerFamily": "claude",
    "slp/schemaVersion": 1,
  });
  assert.deepEqual(metadata, { "unrelated/value": { preserved: true }, "slp/role": "peer" }, "input metadata is not mutated");
});

test("agent.create.before leaves unrelated and malformed providers unchanged", () => {
  const unrelated = { config: { provider: "codex", cwd: "C:\\repo" }, workspaceId: null };
  assert.equal(transformAgentCreateRequest(unrelated), unrelated);

  const malformed = { config: { provider: "slp-codex-chief", cwd: "C:\\repo" }, workspaceId: null };
  assert.equal(transformAgentCreateRequest(malformed), malformed);
});

test("agent.open.before appends role instructions and desk tools while preserving launch fields", () => {
  const request = openRequest();
  const result = transformAgentOpenRequest(request, [noopTool]);

  assert.notEqual(result, request);
  assert.equal(result.agentId, request.agentId);
  assert.equal(result.workspaceId, request.workspaceId);
  assert.equal(result.cwd, request.cwd);
  assert.equal(result.labels, request.labels, "readonly labels object is preserved");
  assert.equal(result.metadata, request.metadata, "readonly metadata object is preserved");
  assert.equal(result.env, request.env, "existing env object is preserved when no env change is needed");
  assert.equal(result.mcpServers, request.mcpServers, "existing MCP server map is preserved");
  assert.deepEqual(result.appendSystemPrompt?.slice(0, 1), ["existing instruction"]);
  assert.match((result.appendSystemPrompt ?? []).join("\n"), /Do not spawn or manage agents/);
  assert.deepEqual(result.tools.map((tool) => tool.name), ["slp_probe_echo"]);
});

test("agent.open.before does not duplicate instructions or tools on refresh", () => {
  const first = transformAgentOpenRequest(openRequest(), [noopTool]);
  const second = transformAgentOpenRequest(first, [noopTool]);

  assert.deepEqual(second.tools.map((tool) => tool.name), ["slp_probe_echo"]);
  const promptLines = second.appendSystemPrompt ?? [];
  assert.equal(new Set(promptLines).size, promptLines.length);
});

test("agent.open.before leaves unrelated providers unchanged", () => {
  const request = openRequest({ provider: "codex" });
  assert.equal(transformAgentOpenRequest(request, [noopTool]), request);
});

test("turn and permission hooks normalize only SLP room events into doorbell inputs", () => {
  const agent = hookAgent();
  const turn = turnAfterDoorbellInput({
    agent,
    turnId: "turn-1",
    outcome: { kind: "failed", error: { message: "provider exploded", code: "E_TEST" } },
  });
  assert.equal(turn?.event, "agent.turn.failed");
  assert.equal(turn?.workspaceId, "workspace-1");
  assert.equal(turn?.agentId, "agent-1");
  assert.deepEqual(turn?.refs, ["agent:agent-1", "turn:turn-1"]);
  assert.match(turn?.detail ?? "", /provider exploded/);

  assert.equal(
    turnAfterDoorbellInput({ agent: hookAgent({ provider: "codex" }), turnId: "turn-1", outcome: { kind: "completed" } }),
    null,
    "unrelated provider is ignored",
  );
  assert.equal(
    turnAfterDoorbellInput({ agent: hookAgent({ workspaceId: null }), turnId: "turn-1", outcome: { kind: "completed" } }),
    null,
    "workspace-less agent cannot be canonically attributed",
  );

  const before = permissionBeforeDoorbellInput({
    agent,
    request: { id: "perm-1", provider: agent.provider, name: "shell", kind: "tool", title: "Run command" },
  });
  assert.equal(before?.event, "agent.permission.requested");
  assert.deepEqual(before?.refs, ["agent:agent-1", "permission:perm-1"]);

  const after = permissionAfterDoorbellInput({
    agent,
    requestId: "perm-1",
    resolution: { behavior: "deny", message: "blocked" },
  });
  assert.equal(after?.event, "agent.permission.decided");
  assert.match(after?.detail ?? "", /deny/);
});

// WS5-01b migration: this pin tested the direct-unverified dispatch path,
// which is retired watcher-compensation machinery. Its survivor truth: hook
// doorbells still enter the collector as activity evidence, and in the
// retired design they are never delivered to anyone.
test("normalized hook doorbells enter the collector as evidence and are never delivered", async () => {
  const { clock, advance } = makeMsClock();
  const sender = new FakePromptSender();
  const inbox = new FakeHumanInbox();
  const attention = new RoomAttentionService({
    clock,
    sender,
    inbox,
    resolveAgentId: () => "supervisor-1",
  });
  const input = turnAfterDoorbellInput({ agent: hookAgent(), turnId: "turn-1", outcome: { kind: "completed" } });
  assert.notEqual(input, null);

  attention.enqueueDoorbell(input!);
  attention.tick();
  advance(2_100);
  attention.tick();
  await attention.flush();
  assert.equal(sender.sends.length, 0, "no delivery: doorbells are pure activity evidence in the retired design");
  assert.equal(inbox.posts.length, 0);
  assert.equal(attention.pendingDoorbellCount(), 0, "drained as consumed evidence");
});
