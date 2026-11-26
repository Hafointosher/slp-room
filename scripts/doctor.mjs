import { execFile } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
function report(ok, description, detail = "") {
  const suffix = detail ? ` (${detail})` : "";
  process.stdout.write(`${ok ? "OK  " : "FAIL"}  ${description}${suffix}\n`);
  if (!ok) failures += 1;
}

async function commandVersion(command, args) {
  try {
    const { stdout } = await execFileAsync(`${command} ${args.join(" ")}`, {
      timeout: 10000,
      shell: true,
    });
    return stdout.trim().split("\n")[0] ?? null;
  } catch {
    return null;
  }
}

function parseNodeMajor(version) {
  const match = /^v(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

const nodeVersion = process.version;
const parsed = parseNodeMajor(nodeVersion);
const nodeOk = parsed !== null && (parsed.major >= 23 || (parsed.major === 22 && parsed.minor >= 6));
report(nodeOk, `Node >= 22.6 for type stripping`, nodeVersion);

const npmVersion = await commandVersion("npm", ["--version"]);
report(npmVersion !== null, "npm available", npmVersion ?? "not found on PATH");

const gitVersion = await commandVersion("git", ["--version"]);
report(gitVersion !== null, "git available", gitVersion ?? "not found on PATH");

const paseoVersion = await commandVersion("paseo", ["--version"]);
report(paseoVersion !== null, "paseo CLI on PATH", paseoVersion ?? "not found; smoke and live verification need it");

try {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, "paseo-plugin.json"), "utf8"));
  const valid = typeof manifest.id === "string" && typeof manifest.requirements?.paseo === "string";
  report(valid, "paseo-plugin.json parses with id and requirements", valid ? `${manifest.id} ${manifest.requirements.paseo}` : "missing fields");
} catch (error) {
  report(false, "paseo-plugin.json parses with id and requirements", error instanceof Error ? error.message : String(error));
}

try {
  const tsconfig = JSON.parse(await readFile(path.join(repoRoot, "tsconfig.json"), "utf8"));
  report(tsconfig.compilerOptions?.strict === true, "tsconfig strict mode enabled");
} catch {
  report(false, "tsconfig strict mode enabled", "tsconfig.json unreadable");
}

const homeRoot = path.join(homedir(), ".paseo-slp", "provider-homes");
const probeDir = path.join(homeRoot, `.doctor-probe-${process.pid}`);
try {
  await mkdir(probeDir, { recursive: true });
  await writeFile(path.join(probeDir, "probe"), "ok", "utf8");
  await access(probeDir);
  report(true, "provider home root writable", homeRoot);
} catch (error) {
  report(false, "provider home root writable", `${homeRoot}: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await rm(probeDir, { recursive: true, force: true }).catch(() => undefined);
}

for (const entry of ["index.server.ts", "index.client.tsx"]) {
  try {
    await access(path.join(repoRoot, entry));
    report(true, `plugin entry ${entry} exists`);
  } catch {
    report(false, `plugin entry ${entry} exists`, "missing entry file");
  }
}

process.exit(failures === 0 ? 0 : 1);
