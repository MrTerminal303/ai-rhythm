// apps/web/src/app/import/generate-q10.ts
//
// W3 T25b fix r1 — the Q10 decision, extracted as a PURE function so it can be
// unit-tested. Before this, the Retry/Cancel surface in `page.tsx` had ZERO
// coverage: deleting it left every gate green.
//
// Q10 in one sentence: when a generation FAILS or runs OVER ITS BUDGET, the user
// is offered Retry and Cancel — and the app NEVER silently switches to another
// generator. W7 T29: the generator is now `ensomi-r2` (flux-v1 retired from
// this page; packages/chartgen/flux-v1.ts stays in the tree untouched).
//
// This module owns NO React state and NO I/O: it maps a run's OUTCOME to a
// rendering DECISION. The page applies the decision.

/** Structured generation failure — mirrors FluxGenerateError's constructor shape
 * so the decision table's `instanceof` code extraction keeps working. The
 * adapter (generate-ensomi.ts) rejects with THIS, never a bare Error. */
export class EnsomiGenerateError extends Error {
  constructor(
    readonly code: "timeout" | "cancelled" | "validation" | "internal",
    message?: string,
  ) {
    super(message ?? code);
    this.name = "EnsomiGenerateError";
  }
}

/** The generator that produced the chart. The ONLY one (Q10: no silent switch). */
export const GENERATOR_ID = "ensomi-r2" as const;

/**
 * The Q10 request budget. @ensomi/runtime@0.4.0 exports NO timeout constant
 * (checked: src/index.d.ts + src/*.js — its API is callback/await based with
 * no built-in budget), so the budget is APP-LEVEL. The name is *request*, not
 * *generation*, because the clock covers Worker startup + model load +
 * generate (a fresh Worker per request — see generate-ensomi.ts). 2026-12-12
 * operator measurement: a real track's generation takes 3–4 min, so 10 min
 * gives ~2.5× headroom (the old 20 s budget killed good runs).
 */
export const ENSOMI_REQUEST_TIMEOUT_MS = 600_000;

/** The Q10 budget the page passes to the generator (T29 R2 keeps the export name). */
export const GENERATE_TIMEOUT_MS = ENSOMI_REQUEST_TIMEOUT_MS;

/** What ended a generation run. */
export interface GenerateOutcome {
  /**
   * The AbortSignal fired — the USER cancelled. A user cancel is NOT a failure:
   * the run just stops and the page re-enables Generate. The request budget
   * timeout does NOT set the abort flag, so an over-budget run arrives
   * here as a `timeout` ERROR and DOES get the Retry/Cancel surface.
   */
  cancelled: boolean;
  /** The failure that ended the run, if any (null/undefined = the run succeeded). */
  error?: unknown;
}

/** The rendering decision the page applies. */
export interface GenerateUiDecision {
  /** The Q10 error block is visible. */
  showError: boolean;
  /** Retry is offered. */
  showRetry: boolean;
  /** Cancel is offered. */
  showCancel: boolean;
  /** The message inside the error block (null when no block). */
  message: string | null;
  /**
   * The generator's structured error code — "timeout" (over budget), "validation",
   * "internal" or "cancelled" — or null for a failure that carried none.
   */
  code: string | null;
  /**
   * The generator the run used. It is ALWAYS `ensomi-r2`: Q10 forbids a silent
   * generator switch, so no decision may name a different generator.
   */
  generatorId: typeof GENERATOR_ID;
}

const NO_ERROR: GenerateUiDecision = {
  showError: false,
  showRetry: false,
  showCancel: false,
  message: null,
  code: null,
  generatorId: GENERATOR_ID,
};

/**
 * The Q10 decision table.
 *
 * | outcome                       | error block | Retry | Cancel | code        |
 * |-------------------------------|-------------|-------|--------|-------------|
 * | user cancelled                | no          | no    | no     | null        |
 * | success                       | no          | no    | no     | null        |
 * | over budget (timeout)         | YES         | YES   | YES    | "timeout"   |
 * | validation failure            | YES         | YES   | YES    | "validation"|
 * | internal failure              | YES         | YES   | YES    | "internal"  |
 * | any other failure             | YES         | YES   | YES    | null        |
 *
 * Every row keeps the SAME generator (`ensomi-r2`) — a failure never switches it.
 */
export function decideGenerateUi(outcome: GenerateOutcome): GenerateUiDecision {
  if (outcome.cancelled) return { ...NO_ERROR };
  if (outcome.error === undefined || outcome.error === null) return { ...NO_ERROR };
  const err = outcome.error;
  const code = err instanceof EnsomiGenerateError ? err.code : null;
  const detail = err instanceof Error ? err.message : String(err);
  return {
    showError: true,
    showRetry: true,
    showCancel: true,
    message:
      code === null ? `Generation failed: ${detail}` : `Generation failed (${code}): ${detail}`,
    code,
    generatorId: GENERATOR_ID,
  };
}
