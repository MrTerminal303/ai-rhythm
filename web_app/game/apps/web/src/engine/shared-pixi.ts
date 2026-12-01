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
 *  `setSharedPixi(null)` while pending. */
export function whenSharedPixiReady(): Promise<SharedPixi> {
  if (sharedPixi !== null) return Promise.resolve(sharedPixi);
  return new Promise<SharedPixi>((resolve, reject) => {
    waiters.push((p) => (p !== null ? resolve(p) : reject(new Error("PixiAmbientStage unmounted before init settled"))));
  });
}
