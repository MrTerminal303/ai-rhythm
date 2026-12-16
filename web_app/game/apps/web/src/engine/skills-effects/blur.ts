/**
 * Blur (obscure:blur) — gameplay effect + highwayLayer renderer.
 *
 * BlurFilter ≤6 px on highwayLayer only (D57).
 * Full obstruction from fx_start (any 300 ms ease is decorative, Option-A C10).
 * Never touches contactLayer/hudLayer.
 *
 * D57: blur can never touch contact or HUD. The 300 ms ramp is purely decorative;
 * at C10 / Reduce-motion the same 6 px obstruction applies with no animation.
 *
 * W7 I4 — moved from packages/shared (which has no pixi dependency and must not
 * gain one) to the web render layer, beside the highway renderer. The original
 * file imported a non-existent `./constants`; the strength is now a local
 * constant. This is the render-side effect BODY the W8 skill dock calls on
 * fx_start/fx_end; compiled + tested now but NOT yet wired to a live cast frame.
 */
import { BlurFilter, Container, type Filter } from "pixi.js";

/** Maximum blur strength in pixels (D57 constraint: ≤6 px). */
export const BLUR_STRENGTH_PX = 6;

/** Apply the blur filter to highwayLayer only.
 *  The BlurFilter strength is set to BLUR_STRENGTH_PX (6 px max).
 *  Applied at fx_start for full obstruction.
 *  At C10 / Reduce-motion the same 6 px obstruction applies with no easing.
 */
export function applyBlurToHighway(highwayLayer: Container): void {
  const existing = highwayLayer.filters?.find((f: Filter) => f instanceof BlurFilter);
  if (existing) {
    // Update the existing filter in place (no duplicate).
    (existing as BlurFilter).strength = BLUR_STRENGTH_PX;
  } else {
    const blurFilter = new BlurFilter({ strength: BLUR_STRENGTH_PX, quality: 0 });
    highwayLayer.filters = [...(highwayLayer.filters ?? []), blurFilter];
  }
}

/** Remove the blur filter from highwayLayer. */
export function removeBlurFromHighway(highwayLayer: Container): void {
  highwayLayer.filters = highwayLayer.filters?.filter(
    (f: Filter) => !(f instanceof BlurFilter),
  ) ?? [];
}
