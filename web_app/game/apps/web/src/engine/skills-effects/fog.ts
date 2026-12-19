/**
 * Fog (obscure:noise) — gameplay effect + highwayLayer renderer.
 *
 * A NoiseFilter overlay at opacityMax 0.6 over the upper 60% of the highway.
 * Full mode: drifting noise (seeded). Static equivalent: same noise, same
 * opacity, no drift (seed fixed at 0). Off intensity = static equivalent.
 *
 * D57: filter lives on highwayLayer only; `filterArea` bounded to the
 * affected pane's `paneLayout` rect (C4 pixel-isolation invariant).
 *
 * W8 T58 — the renderer arm for the fog row's fx_start/fx_end lifecycle.
 */
import { Container, NoiseFilter, type Filter } from "pixi.js";
import { C10_FROZEN } from "@airhythm/shared";

/** The frozen fog opacity cap. */
export const FOG_OPACITY_MAX = C10_FROZEN.fog.opacityMax;

/**
 * Apply the fog effect to highwayLayer.
 *
 * Full mode: seeded NoiseFilter with drift (the seed picks the pattern;
 * the drift is driven by the animation loop). Static mode (Off /
 * Reduce-Motion): same noise, same opacity, no drift (seed = 0).
 *
 * `paneRect` bounds the filter to the target pane's rect so the
 * caster-mirror pane is pixel-identical to the no-effect frame.
 */
export function applyFogToHighway(
  highwayLayer: Container,
  seed: number,
  paneRect?: { x: number; y: number; width: number; height: number },
  staticMode: boolean = false,
): void {
  const existing = highwayLayer.filters?.find(
    (f: Filter) => f instanceof NoiseFilter,
  ) as NoiseFilter | undefined;

  const noiseVal = FOG_OPACITY_MAX;
  const useSeed = staticMode ? 0 : seed;

  if (existing) {
    // Update in place — no duplicate.
    existing.noise = noiseVal;
    existing.seed = useSeed;
    if (paneRect !== undefined) {
      (existing as unknown as { filterArea?: unknown }).filterArea = paneRect;
    }
  } else {
    const f = new NoiseFilter({ noise: noiseVal, seed: useSeed });
    if (paneRect !== undefined) {
      (f as unknown as { filterArea?: unknown }).filterArea = paneRect;
    }
    highwayLayer.filters = [...(highwayLayer.filters ?? []), f];
  }
  // D57: scope the container's filterArea to the target pane rect so
  // the caster-mirror pane region is pixel-identical to the no-effect frame.
  if (paneRect !== undefined) {
    (highwayLayer as unknown as { filterArea?: unknown }).filterArea = paneRect;
  }
}

/** Remove the fog NoiseFilter from highwayLayer. */
export function removeFogFromHighway(highwayLayer: Container): void {
  highwayLayer.filters =
    highwayLayer.filters?.filter((f: Filter) => !(f instanceof NoiseFilter)) ?? [];
}
