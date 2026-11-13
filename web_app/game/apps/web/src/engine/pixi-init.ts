// W5 T7 — the async init helper: builds the Pixi Application on the React-owned
// canvas, loads the atlas (T5's ASSET_MANIFEST frames), and returns a ready
// PixiRenderer. C4: autoStart:false is set INSIDE the renderer; the caller's
// rAF loop drives render() — the Pixi Ticker is never started.
//
// The `tier` selects the resource budget: "full" loads the atlas + the filter
// chain; "low" skips the heavy bloom; "unsupported" is not a GraphicsTier —
// the renderer is only built when WebGL is available.

import { Assets, type Spritesheet } from "pixi.js";
import type { Beatmap } from "@airhythm/shared";
import { PixiRenderer, type PixiRendererOptions } from "./renderer-pixi.js";
import type { Renderer } from "./types.js";

export type GraphicsTier = "full" | "low" | "unsupported";

export interface PixiInitArgs {
  canvas: HTMLCanvasElement;
  chart: Beatmap;
  tier: GraphicsTier;
  /** Presentation opts forwarded to the renderer (the page reads settings at run start). */
  presentation?: PixiRendererOptions;
  /**
   * T7 fix round 1 (I-2): a REAL device probe can override the caller's literal `tier`.
   * T8's `probeGraphicsTier` cascade is the production source; the page passes it here so
   * a weak GPU actually receives the "low" budget instead of the hardcoded "full". The
   * returned tier drives BOTH the atlas load below and the renderer's restore re-upload.
   */
  probeGraphicsTier?: () => GraphicsTier | Promise<GraphicsTier>;
}

export async function initPixiRenderer(a: PixiInitArgs): Promise<PixiRenderer> {
  // I-2: the probe wins when supplied (the tier surface is real, not dead).
  const tier: GraphicsTier = a.probeGraphicsTier ? await a.probeGraphicsTier() : a.tier;
  // The atlas load is opportunistic, exactly like the WebGL baseline's initAtlas
  // (gameplay never blocks on assets, spec §6.4): a failure degrades to the
  // code-drawn lane path, it does NOT reject.
  if (tier === "full") {
    try {
      const sheet: Spritesheet = await Assets.load({
        alias: "atlas",
        src: ["/atlas/atlas.json", "/atlas/sprites.png"],
      });
      void sheet; // frames are cached; the renderer's textured path picks them up
    } catch {
      /* atlas failed — the code-drawn fallback renders (the W2 permanent-fallback rule) */
    }
  }
  const renderer = new PixiRenderer(a.canvas, a.chart, a.presentation ? { ...a.presentation, tier } : { tier });
  // The renderer's constructor kicked off the async app.init(); make sure the
  // GL backend is actually up before the page draws (B6: webglReady is set
  // by the caller right after this resolves — NOT by the renderer itself).
  await renderer.whenReady();
  return renderer;
}
