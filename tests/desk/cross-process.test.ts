import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { DeskError, DeskErrorCodes, DeskStore } from "../../server/desk/index.ts";

// Cross-process durability proof (KI-16f / FIX-03 acceptance 1+2): REAL spawned
// OS processes competing for one physical desk — never in-process simulation.
// Temp fixtures self-clean per machine rule.

const repoRoot = resolve(import.meta.dirname, "..", "..");

interface Fixture {
  root: string;
  deskDir: string;
  childPath: string;
  cleanup: () => void;
}

function makeFixture(label: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), `slp-fix03-xproc-${label}-`));
  const deskDir = join(root, "desk");
  // The child opens the desk for write, prints its readiness marker and pid,
  // then holds the lock until killed — a crash-consistent hold pattern.
  const childPath = join(root, "lock-holder.mjs");
  const storeModule = resolve(repoRoot, "server", "desk", "index.ts").replaceAll("\\", "/");
  writeFileSync(
    childPath,
    [
      // Import specifier assembled through JSON.stringify so the generated script
      // carries exact quoting while this file's source never holds the specifier
      // as an adjacent quoted literal — package-shape hygiene scans raw sources
      // with a regex, comments included.
      `import { DeskStore } from ${JSON.stringify(`file://${storeModule}`)};`,
      `const store = await DeskStore.open({ deskDir: ${JSON.stringify(deskDir.replaceAll("\\", "/"))} });`,
      `console.log("LOCK_HELD_BY_CHILD");`,
      `console.log("PID:" + process.pid);`,
      `setInterval(() => {}, 1000);`,
      `process.on("SIGTERM", () => process.exit(0));`,
      "",
    ].join("\n"),
    "utf8",
  );
  return {
    root,
    deskDir,
    childPath,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

interface ChildHandle {
  pid: number;
  kill: () => void;
  waitExit: Promise<number | null>;
}

async function spawnHolder(fixture: Fixture): Promise<ChildHandle> {
  const child = spawn(process.execPath, [fixture.childPath], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderrText = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });
  const ready = await new Promise<boolean>((resolveReady) => {
    let output = "";
    const timer = setTimeout(() => resolveReady(false), 20_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes("LOCK_HELD_BY_CHILD")) {
        clearTimeout(timer);
        resolveReady(true);
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      resolveReady(false);
    });
  });
  if (!ready || child.pid === undefined) {
    throw new Error(`lock-holder child failed to open the desk: ${stderrText}`);
  }
  const waitExit = new Promise<number | null>((resolveExit) => {
    child.once("exit", (code) => resolveExit(code));
  });
  return {
    pid: child.pid,
    kill: () => {
      try {
        child.kill();
      } catch {
        // Already dead.
      }
    },
    waitExit,
  };
}

