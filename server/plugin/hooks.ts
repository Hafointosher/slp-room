import type {
  AgentToolDefinition,
  PluginHookAgent,
  PluginHookRequests,
  PluginHookWorkspace,
  PluginSessionOpenRequest,
  PluginTurnOutcome,
} from "@getpaseo/plugin/server";
import type { AgentPermissionRequest, AgentPermissionResponse, JsonValue } from "@getpaseo/protocol/agent-types";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DoorbellInput } from "../attention/doorbell.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { permissionEvent, turnAfterEvent } from "../attention/doorbell.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { DeskRuntime } from "./desk-runtime.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { instructionFragmentsForRole, parseSlpProviderId, SLP_SCHEMA_VERSION } from "./roles-fallback.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { CORE_SEAT_ROLES, ROOM_DEFAULTS } from "../room/types.ts";

type AgentCreateRequest = PluginHookRequests["agent.create.before"];

export function transformAgentCreateRequest<Request extends AgentCreateRequest>(request: Request): Request {
  const identity = parseSlpProviderId(request.config.provider);
  if (identity === null) return request;
  const metadata: Record<string, JsonValue> = { ...(request.metadata ?? {}) };
  metadata["slp/role"] = identity.role;
  metadata["slp/providerFamily"] = identity.providerFamily;
  metadata["slp/schemaVersion"] = SLP_SCHEMA_VERSION;
  return { ...request, metadata } as Request;
}

// WS6-03 authority closure: the injected slp_* tool array is role-filtered so each
// seat role receives exactly the tools its authorities require, no more. Matrix
// decisions, each backed by ledger evidence from the room's operational history:
// - Desk reads plus probe_echo are universal: desk visibility is every seat's
//   work-state interface, and probe_echo is the zero-effect liveness diagnostic for
//   the injection mechanism itself.
// - lead holds decomposition/dispatch/verdict/integration writes plus the working-seat
//   declaration channels (incident, capability-gap, human-needed, dependency) and
//   candidate_register, whose invocation contract explicitly permits lead.
// - peer holds the implement/handback instruments (handoff, candidate, review) plus
//   the working-seat declaration channels — peers discover incidents, capability
//   gaps, dependencies and human-needed blockages in implementation work.
// - reviewer holds review_submit plus snapshot_compute: independent review verifies
//   digests byte-exact, which requires the digest instrument.
// - supervisor holds reads plus dispatch_send only: question is a ratified authority
//   (WS4-02a lead-or-supervisor dispatch) and dispatch is its instrument. Every
//   desk-record mutation write is closed to supervisor — ledger evidence shows zero
//   oversight writes in the room's history, and escalation rides direct reporting to
//   the Human (the WS5-01b schema documents human-needed as Lead/Peer-declared).
// - watcher holds reads only: observe authority carries no write instrument at all.
//   Writes either oversight role attempts anyway are typed-refused at invocation —
//   injection filtering is the first layer, invocation authority the second.
const SLP_READ_TOOL_NAMES: readonly string[] = [
  "slp_desk_status",
  "slp_assignment_list",
  "slp_assignment_get",
  "slp_probe_echo",
];

export const SLP_ROLE_TOOL_NAMES: Record<string, readonly string[]> = {
  lead: [
    ...SLP_READ_TOOL_NAMES,
    "slp_snapshot_compute",
    "slp_assignment_create",
    "slp_assignment_update",
    "slp_peer_assign",
    "slp_dispatch_send",
    "slp_candidate_register",
    "slp_verdict_record",
    "slp_integration_enqueue",
    "slp_integration_attempt_record",
    "slp_incident_record",
    "slp_incident_transition",
    "slp_capability_gap_record",
    "slp_human_needed_declare",
    "slp_dependency_declare",
  ],
  peer: [
    ...SLP_READ_TOOL_NAMES,
    "slp_snapshot_compute",
    "slp_handoff_submit",
    "slp_candidate_register",
    "slp_review_submit",
    "slp_incident_record",
    "slp_capability_gap_record",
    "slp_human_needed_declare",
    "slp_dependency_declare",
  ],
  reviewer: [...SLP_READ_TOOL_NAMES, "slp_snapshot_compute", "slp_review_submit"],
  supervisor: [...SLP_READ_TOOL_NAMES, "slp_dispatch_send"],
  watcher: [...SLP_READ_TOOL_NAMES],
};

