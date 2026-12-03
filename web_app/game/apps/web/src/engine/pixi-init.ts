// W5 T7 — the async init helper: builds the Pixi Application on the React-owned
// canvas, loads the atlas (T5's ASSET_MANIFEST frames), and returns a ready
// PixiRenderer. C4: autoStart:false is set INSIDE the renderer; the caller's
// rAF loop drives render() — the Pixi Ticker is never started.
//
// W5 T8 — the cascade lives HERE, before any atlas load: `probeGraphicsTier`
// runs the failIfMajorPerformanceCaveat probe (spec §3.1) and its decision
// drives the whole budget. "unsupported" rejects with the probe's cause (the
// page renders <UnsupportedDevice/>); "low" skips the atlas and renders at
// LOW_GRAPHICS.resolutionScale; "full" loads the atlas at native resolution.

import { Application, Assets, type Spritesheet } from "pixi.js";
import type { Beatmap } from "@airhythm/shared";
import { probeGraphicsTier, resolutionScaleForTier, type TierDecision } from "./graphics-tier.js";
import { PixiRenderer, type PixiRendererOptions } from "./renderer-pixi.js";
import type { SharedPixi } from "./shared-pixi.js";

export type GraphicsTier = "full" | "low" | "unsupported";

/** The unsupported rejection carries the probe's own cause, so the page can log
 *  the real failure instead of a generic "no WebGL". */
export class UnsupportedGraphicsError extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown) {
    super("Graphics unsupported: WebGL is unavailable on this device");
    this.name = "UnsupportedGraphicsError";
    this.cause = cause;
  }
}

export interface PixiInitArgs {
  canvas: HTMLCanvasElement;
  chart: Beatmap;
  /** Presentation opts forwarded to the renderer (the page reads settings at run start). */
  presentation?: PixiRendererOptions;
  /**
   * Task 7 (Phase 2): the global shared Pixi `Application` (PixiAmbientStage).
   * When supplied, `initPixiRenderer` hands it straight through to
   * `PixiRendererOptions.sharedApp` so `/play` rides the ambient stage's ONE
   * GL context instead of building its own `new Application()`; the ambient
   * stage pauses its rAF + hides `ambientRoot` first, and resumes + re-paints
   * the ambient root when the page unmounts.
   */
  sharedApp?: Application;
  /**
   * Task 7 fixup (C-1): the ambient stage's live `SharedPixi` surface. When
   * supplied, the renderer's `sceneRoot` attaches to the stage's interactive
   * scene-root (`sharedSceneRoot`) — the container `attach()` adds to and
   * `detach()` empties — so `data-active-scene` flips to "play" (the e2e
   * @complete row's gate). `sharedApp` still carries the app for the
   * renderer's ctor; `sharedPixi` carries the attach/detach seam.
   */
  sharedPixi?: SharedPixi;
  /**
   * The tier probe. Defaults to the real `probeGraphicsTier` cascade (T8);
   * a caller may inject a decision (tests, an operator override) — the cascade
   * is the production path, not a seam nobody wires.
   */
  probe?: (a: { canvas: HTMLCanvasElement }) => Promise<TierDecision>;
  /**
   * T11 (PLAN-4week): real preload progress callback. Fires with a 0–100
   * percentage as the atlas load settles (the only measurable asset step in
   * the play-page init — fonts/SFX are small and load in parallel). The page
   * wires this to the "Preparing…" overlay's progress bar. Omitted → no callback.
   */
  onProgress?: (pct: number) => void;
}

/** W5 T13 (A9): the "full" tier's atlas fetch bound — a route that outlasts
 *  this commits the PERMANENT "fallback" outcome (the w3-affordances row
 *  asserts `__w2.atlas() === "fallback"` after the 5 s abort settles). */
const ATLAS_TIMEOUT_MS = 5_000;

export async function initPixiRenderer(a: PixiInitArgs): Promise<PixiRenderer> {
  const decision = await (a.probe ?? probeGraphicsTier)({ canvas: a.canvas });
  if (decision.tier === "unsupported") throw new UnsupportedGraphicsError(decision.cause);
  const tier: GraphicsTier = decision.tier;
  // The atlas load is opportunistic, exactly like the WebGL baseline's initAtlas
  // (gameplay never blocks on assets, spec §6.4): a failure degrades to the
  // code-drawn lane path, it does NOT reject. "low" never fetches it at all.
  //
  // W5 T13 (A9): the "full" tier bounds the fetch at 5 s — a route that hangs
  // or times out must commit the PERMANENT "fallback" outcome. The bound is a
  // `Promise.race` against a 5 s timer, so a slow atlas no longer stalls init.
  let initialAtlasState: "loaded" | "fallback" = "fallback";
  if (tier === "full") {
    a.onProgress?.(10); // atlas fetch started
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sheet: Spritesheet = await Promise.race([
        Assets.load<Spritesheet>({
          alias: "atlas",
          src: ["/atlas/atlas.json", "/atlas/sprites.png"],
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("atlas load timed out after 5000ms")), ATLAS_TIMEOUT_MS);
        }),
      ]);
      void sheet; // frames are cached; the renderer's textured path picks them up
      initialAtlasState = "loaded";
      a.onProgress?.(80); // atlas settled
    } catch {
      /* atlas failed / aborted — the code-drawn fallback renders (the W2 permanent-fallback rule) */
      initialAtlasState = "fallback";
      a.onProgress?.(80); // fallback committed
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  const renderer = new PixiRenderer(a.canvas, a.chart, {
    ...a.presentation,
    // Task 7: forward the shared ambient app (the /play exclusive handoff) so the
    // renderer builds its scene graph into the stage's ONE Application.
    sharedApp: a.sharedApp,
    // Task 7 fixup (C-1): the stage's interactive scene-root — the container
    // `attach()` adds to / `detach()` empties — so the renderer's `sceneRoot`
    // hosts under it (not `appStage` directly) and `data-active-scene` flips.
    sharedSceneRoot: a.sharedPixi?.sceneRoot,
    tier,
    // T8: the low tier's DRAWING-BUFFER reduction (not a CSS upscale).
    resolutionScale: resolutionScaleForTier(tier),
    // A9: forward the committed atlas outcome so `__w2.atlas()` is honest.
    initialAtlasState,
  });
  // The renderer's constructor kicked off the async app.init(); make sure the
  // GL backend is actually up before the page draws (B6: webglReady is set
  // by the caller right after this resolves — NOT by the renderer itself).
  await renderer.whenReady();
  a.onProgress?.(100); // renderer ready
  return renderer;
}
