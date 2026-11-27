import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  parseWatcherOutputText,
  validateWatcherOutput,
  QUOTE_MAX_LINES,
  QUOTE_MAX_CHARS,
  MAX_INPUT_TEXT_CHARS,
} from "../../server/attention/watcher-output.ts";

function validOutput(): Record<string, unknown> {
  return {
    attention: [
      {
        class: "urgent",
        trigger: "agent.turn.failed",
        summary: "peer turn failed while implementing schema",
        agents: ["peer-1"],
        refs: ["activity:peer-1:turn-7"],
        // SLP-ATT-01 in-place update justification: the output contract gains the
        // required asOf key (staleness detectability, acceptance item 4). Fixtures
        // gain the key with a valid ISO value; no assertion is weakened or removed.
        asOf: "2026-01-01T00:00:07.000Z",
      },
    ],
    evidenceRefs: ["activity:peer-1:turn-7", "desk:handoff:hb-1"],
    quote: [
      {
        ref: "activity:peer-1:turn-7",
        text: "Error: type mismatch in schema.ts:41",
      },
    ],
    coverage: {
      windowStart: "activity:peer-1:turn-1",
      windowEnd: "activity:peer-1:turn-7",
      agentsObserved: ["peer-1", "lead-1"],
      truncated: false,
    },
    confidence: "high",
    unknowns: [],
  };
}

describe("watcher output validation — valid inputs", () => {
  test("a fully populated valid report validates ok", () => {
    const result = validateWatcherOutput(validOutput());
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.output.attention.length, 1);
      assert.equal(result.output.attention[0]!.class, "urgent");
      assert.equal(result.output.confidence, "high");
      assert.deepEqual(result.output.unknowns, []);
    }
  });

  test("empty attention list is valid (nothing wrong observed)", () => {
    const v = validOutput();
    v.attention = [];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
  });

  test("null coverage window bounds are valid", () => {
    const v = validOutput();
    (v.coverage as Record<string, unknown>).windowStart = null;
    (v.coverage as Record<string, unknown>).windowEnd = null;
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
  });

  test("round-trips through JSON text exactly", () => {
    const result = parseWatcherOutputText(JSON.stringify(validOutput()));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.output.attention[0]!.trigger, "agent.turn.failed");
    }
  });

  test("confidence accepts low/medium/high only", () => {
    for (const confidence of ["low", "medium", "high"]) {
      const v = validOutput();
      v.confidence = confidence;
      assert.equal(validateWatcherOutput(v).ok, true, confidence);
    }
    const v = validOutput();
    v.confidence = "certain";
    assert.equal(validateWatcherOutput(v).ok, false);
  });
});

