import { JUDGE_WINDOWS, type Grade } from "./constants.js";
import type { PoolSlot } from "./multiplayer/pool.js";
import { totalTargets } from "./multiplayer/pool.js";

export function grade(dt: number): Grade {
  const absDt = Math.abs(dt);
  if (absDt <= JUDGE_WINDOWS.perfect) return "perfect";
  if (absDt <= JUDGE_WINDOWS.great) return "great";
  if (absDt <= JUDGE_WINDOWS.good) return "good";
  return "miss";
}

/** W5 T19 (item 10) — the LIVE-snapshot accuracy for one player: the committed
 *  `weights_sum` divided by the pool's target count (T10's own comment: "T10
 *  derives accuracy from the committed aggregates"). Returns 0 when the pool
 *  slot is unresolved (no `selected_pool_id` yet, or a content-hash key the
 *  shared pool does not know) — the same guard `accuracyFraction` uses for a
 *  zero denominator. This is the ONLY place the snapshot's `accuracy` field
 *  is computed; the DO and the reconcile pass both call it. */
export function playerAccuracy(weightsSum: number, slot: PoolSlot | undefined): number {
  if (slot === undefined) return 0;
  const targets = totalTargets(slot.chart);
  if (targets === 0) return 0;
  return weightsSum / targets;
}

/** Combo bonus multiplier — PLAN §7.3 "≤5%, documented in code". Tunable. maxCombo clamped to [0, totalTargets]. */
export function comboMultiplier(maxCombo: number, totalTargets: number): number {
  if (totalTargets === 0) return 1;
  const mc = Math.min(Math.max(maxCombo, 0), totalTargets); // bonus can never exceed 5%
  return 1 + 0.05 * (mc / totalTargets);
}

export function scoreFromWeights(sumOfWeights: number, totalTargets: number, maxCombo = 0): number {
  if (totalTargets === 0) return 0;
  const base = (1_000_000 * sumOfWeights) / totalTargets;
  // +1e-7 FP guard: 800000 × 1.025 stores as 819999.9999999999 but the true value is 820000.
  // Genuine fractional scores sit ≥ 1/totalTargets from an integer — always ≫ 1e-7.
  return Math.min(
    Math.floor(base * comboMultiplier(maxCombo, totalTargets) + 1e-7),
    Math.floor(1_000_000 * 1.05),
  );
}

export function accuracyFraction(sumOfWeights: number, totalTargets: number): number {
  if (totalTargets === 0) return 0;
  return sumOfWeights / totalTargets;
}