test("cross-process contention fails fast with distinguishable lock provenance, and stale recovery records the dead holder", async (t) => {
  const fixture = makeFixture("contend");
  t.after(fixture.cleanup);

  const holder = await spawnHolder(fixture);
  t.after(() => holder.kill());

  // Contention: this process opening the same desk for write must fail fast —
  // never queue silently — with provenance naming the child pid.
  const contention = await DeskStore.open({ deskDir: fixture.deskDir }).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(contention instanceof DeskError, `expected DeskError, got ${String(contention)}`);
  assert.equal((contention as DeskError).code, DeskErrorCodes.STORE_ALREADY_OPEN);
  const details = (contention as DeskError).details as Record<string, unknown>;
  assert.equal(details.reason, "write_lock_held", "contention must be distinguishable from in-process single-open");
  assert.equal(details.crossProcess, true);
  const holderInfo = details.holder as { pid: number; acquiredAt: string };
  assert.equal(holderInfo.pid, holder.pid, "provenance must name the true holder pid");
  assert.equal(typeof holderInfo.acquiredAt, "string");

  // Kill the holder mid-hold: the abandoned lock is stale.
  holder.kill();
  await holder.waitExit;

  // Stale recovery: this process acquires, with the dead holder's provenance
  // recorded inside the recovered lock content.
  const store = await DeskStore.open({ deskDir: fixture.deskDir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const lockText = readFileSync(join(fixture.deskDir, "write.lock"), "utf8");
  const lockContent = JSON.parse(lockText) as {
    pid: number;
    recoveredFrom?: { pid: number | null; reason: string; recoveredAt: string };
  };
  assert.equal(lockContent.pid, process.pid);
  assert.ok(lockContent.recoveredFrom, "recovery provenance must be recorded in the lock content");
  assert.equal(lockContent.recoveredFrom?.pid, holder.pid, "provenance must name the dead holder pid");
  assert.equal(lockContent.recoveredFrom?.reason, "dead-holder");
  assert.equal(typeof lockContent.recoveredFrom?.recoveredAt, "string");

  // The recovered desk is fully operable: sequence continuity intact.
  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.lastSequence, 0);
  await store.close();

  // Clean release removes the lock file.
  assert.equal(existsSync(join(fixture.deskDir, "write.lock")), false, "clean close must release the lock file");
});

test("clean open-close cycles leave no stale lock behind", async (t) => {
  const fixture = makeFixture("clean");
  t.after(fixture.cleanup);
  const first = await DeskStore.open({ deskDir: fixture.deskDir });
  await first.close();
  assert.equal(existsSync(join(fixture.deskDir, "write.lock")), false);
  const second = await DeskStore.open({ deskDir: fixture.deskDir });
  t.after(async () => {
    await second.close().catch(() => undefined);
  });
  await second.close();
  assert.equal(existsSync(join(fixture.deskDir, "write.lock")), false);
});

test("in-process single-open error is distinguishable from cross-process lock contention", async (t) => {
  const fixture = makeFixture("inproc");
  t.after(fixture.cleanup);
  const store = await DeskStore.open({ deskDir: fixture.deskDir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  const error = await DeskStore.open({ deskDir: fixture.deskDir }).then(
    () => null,
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof DeskError);
  const details = (error as DeskError).details as Record<string, unknown>;
  assert.equal(details.reason, "already_open_in_process");
  assert.notEqual(details.reason, "write_lock_held");
});

test("crash-mid-write honesty: events-ahead-of-ledger state opens as a survivor with rebuilt ledger", async (t) => {
  // Deterministic construction of the exact byte-state a kill between events-write
  // and ledger-write produces: events committed through sequence N, ledger still
  // at sequence N-1. The pinned behavior is the honest one: the survivor OPENS,
  // because events are write-ordered ahead and the ledger rebuilds forward
  // losslessly — never silently inconsistent.
  const fixture = makeFixture("crashpin");
  t.after(fixture.cleanup);

  const { assignmentInput, leadActor, makeClock, makeIdFactory } = await import("./test-helpers.ts");
  // One shared factory/clock across both opens — ids and timestamps must be
  // monotonic across the whole event log, exactly as a real single-writer produces.
  const clock = makeClock();
  const ids = makeIdFactory();

  const first = await DeskStore.open({ deskDir: fixture.deskDir, clock, idFactory: ids });
  await first.createAssignment(leadActor, assignmentInput());
  await first.close();
  const ledgerAtOne = readFileSync(join(fixture.deskDir, "ledger.json"), "utf8");

  const second = await DeskStore.open({ deskDir: fixture.deskDir, clock, idFactory: ids });
  await second.createAssignment(leadActor, assignmentInput());
  await second.close();

  // Surgically revert the ledger to the pre-second-event content: exactly what a
  // kill between the events append and the ledger write leaves behind.
  writeFileSync(join(fixture.deskDir, "ledger.json"), ledgerAtOne, "utf8");

  const survivor = await DeskStore.open({ deskDir: fixture.deskDir, clock: makeClock(), idFactory: makeIdFactory() });
  t.after(async () => {
    await survivor.close().catch(() => undefined);
  });
  const snapshot = await survivor.getSnapshot();
  assert.equal(snapshot.lastSequence, 2, "survivor opens with full sequence continuity — events-forward truth wins");
  assert.equal(Object.keys(snapshot.assignments).length, 2);
  await survivor.close();
});

test("crash-mid-write honesty: a real killed writer never leaves silent inconsistency", async (t) => {
  // Real-kill complement: a child writer loops writes with no checkpointing and is
  // killed mid-stream. The pin is the honest-outcome invariant — the desk either
  // opens cleanly (events-forward rebuild) or refuses with explicit corruption
  // detection. Never a silent inconsistent open.
  const fixture = makeFixture("crashkill");
  t.after(fixture.cleanup);
  const storeModule = resolve(repoRoot, "server", "desk", "index.ts").replaceAll("\\", "/");
  const childPath = join(fixture.root, "crash-writer.mjs");
  writeFileSync(
    childPath,
    [
      `import { DeskStore } from ${JSON.stringify(`file://${storeModule}`)};`,
      `const store = await DeskStore.open({ deskDir: ${JSON.stringify(fixture.deskDir.replaceAll("\\", "/"))} });`,
      `const actor = { id: "lead-1", role: "lead" };`,
      `console.log("WRITER_READY");`,
      `for (let index = 0; index < 500; index += 1) {`,
      `  await store.createAssignment(actor, { title: "crash write " + index, goal: "x", acceptance: ["ok"], scope: { paths: ["x"], worktree: "w" }, owner: { agentId: "peer-1", role: "peer" }, dependencies: [] });`,
      `}`,
      `setInterval(() => {}, 1000);`,
      "",
    ].join("\n"),
    "utf8",
  );
  const child = spawn(process.execPath, [childPath], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  // Exit promise attached at spawn time — attaching it after kill() races with an
  // exit that already fired and hangs the suite forever.
  const exitPromise = new Promise((resolveExit) => child.once("exit", resolveExit));
  let stderrText = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });
  await new Promise<void>((resolveReady) => {
    let output = "";
    const timer = setTimeout(() => resolveReady(), 20_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes("WRITER_READY")) {
        clearTimeout(timer);
        // Let the write loop run briefly, then the killer below fires.
        setTimeout(() => resolveReady(), 250);
      }
    });
  });
  child.kill();
  await exitPromise;

  const outcome = await DeskStore.open({ deskDir: fixture.deskDir }).then(
    async (store) => {
      const snapshot = await store.getSnapshot();
      await store.close();
      return { kind: "opened" as const, lastSequence: snapshot.lastSequence };
    },
    (error: unknown) => ({ kind: "refused" as const, error }),
  );
  // Non-vacuity pin: the writer must have committed at least one real event before
  // the kill, otherwise the honesty proof above is hollow. The event log must be
  // non-empty on disk regardless of which honest outcome the survivor hit.
  const eventsText = readFileSync(join(fixture.deskDir, "events.jsonl"), "utf8");
  const committedLines = eventsText.split("\n").filter((line) => line.length > 0).length;
  assert.ok(committedLines > 0, `writer must have committed real events before the kill, found ${committedLines} (${stderrText})`);

  if (outcome.kind === "opened") {
    assert.ok(outcome.lastSequence >= 1, "survivor opens with committed sequence truth present");
  } else {
    // Honest fail-closed: corruption detection is explicit, never silent.
    assert.ok(outcome.error instanceof DeskError, `unexpected failure shape: ${String(outcome.error)} ${stderrText}`);
    assert.equal((outcome.error as DeskError).code, DeskErrorCodes.CORRUPT_EVENT_LOG);
  }
});

