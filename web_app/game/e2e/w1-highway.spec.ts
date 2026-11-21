import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Three-layer probe (GPU / app-init / render-loop) so a single timeout can no
// longer hide which layer is actually failing. The `data-webgl-failed` flag is
// set by the app's own catch (play/page.tsx) so the race below resolves in
// ~20 s instead of the 3-minute test timeout.
test("WebGL2 context exists, page is alive, then screenshot the highway", async ({ page }) => {
  // capture uncaught page errors BEFORE navigation — a React/renderer throw leaves a live
  // <canvas> with a valid WebGL2 context, so WebGL2 alone would pass on a blank page
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(String(err));
    console.log("[pageerror]", String(err).slice(0, 400));
  });
  page.on("console", (m) => {
    const s = m.text();
    if (m.type() === "error" || /pixi|WebGL|cancelResize|Graphics|init/i.test(s)) {
      console.log(`[console ${m.type()}]`, s.slice(0, 400));
    }
  });
  page.on("requestfailed", (r) => console.log("[reqfail]", r.url(), r.failure()?.errorText));
  page.on("crash", () => console.log("[CRASH] renderer crashed"));

  await page.goto("/play");
  // Let the app's mount effect + async Pixi init run before probing.
  await page.waitForTimeout(5000);

  const probe = await page.evaluate(async () => {
    const out: Record<string, unknown> = {};
    // 1. GPU layer: fresh canvas, independent of the app.
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2");
    out.webgl2 = !!gl;
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      out.renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "no-ext";
      out.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      out.lost = gl.isContextLost();
      gl.getExtension("WEBGL_lose_context")?.loseContext(); // free the probe context
    }
    // 2. App layer: what did the app's canvas do? Read attributes only.
    const canvases = [...document.querySelectorAll("canvas")].map((el) => ({
      ready: el.getAttribute("data-webgl-ready"),
      failed: el.getAttribute("data-webgl-failed"),
      w: el.width,
      h: el.height,
    }));
    out.canvasCount = canvases.length;
    out.canvases = canvases;
    // 3. Page layer: is the main thread alive, is rAF running?
    const t0 = performance.now();
    let frames = 0;
    await new Promise<void>((res) => {
      const tick = () => {
        frames++;
        performance.now() - t0 < 1000 ? requestAnimationFrame(tick) : res();
      };
      requestAnimationFrame(tick);
    });
    out.rafFpsOverOneSec = frames;
    out.hasW2 = !!(window as any).__w2;
    out.unsupportedShown = !!document.body.innerText.match(/unsupported/i);
    out.visibility = document.visibilityState;
    return out;
  });
  console.log("[probe]", JSON.stringify(probe, null, 2));

  // Race ready/failed: the test now fails in 20 s with a clear reason, not 3 min.
  await expect(
    page.locator("canvas[data-webgl-ready='true'], canvas[data-webgl-failed='true']"),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-webgl-failed='true']")).toHaveCount(0);

  // belt-and-braces: the app's canvas exposes a live WebGL2 context
  const hasWebgl2 = await page.evaluate(() => {
    const canvas = document.querySelector("canvas[data-testid='highway']") as HTMLCanvasElement | null;
    if (!canvas) return "canvas missing";
    const gl = canvas.getContext("webgl2");
    return gl ? "ok" : "webgl2 context null (no GPU/SwiftShader)";
  });
  expect(hasWebgl2, `WebGL2 pre-flight failed: ${hasWebgl2}`).toBe("ok");
  expect(pageErrors, `uncaught page errors on /play: ${pageErrors.join(" | ")}`).toEqual([]);

  // HUD mounted and shows 0 before any judgement (snapshot-less default too)
  await expect(page.getByTestId("score")).toHaveText("0");

  // W2 T8: play starts behind a click-to-start gesture (autoplay policy) — start it,
  // then let the audio clock run so notes are mid-highway (~2.5 s after playing)
  await page.getByRole("button", { name: /click to start/i }).click();
  await page.waitForFunction(() => (window as any).__w2?.phase() === "playing");
  await page.waitForTimeout(2500);
  await expect(page.getByTestId("highway")).toBeVisible();

  // cwd is apps/web when run via the package script — resolve explicitly to the repo e2e dir;
  // mkdir because e2e/screenshots/ does not exist on a clean checkout (git ignores empty dirs)
  const screenshotPath = path.resolve(process.cwd(), "../../e2e/screenshots/w1-highway.png");
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
  await page.screenshot({ path: screenshotPath, fullPage: false });
});
