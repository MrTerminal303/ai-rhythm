// W2 visual upgrade (Task 2) — the shared-Pixi registry.
//
// ONE global PixiJS Application owns the app-wide ambient WebGL background
// (`PixiAmbientStage` in src/components/pixi-ambient-stage.tsx, mounted in
// src/app/layout.tsx). Interactive scenes (S0 main menu, S1 song select, the
// /play renderer — later tasks) attach into the SAME Application instead of
// each creating its own: that keeps exactly one WebGL context per page.
//
// The stage registers itself here on mount and nulls the slot on unmount.
// Child effects fire BEFORE the layout's `app.init()` settles (StrictMode
// double-mount, React 19: child useEffects run before the parent's async
// init completes on a cold load), so a synchronous `getSharedPixi()` read
// returns `null` too early — callers that need the live app MUST `await
// whenSharedPixiReady()` (a cached readiness promise that re-resolves if the
// slot lands later, and rejects on unmount so a mid-flight await cancels).

import type { Application, Container } from "pixi.js";

/** Task 6: the per-scene frame hook the shared rAF loop drives — S0/S1
 *  (and Task 7's /play renderer) register `update(dt)` so the stage's ONE
 *  loop advances the attached scene + repaints (no second rAF, no second
 *  GL context). `dt` is the clamped frame delta in seconds (≤ 0.05 s). */
export type SceneOnUpdate = (dt: number) => void;

export type SharedPixi = {
  app: Application;
  /** Interactive scenes attach here (Tasks 3/6/7). */
  sceneRoot: Container;
  /** Ambient-only decor. `pause()` sets `.visible = false` (the frozen
   *  sprites must not sit behind gameplay); `resume()` restores it. */
  ambientRoot: Container;
  /** Add `scene` to `sceneRoot` + hand the canvas's input back (the stage
   *  owns pointer-events/aria). OPTIONAL `onUpdate` — Task 6's additive
   *  extension: the shared rAF loop calls it every frame (the S0/S1
   *  screens' `update(dt)`), so the scene-side owns its own timing while
   *  the stage keeps the single GL context. Task 7's consumers can pass
   *  `undefined` (ambient-driven) or their own hook. */
  attach(scene: Container, onUpdate?: SceneOnUpdate, sceneName?: "s0" | "s1" | "play"): void;
  detach(): void;
  pause(): void;
  resume(): void;
  destroy(): void;
};

let sharedPixi: SharedPixi | null = null;
/** The live stage's pending-awaiter list (consumers of `whenSharedPixiReady`
 *  before the stage's `setSharedPixi` lands). */
let waiters: Array<(p: SharedPixi | null) => void> = [];

/** Register (or clear, with `null` on unmount) the shared Pixi stage. */
export function setSharedPixi(p: SharedPixi | null): void {
  sharedPixi = p;
  // Notify pending consumers: a non-null set resolves them, a null set
  // rejects them (a mid-flight `await` on an unmounted stage cancels
  // cleanly). A new mount after an unmount re-arms: its consumers get a
  // fresh promise from `whenSharedPixiReady()`.
  const w = waiters;
  waiters = [];
  for (const fn of w) fn(p);
}

/** Synchronous read — `null` before the stage's `app.init()` settles. Use
 *  `whenSharedPixiReady()` when the result is needed across an await. */
export function getSharedPixi(): SharedPixi | null {
  return sharedPixi;
}

/** The readiness promise: resolves the first time a non-null stage registers
 *  (cached — a later mount after an unmount starts fresh), rejects on
 *  `setSharedPixi(null)` while pending, or after `readyTimeoutMs` (default
 *  10 s) if the stage never registers — the Firefox w3-timing fix: the
 *  ambient stage's `app.init` can wedge without ever settling or rejecting
 *  (pixijs#11928, FF≥141/Windows WebGPU default-on), leaving consumers
 *  blocked on /play's critical path. A 10 s budget converts that to the
 *  owned-app fallback instead of an indefinite hang.
 *
 *  W8 context-loss recheck (2026-12-24, build-11 trace): the cached
 *  promise also resolves on a stage whose WebGL context LATER went loss
 *  + auto-restore (Firefox's LRU evict — `LoseLruContextIfLimitExceeded`)
 *  between /import and /play. The loss IS clean per the webglcontextrestored
 *  contract — the page canvas's listeners re-arm the atlas — but the
 *  shared ambient canvas has NO listener, and Pixi's GlContextSystem only
 *  re-arms its extensions for a FORCED loss (`_contextLossForced`), so a
 *  real browser-initiated loss leaves the shared renderer's pipelines /
 *  shaders unre-armed. The shared-app path then draws on a damaged GL
 *  state and `webglReady` never lands (the 60 s w3-timing firefox wait).
 *  Resolution therefore re-checks `renderer.gl.isContextLost()`; if still
 *  lost, it rejects so consumers fall back to the owned-app path (a fresh
 *  context on the play canvas). The 10 s budget still applies — the
 *  rejection is delivered within it either way. */
const READY_TIMEOUT_MS = 10_000;

export function whenSharedPixiReady(readyTimeoutMs: number = READY_TIMEOUT_MS): Promise<SharedPixi> {
  // W8: re-check at RESOLUTION time, not at cache-fill time. A context loss
  // that lands while a consumer is cached-resolved shows up here — that's
  // the exact window Firefox's LRU eviction hits between /import and /play.
  const recheckLoss = (p: SharedPixi): SharedPixi => {
    const gl = (p.app.renderer as { gl?: { isContextLost?: () => boolean } } | undefined)?.gl;
    if (gl?.isContextLost?.()) {
      throw new Error("whenSharedPixiReady: shared app GL context is lost — falling back to owned app");
    }
    return p;
  };
  if (sharedPixi !== null) return Promise.resolve(sharedPixi).then(recheckLoss);
  if (readyTimeoutMs <= 0) {
    // No budget — the old unbounded path (test seam, or a caller that opts out).
    return new Promise<SharedPixi>((resolve, reject) => {
      waiters.push((p) => {
        if (p === null) return reject(new Error("PixiAmbientStage unmounted before init settled"));
        try { resolve(recheckLoss(p)); } catch (err) { reject(err as Error); }
      });
    });
  }
  // Race the waiters against a wall-clock budget: on expiry the ambient stage
  // is presumed wedged — reject so the caller falls through to the owned-app
  // path (its `catch` sets `sharedRef = null` → the owned path's `app.init`
  // has the 8 s probe budget and lands `webglReady` within ~8 s).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutP = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("whenSharedPixiReady: ambient stage did not register within budget — falling back to owned app")), readyTimeoutMs);
  });
  const readyP = new Promise<SharedPixi>((resolve, reject) => {
    waiters.push((p) => {
      if (p === null) return reject(new Error("PixiAmbientStage unmounted before init settled"));
      try { resolve(recheckLoss(p)); } catch (err) { reject(err as Error); }
    });
  });
  return Promise.race([readyP, timeoutP]).then(
    (p) => p,
    (err: unknown) => { throw err; },
  ).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