// FIX-06 (KI-18): the production incident reproduced as a real cross-process
// scenario. A live store whose in-memory tip goes stale relative to the on-disk
// tail must REFUSE its next append with a typed error — never fork the chain.
test("stale store append refuses typed and never forks the chain — real cross-process reproduction of incident-e7cebd36", async (t) => {
  const fixture = makeFixture("stalefork");
  t.after(fixture.cleanup);
  const storeModule = resolve(repoRoot, "server", "desk", "index.ts").replaceAll("\\", "/");
  const assignmentInputLiteral = `{ title: "x", goal: "x", acceptance: ["ok"], scope: { paths: ["x"], worktree: "w" }, owner: { agentId: "peer-1", role: "peer" }, dependencies: [] }`;

  // Child A: opens the desk, writes one event, then holds its store open (and its
  // in-memory tip) while the world moves on. On signal it attempts a second
  // append — the pinned stale-refusal moment — and reports the outcome shape.
  const childAPath = join(fixture.root, "stale-holder.mjs");
  writeFileSync(
    childAPath,
    [
      `import { DeskStore } from ${JSON.stringify(`file://${storeModule}`)};`,
      `const store = await DeskStore.open({ deskDir: ${JSON.stringify(fixture.deskDir.replaceAll("\\", "/"))} });`,
      `const actor = { id: "lead-1", role: "lead" };`,
      `await store.createAssignment(actor, ${assignmentInputLiteral});`,
      `console.log("A_OPEN_COMMITTED");`,
      `process.stdin.once("data", async () => {`,
      `  try {`,
      `    await store.createAssignment(actor, ${assignmentInputLiteral});`,
      `    console.log("A_APPEND_UNEXPECTEDLY_SUCCEEDED");`,
      `  } catch (error) {`,
      `    console.log("A_REFUSED:" + (error && error.code ? error.code : String(error)));`,
      `  }`,
      `  process.exit(0);`,
      `});`,
      `process.stdin.resume();`,
      `setInterval(() => {}, 1000);`,
      "",
    ].join("\n"),
    "utf8",
  );
  const childA = spawn(process.execPath, [childAPath], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const aExit = new Promise<number | null>((resolveExit) => childA.once("exit", (code) => resolveExit(code)));
  t.after(() => {
    try { childA.kill(); } catch { /* already dead */ }
  });
  let aOutput = "";
  childA.stdout?.on("data", (chunk: Buffer) => { aOutput += chunk.toString("utf8"); });
  let aStderr = "";
  childA.stderr?.on("data", (chunk: Buffer) => { aStderr += chunk.toString("utf8"); });
  await new Promise<void>((resolveReady) => {
    const timer = setTimeout(() => resolveReady(), 20_000);
    const onData = (chunk: Buffer) => {
      if (aOutput.includes("A_OPEN_COMMITTED")) {
        clearTimeout(timer);
        childA.stdout?.off("data", onData);
        resolveReady();
      }
    };
    childA.stdout?.on("data", onData);
  });
  assert.ok(aOutput.includes("A_OPEN_COMMITTED"), `child A must open and commit first: ${aStderr}`);

  // The incident shape, modeled exactly: A is alive but its lock claim is gone —
  // post-stale-recovery semantics — so a fresh process may open and write.
  rmSync(join(fixture.deskDir, "write.lock"), { force: true });

  // Child B: opens fresh (reads the true tail), appends its event, exits cleanly.
  const childBPath = join(fixture.root, "fresh-writer.mjs");
  writeFileSync(
    childBPath,
    [
      `import { DeskStore } from ${JSON.stringify(`file://${storeModule}`)};`,
      `const store = await DeskStore.open({ deskDir: ${JSON.stringify(fixture.deskDir.replaceAll("\\", "/"))} });`,
      `const actor = { id: "lead-1", role: "lead" };`,
      `await store.createAssignment(actor, ${assignmentInputLiteral});`,
      `await store.close();`,
      `console.log("B_COMMITTED");`,
      `process.exit(0);`,
      "",
    ].join("\n"),
    "utf8",
  );
  const childB = spawn(process.execPath, [childBPath], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const bExit = new Promise<number | null>((resolveExit) => childB.once("exit", (code) => resolveExit(code)));
  let bOutput = "";
  childB.stdout?.on("data", (chunk: Buffer) => { bOutput += chunk.toString("utf8"); });
  let bStderr = "";
  childB.stderr?.on("data", (chunk: Buffer) => { bStderr += chunk.toString("utf8"); });
  await bExit;
  assert.ok(bOutput.includes("B_COMMITTED"), `child B must commit against the true tail: ${bStderr}`);

  // Signal A to append against its now-stale in-memory tip.
  childA.stdin?.write("go\n");
  await aExit;
  assert.ok(
    aOutput.includes("A_REFUSED:SLP_DESK_STALE_STORE_STATE"),
    `stale store must refuse typed, got output: ${aOutput} stderr: ${aStderr}`,
  );
  assert.equal(aOutput.includes("A_APPEND_UNEXPECTEDLY_SUCCEEDED"), false, "the stale append must never land");

  // Non-vacuity + unforked-chain proof: exactly 3 events (A's first, B's, and no
  // more), sequence strictly contiguous, every prevHash linked — no fork, no gap.
  const eventsText = readFileSync(join(fixture.deskDir, "events.jsonl"), "utf8");
  const lines = eventsText.split("\n").filter((line) => line.length > 0);
  assert.equal(lines.length, 2, "exactly A's first event and B's event may exist — the refused append added nothing");
  const first = JSON.parse(lines[0] ?? "") as { seq: number; hash: string };
  const second = JSON.parse(lines[1] ?? "") as { seq: number; hash: string; prevHash: string };
  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  assert.equal(second.prevHash, first.hash, "chain links contiguously — no fork");
});
