import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readLocalCredentialForTarget } from "./paseo-rpc-client.mjs";

const execFileAsync = promisify(execFile);
function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const host = arg("host");
const home = arg("home");
const root = arg("root");
if (!host || !home || !root) {
  console.error("usage: node scripts/probe-room-e2e.mjs --host <host:port> --home <paseo-home> --root <temp-root>");
  process.exit(2);
}
const repo = path.join(root, "fixture repo with spaces");
await mkdir(repo, { recursive: true });
await writeFile(path.join(repo, "README.md"), "# SLP fixture\n", "utf8");
try { await execFileAsync("git", ["init"], { cwd: repo }); } catch {}

const nodeClient = await import("@getpaseo/client/node");
const clientSdk = await import("@getpaseo/client");
const client = nodeClient.createHostClient(host, {
  clientId: randomUUID(),
  clientType: "cli",
  appVersion: "slp-room-e2e-probe",
  localCredential: async () => (await readLocalCredentialForTarget(home, host)) ?? undefined,
  connectTimeoutMs: 10000,
  reconnect: { enabled: false },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
});
const out = { repo };
try {
  await client.connect();
  const api = clientSdk.createPaseoApi(client);
  const workspace = await api.workspaces.open({ cwd: repo });
  out.workspace = { id: workspace.id, directory: workspace.directory, name: workspace.name };
  const enable = await client.invokePluginRpc("slp-room", "slp_workspace_enable", { workspaceId: workspace.id });
  out.enable = enable;
  const start = await client.invokePluginRpc("slp-room", "slp_room_start", {
    workspaceId: workspace.id,
    providerFamily: "devin",
    model: "swe-2-1-medium",
    thinkingOption: "max",
  });
  out.roomStart = start;
  const status = await client.invokePluginRpc("slp-room", "slp_room_status", { workspaceId: workspace.id });
  out.roomStatus = status;
  const agents = await api.agents.list();
  out.agents = agents.entries.map((entry) => ({
    id: entry.id,
    provider: entry.provider,
    model: entry.model,
    status: entry.status,
    title: entry.title,
    metadata: entry.metadata,
    error: entry.lastError ?? null,
  }));
  console.log(JSON.stringify({ ok: true, ...out }, null, 2));
} catch (error) {
  out.error = error instanceof Error ? { message: error.message, code: error.code } : String(error);
  console.log(JSON.stringify({ ok: false, ...out }, null, 2));
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}
