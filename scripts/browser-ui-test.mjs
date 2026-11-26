// Drives the activation screen browser harness through the real UI
// interaction contract using BrowserSkill (bsk). Verifies consent
// toggles, plan hash binding, disabled apply, replan on toggle change,
// and correct consent payload on apply.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import esbuild from "esbuild";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const harnessDir = path.join(repoRoot, "tests", "browser-harness");
const BSK = process.env.BSK_BIN ?? "bsk";

const failures = [];
const passes = [];

function report(ok, stage, detail = "") {
  (ok ? passes : failures).push(stage);
  process.stdout.write(`${ok ? "OK  " : "FAIL"}  ${stage}${detail ? ` (${detail})` : ""}\n`);
}

async function bsk(args, { parseJson = true } = {}) {
  const env = { ...process.env, BSK_AUTO_START: "0" };
  const result = await execFileAsync(BSK, args, { env, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  if (!parseJson) return result.stdout;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { raw: result.stdout };
  }
}

let sessionId = null;
let control = { contextId: null, observationId: null };

async function syncControl() {
  const out = await bsk(["cooperate", "sync", "--session", sessionId]);
  control.contextId = out.context_id ?? control.contextId;
  control.observationId = out.observation_id ?? control.observationId;
  control.text = out.observation?.text ?? "";
  return control.contextId != null;
}

function refForText(text) {
  const target = text.toLowerCase();
  const lines = (control.text ?? "").split("\n");
  let best = null;
  for (const line of lines) {
    const match = line.match(/@(e\d+)\s+\S+\s+"([^"]*)"/);
    if (match && match[2].toLowerCase().includes(target)) {
      best = "@" + match[1];
      if (match[2].toLowerCase() === target) break;
    }
  }
  return best;
}

async function clickRef(ref) {
  const out = await bsk(["click", ref, "--session", sessionId, "--context", control.contextId], { parseJson: false });
  return typeof out === "string" && !out.includes("error");
}

async function clickByText(text) {
  await syncControl();
  const ref = refForText(text);
  if (!ref) return { clicked: false, reason: "ref-not-found" };
  const ok = await clickRef(ref);
  return { clicked: ok, ref };
}

async function innerText() {
  await syncControl();
  return control.text ?? "";
}

function parseRpcLogFromText(text) {
  const entries = [];
  const regex = /(slp_activation_plan|slp_activation_apply) (\{.*?\}) => (\{[^]*?)(?=slp_activation_|$)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    try {
      entries.push({ method: match[1], payload: JSON.parse(match[2]), responseRaw: match[3] });
    } catch {
      entries.push({ method: match[1], payload: null, responseRaw: match[3] });
    }
  }
  return entries;
}

async function rpcLogEntries() {
  await syncControl();
  return parseRpcLogFromText(control.text ?? "");
}

