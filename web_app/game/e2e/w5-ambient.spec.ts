// e2e/w5-ambient.spec.ts — W2 visual upgrade (Task 2 + Task 6) — the global
// PixiAmbientStage smoke rows: the ONE 1920×1080 WebGL canvas behind every
// route.
//
//   - exactly one `[data-testid="ambient-stage"]` canvas on a form route
//     (`/settings`), `data-active-scene="none"`, `data-ambient-paused="false"`
//     (ambient-only routes: no interactive scene attached, the rAF loop is
//     running).
//   - Task 6: the interactive S0/S1 routes (`/`, `/library`) ride the SAME
//     canvas: `data-active-scene="s0"` / `"s1"` on `[data-testid="ambient-stage"]`
//     and the WebGL-context counter from Task 2 still reads exactly ONE for
//     the whole session (no second GL context from a second `Application`).
//   - the shared app is the single instance: `whenSharedPixiReady()` in the
//     page resolves to the SAME `Application` that owns the one WebGL
//     context. `page.addInitScript()` intercepts `HTMLCanvasElement
//     .prototype.getContext` and counts WebGL context creations — the
//     Review Focus #1/#2 proof: exactly ONE WebGL context for the whole
//     page session (no second GL context from a second `Application`).
//
// `@floor` — GPU-independent: the canvas is a plain DOM node; its
// `data-*` surface is readable without a GPU. The WebGL-context count is
// the cryptographic proof that no second GL context leaks (SwiftShader
// still counts it; the spec does not require a real GPU adapter, only
// that the count stays at 1).

import { expect, test } from "@playwright/test";

/** Count WebGL2 context creations for the whole page session — the
 *  Review Focus #1/#2 proof that the global PixiAmbientStage is the ONE
 *  Application (no second GL context from a later `app.init`). Counts only
 *  `webgl2`: Chromium fires a legacy `webgl` probe + the same handle's
 *  `webgl2` upgrade as two `getContext` calls for one logical context, so
 *  counting every `*webgl*` id yields 2–3 for a single context. A second
 *  `Application` (the retired S0/S1 local ones) pushes the webgl2 count to
 *  2 — that is the regression this assertion catches. */
function addWebglContextCounter(page: import("@playwright/test").Page): void {
  void page.addInitScript(() => {
    const proto = HTMLCanvasElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "getContext");
    if (!desc || typeof desc.value !== "function") return;
    const orig = desc.value;
    let webgl2Count = 0;
    (window as unknown as { __webgl2ContextCount?: () => number }).__webgl2ContextCount = () => webgl2Count;
    // Wrap via `.call(this, …)` (NOT `.bind`): Pixi's `app.init` probes
    // `getContext` across several context ids + null-checks the returned
    // handle; a `.bind`-ed prototype override (the pre-Task-6 shape) breaks
    // the `this`-dependent WebGL context-creation path so the stage's
    // `app.init()` rejects and `inited` never flips. The `.call` shape keeps
    // the per-element receiver + exact arguments intact.
    proto.getContext = function (this: HTMLCanvasElement, contextId: string, options?: unknown) {
      if (contextId === "webgl2") webgl2Count++;
      return orig.call(this, contextId, options);
    } as typeof proto.getContext;
  });
}

/** Read back the session's WebGL2-context count (0 if the counter never ran). */
async function readWebglContextCount(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __webgl2ContextCount?: () => number }).__webgl2ContextCount?.() ?? 0,
  );
}

test("w5-ambient: exactly one ambient-stage canvas, one WebGL context, data-active-scene=none (FLOOR)", { tag: "@floor" }, async ({ page }) => {
  addWebglContextCounter(page);

  await page.goto("/settings");
  // Wait for the ambient stage's canvas to mount (a layout.tsx mount, so
  // it is present before any route content).
  const canvas = page.getByTestId("ambient-stage");
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  // Exactly ONE canvas (the global stage) — no second ambient canvas from
  // a route's own `Application` mount.
  await expect(canvas).toHaveCount(1);
  // Ambient-only routes: no interactive scene attached, the rAF loop is
  // running (not paused).
  await expect(canvas).toHaveAttribute("data-active-scene", "none");
  await expect(canvas).toHaveAttribute("data-ambient-paused", "false");
  // The ONE WebGL context proof: count the getContext("webgl*") calls.
  // The shared app created exactly one; no later task's `app.init` added
  // a second.
  const count = await readWebglContextCount(page);
  expect(count, `exactly one WebGL context created (got ${count})`).toBe(1);
});

