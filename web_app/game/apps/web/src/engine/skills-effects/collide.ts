/**
 * Collide (attack) — gameplay effect + highwayLayer renderer arm.
 *
 * W8 T61 — the renderer arm for the collide row's fx_start/fx_end lifecycle.
 *
 * Operator ruling (W8 plan, T61 "in-page fallback, no popup"): the effect is
 * an IN-PAGE displacement of the target pane's highwayLayer — no DOM ghost
 * div, no real browser popups. Real §8.6 popups stay optional W9/future.
 *
 * Displacement implementation is SHARED with shake (the two are slot
 * occupants of the same obscuring slot, mutually exclusive by construction —
 * one shared displacement path is the design, not an optimization). collide
 * converts the frozen `magnPct: 20` contract into pixel magnitude — 20 % of
 * the target pane width — applied center-merge, and rides
 * `applyShakeToHighway` with its own offset pair (the shared path's
 * optional-offsets seam); shake's seeded 12 px scatter never applies.
 *
 * Static equivalent (C10): the SAME 20 % displacement with NO drift — the
 * offsets collapse to the single frozen magnitude applied once, constant for
 * the whole activation. Off / Low / Full and both effective Reduce Motion
 * states never weaken the displacement; only decorative motion is reduced
 * (and collide has none — its displacement IS the restriction).
 *
 * D57: the effect applies to highwayLayer only. `filterArea` is bounded to
 * the affected pane's rect so caster-mirror panes are pixel-identical to the
 * no-effect frame (C4 pixel-isolation invariant). contactLayer/hudLayer are
 * never touched (the bounded-region contract).
 */
import type { Container } from "pixi.js";
import { C10_FROZEN } from "@airhythm/shared";
import { applyShakeToHighway, removeShakeFromHighway } from "./shake.js";

/** The frozen 20 % displacement magnitude (C10 control point). */
export const COLLIDE_MAGN_PCT = C10_FROZEN.collide.magnPct;

/**
 * The displacement magnitude in pixels for a target pane of `paneWidth`.
 * Full = static = 20 % of the target pane width. The value is derived ONLY
 * from the registry-frozen magnPct — no tier, no drift.
 */
export function collideDisplacePx(paneWidth: number): number {
  return (paneWidth * COLLIDE_MAGN_PCT) / 100;
}

/**
 * collide's displacement offsets, in the shared path's position shape.
 *
 * Full mode: a 2-point center-merge pair at ±half the full magnitude (the
 * collision is a merge, not a scatter). Static mode: the SAME pair — no
 * drift, no time-varying component. Both modes carry the identical
 * restriction; mode never weakens the magnitude.
 */
export function collideOffsets(
  paneWidth: number,
  staticMode: boolean = false,
): ReadonlyArray<{ x: number; y: number }> {
  const px = collideDisplacePx(paneWidth);
  void staticMode; // static == full for collide: same displacement, no drift
  // Center-merge: the target pane's highway shifts toward the pane center
  // (inward on x) by the frozen 20 %.
  return [{ x: px / 2, y: 0 }, { x: -px / 2, y: 0 }];
}

/**
 * Apply the collide displacement to highwayLayer, via shake's shared
 * displacement implementation. The seed is accepted for arm-signature
 * parity but cannot influence collide: its frozen center-merge pair is
 * seed-independent (only shake's scatter varies by seed).
 *
 * `paneRect` bounds the filter area to the target pane's rect (C4 invariant:
 * the caster-mirror pane is pixel-identical to the no-effect frame).
 */
export function applyCollideToHighway(
  highwayLayer: Container,
  seed: number,
  paneWidth: number,
  paneRect?: { x: number; y: number; width: number; height: number },
  staticMode: boolean = false,
  fxStartSongMs?: number,
): void {
  void seed; // collide's merge pair is seed-independent (see docblock)
  const offsets = collideOffsets(paneWidth, staticMode);
  applyShakeToHighway(highwayLayer, seed, paneRect, staticMode, offsets, fxStartSongMs);
}

/** Remove the collide effect state from highwayLayer (shared path cleanup). */
export function removeCollideFromHighway(highwayLayer: Container): void {
  removeShakeFromHighway(highwayLayer);
}

/**
 * Lane-input invariance: the displacement is render-space only.
 * The lane mapping (i → column i) is NOT affected by the collide effect.
 */
export function laneInputUnaffectedByCollide(laneIndex: number): number {
  return laneIndex;
}
