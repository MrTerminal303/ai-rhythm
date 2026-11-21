// W5 T8 — the probe-fail cascade and the low-graphics tier budget (spec §3.1).
//
// Cascade, exactly one retry: attempt #1 inits WebGL with
// `failIfMajorPerformanceCaveat: true` (the software-rasterizer / no-GPU class
// is rejected at context creation). ONLY that rejection is retried — attempt #2
// drops the flag. Any OTHER init error is returned as "init-failed" with its own
// cause and is NEVER masked by a second attempt (a shader-compile failure on
// attempt #1 is surfaced, not retried).
//
// Pixi mechanics this relies on (pixi.js 8.23.0, read from node_modules):
// `app.init({ preference: "webgl", failIfMajorPerformanceCaveat })` calls
// `isWebGLSupported(flag)` BEFORE picking a renderer, and that probe result is
// PAGE-MEMOIZED. A probe attempt therefore passes the page canvas, which pixi's
// auto-detect path never sets — so the page memo stays cold and attempt #2 gets
// a real fresh probe. When the flag rejects, `app.init` does NOT throw: it walks
// the preference order and silently lands on the Canvas renderer. The cascade
// classifies a resolved init by `renderer.name` (`renderer.type` is a NUMERIC
// RendererType id in pixi.js 8 — WEBGL=1, WEBGPU=2, CANVAS=4 — read from
// node_modules/pixi.js/lib/rendering/renderers/types.mjs, NOT a string). So the
// string `renderer.name` ("webgl" = WebGL; anything else = the caveat was swallowed
// into the Canvas/WebGPU fallback) is the reliable discriminator.
const isWebGLRenderer = (app: Application): boolean =>
  (app.renderer as unknown as { name?: string } | undefined)?.name === "webgl";

import { Application } from "pixi.js";
// Production CSP drops `unsafe-eval`; `wasm-unsafe-eval` covers the WASM path
// but Pixi's GL shader-compile path still calls `new Function`. This
// side-effect import overrides `_unsafeEvalCheck` + the UBO/shader sync
// polyfills so the no-unsafe-eval build runs. Lives here (the probe's own
// module) because the probe creates the first `Application()` and calls
// `app.init()` before the polyfill could otherwise have executed.
import "pixi.js/unsafe-eval";
import type { GraphicsTier } from "./pixi-init.js";

export type TierDecision =
  | { tier: "full" }
  | { tier: "low"; reason: "caveat" }
  | { tier: "unsupported"; reason: "no-webgl" | "init-failed"; cause: unknown };

/** The page canvas the probe attempts init into. `ApplicationClass` is the unit
 *  test seam — production always gets the real `Application`. */
export interface ProbeArgs {
  canvas: HTMLCanvasElement;
  ApplicationClass?: typeof Application;
}

/** One probe attempt. Resolves true only when pixi landed on the WebGL backend;
 *  a rejection (no WebGL at all) throws and is classified by the caller.
 *
 *  The probe uses its OWN 1×1 canvas, NOT the page's canvas: calling
 *  `app.init({ canvas: pageCanvas })` here would race the real `PixiRenderer`
 *  init (two concurrent WebGL contexts on one canvas element → the second
 *  hangs). Using a separate canvas means the probe's GL context is fully
 *  independent and cleanly destroyed before the real renderer starts. */
