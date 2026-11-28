import assert from "node:assert/strict";
import { lstat, mkdtemp, mkdir, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import test, { type TestContext } from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import {
  buildIsolatedHomePlan,
  defaultProviderHomeRoot,
  prepareIsolatedProviderHome,
} from "../../server/provider/isolated-homes.ts";

async function makeTempDir(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "slp provider homes-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test("default provider home root uses USERPROFILE on Windows and HOME elsewhere", () => {
  const windowsHome = "C:\\Users\\Test User";
  assert.equal(
    defaultProviderHomeRoot({ USERPROFILE: windowsHome }, "win32"),
    "C:\\Users\\Test User\\.paseo-slp\\provider-homes",
  );
  assert.equal(
    defaultProviderHomeRoot({ HOME: "/home/operator" }, "linux"),
    "/home/operator/.paseo-slp/provider-homes",
  );
});

test("prepare creates a real per-role Codex directory in a root with spaces and returns CODEX_HOME only", async (t) => {
  const temp = await makeTempDir(t);
  const root = join(temp, "provider homes with spaces");
  const prepared = await prepareIsolatedProviderHome({
    family: "codex",
    role: "peer",
    root,
    platform: process.platform,
  });

  assert.equal(prepared.homePath, join(root, "codex", "peer"));
  assert.deepEqual(prepared.env, { CODEX_HOME: prepared.homePath });
  assert.equal((await stat(prepared.homePath)).isDirectory(), true);
  assert.equal((await lstat(prepared.homePath)).isSymbolicLink(), false);
  assert.deepEqual(prepared.auth, {
    mode: "per-role-login",
    copiedCredentials: false,
    credentialFilesCreated: [],
  });
  assert.equal(prepared.isolation.confidence, "documented-env");
  assert.equal(prepared.isolation.needsValidation, true);
});

test("prepare creates a Claude watcher home with CLAUDE_CONFIG_DIR and copies no credentials", async (t) => {
  const temp = await makeTempDir(t);
  const prepared = await prepareIsolatedProviderHome({
    family: "claude",
    role: "watcher",
    root: join(temp, "root with spaces"),
    platform: process.platform,
  });

  assert.deepEqual(prepared.env, { CLAUDE_CONFIG_DIR: prepared.homePath });
  for (const credentialName of ["auth.json", "credentials.json", ".credentials.json", "token.json"]) {
    await assert.rejects(stat(join(prepared.homePath, credentialName)), credentialName);
  }
  assert.equal(prepared.auth.mode, "per-role-login");
  assert.equal(prepared.auth.copiedCredentials, false);
});

test("Grok exposes GROK_HOME but is explicitly degraded because canonical writes were observed", () => {
  const plan = buildIsolatedHomePlan({
    family: "grok",
    role: "lead",
    root: "C:\\Users\\Test User\\.paseo-slp\\provider-homes",
    platform: "win32",
  });

  assert.deepEqual(plan.env, { GROK_HOME: plan.homePath });
  assert.equal(plan.isolation.confidence, "degraded");
  assert.equal(plan.isolation.needsValidation, true);
  assert.equal(plan.isolation.level, "partial");
  assert.deepEqual(
    plan.isolation.capabilityGaps.map((gap) => gap.code),
    ["grok-home-canonical-write-risk"],
  );
  assert.match(plan.isolation.capabilityGaps[0]!.summary, /canonical home/i);
});

test("Devin never redirects session storage because divergent store resolution breaks resume", () => {
  const plan = buildIsolatedHomePlan({
    family: "devin",
    role: "supervisor",
    root: "C:\\Users\\Test User\\.paseo-slp\\provider-homes",
    platform: "win32",
  });

  assert.equal(plan.env.APPDATA, undefined);
  assert.equal(plan.env.DEVIN_SESSIONS_DIR, undefined);
  assert.deepEqual(plan.env, {});
  assert.equal(plan.isolation.confidence, "degraded");
  assert.equal(plan.isolation.level, "partial");
  assert.equal(plan.isolation.needsValidation, true);
  assert.deepEqual(
    plan.isolation.capabilityGaps.map((gap) => gap.code),
    ["devin-home-isolation-partial"],
  );
  assert.doesNotMatch(JSON.stringify(plan.isolation), /strong isolation/i);
});

test("Devin does not redirect session storage on any platform", () => {
  const plan = buildIsolatedHomePlan({
    family: "devin",
    role: "peer",
    root: "/tmp/slp homes",
    platform: "linux",
  });

  assert.equal(plan.env.APPDATA, undefined);
  assert.equal(plan.env.DEVIN_SESSIONS_DIR, undefined);
  assert.deepEqual(plan.env, {});
  assert.equal(plan.isolation.confidence, "degraded");
  assert.equal(plan.isolation.level, "partial");
  assert.equal(plan.isolation.needsValidation, true);
});

test("prepare refuses a symlinked family directory instead of writing through it", async (t) => {
  const temp = await makeTempDir(t);
  const root = join(temp, "provider homes");
  const target = join(temp, "elsewhere");
  await mkdir(root, { recursive: true });
  await mkdir(target, { recursive: true });
  try {
    await symlink(target, join(root, "codex"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && ["EPERM", "ENOTSUP", "EACCES"].includes(String(error.code))) {
      t.skip("operating system does not permit this test user to create a directory symlink");
      return;
    }
    throw error;
  }

  await assert.rejects(
    prepareIsolatedProviderHome({
      family: "codex",
      role: "peer",
      root,
      platform: process.platform,
    }),
    /symlink/i,
  );
});

test("home plans are deterministic and reject invalid role provider combinations", () => {
  const input = {
    family: "claude",
    role: "lead",
    root: "C:\\Users\\Test User\\provider homes",
    platform: "win32",
  } as const;
  assert.deepEqual(buildIsolatedHomePlan(input), buildIsolatedHomePlan(input));
  assert.throws(() =>
    buildIsolatedHomePlan({
      ...input,
      family: "openai" as never,
    }),
  /unknown slp provider family/i);
  // FIX-07: "reviewer" was this test's invalid-role example; it is now a
  // genuine role, so the negative pin uses a truly unknown role instead.
  assert.throws(() =>
    buildIsolatedHomePlan({
      ...input,
      role: "bogus-role" as never,
    }),
  /unknown slp role/i);
});
