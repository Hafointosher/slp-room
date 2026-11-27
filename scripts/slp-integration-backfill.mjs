#!/usr/bin/env node
// slp-integration-backfill.mjs — explicit-operator truthful backfill for
// pre-machinery integrations (FIX-04, KI-12).
//
// Records reconstruction attestations for integrations that verifiably happened
// BEFORE the integration-attempt machinery existed. This tool is never automatic
// and never silent: every attestation requires operator-supplied commitSha, true
// integratedAt timestamp, and evidence refs, and is schema-distinguishable as
// reconstructed-historical forever. Queue items are NEVER fabricated for the
// pre-machinery era; when the item genuinely exists (pass --queue-item-id) the
// attestation completes it truthfully.
//
// Usage:
//   node scripts/slp-integration-backfill.mjs <desk-dir> \
//     --assignment <id> --candidate <id> --revision <n> --lane <lane> \
//     --commit-sha <40hex> --integrated-at <iso> \
//     [--queue-item-id <id>] [--note <text>] \
//     --evidence <kind:ref[:label]> [--evidence ...]
//
// Exit codes: 0 attested, 1 usage/input error, 2 desk/reducer refusal.
import { DeskStore } from "../server/desk/store.ts";

const usage = (message) => {
  console.error(`error: ${message}`);
  console.error("usage: node scripts/slp-integration-backfill.mjs <desk-dir> --assignment <id> --candidate <id> --revision <n> --lane <lane> --commit-sha <40hex> --integrated-at <iso> [--queue-item-id <id>] [--note <text>] --evidence <kind:ref[:label]> [...]");
  process.exit(1);
};

const argv = process.argv.slice(2);
if (argv.length < 2) usage("missing desk directory");
const deskDir = argv[0];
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

const actor = { id: "operator:backfill", role: "lead" };
let store;
try {
  store = await DeskStore.open({ deskDir });
} catch (error) {
  console.error(`error: cannot open desk for write: ${error.message}`);
  process.exit(2);
}

try {
  const attestation = await store.attestIntegration(actor, {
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
  console.log(`attested: ${attestation.id}`);
  console.log(`assignment ${attestation.assignmentId} integration of commit ${attestation.commitSha} reconstructed-historical at ${attestation.integratedAt}`);
  process.exit(0);
} catch (error) {
  console.error(`refused: ${error.message}`);
  process.exit(2);
} finally {
  try {
    await store.close();
  } catch {
    // close failure must not mask the outcome already printed
  }
}