async function waitForText(fragment, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await syncControl();
    if ((control.text ?? "").includes(fragment)) return true;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

async function main() {
  // 1. Bundle the harness.
  await esbuild.build({
    entryPoints: [path.join(harnessDir, "entry.tsx")],
    bundle: true,
    outfile: path.join(harnessDir, "bundle.js"),
    format: "iife",
    jsx: "automatic",
    alias: {
      "react-native": "react-native-web",
      "@getpaseo/plugin/client": path.join(harnessDir, "mock-paseo-client.ts"),
    },
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".ts": "ts", ".tsx": "tsx" },
    logLevel: "silent",
  });
  report(true, "harness-bundle");

  // 2. Serve.
  const server = createServer(async (req, res) => {
    const url = req.url === "/" ? "/index.html" : req.url.split("?")[0];
    const file = path.join(harnessDir, url);
    if (!file.startsWith(harnessDir) || !existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { "content-type": url.endsWith(".js") ? "text/javascript" : "text/html" });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // 3. Browser session.
    const session = await bsk(["session", "start", "--json"]);
    sessionId = session.session_id ?? session.id;
    report(typeof sessionId === "string", "bsk-session-start");

    await bsk(["navigate", `http://127.0.0.1:${port}/`, "--session", sessionId], { parseJson: false });
    await syncControl();
    const rendered = await waitForText("Kích hoạt SLP");
    report(rendered, "screen-renders");

    // 4. Initial plan load: consent toggles visible, hash visible.
    await waitForText("Plan hash");
    const text1 = await innerText();
    report(text1.includes("Ghi routing config vào Paseo"), "toggle-writeRoutingConfig-visible");
    report(text1.includes("Tạo provider home cô lập"), "toggle-createHomes-visible");
    report(text1.includes("Bật base provider codex/claude"), "toggle-enableProviders-visible");
    report(text1.includes("Plan hash"), "plan-hash-visible");

    const log1 = await rpcLogEntries();
    const planCalls1 = log1.filter((e) => e.method === "slp_activation_plan");
    report(planCalls1.length === 1, "initial-plan-call", `${planCalls1.length} calls`);
    const firstConsent = planCalls1[0]?.payload?.consent ?? {};
    report(firstConsent.writeRoutingConfig === true && firstConsent.createHomes === true && firstConsent.enableProviders === true, "default-toggles-all-on", JSON.stringify(firstConsent));

    // 5. Apply before review consent must not reach the server.
    await clickByText("Áp dụng activation plan");
    await new Promise((r) => setTimeout(r, 700));
    const log2 = await rpcLogEntries();
    report(log2.filter((e) => e.method === "slp_activation_apply").length === 0, "apply-blocked-before-review-consent");

    // 6. Toggle createHomes OFF -> replan with new consent.
    await clickByText("Tạo provider home cô lập");
    await new Promise((r) => setTimeout(r, 900));
    const log2b = await rpcLogEntries();
    const replanned = log2b.filter((e) => e.method === "slp_activation_plan").length >= 2;
    report(replanned, "toggle-change-triggers-replan");
    const log3 = await rpcLogEntries();
    const planCalls2 = log3.filter((e) => e.method === "slp_activation_plan");
    const secondConsent = planCalls2.at(-1)?.payload?.consent ?? {};
    report(secondConsent.createHomes === false, "replan-carries-updated-toggles", JSON.stringify(secondConsent));

    // 7. Confirm review consent, then apply.
    await clickByText("Tôi đã review activation plan và chấp nhận mutation được chọn");
    await new Promise((r) => setTimeout(r, 400));
    await clickByText("Áp dụng activation plan");
    await new Promise((r) => setTimeout(r, 900));
    const logPreApply = await rpcLogEntries();
    const applied = logPreApply.some((e) => e.method === "slp_activation_apply");
    report(applied, "apply-reaches-server-after-consent");

    const log4 = await rpcLogEntries();
    const applyCall = log4.find((e) => e.method === "slp_activation_apply");
    const sentConsent = applyCall?.payload?.consent ?? {};
    report(sentConsent.createHomes === false && sentConsent.writeRoutingConfig === true, "apply-sends-exact-toggles", JSON.stringify({ wrc: sentConsent.writeRoutingConfig, ch: sentConsent.createHomes }));
    report(typeof sentConsent.reviewedPlanHash === "string" && /^[0-9a-f]{64}$/.test(sentConsent.reviewedPlanHash ?? ""), "apply-sends-64hex-hash");

    const hashMatch = planCalls2.at(-1)?.responseRaw?.match(/"planHash":"([0-9a-f]{64})"/);
    const lastPlanHash = hashMatch?.[1];
    report(lastPlanHash != null && sentConsent.reviewedPlanHash === lastPlanHash, "hash-matches-reviewed-plan");

    // 8. Success feedback renders.
    const text2 = await innerText();
    const appliedOk = /"applied":true/.test(applyCall?.responseRaw ?? "") && /"refusalCode":null/.test(applyCall?.responseRaw ?? "");
    report(appliedOk, "mock-applied-successfully");
    report(!text2.includes("plan-drift"), "no-drift-error-shown");
  } catch (error) {
    report(false, "driver-crash", error instanceof Error ? error.message.slice(0, 300) : String(error));
  } finally {
    if (sessionId) {
      await bsk(["session", "stop", sessionId]).catch(() => {});
    }
    server.close();
  }

  process.stdout.write(`pass=${passes.length} fail=${failures.length}\n`);
  if (failures.length === 0) {
    process.stdout.write("BROWSER_UI_TEST_OK\n");
    process.exit(0);
  }
  process.exit(1);
}

main();
