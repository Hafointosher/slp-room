import { randomUUID } from "node:crypto";
import { readLocalCredentialForTarget } from "./paseo-rpc-client.mjs";
function arg(name, fallback = undefined) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; }
const host = arg("host"); const home = arg("home"); const ids = (arg("agents", "").split(",").filter(Boolean));
if (!host || !home || ids.length === 0) { console.error("usage: --host x --home y --agents id,id"); process.exit(2); }
const nodeClient = await import("@getpaseo/client/node");
const clientSdk = await import("@getpaseo/client");
const client = nodeClient.createHostClient(host, {
  clientId: randomUUID(), clientType: "cli", appVersion: "slp-agent-probe",
  localCredential: async () => (await readLocalCredentialForTarget(home, host)) ?? undefined,
  connectTimeoutMs: 10000, reconnect: { enabled: false }, logger: { debug() {}, info() {}, warn() {}, error() {} },
});
function summarizeTimeline(payload) {
  const items = payload?.items ?? payload?.entries ?? payload?.timeline ?? [];
  return items.slice(-8).map((item) => ({
    type: item.type ?? item.kind ?? item.itemType,
    role: item.role,
    status: item.status,
    text: typeof item.text === "string" ? item.text.slice(0,500) : typeof item.content === "string" ? item.content.slice(0,500) : undefined,
    tool: item.toolName ?? item.name,
    error: item.error,
  }));
}
try {
  await client.connect();
  const api = clientSdk.createPaseoApi(client);
  const out = [];
  for (const id of ids) {
    const ref = api.agents.ref(id);
    const refreshed = await ref.refresh().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    const agent = refreshed?.agent ?? null;
    let timeline = null;
    try { timeline = summarizeTimeline(await ref.timeline.refetch({ direction: "tail", limit: 8, wholeTurns: true })); } catch (e) { timeline = { error: e instanceof Error ? e.message : String(e) }; }
    out.push({ id, agent: agent && {
      id: agent.id, provider: agent.provider, model: agent.model, status: agent.status, title: agent.title,
      cwd: agent.cwd, workspaceId: agent.workspaceId, metadata: agent.metadata, labels: agent.labels,
      activeTurn: agent.activeTurn, pendingPermissions: agent.pendingPermissions, lastError: agent.lastError,
      options: agent.options, capabilities: agent.capabilities,
    }, refreshError: refreshed?.error, timeline });
  }
  console.log(JSON.stringify({ ok: true, agents: out }, null, 2));
} finally { await client.close().catch(() => undefined); }