export function slpToolNamesForRole(role: string): readonly string[] {
  return SLP_ROLE_TOOL_NAMES[role] ?? SLP_READ_TOOL_NAMES;
}

export function transformAgentOpenRequest(
  request: PluginSessionOpenRequest,
  slpTools: readonly AgentToolDefinition[],
): PluginSessionOpenRequest {
  const identity = parseSlpProviderId(request.provider);
  if (identity === null) return request;

  const existingPrompt = [...(request.appendSystemPrompt ?? [])];
  const existingPromptSet = new Set(existingPrompt);
  const fragments = instructionFragmentsForRole(identity.role).filter((fragment) => !existingPromptSet.has(fragment));
  const existingToolNames = new Set(request.tools.map((tool) => tool.name));
  const allowedToolNames = new Set(slpToolNamesForRole(identity.role));
  const toolsToAdd = slpTools.filter((tool) => !existingToolNames.has(tool.name) && allowedToolNames.has(tool.name));
  if (fragments.length === 0 && toolsToAdd.length === 0) return request;
  return {
    ...request,
    appendSystemPrompt: [...existingPrompt, ...fragments],
    tools: [...request.tools, ...toolsToAdd],
  };
}

function attributedSlpAgent(agent: PluginHookAgent): boolean {
  return agent.workspaceId !== null && agent.workspaceId.trim().length > 0 && parseSlpProviderId(agent.provider) !== null;
}

export function turnAfterDoorbellInput(event: {
  readonly agent: PluginHookAgent;
  readonly turnId: string | null;
  readonly outcome: PluginTurnOutcome;
}): DoorbellInput | null {
  if (!attributedSlpAgent(event.agent)) return null;
  const kind = turnAfterEvent(event.outcome.kind);
  if (kind === null) return null;
  const refs = [`agent:${event.agent.id}`];
  if (event.turnId !== null) refs.push(`turn:${event.turnId}`);
  let detail = `turn ${event.outcome.kind}`;
  if (event.outcome.kind === "failed") detail = `turn failed: ${event.outcome.error.message}`;
  if (event.outcome.kind === "canceled") detail = `turn canceled: ${event.outcome.reason}`;
  return {
    event: kind,
    workspaceId: event.agent.workspaceId as string,
    agentId: event.agent.id,
    refs,
    detail,
  };
}

export function permissionBeforeDoorbellInput(event: {
  readonly agent: PluginHookAgent;
  readonly request: AgentPermissionRequest;
}): DoorbellInput | null {
  if (!attributedSlpAgent(event.agent)) return null;
  const kind = permissionEvent("before");
  if (kind === null) return null;
  return {
    event: kind,
    workspaceId: event.agent.workspaceId as string,
    agentId: event.agent.id,
    refs: [`agent:${event.agent.id}`, `permission:${event.request.id}`],
    detail: `permission requested: ${event.request.kind}/${event.request.name}`,
  };
}

export function permissionAfterDoorbellInput(event: {
  readonly agent: PluginHookAgent;
  readonly requestId: string;
  readonly resolution: AgentPermissionResponse;
}): DoorbellInput | null {
  if (!attributedSlpAgent(event.agent)) return null;
  const kind = permissionEvent("after");
  if (kind === null) return null;
  return {
    event: kind,
    workspaceId: event.agent.workspaceId as string,
    agentId: event.agent.id,
    refs: [`agent:${event.agent.id}`, `permission:${event.requestId}`],
    detail: `permission decided: ${event.resolution.behavior}`,
  };
}

