import { randomUUID } from "node:crypto";
import { readLocalCredentialForTarget } from "./paseo-rpc-client.mjs";
function arg(name, fallback = undefined) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; }
const host = arg("host"); const home = arg("home"); const ids = arg("agents", "").split(",").filter(Boolean);
const action = arg("action"); const text = arg("text", ""); const timeoutMs = Number(arg("timeout-ms", "120000"));
if (!host || !home || !ids.length || !action) process.exit(2);
const nodeClient = await import("@getpaseo/client/node");
const clientSdk = await import("@getpaseo/client");
const client = nodeClient.createHostClient(host, {
  clientId: randomUUID(), clientType: "cli", appVersion: "slp-agent-control",
  localCredential: async () => (await readLocalCredentialForTarget(home, host)) ?? undefined,
  connectTimeoutMs: 10000, reconnect: { enabled: false }, logger: { debug() {}, info() {}, warn() {}, error() {} },
});
await client.connect();
const api = clientSdk.createPaseoApi(client);
const out = [];
try {
  for (const id of ids) {
    const ref = api.agents.ref(id);
    if (action === "answer-permissions") {
      const deadline = Date.now() + timeoutMs;
      let answered = 0;
      while (Date.now() < deadline) {
        const snap = (await ref.refresh())?.agent;
        const pending = snap?.pendingPermissions ?? [];
        if (pending.length > 0) {
          for (const permission of pending) {
            await ref.respondToPermission({ requestId: permission.id, response: { behavior: "allow" } });
            answered += 1;
          }
        }
        if ((snap?.status ?? "") !== "running" && pending.length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      const finalSnap = (await ref.refresh())?.agent;
      out.push({ id, answered, status: finalSnap?.status, activeTurn: finalSnap?.activeTurn ?? null, pendingPermissions: finalSnap?.pendingPermissions ?? [], lastError: finalSnap?.lastError ?? null });
    } else if (action === "send") {
      await ref.send(text);
      out.push({ id, sent: true });
    } else if (action === "run") {
      const result = await ref.run(text, { timeoutMs });
      out.push({ id, result });
    } else {
      throw new Error(`unknown action ${action}`);
    }
  }
  console.log(JSON.stringify({ ok: true, results: out }, null, 2));
} finally { await client.close().catch(() => undefined); }
