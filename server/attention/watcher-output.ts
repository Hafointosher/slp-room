/**
 * Watcher output contract: the exact JSON schema a watcher agent must
 * return, plus strict validation and bounded normalization.
 *
 * Strictness rule: structurally malformed output (bad JSON, wrong
 * types, unknown keys, arrays past hard caps) is rejected wholesale —
 * it never routes to the Supervisor — and produces typed diagnostics.
 * Content that merely exceeds soft evidence bounds (quote text over
 * 10 lines / 2000 chars) is truncated in place, marked truncated, and
 * reported as a non-fatal diagnostic, because evidence size is a
 * prompt-safety concern, not a contract violation.
 */
import { z } from "zod";

export const MAX_INPUT_TEXT_CHARS = 256 * 1024;
export const ATTENTION_MAX_ITEMS = 50;
export const EVIDENCE_REFS_MAX = 100;
export const REF_MAX_CHARS = 512;
export const QUOTE_MAX_COUNT = 20;
export const QUOTE_HARD_MAX_CHARS = 16_384;
export const QUOTE_MAX_LINES = 10;
export const QUOTE_MAX_CHARS = 2_000;
export const SUMMARY_MAX_CHARS = 1_000;
export const TRIGGER_MAX_CHARS = 128;
export const AGENT_ID_MAX_CHARS = 128;
export const AGENTS_PER_ITEM_MAX = 16;
export const REFS_PER_ITEM_MAX = 16;
export const UNKNOWNS_MAX = 50;
export const UNKNOWN_MAX_CHARS = 500;
export const COVERAGE_AGENTS_MAX = 64;
export const COVERAGE_WINDOW_MAX_CHARS = 512;
export const MAX_DIAGNOSTICS = 50;

/**
 * Canonical refs are `kind:payload` tokens the plugin can resolve
 * (e.g. `activity:peer-1:turn-7`, `desk:handoff:hb-1`): lowercase kind
 * prefix, no whitespace, bounded length.
 */
export const CANONICAL_REF_REGEX = /^[a-z][a-z0-9-]*:\S+$/;

const refSchema = z
  .string()
  .max(REF_MAX_CHARS)
  .regex(CANONICAL_REF_REGEX, "canonical ref must be lowercase-kind:payload without whitespace");

export const attentionClassSchema = z.enum(["urgent", "report", "log"]);
export type AttentionClass = z.infer<typeof attentionClassSchema>;

/**
 * Staleness contract: every attention item carries an explicit `asOf` key —
 * the ISO 8601 timestamp of the newest primary evidence backing the item,
 * or null when no timestamped evidence exists. The key is required even
 * when null so a batch can never silently mix stale and current items:
 * every item's temporal positioning is visible by construction (KI-05).
 */
export const ASOF_MAX_CHARS = 64;
export const ASOF_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/;

export const asOfSchema = z.union([z.string().max(ASOF_MAX_CHARS).regex(ASOF_ISO_REGEX, "asOf must be an ISO 8601 timestamp"), z.null()]);

export const attentionItemSchema = z.strictObject({
  class: attentionClassSchema,
  trigger: z.string().min(1).max(TRIGGER_MAX_CHARS),
  summary: z.string().min(1).max(SUMMARY_MAX_CHARS),
  agents: z.array(z.string().min(1).max(AGENT_ID_MAX_CHARS)).max(AGENTS_PER_ITEM_MAX),
  refs: z.array(refSchema).max(REFS_PER_ITEM_MAX),
  asOf: asOfSchema,
});
export type AttentionItem = z.infer<typeof attentionItemSchema>;

export const quoteSchema = z.strictObject({
  ref: refSchema,
  text: z.string().max(QUOTE_HARD_MAX_CHARS),
  truncated: z.boolean().optional(),
});
export type Quote = z.infer<typeof quoteSchema>;

export const coverageSchema = z.strictObject({
  windowStart: z.string().max(COVERAGE_WINDOW_MAX_CHARS).nullable(),
  windowEnd: z.string().max(COVERAGE_WINDOW_MAX_CHARS).nullable(),
  agentsObserved: z.array(z.string().min(1).max(AGENT_ID_MAX_CHARS)).max(COVERAGE_AGENTS_MAX),
  truncated: z.boolean(),
});
export type Coverage = z.infer<typeof coverageSchema>;

export const confidenceSchema = z.enum(["low", "medium", "high"]);
export type Confidence = z.infer<typeof confidenceSchema>;

