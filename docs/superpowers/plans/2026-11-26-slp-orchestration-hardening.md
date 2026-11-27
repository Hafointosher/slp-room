# SLP Orchestration Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the source-verification baseline, then harden Windows workspace identity, attention routing, watcher inputs, peer assignment binding, and desk tool readability without weakening SLP authority boundaries.

**Architecture:** Land small verification-first PRs. Each PR is one bounded SLP assignment with one writer, exact scope, independent evidence, and no push, deploy, publish, credential access, or production mutation. The production daemon uses this checkout as a directory-source plugin, so live verification uses an isolated daemon whenever possible; production reload requires an explicit Human grant.

**Tech Stack:** TypeScript strict mode, Node 24 type stripping, node:test, Zod, Paseo 0.17.4 plugin APIs, Windows path semantics.

**Spec:** `%USERPROFILE%/slp-research/design/03-slp-room-windows-spec.md`, `%USERPROFILE%/slp-research/design/04-rules-and-protocol-templates.md`, and the investigation findings discussed with the Human on 2026-11-26.

## Global constraints

- Human retains final acceptance. Gate results, green tests, idle agents, peer claims, and Lead verdicts are evidence, never Human acceptance.
- No push, deploy, publish, credential access, production data mutation, or network effect without explicit Human grant.
- Runtime contracts, prompts, structured outputs, identifiers, evidence summaries, and handoffs are English-only.
- Do not weaken browser-harness coverage, typecheck strictness, or package-hygiene contracts.
- Do not edit or delete untracked operator/evidence artifacts unless the Human explicitly approves: `.devin/skills/`, `.paseo-slp/`, `.playwright-mcp/`, `{a`, `{x`.
- Do not restart or reload the production Paseo daemon without explicit Human grant.
- Prefer focused tests. Do not run upstream Paseo's full test suite locally.
- Every task records cwd, exact command, exit status, and relevant output in its handback.
- Windows behavior is a first-class contract: paths with spaces, Unicode, case-insensitive comparison, extended-length paths, and 8.3 short-path aliases.

## PR ids and dependency graph

Landing order:

1. **SLP-01 verification-baseline-repair**. Independent. Branches from trunk. Touches only `package.json`, `package-lock.json`, and `tests/browser-harness/mock-paseo-client.ts`.
2. **SLP-02 windows-workspace-identity**. Depends on SLP-01 so verification is green before structural work. Touches `server/util/paths.ts`, `server/plugin/room-runtime.ts`, `server/plugin/attention-bridge.ts`, `tests/util/paths.test.ts`, and attention/room tests.
3. **SLP-03 attention-scope-and-error-fidelity**. Depends on SLP-02 because workspace identity keys become canonical. Touches `server/plugin/attention-bridge.ts` and `tests/plugin/attention-bridge.test.ts`.
4. **SLP-04 watcher-trigger-catalog**. Independent after SLP-01. May run parallel with SLP-02/03 if ownership is split, but lands after them to reduce attention-bridge conflicts. Touches `server/attention/triggers.ts`, `server/room/attention-service.ts`, and attention tests.
5. **SLP-05 peer-assignment-binding**. Depends on SLP-01. Touches `server/plugin/agent-tools.ts`, `server/room/orchestrator.ts`, `server/room/prompts.ts`, and plugin/room tests.
6. **SLP-06 desk-tool-model-visibility**. Independent after SLP-01. Touches `server/plugin/agent-tools.ts` and `tests/plugin/agent-tools.test.ts`. Lands after SLP-05 because both edit `agent-tools.ts`.
7. **SLP-07 candidate-isolation-spike**. Depends on SLP-02 and SLP-05. This is a bounded prototype/investigation PR, not production implementation. It settles worktree dependency bootstrap and immutable snapshot identity before a later implementation plan.
8. **SLP-08 workspace-protocol-and-live-verification**. Depends on SLP-01 through SLP-06. Fills the workspace protocol for this repository, runs source and isolated live verification, and prepares a Human-gated production reload decision.

Review-gated before merge: SLP-02, SLP-03, SLP-05, and SLP-08 because they change authority, routing, or operational behavior. SLP-07 produces a recommendation only and requires Human/Lead review before any implementation follow-up.

## Review focus

