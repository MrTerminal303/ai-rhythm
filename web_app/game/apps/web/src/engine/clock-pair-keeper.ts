// apps/web/src/engine/clock-pair-keeper.ts
// W5 T18 (A1 clock-pair mitigation — measure, then fix): the brief's "keeper" shape,
// implemented against the REAL ClockPair type (apps/web/src/engine/time-math.ts) and the
// existing ClockPairKeeper (clock-pair.ts).
//
// The brief's literal `keepPair(a: { previous, next, opts }): ClockPair` signature is a
// SHORTHAND in the W5 PLAN (its `ClockPair` = { ctxTimeS, perfTimeMs, ageMs } is a
// redeclaration, NOT the repo's ClockPair). The real pair is:
//   type ClockPair = { performanceTimeMs, contextTimeSeconds, source, sampledAt }
// (branded CtxSec/PerfMs — see time-math.ts / branded.ts).
//
// D43 policy: MEASURE the pair-age vs mapping-error curve FIRST (e2e/w5-clock-pair.spec.ts),
// THEN either implement keepPair to cap pair age / re-sample before a judgement batch,
// or record the flat-curve ceiling in EVIDENCE.md. This module is the mitigation's
// decision function — it does NOT change the live game loop until the measurement says
// the curve scales with age (brief step 3).
import type { ClockPair } from "./time-math.js";

export interface KeeperOptions {
  /** Max pair age before a fresh sample is forced (ms). Default: 1000 (the ClockPairKeeper
   *  cache bound; never widened). */
  maxPairAgeMs: number;
  /** Re-sample BEFORE a judgement batch if the pair is older than this (ms). Shorter than
   *  maxPairAgeMs — the resync window the mitigation tries to shrink. */
  resampleBeforeBatchMs: number;
}

/** The default keeper options — mirrors the live ClockPairKeeper's 1 s cache + the
 *  mitigation's 50 ms resync window (the "shorten the resync window" lever). */
export const DEFAULT_KEEPER_OPTIONS: KeeperOptions = {
  maxPairAgeMs: 1000,
  resampleBeforeBatchMs: 50,
};

export interface KeepPairArgs {
  /** The pair the game last used to map an input (or null on a fresh / post-invalidate tick). */
  previous: ClockPair | null;
  /** The pair to consider now (freshly sampled, or the cached one the caller wants to reuse). */
  next: ClockPair;
  /** The options governing the cap / resample decisions. */
  opts: KeeperOptions;
}

/**
 * Decide whether to keep `next` or force a re-sample, given `previous`.
 *
 * The decision is the ONE piece the live loop will call (when the measurement says the
 * curve scales with age):
 *  - if `previous` is null (fresh / post-invalidate) → always take `next` (a fresh sample).
 *  - else if `next.sampledAt - previous.sampledAt >= opts.maxPairAgeMs` → take `next`
 *    (the cache has genuinely aged out — a fresh sample is mandatory).
 *  - else if we are ABOUT to run a judgement batch (the caller flags it by passing a
 *    pair whose age exceeds `opts.resampleBeforeBatchMs`) → take `next` (re-sample before
 *    the batch, per brief step 3).
 *  - otherwise → keep `previous` (the cached pair is young enough; no re-sample needed).
 *
 * The function is PURE (no ctx read, no allocation) so the unit test pins the decision
 * table and the live loop can call it with the same objects it already holds.
 */
export function keepPair(a: KeepPairArgs): ClockPair {
  const { previous, next, opts } = a;
  if (previous === null) return next;
  const age = next.sampledAt - previous.sampledAt;
  if (age >= opts.maxPairAgeMs) return next;           // hard cap — the pair has aged out
  // Note: the hard cap is already enforced by ClockPairKeeper.get(); this branch exists so
  // the decision table stays self-contained when the live loop adopts keepPair directly.
  // The "re-sample before a judgement batch" lever: the caller invokes keepPair RIGHT
  // before a batch only when it wants to re-sample; a pair older than resampleBeforeBatchMs
  // is the re-sample trigger. A pair younger than that is kept (the batch is small enough
  // that the cached pair's mapping error is within the budget — this is what the
  // age-vs-error curve measures).
  if (age >= opts.resampleBeforeBatchMs) return next;   // resample-before-batch window
  return previous;
}
