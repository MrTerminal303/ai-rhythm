/**
 * Invert (obscure:invert) — gameplay effect + highwayLayer renderer.
 *
 * Full negative ColorMatrixFilter on highwayLayer only (D57 layer law).
 * The negative matrix: R=1-R, G=1-G, B=1-B, A=A (preserved).
 * Static equivalent: same inversion, no animation. Off intensity = static
 * equivalent (the restriction is never weakened — full inversion applies
 * from fx_start regardless of intensity tier).
 *
 * The renderer's own `blurFilter`/`invertFilter` pair (decorative pulse,
 * held at identity) are NOT the skill filter. The skill arm creates and
 * owns a SEPARATE ColorMatrixFilter instance; it never touches the
 * renderer's own two. `removeInvertFromHighway` strips only the
 * skill-owned instance (identified by its negative diagonal), preserving
 * any other ColorMatrixFilters on the layer.
 *
 * D57: `filterArea` bounded to the affected pane's `paneLayout` rect
 * (C4 pixel-isolation: caster-mirror pane is pixel-identical to
 * the no-effect frame).
 *
 * W8 T58 — the renderer arm for the invert row's fx_start/fx_end lifecycle.
 */
import { ColorMatrixFilter, Container, type Filter } from "pixi.js";
import { C10_FROZEN } from "@airhythm/shared";

/** The full negative ColorMatrix values (C10 frozen: full=true). */
export const INVERT_MATRIX: readonly number[] = C10_FROZEN.invert.full
  ? [
      -1, 0, 0, 0, 1,
      0, -1, 0, 0, 1,
      0, 0, -1, 0, 1,
      0, 0, 0, 1, 0,
    ]
  : [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

/**
 * The skill-owned invert filter marker. We keep a module-level Set so
 * `removeInvertFromHighway` can identify exactly which filter it appended
 * (the renderer's own `invertFilter` is a separate instance and must
 * never be removed by the skill arm).
 */
const activeSkillInvertFilters = new Set<ColorMatrixFilter>();

/**
 * Apply the invert effect to highwayLayer.
 *
 * Appends a NEW ColorMatrixFilter with the full negative matrix. If a
 * skill-owned invert filter is already present on the layer, it is
 * updated in place (no duplicate). The renderer's own `blurFilter` and
 * `invertFilter` are NOT touched.
 *
 * `paneRect` bounds the filter to the target pane's rect (C4 invariant).
 */
export function applyInvertToHighway(
  highwayLayer: Container,
  paneRect?: { x: number; y: number; width: number; height: number },
): void {
  // Find an existing skill-owned invert filter on this layer.
  const existing = (highwayLayer.filters ?? []).find(
    (f: Filter) => f instanceof ColorMatrixFilter && activeSkillInvertFilters.has(f),
  ) as ColorMatrixFilter | undefined;

  if (existing) {
    // Update the existing skill filter in place.
    const m = [...INVERT_MATRIX];
    for (let i = 0; i < m.length; i++) {
      (existing as unknown as { matrix: number[] }).matrix[i] = m[i]!;
    }
    if (paneRect !== undefined) {
      (existing as unknown as { filterArea?: unknown }).filterArea = paneRect;
    }
  } else {
    const f = new ColorMatrixFilter();
    const m = [...INVERT_MATRIX];
    for (let i = 0; i < m.length; i++) {
      (f as unknown as { matrix: number[] }).matrix[i] = m[i]!;
    }
    activeSkillInvertFilters.add(f);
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

/** Remove the skill-owned invert ColorMatrixFilter from highwayLayer. */
export function removeInvertFromHighway(highwayLayer: Container): void {
  highwayLayer.filters =
    highwayLayer.filters?.filter((f: Filter) => {
      if (!(f instanceof ColorMatrixFilter)) return true;
      if (activeSkillInvertFilters.has(f)) {
        activeSkillInvertFilters.delete(f);
        return false;
      }
      return true;
    }) ?? [];
}
