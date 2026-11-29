import { randomUUID } from "node:crypto";
import { readLocalCredentialForTarget } from "./paseo-rpc-client.mjs";
// Derived, never hardcoded: the provider count truth lives in shared/roles.ts (4 families × 5 roles).
// Node >=24 strips types natively, so this plain .mjs driver can import the .ts source of truth.
import { SLP_PROVIDER_IDS } from "../shared/roles.ts";

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const home = arg("home", process.env.SLP_VERIFY_HOME);
const host = arg("host", process.env.SLP_VERIFY_HOST);
const workspaceCwd = arg("workspace", process.env.SLP_VERIFY_WORKSPACE);
if (!home || !host || !workspaceCwd) {
  console.error("usage: node scripts/verify-live.mjs --home <paseo-home> --host <host:port> --workspace <cwd>");
  console.error("All targets must be explicit. This probe is read-only: it never calls slp_activation_apply.");
  process.exit(2);
}

let failures = 0;
function report(ok, description, detail = "") {
  const suffix = detail ? ` (${detail})` : "";
  process.stdout.write(`${ok ? "OK  " : "FAIL"}  ${description}${suffix}\n`);
  if (!ok) failures += 1;
}

const nodeClient = await import("@getpaseo/client/node");
const client = nodeClient.createHostClient(host, {
  clientId: randomUUID(),
  clientType: "cli",
  appVersion: "slp-room-verify-live",
  localCredential: async () => (await readLocalCredentialForTarget(home, host)) ?? undefined,
  connectTimeoutMs: 10000,
  reconnect: { enabled: false },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
});

try {
  await client.connect();
  report(true, "daemon reachable", host);

  const ping = await client.invokePluginRpc("slp-room", "slp_ping", {});
  report(ping?.ok === true && ping?.pluginId === "slp-room", "slp_ping responds", ping?.capabilities ? `schema v${ping.schemaVersion}` : "");

  const planEnvelope = await client.invokePluginRpc("slp-room", "slp_activation_plan", { workspaceCwd });
  const plan = planEnvelope?.status === "ok" ? planEnvelope.plan : null;
  report(plan !== null, "slp_activation_plan returns a read-only plan", planEnvelope?.status ?? "no status");

  if (plan) {
    const summary = plan.summary ?? {};
    report(
      typeof summary.conflicts === "number" && summary.conflicts === 0,
      "no provider ownership conflicts",
      `added=${summary.added ?? "?"} updated=${summary.updated ?? "?"} unchanged=${summary.unchanged ?? "?"} conflicts=${summary.conflicts ?? "?"}`,
    );
    const targets = Array.isArray(plan.targetProviderIds) ? plan.targetProviderIds.length : 0;
    report(targets === SLP_PROVIDER_IDS.length, `plan covers exactly ${SLP_PROVIDER_IDS.length} slp providers`, `${targets} targets`);
  }

  const clientSdk = await import("@getpaseo/client");
  const api = clientSdk.createPaseoApi(client);
  const agents = await api.agents.list();
  const slpAgents = agents.entries.filter((entry) => typeof entry.provider === "string" && entry.provider.startsWith("slp-"));
  report(true, "agent inventory readable", `${slpAgents.length} live slp agents`);
} catch (error) {
  report(false, "live verification completed", error instanceof Error ? error.message : String(error));
} finally {
  await client.close().catch(() => undefined);
}

process.exit(failures === 0 ? 0 : 1);