async function attempt({ canvas, ApplicationClass }: ProbeArgs, failIfCaveat: boolean): Promise<boolean> {
  const App = ApplicationClass ?? Application;
  // A browser owns the page's canvas, so the probe uses its OWN 1×1 canvas to
  // avoid racing the real PixiRenderer init (two concurrent GL contexts on one
  // element → the second hangs). In a non-browser (node) unit-test env there is
  // no `document` and the ApplicationClass is a pure stub, so fall back to the
  // caller's `canvas` (never dereferenced by the stub).
  const ownsProbeCanvas = typeof document !== "undefined";
  const probeCanvas = ownsProbeCanvas
    ? (document.createElement("canvas") as HTMLCanvasElement)
    : (canvas as HTMLCanvasElement);
  if (ownsProbeCanvas) {
    probeCanvas.width = 1;
    probeCanvas.height = 1;
  }
  const app = new App();
  try {
    await app.init({
      preference: "webgl",
      failIfMajorPerformanceCaveat: failIfCaveat,
      canvas: probeCanvas,
      autoStart: false,
      width: 1,
      height: 1,
      antialias: false,
    });
    return isWebGLRenderer(app);
  } finally {
    // Guard destroy: ResizePlugin.destroy() calls this._cancelResize(), but
    // _cancelResize is only assigned in the instance constructor AFTER
    // init() completes. If init fails or the Canvas renderer lands, the
    // field is still undefined and destroy() throws — swallow it so the
    // cascade result is never poisoned by a destroy-time TypeError.
    try {
      app.destroy({ removeView: false }, { children: true, texture: true, textureSource: true, context: true });
    } catch {
      // half-initialized app — safe to ignore
    }
    // Force-release the probe's GL context even if destroy() threw above
    // (a half-initialized app may not have registered the context for cleanup).
    // Only on the probe's own canvas — the caller's page canvas is not ours to lose.
    if (ownsProbeCanvas) {
      const gl = probeCanvas.getContext("webgl2") ?? probeCanvas.getContext("webgl");
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
}

/**
 * Runs the cascade. Never throws:
 *  - `{ tier: "full" }`                      attempt #1 (flag on) reached WebGL
 *  - `{ tier: "low", reason: "caveat" }`     attempt #1 was caveat-rejected and attempt #2 reached WebGL
 *  - `{ tier: "unsupported", reason: "no-webgl", cause }`    no WebGL context at all
 *  - `{ tier: "unsupported", reason: "init-failed", cause }` any other init error, surfaced
 *    from the attempt that produced it — attempt #2 is never probed after an unrelated
 *    attempt-#1 failure, so the real cause is never masked (spec §3.1).
 */
/** The caveat rejection class, matched by message because the flag surfaces
 *  through three different layers (browser context creation, pixi's support
 *  probe, a test stub). Pixi 8 swallows it into the Canvas fallback, so this
 *  matcher is the safety net for the throwing shape — not the main path. */
const isCaveatRejection = (e: unknown): boolean =>
  e instanceof Error && /performance caveat/i.test(`${e.name} ${e.message}`);

/** Pixi's own no-WebGL error, thrown by GlContextSystem.createContext. */
const isNoWebGLError = (e: unknown): boolean =>
  e instanceof Error && /does not support WebGL/i.test(e.message);

export async function probeGraphicsTier(a: ProbeArgs): Promise<TierDecision> {
  let firstOk = false;
  let firstError: unknown;
  try {
    firstOk = await attempt(a, true);
  } catch (cause) {
    firstError = cause;
  }

  if (firstError === undefined) {
    // Attempt #1 resolved. WebGL → full. Canvas → pixi's preference walk
    // swallowed a caveat → retry without the flag.
    if (firstOk) return { tier: "full" };
    try {
      return (await attempt(a, false))
        ? { tier: "low", reason: "caveat" }
        : { tier: "unsupported", reason: "no-webgl", cause: null };
    } catch (cause) {
      return { tier: "unsupported", reason: isNoWebGLError(cause) ? "no-webgl" : "init-failed", cause };
    }
  }

  // Attempt #1 THREW. ONLY a caveat rejection is retried; every other error is
  // the real failure and is surfaced from THIS attempt — never masked by a
  // second one (spec §3.1).
  if (isCaveatRejection(firstError)) {
    try {
      return (await attempt(a, false))
        ? { tier: "low", reason: "caveat" }
        : { tier: "unsupported", reason: "no-webgl", cause: firstError };
    } catch (cause) {
      return { tier: "unsupported", reason: isNoWebGLError(cause) ? "no-webgl" : "init-failed", cause };
    }
  }
  return { tier: "unsupported", reason: isNoWebGLError(firstError) ? "no-webgl" : "init-failed", cause: firstError };
}

/** P1-08: fpsCap=60 is the DEFAULT; fpsCap=30 is a SEPARATE, opt-in env-gated
 *  override (`W5_LOW_FPS=1`), DECISIONS-logged at build. One policy: the
 *  "low-graphics tier" ships at 60 fps. */
export interface LowGraphicsLevers {
  bloom: false;
  rgbSplit: false;
  resolutionScale: number;
  cullBeyondWindow: true;
  perFrameAlloc: false;
  fpsCap: 30 | 60;
}

/** `W5_LOW_FPS=1` is a build-time NEXT_PUBLIC flag (inlined by Next), absent in
 *  production → the low tier's default 60 fps cap stands. */
const LOW_FPS_OVERRIDE = process.env.NEXT_PUBLIC_W5_LOW_FPS === "1";

export const LOW_GRAPHICS: LowGraphicsLevers = {
  bloom: false,
  rgbSplit: false,
  resolutionScale: 0.75,
  cullBeyondWindow: true,
  perFrameAlloc: false,
  fpsCap: LOW_FPS_OVERRIDE ? 30 : 60,
};

/** The drawing-buffer scale a tier renders at (LOW_GRAPHICS.resolutionScale is
 *  the "low" value; full/unsupported render at native resolution). */
export function resolutionScaleForTier(tier: GraphicsTier): number {
  return tier === "low" ? LOW_GRAPHICS.resolutionScale : 1;
}
