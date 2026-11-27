#!/usr/bin/env node
// Explicit-operator desk repair for the SLP room. This is the ONLY invocation
// path for desk repair — never automatic, never agent-tool-triggered.
//
// Usage:
//   node scripts/slp-desk-repair.mjs --desk-dir <path> [--analyze]
//
// --analyze performs read-only classification and exits without mutating anything.
// Without --analyze the repair runs quarantine-first: corrupt artifacts are
// copied byte-exact into the quarantine directory before any mutation, and
// reconstruction refuses with explanation whenever it would be ambiguous.
//
// Exit codes: 0 = healthy/pristine or repaired; 1 = repairable analysis only
// (with --analyze) or invalid usage; 2 = terminal/refused corruption class.

import { analyzeDesk, repairDesk } from "../server/desk/repair.ts";

const args = process.argv.slice(2);
let deskDir;
let analyzeOnly = false;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--desk-dir") {
    deskDir = args[index + 1];
    index += 1;
  } else if (arg === "--analyze") {
    analyzeOnly = true;
  }
}

if (typeof deskDir !== "string" || deskDir.length === 0) {
  console.error("usage: node scripts/slp-desk-repair.mjs --desk-dir <path> [--analyze]");
  process.exit(1);
}

if (analyzeOnly) {
  const analysis = await analyzeDesk(deskDir);
  console.log(JSON.stringify(analysis, null, 2));
  if (analysis.classification === "healthy" || analysis.classification === "pristine") process.exit(0);
  process.exit(analysis.repairable ? 1 : 2);
}

const report = await repairDesk(deskDir);
console.log(JSON.stringify(report, null, 2));
if (typeof report.refusal === "string") {
  console.error(`repair refused: ${report.refusal}`);
  process.exit(2);
}
if (!report.repairable) {
  console.error(`repair refused: ${report.explanation}`);
  process.exit(report.classification === "healthy" || report.classification === "pristine" ? 0 : 2);
}
console.log(`repair complete: class ${report.classification}, ${report.sequencesDropped} sequences dropped, originals quarantined byte-exact`);
process.exit(0);