describe("watcher output validation — malformed inputs never pass", () => {
  test("garbage text is invalid-json", () => {
    const result = parseWatcherOutputText("this is not json at all");
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]!.code, "invalid-json");
  });

  test("empty/whitespace text is invalid-json", () => {
    assert.equal(parseWatcherOutputText("").ok, false);
    assert.equal(parseWatcherOutputText("   \n  ").ok, false);
  });

  test("JSON with trailing garbage is rejected, not leniently extracted", () => {
    const text = JSON.stringify(validOutput()) + "\n\nsome trailing prose the LLM added";
    const result = parseWatcherOutputText(text);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]!.code, "invalid-json");
  });

  test("markdown-fenced JSON is rejected (strict contract)", () => {
    const text = "```json\n" + JSON.stringify(validOutput()) + "\n```";
    const result = parseWatcherOutputText(text);
    assert.equal(result.ok, false);
  });

  test("valid JSON of wrong type (array) is a schema violation", () => {
    const result = parseWatcherOutputText("[]");
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]!.code, "schema-violation");
  });

  test("valid JSON scalar is a schema violation", () => {
    assert.equal(parseWatcherOutputText("42").ok, false);
    assert.equal(parseWatcherOutputText("\"hello\"").ok, false);
  });

  test("unknown top-level keys are rejected (strict object)", () => {
    const v = validOutput();
    v.extraField = "the llm hallucinated a key";
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]!.code, "schema-violation");
  });

  test("unknown keys inside attention items are rejected", () => {
    const v = validOutput();
    (v.attention as Array<Record<string, unknown>>)[0]!.priority = "high";
    assert.equal(validateWatcherOutput(v).ok, false);
  });

  test("missing required key is a schema violation with a path", () => {
    const v = validOutput();
    delete v.confidence;
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, false);
    const diag = result.diagnostics.find((d) => d.code === "schema-violation");
    assert.ok(diag, "schema-violation diagnostic present");
    assert.ok(typeof diag!.path === "string" && diag!.path!.includes("confidence"), `path mentions confidence, got ${diag!.path}`);
  });

  test("wrong attention class enum is rejected", () => {
    const v = validOutput();
    (v.attention as Array<Record<string, unknown>>)[0]!.class = "critical";
    assert.equal(validateWatcherOutput(v).ok, false);
  });

  test("non-string summary is rejected", () => {
    const v = validOutput();
    (v.attention as Array<Record<string, unknown>>)[0]!.summary = 42;
    assert.equal(validateWatcherOutput(v).ok, false);
  });

  test("malformed canonical evidence refs are rejected", () => {
    const v = validOutput();
    v.evidenceRefs = ["not a canonical ref at all!!"];
    assert.equal(validateWatcherOutput(v).ok, false);
    const v2 = validOutput();
    v2.evidenceRefs = ["no-kind-prefix"];
    assert.equal(validateWatcherOutput(v2).ok, false);
  });

  test("oversized inputs are rejected before parsing", () => {
    const huge = " ".repeat(MAX_INPUT_TEXT_CHARS + 10);
    const result = parseWatcherOutputText(huge);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]!.code, "input-too-large");
  });

  test("arrays beyond hard count caps are rejected", () => {
    const v = validOutput();
    v.attention = Array.from({ length: 51 }, (_, i) => ({
      class: "log",
      trigger: "agent.turn.completed",
      summary: `item ${i}`,
      agents: [],
      refs: [],
      asOf: null,
    }));
    assert.equal(validateWatcherOutput(v).ok, false, "51 attention items exceeds cap");
  });

  test("evidence refs beyond cap are rejected", () => {
    const v = validOutput();
    v.evidenceRefs = Array.from({ length: 101 }, (_, i) => `activity:a:${i}`);
    assert.equal(validateWatcherOutput(v).ok, false);
  });

  test("quotes beyond count cap are rejected", () => {
    const v = validOutput();
    v.quote = Array.from({ length: 21 }, (_, i) => ({ ref: `activity:a:${i}`, text: "x" }));
    assert.equal(validateWatcherOutput(v).ok, false);
  });

  test("a single quote beyond the hard character cap is rejected as schema violation", () => {
    const v = validOutput();
    v.quote = [{ ref: "activity:a:1", text: "x".repeat(17_000) }];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]!.code, "schema-violation");
  });

  test("non-object input values are schema violations", () => {
    assert.equal(validateWatcherOutput(null).ok, false);
    assert.equal(validateWatcherOutput(undefined).ok, false);
    assert.equal(validateWatcherOutput("text").ok, false);
    assert.equal(validateWatcherOutput(42).ok, false);
  });
});

