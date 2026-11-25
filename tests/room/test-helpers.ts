import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import type { LaunchRequest, LaunchResult } from "../../server/room/orchestrator.ts";

export async function makeTempDir(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "slp room test-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

export function makeMsClock(start = 1_000_000) {
  let now = start;
  return {
    clock: () => now,
    set: (value: number) => {
      now = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

export function makeIsoClock(startIso = "2026-01-01T00:00:00.000Z"): () => string {
  const start = Date.parse(startIso);
  let tick = 0;
  return () => {
    const value = new Date(start + tick * 1000).toISOString();
    tick += 1;
    return value;
  };
}

export function makeIdFactory(): (kind: string) => string {
  const counters = new Map<string, number>();
  return (kind: string) => {
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    return `${kind}-${String(next).padStart(3, "0")}`;
  };
}

export interface RecordedLaunch extends LaunchRequest {
  readonly resultAgentId: string;
}

export class FakeLauncher {
  readonly requests: RecordedLaunch[] = [];
  failForRoles = new Set<string>();
  failWith: Error | null = null;
  private counter = 0;

  async launch(request: LaunchRequest): Promise<LaunchResult> {
    if (this.failWith !== null) {
      throw this.failWith;
    }
    const role = request.metadata["slp/role"];
    if (role !== undefined && this.failForRoles.has(role)) {
      throw new Error(`simulated launch failure for role ${role}`);
    }
    this.counter += 1;
    const agentId = `agent-${this.counter}`;
    this.requests.push({ ...request, resultAgentId: agentId });
    return { agentId };
  }

  launchesForRole(role: string): RecordedLaunch[] {
    return this.requests.filter((request) => request.metadata["slp/role"] === role);
  }
}

export type LivenessAnswer = "alive" | "dead" | "unknown";

export class FakeLiveness {
  readonly answers = new Map<string, LivenessAnswer>();
  readonly calls: string[] = [];
  throwError: Error | null = null;

  async check(agentId: string): Promise<LivenessAnswer> {
    this.calls.push(agentId);
    if (this.throwError !== null) {
      throw this.throwError;
    }
    return this.answers.get(agentId) ?? "alive";
  }
}

export interface RecordedSend {
  readonly agentId: string;
  readonly text: string;
}

export class FakePromptSender {
  readonly sends: RecordedSend[] = [];
  failWith: Error | null = null;
  failTimes = 0;
  private failures = 0;

  async sendPrompt(agentId: string, text: string): Promise<void> {
    if (this.failWith !== null && this.failures < this.failTimes) {
      this.failures += 1;
      throw this.failWith;
    }
    if (this.failWith !== null && this.failTimes === -1) {
      throw this.failWith;
    }
    this.sends.push({ agentId, text });
  }

  sendsTo(agentId: string): RecordedSend[] {
    return this.sends.filter((send) => send.agentId === agentId);
  }
}

export interface RecordedInboxPost {
  readonly text: string;
}

export class FakeHumanInbox {
  readonly posts: RecordedInboxPost[] = [];
  failWith: Error | null = null;

  async post(text: string): Promise<void> {
    if (this.failWith !== null) {
      throw this.failWith;
    }
    this.posts.push({ text });
  }
}

export function extractJson(text: string): unknown {
  const begin = text.indexOf("---BEGIN-SLP-JSON---");
  const end = text.indexOf("---END-SLP-JSON---");
  if (begin === -1 || end === -1) {
    throw new Error(`message does not contain JSON markers: ${text.slice(0, 200)}`);
  }
  const jsonText = text.slice(begin + "---BEGIN-SLP-JSON---".length, end).trim();
  return JSON.parse(jsonText);
}

export function assertAsciiOnly(text: string, subject: string): void {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code > 0x7f) {
      throw new Error(
        `${subject} contains non-ASCII character U+${code.toString(16).padStart(4, "0")} at index ${index}: ${text.slice(Math.max(0, index - 30), index + 10)}`,
      );
    }
  }
}

/**
 * ASCII enforcement applies to instructions - the runtime contract.
 * The JSON payload is machine-facing data (evidence quotes, canonical
 * marks) and stays byte-faithful to its sources.
 */
export function assertInstructionsAscii(text: string, subject: string): void {
  const begin = text.indexOf("---BEGIN-SLP-JSON---");
  assertAsciiOnly(begin === -1 ? text : text.slice(0, begin), subject);
}