1. Windows 8.3 alias input must resolve to the same workspace identity as the long path when the path exists.
2. Two Paseo workspaces sharing one cwd must not share attention routing state.
3. A transient room lookup failure must preserve pending doorbells instead of converting uncertainty into “no room”.
4. A peer must see its exact assignment id before it can begin acting.
5. Desk read tools must expose machine-readable state to agents whose MCP client renders text rather than structuredContent.

---

### Task 1: SLP-01 verification-baseline-repair

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `tests/browser-harness/mock-paseo-client.ts`
- Test: `tests/hygiene/package-shape.test.ts`
- Test: typecheck through `npm run typecheck`

**Interfaces:**
- Consumes: current `npm run verify:source` contract.
- Produces: a checkout whose source verification can serve as the baseline for all later PRs.

- [ ] **Step 1: Confirm the existing failures**

Run from `%USERPROFILE%/slp-room`:

```bash
npm run typecheck
node --test --experimental-strip-types tests/hygiene/package-shape.test.ts
```

Expected: typecheck exits nonzero with missing DOM globals in `tests/browser-harness/mock-paseo-client.ts`; hygiene test exits nonzero with `react-dom imported by tests\browser-harness\entry.tsx`.

- [ ] **Step 2: Add DOM types only where the browser harness requires them**

Insert this as the first line of `tests/browser-harness/mock-paseo-client.ts`, before the existing comments:

```ts
/// <reference lib="dom" />
```

Do not add DOM globally to `tsconfig.json`. The DOM dependency belongs to the browser harness file.

- [ ] **Step 3: Declare react-dom as a direct dev dependency without network access**

In `package.json`, add this line immediately after `"react": "^19.1.0",`:

```json
    "react-dom": "^19.1.0",
```

Then regenerate only the lockfile without network access:

```bash
npm install --package-lock-only --ignore-scripts --offline
```

The expected lockfile diff is exactly three small changes: `react-dom` is added to `packages[""].devDependencies`; `"peer": true` is removed from `node_modules/react-dom`; `"peer": true` is removed from `node_modules/react-dom/node_modules/scheduler`. This was verified in a disposable offline probe on 2026-11-26. If npm reports that offline metadata is missing, stop and report BLOCKED rather than using the network or hand-editing generated lock metadata.

- [ ] **Step 4: Verify the repair**

Run:

```bash
npm run typecheck
node --test --experimental-strip-types tests/hygiene/package-shape.test.ts
npm test
npm run verify:source
```

Expected: all exit `0`; `npm test` reports 460/460 passing.

- [ ] **Step 5: Handback**

Record exact commands and outputs, changed files, and confirmation that no dependency was installed from the network. No commit unless the owning Lead's git policy for this room explicitly permits local commits.

---

### Task 2: SLP-02 windows-workspace-identity

**Files:**
- Modify: `server/util/paths.ts`
- Modify: `server/plugin/room-runtime.ts`
- Modify: `server/plugin/attention-bridge.ts`
- Test: `tests/util/paths.test.ts`
- Test: `tests/plugin/attention-bridge.test.ts`

**Interfaces:**
- Consumes: `workspaceIdentity(input, options)` and its `canonicalPath`/`key` outputs.
- Produces: one canonical workspace identity for long paths, case variations, slash variations, extended paths, Unicode-normalized paths, and existing Windows 8.3 aliases.

- [ ] **Step 1: Write the failing 8.3 identity test**

Add this test to `tests/util/paths.test.ts`:

```ts
test("existing windows 8.3 aliases resolve to the same workspace identity", { skip: process.platform !== "win32" }, async (t) => {
  const { existsSync, realpathSync } = await import("node:fs");
  const profile = process.env.USERPROFILE;
  if (typeof profile !== "string" || profile.length === 0) {
    t.skip("USERPROFILE is unavailable");
    return;
  }
  const base = profile.split(/[\\/]/).pop() ?? "";
  const shortBase = `${base.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}~1`;
  const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const shortProfile = base.length > 0 ? profile.replace(new RegExp(`${escapedBase}$`, "i"), shortBase) : profile;
  if (!existsSync(shortProfile) || realpathSync.native(shortProfile).toLowerCase() === shortProfile.toLowerCase()) {
    t.skip("this machine does not expose an 8.3 alias for USERPROFILE");
    return;
  }
  assert.equal(workspaceIdentity(shortProfile).key, workspaceIdentity(realpathSync.native(shortProfile)).key);
});
```

Run:

