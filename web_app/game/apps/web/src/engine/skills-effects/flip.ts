/**
 * Flip (obscure:mirror) — gameplay effect + highwayLayer renderer.
 *
 * Lane mirror i→3−i on highwayLayer. Keys map to displayed columns.
 * Mapping authoritative from fx_start (300 ms swap is display-only, Option-A C10).
 * Judgement untouched.
 *
 * D57: filters/layer effects live on highwayLayer only; blur/invert never touch
 * contactLayer or hudLayer. The 300 ms swap animation is purely decorative;
 * at C10 / Reduce-motion the same i→3−i mapping applies with no animation.
 *
 * W7 I4 — moved from packages/shared (which has no pixi dependency and must not
 * gain one) to the web render layer, beside the highway renderer. This is the
 * render-side effect BODY the W8 skill dock calls on fx_start/fx_end; it is
 * compiled + tested now but NOT yet wired to a live cast frame (W8).
 */
import type { Container } from "pixi.js";

/** Mirror a single lane index for the 4-lane highway: 0↔3, 1↔2. */
export function mirrorLaneLane(laneIndex: number): number {
  return 3 - laneIndex;
}

/** The "lanes" child of the highwayLayer — the container that owns the four
 *  lane columns (their children, in lane order, each carries its column `.x`). */
function lanesOf(highwayLayer: Container): Container | undefined {
  return highwayLayer.children.find(
    (c) => (c as unknown as { name?: string }).name === "lanes",
  ) as Container | undefined;
}

/** The mirror remap as an involution: snapshot every column x, then set child
 *  i's `.x` to the column x that child (3−i) currently occupies. Running the
 *  same pass twice (4-lane mirror is self-inverse) restores the home columns,
 *  which is exactly what `removeFlipFromHighway` relies on. */
function mirrorColumns(lanes: Container, laneCount: number): void {
  const cols: number[] = [];
  for (let i = 0; i < laneCount; i++) {
    const c = lanes.children[i] as unknown as { x?: number } | undefined;
    cols.push(c && typeof c.x === "number" ? c.x : 0);
  }
  for (let i = 0; i < laneCount; i++) {
    const c = lanes.children[i] as unknown as { x?: number } | undefined;
    if (c === undefined) continue;
    c.x = cols[laneCount - 1 - i]!;
  }
}

/**
 * Apply the flip effect to the highwayLayer by re-mapping lane children so each
 * lane's `.x` sits in its mirrored column. Called at fx_start; the mapping is
 * authoritative (display-only 300 ms swap is decorative, Option-A C10).
 */
export function applyFlipToHighway(highwayLayer: Container, laneCount: number = 4): void {
  const lanes = lanesOf(highwayLayer);
  if (!lanes) return;
  mirrorColumns(lanes, laneCount);
}

/**
 * Remove the flip effect, restoring each lane child to its home column. The
 * 4-lane mirror is an involution, so re-applying it is the inverse.
 */
export function removeFlipFromHighway(highwayLayer: Container, laneCount: number = 4): void {
  const lanes = lanesOf(highwayLayer);
  if (!lanes) return;
  mirrorColumns(lanes, laneCount);
}