export const watcherOutputSchema = z.strictObject({
  attention: z.array(attentionItemSchema).max(ATTENTION_MAX_ITEMS),
  evidenceRefs: z.array(refSchema).max(EVIDENCE_REFS_MAX),
  quote: z.array(quoteSchema).max(QUOTE_MAX_COUNT),
  coverage: coverageSchema,
  confidence: confidenceSchema,
  unknowns: z.array(z.string().min(1).max(UNKNOWN_MAX_CHARS)).max(UNKNOWNS_MAX),
});
export type WatcherOutput = z.infer<typeof watcherOutputSchema>;

export type DiagnosticCode =
  | "input-too-large"
  | "invalid-json"
  | "schema-violation"
  | "quote-truncated";

export interface ValidationDiagnostic {
  readonly code: DiagnosticCode;
  readonly message: string;
  readonly path?: string;
}

export type WatcherValidation =
  | { readonly ok: true; readonly output: WatcherOutput; readonly diagnostics: readonly ValidationDiagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly ValidationDiagnostic[] };

function clampText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function issuePath(path: readonly (string | number | symbol)[]): string {
  if (path.length === 0) return "(root)";
  return path.map((p) => String(p)).join(".");
}

function schemaDiagnostics(error: z.ZodError): ValidationDiagnostic[] {
  const diagnostics: ValidationDiagnostic[] = [];
  for (const issue of error.issues.slice(0, MAX_DIAGNOSTICS)) {
    diagnostics.push({
      code: "schema-violation",
      message: clampText(issue.message, 300),
      path: issuePath(issue.path),
    });
  }
  return diagnostics;
}

/**
 * Split evidence text into lines on any line-ending style, truncate to
 * the line cap, then to the character cap. Returns null when nothing
 * needed truncation.
 */
export function truncateQuoteText(text: string): { text: string; truncated: boolean } {
  let truncated = false;
  let out = text;
  const lines = out.split(/\r\n|\r|\n/);
  if (lines.length > QUOTE_MAX_LINES) {
    out = lines.slice(0, QUOTE_MAX_LINES).join("\n");
    truncated = true;
  }
  if (out.length > QUOTE_MAX_CHARS) {
    out = out.slice(0, QUOTE_MAX_CHARS);
    truncated = true;
  }
  return { text: out, truncated };
}

/**
 * Validate an already-parsed value against the watcher output schema,
 * then normalize evidence quotes within prompt-safe bounds. Structure
 * is strict: unknown keys, wrong types and hard-cap overflows fail.
 */
export function validateWatcherOutput(value: unknown): WatcherValidation {
  const parsed = watcherOutputSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, diagnostics: schemaDiagnostics(parsed.error) };
  }
  const diagnostics: ValidationDiagnostic[] = [];
  const quotes = parsed.data.quote.map((quote, index) => {
    const result = truncateQuoteText(quote.text);
    if (!result.truncated) {
      return quote;
    }
    diagnostics.push({
      code: "quote-truncated",
      message: `quote[${index}] exceeded evidence bounds and was truncated to at most ${QUOTE_MAX_LINES} lines / ${QUOTE_MAX_CHARS} chars`,
      path: `quote.${index}.text`,
    });
    return { ref: quote.ref, text: result.text, truncated: true };
  });
  const output: WatcherOutput = { ...parsed.data, quote: quotes };
  return { ok: true, output, diagnostics };
}

/**
 * Full ingest pipeline for raw watcher text: size guard first, strict
 * JSON parse (no lenient extraction of fenced/prose-wrapped output —
 * the contract is exact JSON), then schema validation + normalization.
 */
export function parseWatcherOutputText(text: string): WatcherValidation {
  if (typeof text !== "string") {
    return {
      ok: false,
      diagnostics: [{ code: "invalid-json", message: "watcher output must be a JSON text string" }],
    };
  }
  if (text.length > MAX_INPUT_TEXT_CHARS) {
    return {
      ok: false,
      diagnostics: [
        {
          code: "input-too-large",
          message: `watcher output is ${text.length} chars, exceeding the ${MAX_INPUT_TEXT_CHARS} char input bound`,
        },
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      diagnostics: [
        { code: "invalid-json", message: `watcher output is not valid JSON: ${clampText(message, 300)}` },
      ],
    };
  }
  return validateWatcherOutput(value);
}