describe("watcher output validation — quote truncation normalization", () => {
  test(`quotes over ${QUOTE_MAX_LINES} lines are truncated with flag and diagnostic`, () => {
    const lines = Array.from({ length: 25 }, (_, i) => `line ${i + 1}`);
    const v = validOutput();
    v.quote = [{ ref: "activity:a:1", text: lines.join("\n") }];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true, "over-long quotes normalize instead of failing");
    if (result.ok) {
      const q = result.output.quote[0]!;
      const outLines = q.text.split("\n");
      assert.equal(outLines.length, QUOTE_MAX_LINES, `truncated to ${QUOTE_MAX_LINES} lines`);
      assert.equal(outLines[0], "line 1");
      assert.equal(q.truncated, true, "truncation marked");
      assert.ok(
        result.diagnostics.some((d) => d.code === "quote-truncated"),
        "truncation diagnostic emitted",
      );
    }
  });

  test(`quotes over ${QUOTE_MAX_CHARS} chars are truncated by characters`, () => {
    const v = validOutput();
    v.quote = [{ ref: "activity:a:1", text: "y".repeat(QUOTE_MAX_CHARS + 800) }];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
    if (result.ok) {
      const q = result.output.quote[0]!;
      assert.ok(q.text.length <= QUOTE_MAX_CHARS, `chars bounded, got ${q.text.length}`);
      assert.equal(q.truncated, true);
    }
  });

  test("lines cap applies before char cap composition stays within both bounds", () => {
    const longLines = Array.from({ length: 30 }, (_, i) => `line-${i}-` + "z".repeat(150));
    const v = validOutput();
    v.quote = [{ ref: "activity:a:1", text: longLines.join("\n") }];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
    if (result.ok) {
      const q = result.output.quote[0]!;
      assert.ok(q.text.split("\n").length <= QUOTE_MAX_LINES);
      assert.ok(q.text.length <= QUOTE_MAX_CHARS);
    }
  });

  test("quotes within bounds are not marked truncated and produce no diagnostic", () => {
    const result = validateWatcherOutput(validOutput());
    assert.equal(result.ok, true);
    if (result.ok) {
      const q = result.output.quote[0]!;
      assert.notEqual(q.truncated, true, "no truncation marking");
      assert.ok(!result.diagnostics.some((d) => d.code === "quote-truncated"));
    }
  });

  test("watcher-self-marked truncated flag is preserved", () => {
    const v = validOutput();
    v.quote = [{ ref: "activity:a:1", text: "short", truncated: true }];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.output.quote[0]!.truncated, true);
    }
  });

  test("CRLF line endings count as line separators for the cap", () => {
    const text = Array.from({ length: 15 }, (_, i) => `l${i}`).join("\r\n");
    const v = validOutput();
    v.quote = [{ ref: "activity:a:1", text }];
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.output.quote[0]!.truncated, true, "15 CRLF lines exceed cap of 10");
    }
  });
});

describe("watcher output validation — diagnostics are typed and bounded", () => {
  test("diagnostics carry machine-readable codes and human messages", () => {
    const result = parseWatcherOutputText("{broken");
    assert.equal(result.ok, false);
    const d = result.diagnostics[0]!;
    assert.equal(typeof d.code, "string");
    assert.equal(typeof d.message, "string");
    assert.ok(d.message.length > 0);
  });

  test("multiple schema issues produce multiple diagnostics but bounded", () => {
    const result = validateWatcherOutput({ completely: "wrong" });
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.length >= 1);
    assert.ok(result.diagnostics.length <= 50, "diagnostics bounded");
  });
});

describe("watcher output validation — asOf staleness contract (SLP-ATT-01)", () => {
  test("an attention item missing the asOf key is a schema violation and never passes", () => {
    // Staleness detectability is structural: the key must be present even when null,
    // so a batch can never silently mix stale and current items.
    const v = validOutput();
    delete (v.attention as Array<Record<string, unknown>>)[0]!.asOf;
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.some((d) => d.code === "schema-violation"), true);
  });

  test("asOf accepts ISO 8601 timestamps with zone, milliseconds or offset", () => {
    for (const asOf of ["2026-01-01T00:00:07Z", "2026-01-01T00:00:07.000Z", "2026-01-01T09:00:07+09:00", "2026-01-01T00:00:07"]) {
      const v = validOutput();
      (v.attention as Array<Record<string, unknown>>)[0]!.asOf = asOf;
      assert.equal(validateWatcherOutput(v).ok, true, asOf);
    }
  });

  test("asOf null is valid - explicit absence of timestamped evidence", () => {
    const v = validOutput();
    (v.attention as Array<Record<string, unknown>>)[0]!.asOf = null;
    const result = validateWatcherOutput(v);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.output.attention[0]!.asOf, null);
    }
  });

  test("non-ISO asOf strings are rejected - staleness comparisons require a strict format", () => {
    for (const asOf of ["yesterday", "01/01/2026", "2026-01-01", "turn-7", ""]) {
      const v = validOutput();
      (v.attention as Array<Record<string, unknown>>)[0]!.asOf = asOf;
      assert.equal(validateWatcherOutput(v).ok, false, JSON.stringify(asOf));
    }
  });

  test("wrong-typed asOf values are rejected", () => {
    for (const asOf of [42, true, {}, []]) {
      const v = validOutput();
      (v.attention as Array<Record<string, unknown>>)[0]!.asOf = asOf;
      assert.equal(validateWatcherOutput(v).ok, false, JSON.stringify(asOf));
    }
  });
});
