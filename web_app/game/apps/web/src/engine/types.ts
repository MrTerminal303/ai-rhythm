import type { Grade } from "@airhythm/shared";
import type { EffectsIntensity } from "./effects.js";

export type NoteState = "pending" | "hit" | "missed";

/** W5 T7: the atlas outcome a renderer actually committed — the page's `__w2.atlas`
 *  e2e seam reads it (A9/F11: "fallback committed" is observable, not screenshot-inferred).
 *  Null until the init settles. */
export type AtlasState = "loaded" | "fallback" | null;

export type JudgementEvent =
  | { type: "hit"; grade: Grade; lane: number; dt: number; noteId: number }
  | { type: "miss"; lane: number; chartTime: number };

export interface GameSnapshot {
  chartTimeMs: number;
  score: number;
  combo: number;
  accuracy: number;
  frozen: boolean;
  endTimeMs: number;
  events: readonly JudgementEvent[];
  // W3 T21 (B4): additive run-level aggregates (NOT a per-array — T6 compact shape kept).
  maxCombo: number;
  judgementCounts: Record<Grade, number>;
  // W7 skill economy: 0..1 player energy for the HUD bar. Not yet wired into the
  // engine snapshot — the HUD renders 0% until the multiplayer snapshot carries it.
  energy?: number;
}

/** W5 T7 — the §6.3 presentation surface. The WebGL renderer's historical
 *  shape ({ scrollSpeed, downscroll, visualOffsetMs }) is a structural SUBSET
 *  of this interface: a call site written for the WebGL shape type-checks
 *  against this one (all extra fields are optional) and reaches the Pixi
 *  renderer's §6.3 fields by the SAME method name — no call-site edit needed. */
export interface PresentationSettings {
  // §6.3 effects + visual options:
  /** Effects tier: "off" renders the same geometry as "full" with all filter
   *  uniforms at their identity values (C10 static-equivalent). */
  intensity: EffectsIntensity;
  /** Respect the OS reduce-motion preference: suppress scanline shimmer + beat pulse. */
  reduceMotion?: boolean;
  /** Lane cover: 0 = transparent, 1 = opaque lane panels. */
  laneCover?: number;
  /** Note visual style: "default" (atlas), "solid" (flat quad), "glow". */
  noteStyle?: "default" | "solid" | "glow";
  /** Show lane dividers between the 4 receptors. */
  dividers?: boolean;
  /** W5 T17 (M-04): draw the key-cap indicator under each receptor (the D F J K
   *  letters). Independent of `dividers` — a player can want the caps without
   *  the lane rails. Presentation only (C10). */
  keyIndicators?: boolean;
  // The WebGL baseline's historical shape (W3 T22 / W4) — kept on the SAME
  // interface so the frozen call sites (the /play page's startGame) stay
  // source-compatible with both renderers. Presentation-only (C10).
  scrollSpeed?: number;
  downscroll?: boolean;
  visualOffsetMs?: number;
}

// W5 T7 — scene geometry params (§6.5). Presentation-only: they scale the
// playfield, never the judging windows.
export interface SceneParams {
  /** Lane width in px (the W1–W4 default derives from `min(480, 40% × viewport)`). */
  laneWidth?: number;
  /** Hit-line vertical position as a fraction of the playfield height (0..1).
   *  Default 0.82 upscroll / 0.18 downscroll (mirrored). */
  hitLineFrac?: number;
  /** Uniform scale factor applied to note sprite dimensions (1 = default). */
  noteScale?: number;
}

export interface Renderer {
  render(chartTimeMs: number, noteStates: readonly NoteState[]): void;
  /** W4 T14: the two-pane room path. Solo players use render(); renderDual is
   *  optional on the frozen interface so existing single-pane renderers
   *  (e.g. the engine's SpyRenderer test seam) keep compiling unchanged. */
  renderDual?(
    chartTimeMs: number,
    own: readonly NoteState[],
    opp: readonly NoteState[],
    oppFlash: readonly import("./opp-flash.js").OppFlashEntry[],
  ): void;
  dispose(): void; // release GPU resources; called from the /play effect cleanup
  // W5 T7 additive surface (all optional — no existing call site breaks):
  /** Re-measure and re-layout after a window resize. */
  resize?(): void;
  /** Apply §6.3 presentation settings; must not change judging geometry (C10). */
  setPresentation?(p: PresentationSettings): void;
  /** Apply §6.5 scene geometry params; presentation-only. */
  setSceneParams?(p: SceneParams): void;
  /** Render the in-game menu-background layer at song time tMs. T16's
   *  /menu Background uses its own canvas; this hook is for in-game use. */
  renderMenuBackground?(tMs: number): void;
}
