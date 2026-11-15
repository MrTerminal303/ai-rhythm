// W5 T16 — the per-player menù background rule (spec §3.2, D42).
//
// The rule is MY presentation setting: it lives in the local-first settings
// envelope (profiles.settings), and in multiplayer it rides the SENDER's own
// `set_presentation_settings` frame. P1-2: each player's own pane renders
// from their OWN rule — the host never overrides the opponent's readability.
//
// C10: this is PRESENTATION only (like scrollSpeed/downscroll). It never
// reaches the input path.

import type { BackgroundStyle } from "../components/background.js";

export interface BackgroundRule {
  style: BackgroundStyle;
  /** 0–100. */
  dim: number;
  /** false pins the drift at t=0 (the §8.5 static-equivalent). */
  motion: boolean;
}

/** The documented default: the living grid field, half-dimmed, drifting. */
export const DEFAULT_BACKGROUND_RULE: BackgroundRule = {
  style: "grid",
  dim: 50,
  motion: true,
};

/** Clamp dim into 0–100 (a malformed envelope value must not leak through
 *  as a negative opacity or an out-of-range veil). */
function clampDim(dim: unknown): number {
  return typeof dim === "number" && Number.isFinite(dim) ? Math.max(0, Math.min(100, dim)) : DEFAULT_BACKGROUND_RULE.dim;
}

/** A permissive read: an unreadable/absent rule degrades to the default,
 *  never throws (the same local-first discipline as `getSetting`). */
export function normalizeBackgroundRule(value: unknown): BackgroundRule {
  if (value === null || typeof value !== "object") return { ...DEFAULT_BACKGROUND_RULE };
  const v = value as Record<string, unknown>;
  const style: BackgroundStyle = v.style === "solid" || v.style === "art" ? v.style : DEFAULT_BACKGROUND_RULE.style;
  return { style, dim: clampDim(v.dim), motion: typeof v.motion === "boolean" ? v.motion : DEFAULT_BACKGROUND_RULE.motion };
}