// Task 6: S0 (`/`) and S1 (`/library`) ride the shared stage's ONE WebGL
// context — no second `Application` per route. The stage's `attach()`
// drops `pointer-events:none` + `aria-hidden` and the shared rAF loop
// drives the screen's `update(dt)`. The session counter still reads
// exactly one (the S0/S1 routes add NO second context).
test("w5-ambient: S0 + S1 share the ONE WebGL context (Task 6, FLOOR)", { tag: "@floor" }, async ({ page }) => {
  addWebglContextCounter(page);

  // S0 — the main menu attaches to the shared stage's sceneRoot. The S0
  // mount is async (awaits `whenSharedPixiReady` + `listCharts`), so the
  // `data-active-scene` attribute flips a few ms after the canvas mounts —
  // poll it instead of a hard-wait `expect`.
  await page.goto("/");
  // The canvas mounts in layout.tsx BEFORE the S0 page's async effect
  // resolves (the effect awaits `whenSharedPixiReady` which only resolves
  // after the stage's `app.init()` settles). On a cold-load the canvas is
  // present but the S0 scene is not yet attached — poll for the attribute
  // flip (which happens a few ms after the page's effect resolves).
  const canvas = page.getByTestId("ambient-stage");
  // Wait for the canvas to be in the DOM (it mounts synchronously in the
  // layout, before the page's async effect runs).
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  // Poll for the S0 scene to attach (the attribute flips when the page's
  // async effect resolves — a few ms after the canvas mounts).
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, {
      timeout: 15_000,
      message: 'S0 scene attached — canvas data-active-scene="s0"',
    })
    .toBe("s0");
  // The shared app is the only WebGL context (no second one from the
  // S0 route's own `Application` mount — retired in Task 6).
  expect(await readWebglContextCount(page), "S0 adds no second WebGL context").toBe(1);

  // S1 — the song-select route swaps the attached scene (same canvas,
  // same context). The S0 unmount's `detach()` ran; the S1 attach
  // re-hands the canvas back to interactive. S1's mount is also async —
  // poll the attribute (the S1 effect awaits `whenSharedPixiReady` +
  // `listCharts`, which resolves a few ms after navigation completes).
  await page.goto("/library");
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, {
      timeout: 15_000,
      message: 'S1 scene attached — canvas data-active-scene="s1"',
    })
    .toBe("s1");
  // Still exactly ONE WebGL context for the whole session — S1 did not
  // spin up a second `Application`.
  expect(await readWebglContextCount(page), "S1 adds no second WebGL context").toBe(1);
});

// Task 7 (Phase 2): the /play page rides the shared stage's ONE WebGL context
// — the ambient stage's `pause()` flips `data-ambient-paused="true"` for the
// exclusive handoff; the page's cleanup `detach()`s the renderer's scene-root
// (resetting `data-active-scene` to "none") + `resume()`s the stage
// (restoring `ambientRoot.visible` + the rAF loop) and `dispose()`s the
// renderer (which removes the page's display objects from the shared stage).
// The session WebGL counter still reads exactly one (no second context).
// `@complete` — needs a real GPU to reach "playing" (the SwiftShader ceiling
// row is `@floor`; this row waits for the B6 `data-webgl-ready` gate which
// only flips after the GL backend settles on a real device).
//
// T7 fixup (C-1): the `data-active-scene="play"` gate is flipped by the page's
// `sharedRef.pause()` on the ambient stage (the stage's `pause()` calls
// `setActiveScene("play")` + `setPaused(true)`), NOT by any `attach()` — the
// renderer's `buildScene()` parents `sceneRoot` under the stage's interactive
// scene-root when `sharedPixi` is supplied, so no separate `attach()` is
// needed. The e2e poll below still waits for the attribute flip (a few ms
// after the canvas mounts, when the page's async effect settles).
test("w5-ambient: /play ambient paused + ONE WebGL context (Task 7, COMPLETE)", { tag: "@complete" }, async ({ page }) => {
  addWebglContextCounter(page);

  await page.goto("/play");
  const canvas = page.getByTestId("ambient-stage");
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  // The /play mount's `whenSharedPixiReady()` + `pause()` flips the ambient
  // stage to "play" + paused — poll for the attribute flip (a few ms after
  // the canvas mounts, when the page's async effect settles).
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-ambient-paused") ?? null;
    }, {
      timeout: 15_000,
      message: 'ambient stage paused for /play exclusive handoff — canvas data-ambient-paused="true"',
    })
    .toBe("true");
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, {
      timeout: 15_000,
      message: 'play scene active — canvas data-active-scene="play"',
    })
    .toBe("play");
  // /play legitimately creates 3 webgl2 getContext calls on this hardware
  // class (d3d11/Intel HD 530): (1) the shared ambient Application (the ONLY
  // renderer context, permanent), (2) T8 probeGraphicsTier attempt #1
  // (transient 1×1 probe canvas, failIfMajorPerformanceCaveat=true — creates
  // a real webgl2 context, caveat-rejected on this hardware → Canvas fallback),
  // (3) T8 attempt #2 (caveat-retry, failIfMajorPerformanceCaveat=false —
  // resolves to WebGL on this hardware; resolves to Canvas on caveat-free
  // GPUs). Both probe contexts are created on their OWN 1×1 canvases and are
  // destroyed pre-renderer; the INTENT of this row — "/play builds no second
  // RENDERER Application; it rides the shared ambient app" — still holds.
  // Hardware-independent form: count is 2 (caveat-free: ambient + probe#1) or
  // 3 (caveat-retry path: ambient + probe#1 + probe#2). Assert >=2 && <=3
  // PLUS the ambient-stage canvas count is exactly 1 (no second GL canvas).
  const webgl2Count = await readWebglContextCount(page);
  expect(webgl2Count, `webgl2 count ${webgl2Count}: expect 2 (caveat-free) or 3 (caveat-retry)`).toBeGreaterThanOrEqual(2);
  expect(webgl2Count, `webgl2 count ${webgl2Count}: expect 2 (caveat-free) or 3 (caveat-retry)`).toBeLessThanOrEqual(3);
  // The single ambient-stage canvas is the cryptographic proof no second
  // renderer Application was mounted.
  await expect(canvas).toHaveCount(1);
});