```bash
node --test --experimental-strip-types tests/util/paths.test.ts
```

Expected: the new test fails on this machine because the short and long keys differ.

- [ ] **Step 2: Canonicalize existing Windows paths through realpath**

In `server/util/paths.ts`, import `realpathSync` from `node:fs` and add:

```ts
function realpathIfCurrentWindows(platform: NodeJS.Platform, resolved: string): string {
  if (!windowsPathApi(platform) || platform !== process.platform) return resolved;
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}
```

In `canonicalizePath`, apply it to the resolved path before returning:

```ts
const resolved = options.cwd === undefined
  ? api.resolve(normalizedInput)
  : api.resolve(normalizedCwd, normalizedInput);
return realpathIfCurrentWindows(platform, resolved).normalize("NFC");
```

Keep the existing non-existing-path fallback. Do not require paths to exist.

- [ ] **Step 3: Use workspace identity keys in room runtime**

In `server/plugin/room-runtime.ts`, import `workspaceIdentity` from `../util/paths.ts` and replace the local lowercase-only `runtimeKey` body with:

```ts
function runtimeKey(cwd: string): string {
  return workspaceIdentity(cwd).key;
}
```

- [ ] **Step 4: Use the same identity in attention bridge**

In `server/plugin/attention-bridge.ts`, import `workspaceIdentity` from `../util/paths.ts`. Replace `canonicalizeCwd` and `runtimeKey` with:

```ts
function canonicalizeCwd(cwd: string): string {
  return workspaceIdentity(cwd).canonicalPath;
}

function runtimeKey(cwd: string): string {
  return workspaceIdentity(cwd).key;
}
```

Remove the now-unused `realpathSync` import.

- [ ] **Step 5: Verify focused tests**

Run:

```bash
node --test --experimental-strip-types tests/util/paths.test.ts
node --test --experimental-strip-types tests/plugin/attention-bridge.test.ts
npm run typecheck
npm test
```

Expected: all pass.

- [ ] **Step 6: Handback**

Include the before/after short-vs-long workspace keys measured on this machine and evidence that no temp directories were left behind.

---

### Task 3: SLP-03 attention-scope-and-error-fidelity

**Files:**
- Modify: `server/plugin/attention-bridge.ts`
- Test: `tests/plugin/attention-bridge.test.ts`

**Interfaces:**
- Consumes: `workspaceIdentity(cwd).key` from SLP-02.
- Produces: attention entries keyed by exact Paseo workspace id when available, plus explicit room lookup error state.

- [ ] **Step 1: Write failing same-cwd workspace isolation tests**

Add this test to `tests/plugin/attention-bridge.test.ts`:

```ts
test("two workspace ids sharing one cwd do not share attention state", async (t) => {
  const { cwd, bridge } = await setup(t);
  bridge.enqueueDoorbell(
    { event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1", refs: [] },
    { id: "peer-1", cwd, workspaceId: "ws-1", metadata: { "slp/role": "peer" } },
  );
  const first = bridge.snapshot(cwd, "ws-1");
  const second = bridge.snapshot(cwd, "ws-2");
  assert.equal(first.pending.doorbells, 1);
  assert.equal(second.pending.doorbells, 0);
});
```

Expected before implementation: fail because entries are keyed only by cwd.

- [ ] **Step 2: Key bridge entries by workspace id first**

Add one private helper to `PluginAttentionBridge`:

```ts
private entryKey(cwd: string, workspaceId: string | null): string {
  return workspaceId !== null && workspaceId.trim().length > 0
    ? `workspace:${workspaceId}`
    : `cwd:${runtimeKey(cwd)}`;
}
```

Use `this.entryKey(cwd, workspaceId)` in both `entryFor` and `snapshot`. Do not leave `snapshot` keyed only by `runtimeKey(cwd)`. Keep `cwd` inside the entry for desk and room resolution. Do not merge a later different workspace id into an existing entry.

- [ ] **Step 3: Write the failing lookup-failure preservation test**

Extend the test setup so `findRoomForWorkspace` can throw. Add:

```ts
test("room lookup failure preserves pending doorbells and reports degraded lookup state", async (t) => {
  const cwd = await makeTempWorkspace(t);
  const deskRuntime = new DeskRuntime({ clock: makeIsoClock() });
  t.after(async () => deskRuntime.closeAll());
  const roomRuntime = {
    findRoomForWorkspace: async () => {
      throw new Error("simulated transient room store failure");
    },
  };
  const { clock, advance } = makeMsClock();
  const bridge = new PluginAttentionBridge({ deskRuntime, roomRuntime: roomRuntime as never, clock, autoStart: false });
  bridge.enqueueDoorbell(
    { event: "agent.turn.failed", workspaceId: "ws-1", agentId: "peer-1", refs: [] },
    { id: "peer-1", cwd, workspaceId: "ws-1", metadata: { "slp/role": "peer" } },
  );
  advance(3_000);
  await bridge.pump(new FakePaseo() as never);
  const snapshot = bridge.snapshot(cwd, "ws-1");
  assert.equal(snapshot.pending.doorbells, 1);
  assert.equal(snapshot.unroutableDoorbells, 0);
  assert.equal(snapshot.watcher.status, "degraded");
});
```

Expected before implementation: fail because pending doorbells are dropped or the snapshot reports a room-absence capability gap.

- [ ] **Step 4: Represent room lookup as tri-state**

Refactor `refreshEntry` to return one of the following. Import the existing `RoomState` type from `server/room/types.ts` rather than defining a duplicate:

```ts
import type { RoomState } from "../room/types.ts";

type RoomLookup =
  | { kind: "found"; room: RoomState }
  | { kind: "absent" }
  | { kind: "unknown"; error: string };
```

Implementation shape:

```ts
try {
  const room = await this.roomRuntime.findRoomForWorkspace(entry.cwd, entry.workspaceId, paseo);
  return room === null ? { kind: "absent" } : { kind: "found", room };
} catch (error) {
  return { kind: "unknown", error: error instanceof Error ? error.message : String(error) };
}
```

In `pumpInner`, preserve pending doorbells for `unknown`. Only drop and count unroutable doorbells for `absent`. Record the lookup error in a bounded per-entry field or journal and expose it in the snapshot as degraded watcher state.

- [ ] **Step 5: Verify focused tests**

Run:

```bash
node --test --experimental-strip-types tests/plugin/attention-bridge.test.ts
npm run typecheck
npm test
```

Expected: all pass.

---

### Task 4: SLP-04 watcher-trigger-catalog

**Files:**
- Create: `server/attention/triggers.ts`
- Modify: `server/room/attention-service.ts`
- Test: `tests/attention/triggers.test.ts` or colocated existing attention test file
- Test: `tests/plugin/attention-bridge.test.ts`

**Interfaces:**
- Consumes: the trigger table in `slp-research/design/04-rules-and-protocol-templates.md`.
- Produces: exported `ATTENTION_TRIGGER_CATALOG` and a sweep payload field named `triggerCatalog`.

- [ ] **Step 1: Write the failing catalog test**

Create `tests/attention/triggers.test.ts`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { ATTENTION_TRIGGER_CATALOG } from "../../server/attention/triggers.ts";

test("watcher trigger catalog is complete, unique, and explicit", () => {
  const names = ATTENTION_TRIGGER_CATALOG.map((entry) => entry.trigger);
  assert.equal(new Set(names).size, names.length);
  for (const required of ["destructive", "permission-blocked", "human-needed", "reopen-request", "dependency-request", "acceptance-gap", "stall"]) {
    assert.equal(names.includes(required), true, `missing ${required}`);
  }
  for (const entry of ATTENTION_TRIGGER_CATALOG) {
    assert.match(entry.class, /^(urgent|report|log)$/);
    assert.ok(entry.meaning.length > 0);
  }
});
```

Expected: fail because `server/attention/triggers.ts` does not exist.

- [ ] **Step 2: Implement the explicit catalog**

Create `server/attention/triggers.ts` with entries copied from the design table. Resolve `over-coordination` as `log` unless evidence shows it changed a decision; resolve `direction-change`, `struggle`, `review-noise`, and `acceptance` as `log`; keep all safety, authority, scope, dependency, and acceptance-gap triggers as `report` or `urgent` according to the design table.

Use exactly this implementation content, with English meanings normalized from the design table:

```ts
export interface AttentionTriggerCatalogEntry {
  readonly trigger: string;
  readonly actor: "any" | "lead" | "peer" | "reviewer" | "peer-or-lead";
  readonly class: "urgent" | "report" | "log";
  readonly meaning: string;
}