/**
 * WS6-02 deterministic permission mediation — the read-only class of the
 * ratified mission posture. The zero-click harness evidence proved no modeId
 * delivers "read-only shell click-free + writes mediated": smart's fast-model
 * judge mediates even trivial read-only exploration nondeterministically
 * (reopen handoff-c68f641d). This classifier is the mechanical mediator for
 * the read-only class ONLY. Security contract (Lead-ratified pins):
 *
 * 1. Whitelist-only: intrinsically read-only single simple invocations.
 * 2. Subcommand-aware: multi-effect binaries whitelist exact subcommand shapes
 *    (git only; npm/node/python/gh excluded entirely — documented choice).
 * 3. Fail-safe: anything unrecognized, ambiguous or malformed falls through
 *    to the Human untouched. The classifier may only ever ADD auto-approval;
 *    it never blocks, denies or alters anything.
 * 4. Writes/destructive/external are NEVER auto-approved.
 * 5. No LLM anywhere — purely mechanical string analysis.
 */

/**
 * Shell metacharacters anywhere in the command reject it. The rejected set is
 * exactly the characters that can introduce EXECUTION semantics: chaining
 * (& | ; newline), substitution ($ backtick parens), redirection (> <),
 * brace-group grouping ({ }), comment truncation (# — analysis/execution
 * mismatch), history/variable expansion operators with shell-dependent
 * reading (! %), and control characters. Inert expansion characters are
 * deliberately ALLOWED — tilde/caret (git revision syntax HEAD~1 HEAD^),
 * backslash (Windows paths; in cmd literal, in bash only ever escapes into
 * the inert direction and can never introduce a separator because separators
 * are rejected on sight), and glob characters (* ? [ ]) which widen reads but
 * cannot write. Expansion can only ever change WHICH paths are read, never
 * what executes: the whitelisted binary is fixed by the strict bare-name
 * pattern, and read-only binaries/git-subcommands cannot write no matter
 * their arguments.
 */
