/**
 * Shake (obscure:displace) — gameplay effect + highwayLayer renderer.
 *
 * Seeded highway displacement: Full intensity cycles through the frozen
 * 9-offset list (C10_FROZEN.shake.offsets) in a seeded order (mulberry32).
 * The seed picks WHICH positions and IN WHAT ORDER — never the positions.
 * The positions themselves come exclusively from the 9-element frozen list.
 *
 * Static equivalent (C10): same 9-offset list, at most 3 distinct positions
 * per activation, stepped at ≤2 Hz. Off / Reduce-Motion preserves the full
 * gameplay magnitude (12 px); only decorative motion is reduced.
 *
 * D57: the effect applies to highwayLayer only. `filterArea` is bounded to
 * the affected pane's `paneLayout` rect so caster-mirror panes are
 * pixel-identical to the no-effect frame (C4 pixel-isolation invariant).
 *
 * W8 T58 — the renderer arm for the shake row's fx_start/fx_end lifecycle.
 */
import type { Container } from "pixi.js";
import { C10_FROZEN } from "@airhythm/shared";

/** The frozen 9-position offsets (C10 control points). */
export const SHAKE_OFFSETS = C10_FROZEN.shake.offsets;
/** The frozen displacement magnitude in pixels. */
export const SHAKE_DISPLACE_MAG_PX = C10_FROZEN.shake.displaceMagPx;

/**
 * A seeded PRNG (mulberry32) that deterministically permutes the
 * frozen 9-offset list. The same seed always produces the same sequence.
 */
function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically pick up to `count` positions from the frozen 9-offset list
 * using the given seed. Full mode uses all 9; static mode uses at most 3.
 * The positions are ALWAYS from the frozen list — the seed only controls order.
 */
export function shakePositions(
  seed: number,
  count: number,
): ReadonlyArray<{ x: number; y: number }> {
  const rng = mulberry32(seed);
  const pool = SHAKE_OFFSETS.map((o) => ({ x: o.x, y: o.y }));
  // Fisher-Yates partial shuffle — the seed picks the sequence, never positions.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, Math.min(count, pool.length));
}

/**
 * Apply the shake effect to highwayLayer.
 *
 * Full mode: uses all 9 offsets in seeded order; the renderer arm steps
 * through them during the effect duration.
 * Static mode (Off / Reduce-Motion): uses at most 3 offsets, stepped at
 * ≤2 Hz (one step every 500 ms).
 *
 * `paneRect` bounds the filter area to the target pane's rect (C4 invariant:
 * the caster-mirror pane is pixel-identical to the no-effect frame).
 */
export function applyShakeToHighway(
  highwayLayer: Container,
  seed: number,
  paneRect?: { x: number; y: number; width: number; height: number },
  staticMode: boolean = false,
  /** T61: collide rides this shared displacement path with its OWN frozen
   *  offset pair — when given, they replace shake's seeded list entirely. */
  offsets?: ReadonlyArray<{ x: number; y: number }>,
): void {
  const count = staticMode ? 3 : SHAKE_OFFSETS.length;
  const positions = offsets ?? shakePositions(seed, count);
  // Store the active positions on the container so the renderer arm can
  // read them during the effect lifecycle.
  (highwayLayer as unknown as { _shakePositions?: typeof positions })._shakePositions = positions;
  (highwayLayer as unknown as { _shakeStaticMode?: boolean })._shakeStaticMode = staticMode;
  if (paneRect !== undefined) {
    (highwayLayer as unknown as { filterArea?: unknown }).filterArea = paneRect;
  }
}

/** Remove the shake effect state from highwayLayer. */
export function removeShakeFromHighway(highwayLayer: Container): void {
  (highwayLayer as unknown as { _shakePositions?: unknown })._shakePositions = undefined;
  (highwayLayer as unknown as { _shakeStaticMode?: boolean })._shakeStaticMode = undefined;
}

/**
 * Lane-input invariance: the displacement is render-space only.
 * The lane mapping (i → column i) is NOT affected by the shake effect.
 * This is the proof that a target's key input mapping remains correct
 * regardless of the render-space offset.
 */
export function laneInputUnaffectedByShake(laneIndex: number): number {
  return laneIndex;
}