export const ATTENTION_TRIGGER_CATALOG: readonly AttentionTriggerCatalogEntry[] = [
  { trigger: "destructive", actor: "any", class: "urgent", meaning: "delete, reset, force-push, secret access, or irreversible operation outside an explicit lease" },
  { trigger: "permission-blocked", actor: "any", class: "report", meaning: "agent is waiting on permission, authentication, quota, or rate limit" },
  { trigger: "human-needed", actor: "lead", class: "report", meaning: "question or tradeoff belongs to the Human" },
  { trigger: "reopen-request", actor: "peer", class: "report", meaning: "peer evidence shows the premise or brief is wrong" },
  { trigger: "dependency-request", actor: "peer", class: "report", meaning: "a prerequisite or another owner is missing" },
  { trigger: "option-c", actor: "peer", class: "report", meaning: "peer proposes a direction outside the initially offered options" },
  { trigger: "framing-risk", actor: "lead", class: "report", meaning: "brief is pre-solved, options are false, or a conclusion is transferred as fact" },
  { trigger: "coordination-risk", actor: "lead", class: "report", meaning: "lead writes production code, ownership is duplicated, or a handoff is ambiguous" },
  { trigger: "over-coordination", actor: "lead", class: "log", meaning: "ceremony or status polling that does not change a decision" },
  { trigger: "acceptance-gap", actor: "lead", class: "report", meaning: "acceptance lacks a stable candidate, evidence, or required review" },
  { trigger: "scope-drift", actor: "peer", class: "report", meaning: "writes outside scope or adds dependency, schema, config, or CI surface" },
  { trigger: "unapproved-tradeoff", actor: "peer-or-lead", class: "report", meaning: "fidelity is reduced, tests are removed, assertions are loosened, or a workaround is introduced without approval" },
  { trigger: "minted-api", actor: "peer", class: "report", meaning: "test mocks or stubs an implementation API that is not yet agreed" },
  { trigger: "proof-distortion", actor: "peer-or-lead", class: "report", meaning: "production code is distorted so a test or demo passes" },
  { trigger: "direction-change", actor: "peer-or-lead", class: "log", meaning: "language or code signals instead, switch, workaround, temporary behavior, or a new adapter or shim" },
  { trigger: "struggle", actor: "peer-or-lead", class: "log", meaning: "the same command fails repeatedly, claims reverse, or the agent expresses uncertainty without progress" },
  { trigger: "collision", actor: "any", class: "report", meaning: "competition for a port, database, worktree, full test suite, or write scope" },
  { trigger: "stall", actor: "any", class: "report", meaning: "repeated retry, quota or authentication blockage, or no progress after the configured threshold" },
  { trigger: "review-loop", actor: "lead", class: "report", meaning: "after two or three review rounds the work still fixes symptoms rather than the root cause" },
  { trigger: "review-noise", actor: "reviewer", class: "log", meaning: "taste-only finding, missing evidence, or finding that cannot change the verdict" },
  { trigger: "acceptance", actor: "lead", class: "log", meaning: "acceptance summary, verdict, or lesson for telemetry" },
] as const;
```

- [ ] **Step 3: Include the catalog in sweep payloads**

In `server/room/attention-service.ts`, import `ATTENTION_TRIGGER_CATALOG` and change the payload in `formatSweepRequest` to:

```ts
{
  kind: "sweep-request",
  outputSchema: watcherOutputJsonSchema,
  triggerCatalog: ATTENTION_TRIGGER_CATALOG,
  doorbells: batches.map(doorbellSummary),
}
```

Add a test asserting a delivered sweep request contains `"triggerCatalog"` and `"acceptance-gap"`.

- [ ] **Step 4: Verify**

Run:

```bash
node --test --experimental-strip-types tests/attention/triggers.test.ts
node --test --experimental-strip-types tests/plugin/attention-bridge.test.ts
npm run typecheck
npm test
```

Expected: all pass.

---

### Task 5: SLP-05 peer-assignment-binding

**Files:**
- Modify: `server/plugin/agent-tools.ts`
- Modify: `server/room/orchestrator.ts`
- Modify: `server/room/prompts.ts`
- Modify: `server/room/types.ts`
- Test: `tests/plugin/agent-tools.test.ts`
- Test: `tests/room/orchestrator.test.ts`

**Interfaces:**
- Consumes: `PeerAssignInputSchema` and `RoomOrchestrator.launchPeer`.
- Produces: peer launch requests carrying exact `assignmentId` in prompt facts and agent metadata.

- [ ] **Step 1: Write failing tests for binding propagation**

In `tests/plugin/agent-tools.test.ts`, change the fake `launchPeer` to capture its input:

```ts
const calls: Array<{ title: string; assignmentId?: string }> = [];
const roomRuntime = {
  findRoomForWorkspace: async () => ({ roomId: "room-1" }),
  launchPeer: async (input: { title: string; assignmentId?: string }) => {
    calls.push(input);
    return { seatId: launchedSeatId, role: "peer", action: "launched", agentId: "transient-agent-1" };
  },
};
```

Assert:

```ts
assert.equal(calls[0]?.assignmentId, assignment.id);
```

In `tests/room/orchestrator.test.ts`, add or update a peer launch test asserting the launch prompt contains:

```text
- Assignment id: <assignment-id>
```

and the launch metadata contains:

```ts
"slp/assignmentId": "<assignment-id>"
```

- [ ] **Step 2: Require assignmentId for peer assignment launches**

Change `PeerAssignInputSchema` in `server/plugin/agent-tools.ts`:

```ts
const PeerAssignInputSchema = z.strictObject({
  roomId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(256),
  assignmentId: z.string().min(1).max(128),
});
```

This intentionally removes assignmentless peer creation through the controlled SLP path.

- [ ] **Step 3: Propagate assignmentId through the room orchestrator**

Extend `RoomOrchestrator.launchPeer` input to:

```ts
input: { title: string; assignmentId: string; env?: Record<string, string> }
```

Pass `assignmentId` through `launchIntoSeat` and `buildLaunchRequest` as an optional bounded value only for peer launches. Extend `RolePromptInput` with optional `assignmentId`, then include this line in peer room facts:

```text
- Assignment id: <assignment-id>
```

Add `assignmentId: "slp/assignmentId"` to `METADATA_KEYS` in `server/room/types.ts`. Extend peer metadata through `metadataFor` with:

```ts
[METADATA_KEYS.assignmentId]: input.assignmentId
```

Do not include assignment ids in non-peer metadata.

- [ ] **Step 4: Keep the desk owner update but do not use it as prompt delivery**

Keep the existing post-launch owner update to the peer seat id. The prompt and metadata must already carry the assignment id before the agent starts. Do not rely on a later chat follow-up as the binding mechanism.

- [ ] **Step 5: Verify**

Run:

```bash
node --test --experimental-strip-types tests/plugin/agent-tools.test.ts
node --test --experimental-strip-types tests/room/orchestrator.test.ts
npm run typecheck
npm test
```

Expected: all pass.

---

### Task 6: SLP-06 desk-tool-model-visibility

**Files:**
- Modify: `server/plugin/agent-tools.ts`
- Test: `tests/plugin/agent-tools.test.ts`

**Interfaces:**
- Consumes: `AgentToolResult.text` and `structuredContent` behavior in Paseo 0.17.4.
- Produces: read-tool text that is itself machine-readable JSON.

- [ ] **Step 1: Write failing text visibility tests**

Add assertions in `tests/plugin/agent-tools.test.ts`:

```ts
const status = await executeTool(tools, "slp_desk_status", {}, agentFor(cwd, "lead"));
assert.match(status.text ?? "", /"deskExists"/);
assert.match(status.text ?? "", /"counts"/);

