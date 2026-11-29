import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
// Derived, never hardcoded: the provider count truth lives in shared/roles.ts (4 families × 5 roles).
// Node >=24 strips types natively, so this plain .mjs driver can import the .ts source of truth.
import { SLP_PROVIDER_IDS } from "../shared/roles.ts";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const startedAt = Date.now();

let stateFile = null;
let failures = 0;
const steps = [];

function report(ok, stage, detail = "") {
  steps.push({ stage, ok, detail });
  process.stdout.write(`${ok ? "OK  " : "FAIL"}  ${stage}${detail ? ` (${detail})` : ""}\n`);
  if (!ok) failures += 1;
}

async function run(script, args, label) {
  const result = await execFileAsync(process.execPath, [path.join(repoRoot, "scripts", script), ...args], {
    cwd: repoRoot,
    timeout: 240000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout;
}

function jsonFrom(output) {
  return JSON.parse(output);
}

async function readState() {
  return JSON.parse(await readFile(stateFile, "utf8"));
}

function isolatedHome(state) {
  return state.home;
}

function rpcProbe(args) {
  return run("probe-activation-apply.mjs", args, "probe").then(jsonFrom);
}

try {
  const startOutput = jsonFrom(await run("isolated-paseo.mjs", ["start"], "start"));
  stateFile = path.join(startOutput.tempRoot, "isolated-paseo-state.json");
  report(true, "isolated-start", startOutput.tempRoot);

  await run("isolated-paseo.mjs", ["install", "--state", stateFile], "install");
  report(true, "plugin-install");

  await run("isolated-paseo.mjs", ["reload", "--state", stateFile], "reload");
  report(true, "plugin-reload");

  const state = await readState();
  const home = isolatedHome(state);
  const host = state.listen;
  const workspace = path.join(startOutput.tempRoot, "acceptance workspace");

  const planProbe = await rpcProbe(["--home", home, "--host", host, "--workspace", workspace, "--method", "slp_activation_plan"]);
  const planHash = planProbe.result?.status === "ok" ? planProbe.result.plan?.planHash : null;
  report(typeof planHash === "string" && /^[0-9a-f]{64}$/.test(planHash), "activation-plan-hash");

  const applyProbe = await rpcProbe(["--home", home, "--host", host, "--workspace", workspace, "--method", "slp_activation_apply"]);
  const applied = applyProbe.result?.status === "ok" ? applyProbe.result.result : null;
  report(applied?.applied === true && applied?.refusalCode === null, "activation-apply", `stage=${applied?.mutationOutcome?.stage ?? "?"}`);

  const repeatProbe = await rpcProbe(["--home", home, "--host", host, "--workspace", workspace, "--method", "slp_activation_apply"]);
  const repeated = repeatProbe.result?.status === "ok" ? repeatProbe.result.result : null;
  report(repeated?.noop === true && (repeated?.changedProviderIds?.length ?? -1) === 0, "repeat-apply-noop");

  const targetCount = planProbe.result?.plan?.targetProviderIds?.length ?? 0;
  report(targetCount === SLP_PROVIDER_IDS.length, `exactly-${SLP_PROVIDER_IDS.length}-providers`, `${targetCount} targets`);

  const verifyProbe = await rpcProbe(["--home", home, "--host", host, "--workspace", workspace, "--method", "slp_activation_plan"]);
  const verifySummary = verifyProbe.result?.status === "ok" ? verifyProbe.result.plan?.summary : null;
  report((verifySummary?.unchanged ?? 0) === SLP_PROVIDER_IDS.length, `all-${SLP_PROVIDER_IDS.length}-providers-converged`, JSON.stringify(verifySummary ?? {}));
} catch (error) {
  report(false, "acceptance-run", error instanceof Error ? error.message.slice(0, 400) : String(error));
} finally {
  if (stateFile !== null) {
    try {
      await run("isolated-paseo.mjs", ["stop", "--state", stateFile], "stop");
      report(true, "isolated-cleanup");
    } catch {
      report(false, "isolated-cleanup");
    }
  }
}

const durationMs = Date.now() - startedAt;
process.stdout.write(`duration_ms=${durationMs}\n`);
if (failures === 0) {
  process.stdout.write("SLP_ACCEPTANCE_OK\n");
  process.exit(0);
}
process.exit(1);
