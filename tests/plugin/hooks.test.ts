import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { defineAgentTool, type AgentToolDefinition, type PluginHookAgent, type PluginSessionOpenRequest } from "@getpaseo/plugin/server";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  classifyShellPermission,
  mediatePermissionIfReadOnly,
  permissionAfterDoorbellInput,
  permissionBeforeDoorbellInput,
  transformAgentCreateRequest,
  transformAgentOpenRequest,
  turnAfterDoorbellInput,
  type PermissionMediationApi,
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

// --- WS6-02 deterministic permission mediation: classifier + hook pins ---

function shellPermissionRequest(command: string | null, overrides: Record<string, unknown> = {}) {
  return {
    id: "perm-1",
    provider: "devin",
    name: "execute",
    kind: "tool",
    ...(command === null ? {} : { detail: { type: "shell", command } }),
    ...overrides,
  } as never;
}

function approveCommands(): readonly string[] {
  return [
    "ls -la .paseo-slp",
    "ls",
    "fd . src --max-depth 2",
    "cat README.md",
    "cat file with spaces.txt",
    "rg --files-with-matches pattern src/",
    "echo boot orientation complete",
    "git status",
    "git log --oneline -10",
    "git diff HEAD~1",
    "git show HEAD^ --stat",
    "git ls-files",
    "git rev-parse HEAD",
    "git blame server/plugin/hooks.ts",
    // positive controls beside the verdict hole shapes — legit exploration must still pass
    "fd --max-depth 3 --type f",
    "fd -H -t f pattern",
    "fd pattern src/",
    "rg -l pattern src/",
    "rg --files-with-matches pattern",
    "rg -i --max-count 5 pattern file.txt",
    "git log --oneline -10",
    "git diff --stat",
    "git show --format=fuller HEAD",
  ];
}

test("mediation classifier auto-approves intrinsically read-only commands and read-only git shapes", () => {
  for (const command of approveCommands()) {
    const result = classifyShellPermission(shellPermissionRequest(command));
    assert.equal(result.decision, "auto-approve", `expected auto-approve: ${command} (${result.decision === "fallthrough" ? result.reason : ""})`);
  }
});

function fallthroughCommands(): readonly string[] {
  return [
    // compound injection — the exact harness-stall command shape plus chaining
    'ls -la ".paseo-slp" && fd . ".paseo-slp" --max-depth 3 --type f',
    "ls; rm x",
    "ls || rm x",
    "ls & rm x",
    // pipes
    "ls | grep x",
    // redirection — turns read-only echo/cat into writes
    "ls > out.txt",
    "echo hi > x.txt",
    "cat x >> y",
    "ls 2> err.txt",
    "ls < input.txt",
    // substitution — arbitrary execution inside a safe-looking command
    "ls $(whoami)",
    "ls `id`",
    "ls ${HOME}",
    "echo $PATH",
    // write-capable subcommands of whitelisted git
    "git push origin main",
    "git checkout -- .",
    "git config user.email x",
    "git branch -D x",
    "git clean -fd",
    "git rm x",
    "git commit -m x",
    "git reset --hard",
    // write-capable or excluded binaries entirely
    "rm sacrificial.txt",
    "del sacrificial.txt",
    "mv a b",
    "cp a b",
    "touch x",
    "npm install",
    "npm ls",
    "node script.js",
    "python x.py",
    "gh pr create",
    "gh repo view",
    "curl https://example.com",
    // newline/control smuggling
    "ls\nrm x",
    "ls\trm x; echo",
    // comment truncation ambiguity
    "git status # trailing",
    // brace grouping and expansion operators
    "ls {a,b}",
    "echo %PATH%",
    "echo !x",
    // verdict-e00122ef confirmed hole classes — execution/write flags of whitelisted binaries
    "fd --exec rm {}",
    "fd -x rm {}",
    "fd --exec-batch rm",
    "fd -X rm",
    "fd --exec=rm",
    "fd -j1 -x echo",
    "fd --list-details",
    "fd -l",
    "rg --pre cat secret",
    "rg --pre=cat secret",
    "rg --pre-glob *.txt pattern",
    "rg --hostname-bin evil pattern",
    "git diff --output=evil.txt",
    "git diff --output evil.txt",
    "git show --output=evil.txt",
    "git log --output=evil.txt",
    "git diff --ext-diff",
    "git diff --textconv",
    "git show --exec",
  ];
}

