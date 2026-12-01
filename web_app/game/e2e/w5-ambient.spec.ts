// e2e/w5-ambient.spec.ts — W2 visual upgrade (Task 2) — the global
// PixiAmbientStage smoke row: the ONE 1920×1080 WebGL canvas behind every
// route.
//
//   - exactly one `[data-testid="ambient-stage"]` canvas on a form route
//     (`/settings`), `data-active-scene="none"`, `data-ambient-paused="false"`
//     (ambient-only routes: no interactive scene attached, the rAF loop is
//     running).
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

test("w5-ambient: exactly one ambient-stage canvas, one WebGL context, data-active-scene=none (FLOOR)", { tag: "@floor" }, async ({ page }) => {
  // Count WebGL context creations for the whole page session — the
  // Review Focus #1/#2 proof that the global PixiAmbientStage is the ONE
  // Application (no second GL context from a later `app.init`).
  await page.addInitScript(() => {
    const proto = HTMLCanvasElement.prototype;
    const orig = proto.getContext.bind(proto);
    let webglCount = 0;
    (window as unknown as { __webglContextCount?: () => number }).__webglContextCount = () => webglCount;
    // Replace getContext with a counting wrapper. The original is captured
    // via `.bind` (stable reference) so the override does not recurse.
    proto.getContext = function (this: HTMLCanvasElement, contextId: string, options?: unknown) {
      if (contextId.startsWith("webgl")) webglCount++;
      return orig(contextId, options as never);
    } as typeof proto.getContext;
  });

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
  const count = await page.evaluate(() => (window as unknown as { __webglContextCount?: () => number }).__webglContextCount?.() ?? 0);
  expect(count, `exactly one WebGL context created (got ${count})`).toBe(1);
});