const SHELL_METACHARACTER_PATTERN = /[&|;><`$(){}#!%\n\r\x00-\x1f]/;

/** Binaries that cannot write or mutate no matter their arguments (echo is safe only because redirection is rejected above). */
const INTRINSIC_READ_ONLY_BINARIES: ReadonlySet<string> = new Set([
  "ls",
  "dir",
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "uniq",
  "grep",
  "rg",
  "fd",
  "echo",
  "pwd",
  "which",
  "where",
]);

/**
 * git subcommands that never mutate the repository, the index, the config or
 * any remote no matter their flags or arguments: they are output-only readers
 * (writes in git porcelain are always separate subcommands). Deliberately
 * excluded: branch/tag/checkout/config/remote/stash and everything else —
 * each carries write-capable invocation shapes.
 */
const GIT_READ_ONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "log",
  "diff",
  "show",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "rev-list",
  "blame",
  "annotate",
  "shortlog",
  "describe",
  "grep",
  "cat-file",
]);

const BARE_COMMAND_NAME_PATTERN = /^[a-z][a-z0-9.-]*$/i;

/**
 * Per-binary argument policy — the verdict-e00122ef repair. Read-only-by-default
 * is not read-only-always: whitelisted binaries carry documented execution and
 * write-capable invocation shapes that a binary-granular whitelist never sees.
 * Audit per whitelisted family:
 *
 * - CLASS A (ls dir cat type head tail wc uniq grep echo pwd which where): no
 *   execution or file-write flags exist in their documented interfaces; any
 *   arguments are safe once shell metacharacters are rejected.
 * - fd: --exec/-x/--exec-batch/-X run arbitrary commands per result; -l /
 *   --list-details executes ls as a subprocess. All rejected: long shapes in
 *   both `--flag` and `--flag=value` forms, and any single-dash bundle
 *   containing x/X/l (overapproximation is deliberate — false positives fall
 *   through to the Human, never the reverse).
 * - rg: --pre/--pre-glob run a preprocessor binary on every file;
 *   --hostname-bin executes a binary for hyperlink output. All rejected in
 *   both forms. rg has no other execution or write flags.
 * - git (whitelisted subcommands only): --output=<file> overwrites arbitrary
 *   files (diff, show); --ext-diff executes the configured external diff
 *   driver; --exec is reserved execution surface; --textconv activates
 *   config-defined textconv executors. All rejected in both forms plus a
 *   conservative single-dash 'o' rejection. Residual documented honestly:
 *   config-driven execution (diff.external without --ext-diff, textconv
 *   enabled by default, core.fsmonitor) requires a poisoned local git config,
 *   which is itself a write — and writes are always Human-mediated; git does
 *   not carry config across clones, so the planting path is always mediated.
 */
const LONG_FLAG_DENYLIST: Readonly<Record<string, readonly string[]>> = {
  fd: ["--exec", "--exec-batch", "--list-details"],
  rg: ["--pre", "--pre-glob", "--hostname-bin"],
  git: ["--output", "--ext-diff", "--exec", "--textconv"],
};

const SHORT_FLAG_DENY_CHARS: Readonly<Record<string, string>> = {
  fd: "xXl",
  rg: "",
  git: "o",
};

function argumentsViolateBinaryPolicy(family: "fd" | "rg" | "git", args: readonly string[]): boolean {
  const longDenied = LONG_FLAG_DENYLIST[family] ?? [];
  const shortDenied = SHORT_FLAG_DENY_CHARS[family] ?? "";
  for (const arg of args) {
    if (arg.startsWith("--")) {
      const name = arg.split("=", 1)[0] ?? arg;
      if (longDenied.includes(name)) return true;
    } else if (arg.startsWith("-") && arg.length > 1 && !arg.startsWith("--")) {
      const chars = arg.slice(1);
      for (const denied of shortDenied) {
        if (chars.includes(denied)) return true;
      }
    }
  }
  return false;
}

export type ShellPermissionClassification =
  | { readonly decision: "auto-approve"; readonly command: string }
  | { readonly decision: "fallthrough"; readonly reason: string };

function tokenizeShellCommand(command: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  let anyQuoted = false;
  for (const ch of command) {
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      anyQuoted = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null;
  if (current.length > 0) tokens.push(current);
  if (tokens.length === 0) return null;
  if (anyQuoted && tokens.some((token) => token.length === 0)) return null;
  return tokens;
}

function shellCommandOf(request: AgentPermissionRequest): string | null {
  const detail = request.detail;
  if (typeof detail === "object" && detail !== null && (detail as { type?: unknown }).type === "shell") {
    const command = (detail as { command?: unknown }).command;
    if (typeof command === "string" && command.trim().length > 0) return command;
  }
  const input = request.input;
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const command = (input as Record<string, unknown>).command;
    if (typeof command === "string" && command.trim().length > 0) return command;
  }
  return null;
}

export function classifyShellPermission(request: AgentPermissionRequest): ShellPermissionClassification {
  if (request.kind !== "tool") return { decision: "fallthrough", reason: `kind ${request.kind} is not a tool call` };
  const command = shellCommandOf(request);
  if (command === null) return { decision: "fallthrough", reason: "no shell command visible in the request" };
  if (SHELL_METACHARACTER_PATTERN.test(command)) {
    return { decision: "fallthrough", reason: "command contains shell metacharacters" };
  }
  const tokens = tokenizeShellCommand(command);
  if (tokens === null) return { decision: "fallthrough", reason: "command is malformed (unbalanced quoting or empty)" };
  const binary: string = tokens[0] as string;
  if (!BARE_COMMAND_NAME_PATTERN.test(binary)) {
    return { decision: "fallthrough", reason: "command name is not a bare whitelisted-shape binary" };
  }
  const name = binary.toLowerCase();
  if (INTRINSIC_READ_ONLY_BINARIES.has(name)) {
    if ((name === "fd" || name === "rg") && argumentsViolateBinaryPolicy(name, tokens.slice(1))) {
      return { decision: "fallthrough", reason: `${name} arguments carry execution/write-capable flags` };
    }
    return { decision: "auto-approve", command };
  }
  if (name === "git") {
    const subcommand = tokens[1] as string | undefined;
    if (subcommand !== undefined && GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
      if (argumentsViolateBinaryPolicy("git", tokens.slice(2))) {
        return { decision: "fallthrough", reason: "git arguments carry execution/write-capable flags" };
      }
      return { decision: "auto-approve", command };
    }
    return { decision: "fallthrough", reason: "git subcommand is not in the read-only whitelist" };
  }
  return { decision: "fallthrough", reason: `binary ${name} is not whitelisted` };
}

export type PermissionMediationOutcome = "not-room-agent" | "fallthrough" | "auto-approved" | "respond-error";

/** Structural minimum of the Paseo SDK surface the mediation needs — keeps the hook logic testable without the daemon. */
export interface PermissionMediationApi {
  agents: {
    ref(id: string): {
      respondToPermission(options: {
        requestId: string;
        response: { behavior: "allow" } | { behavior: "deny" };
      }): Promise<void>;
    };
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Answer a room seat's permission request mechanically when — and only when —
 * the classifier proves it read-only. Mediation is strictly per-request: the
 * response is a plain one-shot allow, never a persistent/always-allow action
 * selection. One retry absorbs the registration race between the permission
 * becoming answerable and the before-event firing; any failure falls through
 * to the Human exactly as if the mediation layer did not exist.
 */
export async function mediatePermissionIfReadOnly(
  event: { readonly agent: PluginHookAgent; readonly request: AgentPermissionRequest },
  paseo: PermissionMediationApi,
  options: { readonly retryDelayMs?: number } = {},
): Promise<PermissionMediationOutcome> {
  if (!attributedSlpAgent(event.agent)) return "not-room-agent";
  const classification = classifyShellPermission(event.request);
  if (classification.decision !== "auto-approve") return "fallthrough";
  const respond = () =>
    paseo.agents.ref(event.agent.id).respondToPermission({
      requestId: event.request.id,
      response: { behavior: "allow" },
    });
  try {
    await respond();
    return "auto-approved";
  } catch {
    await sleep(options.retryDelayMs ?? 750);
    try {
      await respond();
      return "auto-approved";
    } catch (error) {
      console.error(
        `[slp-room] permission mediation respond failed for agent ${event.agent.id} request ${event.request.id} — falling through to human`,
        error,
      );
      return "respond-error";
    }
  }
}

export function workspaceSlpEnablementRequested(metadata: Readonly<Record<string, JsonValue>>): boolean {
  const value = metadata["slp/enabled"];
  return value === true || value === "true";
}

export type SlpSetupMode = "off" | "desk" | "room";

export function workspaceSlpSetupRequested(metadata: Readonly<Record<string, JsonValue>>): SlpSetupMode {
  const room = metadata["slp/room"];
  if (room === true || room === "true") return "room";
  return workspaceSlpEnablementRequested(metadata) ? "desk" : "off";
}

export interface RoomStartOutcomeLike {
  readonly seats?: readonly { readonly seatId: string; readonly role: string; readonly action: string }[];
}

/** Actor identity for plugin-side writes triggered by workspace creation — operator-class, truthful provenance. */
export const WORKSPACE_CREATE_ACTOR = { id: "operator:workspace-create", role: "lead" as const };

export interface InitializeWorkspaceOptions {
  /** Room start can outlive the hook window; callers route errors via onRoomStartError. */
  startRoom?(workspace: PluginHookWorkspace): Promise<RoomStartOutcomeLike | void>;
  onRoomStartError?(error: unknown): void;
  /** Narrow daemon-config read for the activation preflight; must resolve to the daemon config object. */
  readDaemonConfig?(): Promise<unknown>;
}

function daemonProvidersOf(config: unknown): Record<string, unknown> {
  if (typeof config !== "object" || config === null || Array.isArray(config)) return {};
  const providers = (config as Record<string, unknown>).providers;
  if (typeof providers !== "object" || providers === null || Array.isArray(providers)) return {};
  return providers as Record<string, unknown>;
}

export function requiredRoomProviderIds(): string[] {
  return CORE_SEAT_ROLES.map((role) => `slp-${ROOM_DEFAULTS.providerFamily}-${role}`);
}

export async function initializeEnabledWorkspace(
  workspace: PluginHookWorkspace,
  deskRuntime: DeskRuntime,
  options: InitializeWorkspaceOptions = {},
): Promise<void> {
  const mode = workspaceSlpSetupRequested(workspace.metadata);
  if (mode === "off") return;
  await deskRuntime.ensureWorkspaceProtocol(workspace.cwd, workspace.name ?? workspace.cwd);
  const store = await deskRuntime.open(workspace.cwd);
  if (mode !== "room" || options.startRoom === undefined) return;

  // Activation preflight: a room auto-start against missing slp-* providers fails every
  // seat launch and leaves a broken room record with the failure visible nowhere.
  // Fail closed instead: record the capability gap machine-readably and never start the
  // room. An absent config reader means existence is unverifiable — same failure shape.
  const requiredIds = requiredRoomProviderIds();
  let missingIds: string[] | null = null;
  if (options.readDaemonConfig === undefined) {
    missingIds = null;
  } else {
    const config = await options.readDaemonConfig();
    const providers = daemonProvidersOf(config);
    missingIds = requiredIds.filter((id) => !(id in providers));
  }
  if (missingIds === null || missingIds.length > 0) {
    const detail =
      missingIds === null
        ? "daemon config unreadable in the workspace-create hook; provider existence unverifiable"
        : `missing providers: ${missingIds.join(", ")}`;
    console.error(`[slp-room] workspace ${workspace.id}: slp provider activation missing — room not started (${detail})`);
    await store
      .recordCapabilityGap(WORKSPACE_CREATE_ACTOR, {
        family: ROOM_DEFAULTS.providerFamily,
        capability: "slp provider activation",
        missingPrimitive: detail,
        neededBy: `room auto-start for workspace ${workspace.id} (${workspace.cwd})`,
        ownerAction: "apply slp activation for this daemon before creating room-enabled workspaces",
        evidenceRefs: [{ kind: "file", ref: workspace.cwd }],
      })
      .catch((error: unknown) => console.error("[slp-room] failed to record activation capability gap", error));
    return;
  }

  void options
    .startRoom(workspace)
    .then((outcome) => {
      const seats = outcome?.seats;
      if (!Array.isArray(seats)) return;
      const failed = seats.filter((seat) => seat.action === "launch-failed");
      if (failed.length === 0) return;
      // Launch failures are outcomes, not rejections: without this aggregation they
      // surface nowhere beyond room state nobody watches. Floor is console.error per
      // failed seat; the machine-readable surface is one aggregated desk incident.
      for (const seat of failed) {
        console.error(`[slp-room] seat launch failed: ${seat.seatId} (${seat.role}) in workspace ${workspace.id}`);
      }
      void store
        .recordIncident(WORKSPACE_CREATE_ACTOR, {
          fingerprint: `room-start-launch-failures:${workspace.id}`,
          severity: "urgent",
          sourceRefs: [{ kind: "file", ref: workspace.cwd }],
          quote: `room auto-start seat launch failures: ${failed.map((seat) => `${seat.seatId}(${seat.role})`).join(", ")}`,
        })
        .catch((error: unknown) => console.error("[slp-room] failed to record launch-failure incident", error));
    })
    .catch((error: unknown) => options.onRoomStartError?.(error));
}