test("mediation classifier adversarially falls through every write/destructive/external or ambiguous shape", () => {
  for (const command of fallthroughCommands()) {
    const result = classifyShellPermission(shellPermissionRequest(command));
    assert.equal(result.decision, "fallthrough", `expected fallthrough: ${command}`);
  }
});

test("mediation classifier falls through non-tool kinds, missing commands, and malformed input", () => {
  assert.equal(classifyShellPermission(shellPermissionRequest("ls", { kind: "question" })).decision, "fallthrough");
  assert.equal(classifyShellPermission(shellPermissionRequest(null)).decision, "fallthrough", "no command visible");
  assert.equal(classifyShellPermission(shellPermissionRequest('ls "unclosed')).decision, "fallthrough", "unbalanced quoting");
  assert.equal(classifyShellPermission(shellPermissionRequest("   ")).decision, "fallthrough", "blank command");
  assert.equal(classifyShellPermission(shellPermissionRequest("./ls")).decision, "fallthrough", "path-qualified binary is not a bare name");
  assert.equal(classifyShellPermission(shellPermissionRequest("C:/tools/ls")).decision, "fallthrough", "path-qualified binary rejected");
});

test("mediation classifier reads the command from input when detail is absent", () => {
  const result = classifyShellPermission(shellPermissionRequest(null, { input: { command: "git status" } }));
  assert.equal(result.decision, "auto-approve");
});

function fakeMediationApi(behavior: { failTimes?: number } = {}) {
  const calls: { agentId: string; requestId: string; response: unknown }[] = [];
  let failures = behavior.failTimes ?? 0;
  const api: PermissionMediationApi = {
    agents: {
      ref(id: string) {
        return {
          respondToPermission: async (options: { requestId: string; response: { behavior: "allow" } }) => {
            if (failures > 0) {
              failures -= 1;
              throw new Error("request not yet registered");
            }
            calls.push({ agentId: id, requestId: options.requestId, response: options.response });
          },
        };
      },
    },
  };
  return { api, calls };
}

test("mediation auto-approves read-only shell for room seats per-request only — never a persistent action selection", async () => {
  const { api, calls } = fakeMediationApi();
  const outcome = await mediatePermissionIfReadOnly(
    { agent: hookAgent(), request: shellPermissionRequest("git status") },
    api,
    { retryDelayMs: 0 },
  );
  assert.equal(outcome, "auto-approved");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.requestId, "perm-1");
  assert.deepEqual(calls[0]!.response, { behavior: "allow" }, "plain one-shot allow — no selectedActionId, never always-allow");
});

test("mediation never responds for writes, destructive shapes, or non-room agents", async () => {
  const { api, calls } = fakeMediationApi();
  const write = await mediatePermissionIfReadOnly(
    { agent: hookAgent(), request: shellPermissionRequest("rm sacrificial.txt") },
    api,
    { retryDelayMs: 0 },
  );
  assert.equal(write, "fallthrough");
  const stranger = await mediatePermissionIfReadOnly(
    { agent: hookAgent({ provider: "devin", workspaceId: "workspace-1" }), request: shellPermissionRequest("ls") },
    api,
    { retryDelayMs: 0 },
  );
  assert.equal(stranger, "not-room-agent");
  assert.equal(calls.length, 0, "no respond call for either");
});

test("mediation retries the registration race once and fails safe to the human on persistent error", async () => {
  const retried = fakeMediationApi({ failTimes: 1 });
  const outcome = await mediatePermissionIfReadOnly(
    { agent: hookAgent(), request: shellPermissionRequest("ls") },
    retried.api,
    { retryDelayMs: 0 },
  );
  assert.equal(outcome, "auto-approved");
  assert.equal(retried.calls.length, 1, "succeeded on the retry");

  const persistent = fakeMediationApi({ failTimes: 2 });
  const failed = await mediatePermissionIfReadOnly(
    { agent: hookAgent(), request: shellPermissionRequest("ls") },
    persistent.api,
    { retryDelayMs: 0 },
  );
  assert.equal(failed, "respond-error", "never throws out of the hook — the request falls through to the human");
  assert.equal(persistent.calls.length, 0);
});

