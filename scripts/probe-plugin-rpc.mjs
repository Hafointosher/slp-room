import { randomUUID } from "node:crypto";
import { readLocalCredentialForTarget } from "./paseo-rpc-client.mjs";

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const host = arg("host");
const home = arg("home");
const method = arg("method");
const pluginId = arg("plugin-id", "slp-room");
const input = JSON.parse(arg("input", "{}"));
if (!host || !home || !method) {
  console.error("usage: node scripts/probe-plugin-rpc.mjs --host <host:port> --home <paseo-home> --method <rpc> [--input-json json]");
  process.exit(2);
}
const nodeClient = await import("@getpaseo/client/node");
const client = nodeClient.createHostClient(host, {
  clientId: randomUUID(),
  clientType: "cli",
  appVersion: "slp-room-probe",
  localCredential: async () => (await readLocalCredentialForTarget(home, host)) ?? undefined,
  connectTimeoutMs: 10000,
  reconnect: { enabled: false },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
});
try {
  await client.connect();
  const result = await client.invokePluginRpc(pluginId, method, input);
  console.log(JSON.stringify({ ok: true, result }, null, 2));
} finally {
  await client.close().catch(() => undefined);
}
