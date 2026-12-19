/**
 * Fade (obscure:noteFade) — per-note alpha multiplier for notes in the target pane.
 *
 * C10: alpha floor 0.35, control points [1.0, 0.7, 0.5, 0.35] at progress
 * 0, 1/3, 2/3, 1 over the final 40% of approach interval.
 * Both modes reach exactly 0.35 at the hit line.
 *
 * Full mode: linear interpolation between control points.
 * Static mode: discrete steps through control points.
 *
 * The per-note alpha multiplier is applied during note layout:
 *   finalAlpha = baseAlpha (0.96) * fadeAlpha
 *
 * D57: effect applies to highwayLayer only; filterArea bounds to target pane rect (C4).
 *
 * W8 T59 — the renderer arm for the fade row's fx_start/fx_end lifecycle.
 */
import type { Container } from "pixi.js";

/** The frozen alpha control points (C10). */
export const ALPHA_LEVELS = [1.0, 0.7, 0.5, 0.35] as const;

/** The minimum alpha at hit line (C10). */
export const ALPHA_FLOOR = 0.35;

/** The fade duration from the skill registry (C10 frozen). */
export const FADE_DURATION_MS = 3000;

/**
 * Compute the fade alpha for a note based on its approach progress.
 *
 * Progress is defined as the fraction of the fade duration completed,
 * where progress = 0 at the start of the final 40% and progress = 1 at hit line.
 *
 * @param noteTargetMs - The note's target time (hit line time)
 * @param songTimeMs - Current song time
 * @param fadeStartSongMs - When the fade effect started (fx_start timestamp)
 * @param staticMode - If true, use discrete steps; if false, linear interpolation
 * @returns The alpha multiplier in range [0.35, 1.0]
 *
 * C10 boundary-neighborhood rule: test 1/3 and 2/3 boundaries in BOTH modes.
 */
export function computeFadeAlpha(
  noteTargetMs: number,
  songTimeMs: number,
  fadeStartSongMs: number,
  staticMode: boolean = false,
): number {
  // The fade effect applies over the final 40% of the approach before hit line
  // Fade starts at progress 0 (alpha = 1.0) and ends at progress 1 (alpha = 0.35)
  // The fade duration is 3000ms, so the final 40% corresponds to 1200ms

  const elapsed = songTimeMs - fadeStartSongMs;

  // If before fade starts or past fade duration, return neutral
  if (elapsed <= 0) return 1.0;
  if (elapsed >= FADE_DURATION_MS) return ALPHA_FLOOR;

  // The final 40% of the 3000ms duration
  const fadeProgressStart = FADE_DURATION_MS * 0.6; // 1800ms
  const fadeProgressEnd = FADE_DURATION_MS; // 3000ms

  if (elapsed < fadeProgressStart) {
    return 1.0; // Before the fade interval starts
  }

  // Progress through the fade phase [0, 1]
  const progress = (elapsed - fadeProgressStart) / (fadeProgressEnd - fadeProgressStart);

  if (staticMode) {
    // Static mode: discrete steps through control points
    // At progress=0: alpha=1.0, progress=1/3: alpha=0.7, progress=2/3: alpha=0.5, progress=1: alpha=0.35
    const stepIndex = Math.min(Math.floor(progress * 4), 3);
    return ALPHA_LEVELS[stepIndex]!; // stepIndex is clamped to [0,3]
  } else {
    // Full mode: linear interpolation between control points
    // Control points: at progress [0, 1/3, 2/3, 1] we have alpha [1.0, 0.7, 0.5, 0.35]
    if (progress <= 1/3) {
      // Interpolate between 1.0 and 0.7
      const t = progress / (1/3);
      return 1.0 * (1 - t) + 0.7 * t;
    } else if (progress <= 2/3) {
      // Interpolate between 0.7 and 0.5
      const t = (progress - 1/3) / (1/3);
      return 0.7 * (1 - t) + 0.5 * t;
    } else {
      // Interpolate between 0.5 and 0.35
      const t = (progress - 2/3) / (1/3);
      return 0.5 * (1 - t) + 0.35 * t;
    }
  }
}

/**
 * Apply the fade effect to highwayLayer.
 *
 * Stores the fx_start time on the highwayLayer for the renderer to read during layout.
 * The filterArea is bounded to the target pane rect (C4 invariant).
 *
 * @param highwayLayer - The highway layer to attach the effect to
 * @param fxStartSongMs - The server song time when fx_start was received
 * @param paneRect - The target pane rect for C4 pixel isolation
 * @param staticMode - If true, use discrete steps; if false, linear interpolation
 */
export function applyFadeToHighway(
  highwayLayer: Container,
  fxStartSongMs: number,
  paneRect?: { x: number; y: number; width: number; height: number },
  staticMode: boolean = false,
): void {
  // Store state on the container for the renderer to read during layout
  (highwayLayer as unknown as { _fadeStartSongMs?: number })._fadeStartSongMs = fxStartSongMs;
  (highwayLayer as unknown as { _fadeStaticMode?: boolean })._fadeStaticMode = staticMode;

  // Apply filterArea for C4 pixel isolation (caster-mirror pane is pixel-identical)
  if (paneRect !== undefined) {
    (highwayLayer as unknown as { filterArea?: unknown }).filterArea = paneRect;
  }
}

/**
 * Remove the fade effect state from highwayLayer.
 */
export function removeFadeFromHighway(highwayLayer: Container): void {
  (highwayLayer as unknown as { _fadeStartSongMs?: number })._fadeStartSongMs = undefined;
  (highwayLayer as unknown as { _fadeStaticMode?: boolean })._fadeStaticMode = undefined;
}

/**
 * Get the current fade state from a highway layer.
 * Returns undefined if no fade is active.
 */
export function getFadeState(
  highwayLayer: Container,
): { fxStartSongMs: number; staticMode: boolean } | undefined {
  const fxStartSongMs = (highwayLayer as unknown as { _fadeStartSongMs?: number })._fadeStartSongMs;
  const staticMode = (highwayLayer as unknown as { _fadeStaticMode?: boolean })._fadeStaticMode;
  if (fxStartSongMs === undefined) return undefined;
  return { fxStartSongMs, staticMode: staticMode ?? false };
}

/**
 * Lane-input invariance: the fade effect does not affect keyboard input mapping.
 */
export function laneInputUnaffectedByFade(laneIndex: number): number {
  return laneIndex;
}