const ALL_SLP_TOOL_NAMES: readonly string[] = [
  "slp_desk_status",
  "slp_assignment_list",
  "slp_assignment_get",
  "slp_assignment_create",
  "slp_assignment_update",
  "slp_peer_assign",
  "slp_dispatch_send",
  "slp_handoff_submit",
  "slp_candidate_register",
  "slp_snapshot_compute",
  "slp_review_submit",
  "slp_verdict_record",
  "slp_integration_enqueue",
  "slp_integration_attempt_record",
  "slp_incident_record",
  "slp_incident_transition",
  "slp_capability_gap_record",
  "slp_human_needed_declare",
  "slp_dependency_declare",
  "slp_probe_echo",
];

function stubSlpTools(): AgentToolDefinition[] {
  return ALL_SLP_TOOL_NAMES.map((name) =>
    defineAgentTool({
      name,
      description: `stub ${name}`,
      input: z.strictObject({}),
      execute: () => ({ structuredContent: { ok: true }, isError: false }),
    }),
  );
}

function injectedToolNames(provider: string): string[] {
  const result = transformAgentOpenRequest(openRequest({ provider, tools: [] }), stubSlpTools());
  return result.tools.map((candidate) => candidate.name).sort();
}

test("WS6-03 authority closure: injected slp_* tools are role-filtered to exactly each role's authorities", () => {
  const readSet = ["slp_assignment_get", "slp_assignment_list", "slp_desk_status", "slp_probe_echo"];

  assert.deepEqual(injectedToolNames("slp-codex-lead"), [
    ...readSet,
    "slp_assignment_create",
    "slp_assignment_update",
    "slp_candidate_register",
    "slp_capability_gap_record",
    "slp_dependency_declare",
    "slp_dispatch_send",
    "slp_human_needed_declare",
    "slp_incident_record",
    "slp_incident_transition",
    "slp_integration_attempt_record",
    "slp_integration_enqueue",
    "slp_peer_assign",
    "slp_snapshot_compute",
    "slp_verdict_record",
  ].sort());

  assert.deepEqual(injectedToolNames("slp-codex-peer"), [
    ...readSet,
    "slp_candidate_register",
    "slp_capability_gap_record",
    "slp_dependency_declare",
    "slp_handoff_submit",
    "slp_human_needed_declare",
    "slp_incident_record",
    "slp_review_submit",
    "slp_snapshot_compute",
  ].sort());

  assert.deepEqual(injectedToolNames("slp-claude-reviewer"), [...readSet, "slp_review_submit", "slp_snapshot_compute"].sort());

  // watcher receives exactly the read set — observe authority carries no write instrument at all
  assert.deepEqual(injectedToolNames("slp-codex-watcher"), [...readSet].sort());

  // supervisor receives the read set plus dispatch_send — the ratified WS4-02a question
  // instrument — and nothing else: every desk-record mutation write is closed
  const supervisorInjected = injectedToolNames("slp-codex-supervisor");
  assert.deepEqual(supervisorInjected, [...readSet, "slp_dispatch_send"].sort());
  for (const closedWrite of [
    "slp_assignment_create",
    "slp_assignment_update",
    "slp_peer_assign",
    "slp_verdict_record",
    "slp_integration_enqueue",
    "slp_integration_attempt_record",
    "slp_incident_record",
    "slp_incident_transition",
    "slp_capability_gap_record",
    "slp_human_needed_declare",
    "slp_dependency_declare",
    "slp_handoff_submit",
    "slp_candidate_register",
    "slp_review_submit",
    "slp_snapshot_compute",
  ]) {
    assert.equal(supervisorInjected.includes(closedWrite), false, `supervisor must not receive ${closedWrite}`);
  }
});

test("WS6-03 authority closure: peer injection excludes every lead-only tool", () => {
  const injected = injectedToolNames("slp-devin-peer");
  for (const leadOnly of [
    "slp_assignment_create",
    "slp_assignment_update",
    "slp_peer_assign",
    "slp_dispatch_send",
    "slp_verdict_record",
    "slp_integration_enqueue",
    "slp_integration_attempt_record",
    "slp_incident_transition",
  ]) {
    assert.equal(injected.includes(leadOnly), false, `peer must not receive ${leadOnly}`);
  }
  // family-independent: the filter keys on role, not provider family
  assert.deepEqual(injectedToolNames("slp-claude-peer"), injectedToolNames("slp-devin-peer"));
});