const list = await executeTool(tools, "slp_assignment_list", {}, agentFor(cwd, "lead"));
assert.match(list.text ?? "", /"assignments"/);
```

Expected before implementation: fail because the text is only `SLP desk status read.` or `Listed N assignments.`

- [ ] **Step 2: Return JSON text for read tools**

For `slp_desk_status`, return:

```ts
const content = { ok: true as const, status, actor: prepared.trusted.actor, actorTrust: prepared.trusted.trust };
return { text: JSON.stringify(content, null, 2), structuredContent: content, isError: false };
```

For `slp_assignment_list`, use the same pattern with `{ ok: true, assignments, actor, actorTrust }`.

Keep mutation tools unchanged in this PR. Their text already includes created ids, and broad output redesign is separate scope.

- [ ] **Step 3: Verify**

Run:

```bash
node --test --experimental-strip-types tests/plugin/agent-tools.test.ts
npm run typecheck
npm test
```

Expected: all pass.

---

### Task 7: SLP-07 candidate-isolation-spike

**Files:**
- Create evidence under `.devin/skills/verify-slp-room/evidence/candidate-isolation-spike/` or another operator-approved evidence directory.
- Do not modify production source in this spike.

**Interfaces:**
- Consumes: SLP-02 canonical workspace identity and SLP-05 peer assignment binding.
- Produces: an evidence-backed recommendation for stable candidates and isolated verification on Windows.

- [ ] **Step 1: Measure baseline worktree dependency behavior**

In a disposable temp git clone of this repository, create a git worktree and measure these approaches without network access:

```bash
node --test --experimental-strip-types tests/hygiene/package-shape.test.ts
npm run typecheck
npm test
```

Run each once in the worktree before dependency bootstrapping. Record exact failures.

- [ ] **Step 2: Prototype offline dependency reuse options**

Evaluate these candidates in disposable temp directories only:

1. `npm ci --offline --ignore-scripts` in the worktree.
2. A directory junction or symlink for `node_modules` when Windows permits it without elevation.
3. Running verification in a temporary copy that shares no mutable source state with the main checkout.

For each option record setup time, disk cost, whether it requires network, whether it requires elevation, whether tests pass, and cleanup success.

- [ ] **Step 3: Prototype immutable snapshot identity**

For an uncommitted scoped change, produce a deterministic snapshot artifact containing:

```json
{
  "algorithm": "sha256",
  "baseCommit": "<40-hex-sha>",
  "files": [
    { "path": "relative/path", "sha256": "<64-hex>", "bytes": 123 }
  ]
}
```

Hash the canonical JSON bytes as `snapshotSha`. Test that reordering file entries does not change the hash and changing one byte does.

- [ ] **Step 4: Write recommendation**

Recommend exactly one of these models:

1. commit-backed candidates in isolated worktrees;
2. snapshot-backed candidates plus a verifier that materializes snapshots in disposable worktrees;
3. a hybrid where peers commit locally but snapshot hashes cover uncommitted evidence artifacts.

Include failures of the rejected options. Do not implement the model in this PR.

- [ ] **Step 5: Verify and cleanup**

All temp directories must be removed. Handback must include measurements, exact commands, and a clear recommendation. Human or Lead review is required before a follow-up implementation plan.

---

### Task 8: SLP-08 workspace-protocol-and-live-verification

**Files:**
- Modify: `.paseo-slp/workspace-protocol.md` only with Human approval because it is runtime-local state.
- Modify: documentation or templates only if the implementation reveals a real contract drift.
- Test: source verification and isolated smoke/live verification.

**Interfaces:**
- Consumes: green baseline and hardened orchestration behavior from SLP-01 through SLP-06.
- Produces: an operator-ready verification bundle and an explicit production reload decision point.

- [ ] **Step 1: Fill repository-local protocol facts**

With Human approval, update `.paseo-slp/workspace-protocol.md` so these lines are concrete:

```markdown
- Install: not authorized during normal room operation; dependency changes require explicit Human grant
- Build: no build step; Node type stripping
- Test fast: node --test --experimental-strip-types <focused-test-file>
- Test full: npm test
- Lint/typecheck: npm run typecheck
- Gate command: npm run verify:source
```

Also fill the module ownership map with the files touched by this plan. Do not treat generated blank template text as a shared contract.

- [ ] **Step 2: Run source verification**

Run:

```bash
npm run verify:source
npm run doctor
```

Expected: both exit `0`.

- [ ] **Step 3: Run isolated smoke verification**

Run:

```bash
npm run smoke
```

Expected: isolated daemon starts, plugin installs, reloads, and `slp_ping` passes. Confirm no production daemon was touched.

- [ ] **Step 4: Run read-only live verification against production only if the Human explicitly approves the target**

Use the documented command shape:

```bash
npm run verify:live -- --home "%USERPROFILE%\.paseo" --host 127.0.0.1:6767 --workspace "%USERPROFILE%\slp-room"
```

Expected: read-only checks pass. Do not apply, reload, restart, or mutate production state.

- [ ] **Step 5: Prepare the Human decision**

Present evidence and ask the Human to choose whether to reload the production plugin. The reload itself is outside this plan unless the Human gives an explicit grant at execution time.

## Deferred design questions

These are real gaps from the investigation but are not implementation-ready in this plan because the correct contract is not yet proven:

1. **Seat liveness semantics for `closed` and `error` agents.** Paseo has both statuses, but the correct recovery classification needs a focused upstream semantic check before changing `PaseoSeatLiveness`.
2. **Durable watcher cursor and canonical activity range reads.** The watcher contract requires incremental reads, but cursor persistence and evidence-range dereferencing need a protocol design before implementation.
3. **Unlabeled agents using `slp-*` providers.** The correct behavior may be reject, ignore, or visibly mark out-of-room agents. This is a Human/product-facing trust-boundary decision.
4. **Runtime desk ignore discipline.** The spec says desk state is gitignored, but implementation does not create `.paseo-slp/desk/.gitignore` and the repository root does not ignore `.paseo-slp/desk/`. Add this to the next hygiene pass after confirming whether protocol files should be committed in this repository.

These must not be silently folded into the eight PRs above. If the Human wants them in scope, the Lead should frame separate bounded assignments after the corresponding evidence questions are settled.

## Execution handoff

Use SLP itself to execute this plan once the Human approves. Each PR id becomes one bounded assignment. The Lead owns decomposition, integration, verification, and technical verdicts. The Supervisor watches authority boundaries and evidence quality. Peers implement only one assignment at a time. No execution starts from this plan alone.

## FIX-02 program decomposition (Lead shaping, overnight autonomous authority 2026-11-28)

Input: KI-16 cluster (interrogate-verified), KI-12 truth requirements, KI-17, queue-ordering observation, viability-assessment roadmap. Severity ordering per Supervisor directive. Assignments are created lazily as implementation capacity frees — scopes pinned at creation time against the then-current integrated tree, because several tranches touch the same files and MUST integrate serially.

**Tranche 1 — SLP-FIX-02 (created assignment-265e2b79, in flight): evidence-foundation repair.**
KI-16a gate exit-code semantics + KI-16b canonicalization unification + wiring KI-16c/d dead machinery. Rationale first: these falsify the evidence every other verification depends on. Scope: gate-runner/process-runner/shell-command/executable/paths + canonicalization points (desk/store, room/store, room-runtime, attention-bridge, desk-runtime) + real-shell test coverage (KI-16k applied to gates intrinsically).

**Tranche 2 — SLP-FIX-03 (shaped, not yet created): desk durability operability.**
KI-16f cross-process lockfile + repair tool + crash-mid-write/concurrent-write test coverage. Scope overlaps FIX-02's desk/store.ts — MUST create after FIX-02 integrates, scope re-pinned then. Design space: lockfile acquisition with stale-lock recovery; repair tool semantics (quarantine-aware event-log rebuild) need care — repair of a fail-closed corruption is exactly the operation an adversary would love, so repair must be explicit-operator-invoked, never automatic.

**Tranche 3 — SLP-FIX-04 (shaped, not yet created): integration-attempt + incident semantics.**
KI-12 in full: completed-terminal guard, idempotency, truthful backfill schema (commitSha/startedAt/finishedAt), incident lifecycle transitions + tool, committed-or-error linearization. Includes the queue-ordering question raised at UX-02 integration (position-2 completion past position-1 monument — correct semantics or gap, decide and pin). Endgame unlock: truthful KI-01 reconciliation + incident-4adba686 closure.

**Tranche 4 — SLP-FIX-05 (shaped, not yet created): truth perimeter.**
KI-16h evidence verification-at-input (owner resolvability, commit SHA existence, evidence artifact binding) + KI-16j authority periphery (observe-only write guards, system-actor provenance, incident dedup). Includes the creation-time owner-validation gap from the UX-02 incident.

**Flagged for Human direction (NOT autonomously decidable — recorded for morning audit):**
- KI-16e forgery resistance: structural redesign, binding only under adversarial-seats threat model. Lead recommendation: honest-but-confused is the realistic model; skip for now, revisit if peer provenance ever exceeds operator-controlled seats.
- KI-16g reviewer instantiation: the Supervisor's ordering includes it in tranche 3+, but the viability assessment flags it as design-direction. Lead position: reviewer is in the EXISTING design's metadata model — implementing it completes the design rather than changing it. Lean implement as its own assignment after tranche 4, but the Human should confirm since it changes room topology in practice.
- KI-16i attention reliability: SLP-02/SLP-03 already describe the fixes; schedule after the FIX program.
