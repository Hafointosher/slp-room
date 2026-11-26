import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const home = arg("home", process.env.SLP_PROBE_HOME);
const host = arg("host", process.env.SLP_PROBE_HOST);
const workspaceCwd = arg("workspace", process.env.SLP_PROBE_WORKSPACE);
const method = arg("method", "slp_activation_plan");
if (!home || !host || !workspaceCwd) {
  console.error("usage: node scripts/probe-activation-apply.mjs --home <paseo-home> --host <host:port> --workspace <cwd> [--method slp_activation_plan|slp_activation_apply]");
  process.exit(2);
}

function normalizeLoopbackTarget(target) {
  let value = String(target).trim();
  const match = /^(?<host>\[[^\]]+\]|[^:]+):(?<port>\d+)$/u.exec(value);
  if (!match?.groups) return value;
  const h = match.groups.host;
  if (h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]" || h === "[::]") return `localhost:${match.groups.port}`;
  return value;
}

async function readCredential() {
  try {
    const lock = JSON.parse(await readFile(path.join(home, "paseo.pid"), "utf8"));
    if (normalizeLoopbackTarget(lock.listen ?? "") !== normalizeLoopbackTarget(host)) return undefined;
    const token = (await readFile(path.join(home, "local-credential"), "utf8")).trim();
    return /^[A-Za-z0-9_-]{43}$/u.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

const nodeClient = await import("@getpaseo/client/node");
const client = nodeClient.createHostClient(host, {
  clientId: randomUUID(),
  clientType: "cli",
  appVersion: "slp-room-probe",
  localCredential: async () => await readCredential(),
  connectTimeoutMs: 10000,
  reconnect: { enabled: false },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
});
try {
  await client.connect();
  const input = { workspaceCwd };
  if (method === "slp_activation_apply") {
    const consentToggles = { writeRoutingConfig: true, createHomes: false, enableProviders: true };
    const planEnvelope = await client.invokePluginRpc("slp-room", "slp_activation_plan", { workspaceCwd, consent: consentToggles });
    const planHash = planEnvelope?.status === "ok" ? planEnvelope.plan?.planHash : null;
    if (!planHash) {
      console.log(JSON.stringify({ ok: false, error: "plan did not return a planHash", planEnvelope }, null, 2));
      process.exit(1);
    }
    input.consent = { ...consentToggles, reviewedPlanHash: planHash };
  } else {
    input.consent = { writeRoutingConfig: true, createHomes: false, enableProviders: true };
  }
  const result = await client.invokePluginRpc("slp-room", method, input);
  console.log(JSON.stringify({ ok: true, result }, null, 2));
} finally {
  await client.close().catch(() => undefined);
}
