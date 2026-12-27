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
// `app.init({ preference: ["webgl"], failIfMajorPerformanceCaveat })` calls
// `isWebGLSupported(flag)` BEFORE picking a renderer — and that memo is
// FLAG-BLIND (first caller wins, later flags ignored), so a memo poisoned by
// an earlier no-flag caller (the ambient stage inits first on every route)
// makes attempt #1 skip the probe and go straight to
// createContext({ failIfMajorPerformanceCaveat }) — which the browser itself
// refuses on a software-compositor box. That refusal surfaces as pixi's
// GENERIC "does not support WebGL" throw (createContext null path), and the
// cascade treats that flagged-throw as RETRYABLE (the unflagged attempt #2 is
// the empirical verdict). The ARRAY preference is a BLOCKLIST (webgpu/canvas
// are excluded from the walk): a rejected webgl context THROWS for real
// instead of silently detouring into WebGPURenderer.init — whose promise can
// never settle on Firefox ≥141/Windows (pixijs#11928, the w3-timing firefox
// hang of 2026-12-23). The cascade still classifies a RESOLVED init by
// `renderer.name` ("webgl" = WebGL landed; anything else = a non-webgl backend
// — unreachable under the array blocklist, kept as a safety net).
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
 *  test seam — production always gets the real `Application`. `probeTimeoutMs`
 *  is the per-attempt wall-clock budget (test seam; production default below):
 *  a third-party `app.init` that never settles (pixijs#11928 class — Firefox
 *  ≥141/Windows flagged-context creation, run 6 of the w3-timing firefox hang)
 *  must not wedge the /play critical path — expiry commits the conservative
 *  "low" tier, since the shared GL context is already live underneath. */
export interface ProbeArgs {
  canvas: HTMLCanvasElement;
  ApplicationClass?: typeof Application;
  probeTimeoutMs?: number;
}

/** 8 s: ~8× the observed healthy init (≈1 s) on this box; a context that
 *  hasn't landed by then is the never-settling class. */
const PROBE_TIMEOUT_MS = 8_000;

/** Race one attempt against the budget. True timeout = the sentinel — the
 *  cascade commits "low" instead of treating it as an init failure. */
const PROBE_TIMEOUT = Symbol("probe-timeout");

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof PROBE_TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof PROBE_TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(PROBE_TIMEOUT), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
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
      // ARRAY form, not the string: a string only REORDERS pixi's autoDetect
      // walk (webgl → webgpu → canvas), so a swallowed webgl throw detours
      // into WebGPURenderer.init — whose promise silently never settles
      // (pixijs#11928) on Firefox ≥141/Windows, leaving this probe hung with
      // no resolve AND no reject (the w3-timing firefox hang, 2026-12-23).
      // The array is a blocklist: webgl throws for real and the cascade's
      // retry-without-flag handles it; webgpu/canvas are never entered.
      preference: ["webgl"],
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

/** Pixi's own no-WebGL error, thrown by GlContextSystem.createContext.
 *  Under the ARRAY `preference` blocklist this doubles as the caveat
 *  signature: a flagged `getContext("webgl", { failIfMajorPerformanceCaveat:
 *  true })` that the browser refuses returns null → the generic throw. */
const isNoWebGLError = (e: unknown): boolean =>
  e instanceof Error && /does not support WebGL/i.test(e.message);

/** Pixi's array-walk failure, thrown by autoDetectRenderer when no entry in
 *  `preference` supports the env (pixi.js 8.23.0). Retried unflagged — the
 *  memo may be stale, the fresh probe is the verdict. */
const isNoAvailableRendererError = (e: unknown): boolean =>
  e instanceof Error && /no available renderer/i.test(e.message);

export async function probeGraphicsTier(a: ProbeArgs): Promise<TierDecision> {
  const budgetMs = a.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  let firstOk = false;
  let firstError: unknown;
  try {
    const first = await withTimeout(attempt(a, true), budgetMs);
    if (first === PROBE_TIMEOUT) {
      // The never-settling third-party init (pixijs#11928 class — Firefox
      // ≥141/Windows flagged-context creation wedges with NO throw, NO
      // console output; w3-timing run 6, 2026-12-23). Commit the conservative
      // low tier and unblock the page; the shared GL context is already live
      // underneath (the ambient stage initialized it unflagged).
      return { tier: "low", reason: "caveat" };
    }
    firstOk = first;
  } catch (cause) {
    firstError = cause;
  }

  if (firstError === undefined) {
    // Attempt #1 resolved. WebGL → full. Canvas → pixi's preference walk
    // swallowed a caveat → retry without the flag.
    if (firstOk) return { tier: "full" };
    try {
      const second = await withTimeout(attempt(a, false), budgetMs);
      return second === PROBE_TIMEOUT
        ? { tier: "low", reason: "caveat" }
        : second
          ? { tier: "low", reason: "caveat" }
          : { tier: "unsupported", reason: "no-webgl", cause: null };
    } catch (cause) {
      return { tier: "unsupported", reason: isNoWebGLError(cause) ? "no-webgl" : "init-failed", cause };
    }
  }

  // Attempt #1 THREW. Retried cases: (a) a caveat rejection, and (b) pixi's
  // generic no-WebGL throw — with the ARRAY preference blocklist there is no
  // canvas-swallow left to observe (pixi.js 8.23.0: the flag flows through
  // finalOptions into createContext, NOT through the flag-blind memoized
  // support probe, so a flagged attempt that refused the context surfaces as
  // the generic "does not support WebGL" throw and attempt #2 — unflagged,
  // same createContext call — is what actually retries it), and (c)
  // "No available renderer for the current environment" — the array walk
  // found no supported entry; the memo may be flag-blind/stale, so attempt #2
  // still settles it empirically. A retry-#2 throw keeps its own cause; the
  // firstError cause above is the terminal fallback.
  // Every OTHER error is the real failure and is surfaced from THIS attempt —
  // never masked by a second one (spec §3.1).
  if (isCaveatRejection(firstError) || isNoWebGLError(firstError) || isNoAvailableRendererError(firstError)) {
    try {
      const second = await withTimeout(attempt(a, false), budgetMs);
      return second === PROBE_TIMEOUT
        ? { tier: "low", reason: "caveat" }
        : second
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
