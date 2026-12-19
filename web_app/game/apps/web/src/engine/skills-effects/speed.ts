/**
 * Speed (attack:speedWobble) — visual-only speed modulation for notes in the target pane.
 *
 * C10: speed wobble oscillates ±25% around baseline (1.0x).
 * Static mode: discrete 4-level schedule [1.25, 1.0, 0.75, 1.0] with 500ms steps.
 * Full mode: 1000ms sine wave wobble, anchored to fx_start.
 *
 * The speed multiplier is applied during note layout:
 *   effectiveScrollPxPerMs = baseScrollPxPerMs * speedMultiplier
 *
 * Judgement is byte-identical with wobble active — the wobble only affects visual position,
 * not the judging path (which uses the un-modulated scrollPxPerMs).
 *
 * D57: effect applies to highwayLayer only; filterArea bounds to target pane rect (C4).
 *
 * W8 T59 — the renderer arm for the speed row's fx_start/fx_end lifecycle.
 */
import type { Container } from "pixi.js";

/** The static speed levels (C10 frozen). */
export const STATIC_SPEED_LEVELS = [1.25, 1.0, 0.75, 1.0] as const;

/** The static step duration in ms (C10 frozen). */
export const STATIC_STEP_MS = 500;

/** The wobble period in ms (C10 frozen). */
export const WOBBLE_PERIOD_MS = 1000;

/** The wobble percentage (C10 frozen). */
export const WOBBLE_PCT = 0.25;

/** The baseline scroll speed in px/ms. */
export const BASE_SCROLL_PX_PER_MS = 0.5;

/**
 * Compute the speed multiplier for the target pane at the given song time.
 *
 * @param songTimeMs - Current song time
 * @param fxStartSongMs - When the speed effect started (fx_start timestamp)
 * @param staticMode - If true, use discrete steps; if false, sine wave wobble
 * @returns The speed multiplier in range [0.75, 1.25]
 */
export function computeSpeedMultiplier(
  songTimeMs: number,
  fxStartSongMs: number,
  staticMode: boolean = false,
): number {
  const elapsed = songTimeMs - fxStartSongMs;

  if (staticMode) {
    // Static mode: discrete 4-level schedule
    // stepIndex = floor((songMs - fxStartSongMs) / 500) % 4
    const stepIndex = Math.floor(elapsed / STATIC_STEP_MS) % 4;
    return STATIC_SPEED_LEVELS[stepIndex]!; // stepIndex is clamped to [0,3]
  } else {
    // Full mode: 1000ms sine wave wobble, 25% amplitude
    // rate(t) = 1.0 + 0.25 * sin(2π × (t - fxStartSongMs) / 1000)
    const phase = (elapsed / WOBBLE_PERIOD_MS) * 2 * Math.PI;
    const wobble = Math.sin(phase) * WOBBLE_PCT;
    return 1.0 + wobble;
  }
}

/**
 * Apply the speed effect to highwayLayer.
 *
 * Stores the fx_start time on the highwayLayer for the renderer to read during layout.
 * The filterArea is bounded to the target pane rect (C4 invariant).
 *
 * @param highwayLayer - The highway layer to attach the effect to
 * @param fxStartSongMs - The server song time when fx_start was received
 * @param paneRect - The target pane rect for C4 pixel isolation
 * @param staticMode - If true, use discrete steps; if false, sine wave wobble
 */
export function applySpeedToHighway(
  highwayLayer: Container,
  fxStartSongMs: number,
  paneRect?: { x: number; y: number; width: number; height: number },
  staticMode: boolean = false,
): void {
  // Store state on the container for the renderer to read during layout
  (highwayLayer as unknown as { _speedStartSongMs?: number })._speedStartSongMs = fxStartSongMs;
  (highwayLayer as unknown as { _speedStaticMode?: boolean })._speedStaticMode = staticMode;

  // Apply filterArea for C4 pixel isolation (caster-mirror pane is pixel-identical)
  if (paneRect !== undefined) {
    (highwayLayer as unknown as { filterArea?: unknown }).filterArea = paneRect;
  }
}

/**
 * Remove the speed effect state from highwayLayer.
 */
export function removeSpeedFromHighway(highwayLayer: Container): void {
  (highwayLayer as unknown as { _speedStartSongMs?: number })._speedStartSongMs = undefined;
  (highwayLayer as unknown as { _speedStaticMode?: boolean })._speedStaticMode = undefined;
}

/**
 * Get the current speed state from a highway layer.
 * Returns undefined if no speed effect is active.
 */
export function getSpeedState(
  highwayLayer: Container,
): { fxStartSongMs: number; staticMode: boolean } | undefined {
  const fxStartSongMs = (highwayLayer as unknown as { _speedStartSongMs?: number })._speedStartSongMs;
  const staticMode = (highwayLayer as unknown as { _speedStaticMode?: boolean })._speedStaticMode;
  if (fxStartSongMs === undefined) return undefined;
  return { fxStartSongMs, staticMode: staticMode ?? false };
}

/**
 * Compute the effective scroll speed for note layout.
 * The speed effect only impacts visual position, not judgement.
 *
 * @param baseScrollPxPerMs - The baseline scroll speed (typically 0.5)
 * @param songTimeMs - Current song time
 * @param speedState - The speed effect state, or undefined if no effect
 * @returns The effective scroll speed for layout
 */
export function computeEffectiveScrollPxPerMs(
  baseScrollPxPerMs: number,
  songTimeMs: number,
  speedState: { fxStartSongMs: number; staticMode: boolean } | undefined,
): number {
  if (speedState === undefined) return baseScrollPxPerMs;
  const multiplier = computeSpeedMultiplier(
    songTimeMs,
    speedState.fxStartSongMs,
    speedState.staticMode,
  );
  return baseScrollPxPerMs * multiplier;
}