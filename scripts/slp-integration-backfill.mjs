#!/usr/bin/env node
// slp-integration-backfill.mjs — explicit-operator truthful backfill for
// pre-machinery integrations (FIX-04, KI-12; migrated FIX-08, KI-19).
//
// Records reconstruction attestations for integrations that verifiably happened
// BEFORE the integration-attempt machinery existed. This tool is never automatic
// and never silent: every attestation requires operator-supplied commitSha, true
// integratedAt timestamp, and evidence refs, and is schema-distinguishable as
// reconstructed-historical forever. Queue items are NEVER fabricated for the
// pre-machinery era; when the item genuinely exists (pass --queue-item-id) the
// attestation completes it truthfully.
//
// FIX-08 migration: this script no longer opens the desk directly. Post-FIX-03
// the daemon holds the write lock continuously, so direct-open operator writes
// are architecturally locked out of a live desk (KI-19). The write now goes
// through the daemon-mediated operator path (slp_operator_attest_integration)
// which proxies into the SAME desk write path under the daemon's own lock —
// same tail-revalidation, same fail-closed discipline, no backdoor. The
// disable/enable outage window remains documented as emergency-only fallback.
// Exact-content retries converge idempotently: response loss after a
// successful write is safe to retry.
//
// Usage:
//   node scripts/slp-integration-backfill.mjs <workspace-cwd> \
//     --assignment <id> --candidate <id> --revision <n> --lane <lane> \
//     --commit-sha <40hex> --integrated-at <iso> \
//     [--queue-item-id <id>] [--note <text>] \
//     [--host <host:port>] [--home <paseo-home>] \
//     --evidence <kind:ref[:label]> [--evidence ...]
//
// Exit codes: 0 attested (or converged on exact retry), 1 usage/input error,
// 2 daemon/RPC refusal.

import { randomUUID } from "node:crypto";
import { readLocalCredentialForTarget } from "./paseo-rpc-client.mjs";

const usage = (message) => {
  console.error(`error: ${message}`);
  console.error("usage: node scripts/slp-integration-backfill.mjs <workspace-cwd> --assignment <id> --candidate <id> --revision <n> --lane <lane> --commit-sha <40hex> --integrated-at <iso> [--queue-item-id <id>] [--note <text>] [--host <host:port>] [--home <paseo-home>] --evidence <kind:ref[:label]> [...]");
  process.exit(1);
};

const argv = process.argv.slice(2);
if (argv.length < 2) usage("missing workspace cwd");
const workspaceCwd = argv[0];
const args = argv.slice(1);

const flags = { evidence: [] };
for (let i = 0; i < args.length; i += 1) {
  const key = args[i];
  const value = args[i + 1];
  if (value === undefined) usage(`missing value for ${key}`);
  if (key === "--evidence") {
    const parts = value.split(":");
    if (parts.length < 2) usage("evidence must be kind:ref[:label]");
    flags.evidence.push({ kind: parts[0], ref: parts.slice(1).join(":") });
  } else if (key.startsWith("--")) {
    flags[key.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  } else {
    usage(`unexpected argument ${key}`);
  }
  i += 1;
}

for (const required of ["assignment", "candidate", "revision", "lane", "commitSha", "integratedAt"]) {
  if (flags[required] === undefined) usage(`missing --${required.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`);
}
if (flags.evidence.length === 0) usage("at least one --evidence is required — reconstruction without evidence is synthetic history");
if (!/^[0-9a-f]{40}$/.test(flags.commitSha)) usage("--commit-sha must be a 40-char lowercase hex sha");
const revision = Number.parseInt(flags.revision, 10);
if (!Number.isInteger(revision) || revision < 1) usage("--revision must be a positive integer");

const host = flags.host ?? "127.0.0.1:6767";
const userHome = process.env.HOME ?? process.env.USERPROFILE ?? null;
const home = flags.home ?? (userHome === null ? null : userHome + "/.paseo");
if (home === null) usage("--home is required when neither HOME nor USERPROFILE is available");

let nodeClient;
try {
  nodeClient = await import("@getpaseo/client/node");
} catch (error) {
  console.error(`error: @getpaseo/client SDK unavailable: ${error.message}`);
  process.exit(2);
}

let client;
try {
  client = nodeClient.createHostClient(host, {
    clientId: randomUUID(),
    clientType: "cli",
    appVersion: "slp-integration-backfill",
    localCredential: async () => (await readLocalCredentialForTarget(home, host)) ?? undefined,
    connectTimeoutMs: 10000,
    reconnect: { enabled: false },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  await client.connect();
} catch (error) {
  console.error(`error: cannot connect to daemon at ${host}: ${error.message}`);
  process.exit(2);
}

try {
  const result = await client.invokePluginRpc("slp-room", "slp_operator_attest_integration", {
    workspaceCwd,
    queueItemId: flags.queueItemId ?? null,
    assignmentId: flags.assignment,
    candidateId: flags.candidate,
    candidateRevision: revision,
    lane: flags.lane,
    commitSha: flags.commitSha,
    integratedAt: flags.integratedAt,
    evidenceRefs: flags.evidence,
    note: flags.note ?? null,
  });
  if (result?.status !== "ok") {
    const detail = result?.error ? `${result.error.code}: ${result.error.message}` : JSON.stringify(result);
    console.error(`refused: ${detail}`);
    process.exit(2);
  }
  const attestation = result.attestation;
  console.log(`attested: ${attestation.id}${result.converged === true ? " (converged — exact retry of an existing attestation, no new mutation)" : ""}`);
  console.log(`assignment ${attestation.assignmentId} integration of commit ${attestation.commitSha} reconstructed-historical at ${attestation.integratedAt}`);
  process.exit(0);
} catch (error) {
  console.error(`refused: ${error.message}`);
  process.exit(2);
} finally {
  try {
    await client.close();
  } catch {
    // close failure must not mask the outcome already printed
  }
}
