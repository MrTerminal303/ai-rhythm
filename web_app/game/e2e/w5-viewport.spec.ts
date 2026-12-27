// e2e/w5-viewport.spec.ts — W5 T20 — the named viewport matrix.
//
// The named matrix (brief step 7):
//   [1920,1080], [1600,900], [1366,768], [1280,800], [800,600], [2560,1080]
// → navigate each named, reachable route surface (landing, lobby, import,
// library, settings, calibration, solo start overlay) → assert no horizontal
// page scroll and no clipped DOM controls; screenshot to
// `e2e/screenshots/w5-<screen>-<w>x<h>.png`.
// (COMMITTED — the W5 git policy supersedes W3's).
//
// The NAMED surfaces are intentionally limited to states this test actually
// navigates to. A prior version labelled `/room` as `pick` and `/play`'s
// untouched start overlay as solo/two-highway/results; those labels overstated
// coverage and have been removed. This matrix does NOT claim active gameplay,
// picker-overlay, duel, or results coverage.
//   - landing: `/` (Pixi S0 menu attached).
//   - lobby: `/room` (create/join UI hydrated).
//   - import: `/import` (import form rendered).
//   - library: `/library` (Pixi S1 scene attached).
//   - settings: `/settings` (settings controls rendered).
//   - calibrate: `/calibrate` (calibration controls rendered).
//   - game-start-overlay: `/play?song=pool-ascend` (pre-game start dialog only).
//
// "No horizontal page scroll": `document.documentElement.scrollWidth <=
// window.innerWidth` (the page does NOT grow a horizontal scrollbar).
// "No clipped controls": the page's own interactive controls' bounding boxes
// are NOT off the viewport's right edge (a clipped control would report a
// bounding box with `right > innerWidth`).
//
// These rows are layout-only. Active gameplay, picker-overlay, two-player
// gameplay and results have separate action-driven journeys; this file does
// not claim to cover those states. Rows are tagged `@floor`.

import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

const VIEWPORTS: Array<{ width: number; height: number }> = [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 1920, height: 1080 },
  { width: 1600, height: 900 },
  { width: 1366, height: 768 },
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
  { width: 2560, height: 1080 },
];

const SCREENS = ["landing", "lobby", "import", "library", "settings", "calibrate", "game-start-overlay"] as const;
type Screen = (typeof SCREENS)[number];

const TIMEOUT_MS = 300_000;

/** Navigate to a NAMED screen. */
async function go(screen: Screen, page: import("@playwright/test").Page): Promise<void> {
  switch (screen) {
    case "landing":
      await page.goto("/");
      // Task 6: the S0 landing menu is now a Pixi scene on the global
      // ambient stage (no DOM `landing-room` link). Wait for the scene to
      // attach (the `data-active-scene` attribute flips a few ms after the
      // canvas mounts, when the page's async `whenSharedPixiReady` resolves).
      await expect(page.getByTestId("ambient-stage"))
        .toHaveAttribute("data-active-scene", "s0", { timeout: 60_000 });
      break;
    case "lobby":
      await page.goto("/room");
      await page.getByTestId("room-hydrated").waitFor({ state: "attached", timeout: 60_000 });
      break;
    case "import":
      await page.goto("/import");
      await page.getByTestId("import-file-input").waitFor({ state: "attached", timeout: 60_000 });
      break;
    case "library":
      await page.goto("/library");
      await expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s1", { timeout: 60_000 });
      break;
    case "settings":
      await page.goto("/settings");
      await page.getByTestId("setting-masterVolume").waitFor({ state: "attached", timeout: 60_000 });
      break;
    case "calibrate":
      await page.goto("/calibrate");
      await page.getByRole("button", { name: "Start", exact: true }).waitFor({ timeout: 60_000 });
      break;
    case "game-start-overlay":
      await page.goto("/play?song=pool-ascend");
      await page.getByRole("button", { name: /click to start/i }).waitFor({ timeout: 60_000 });
      break;
  }
}

/** No horizontal page scroll: the page does NOT grow a horizontal
 *  scrollbar. */
async function noHorizontalScroll(page: import("@playwright/test").Page): Promise<void> {
  const ok = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth <= window.innerWidth + 1; // +1px tolerance (sub-pixel)
  });
  expect(ok, "the page has no horizontal page scroll").toBe(true);
}

/** No clipped controls: the page's own interactive controls are NOT off the
 *  viewport's right edge. */
async function noClippedDomControls(page: import("@playwright/test").Page): Promise<void> {
  const clipped = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]"));
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return els.filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      // A control outside a HORIZONTALLY-unreachable edge (beyond 4px) is
      // clipped. The bottom edge is EXCLUDED: phone screens (the 390x844 /
      // 430x932 rows) render intentionally scrollable surfaces — the mobile
      // home menu (`overflow-y: auto`) and the long settings page — where a
      // below-the-fold control reports bottom > vh but is reachable by
      // scrolling (w10-mobile-ui owns those rows; it asserts horizontal
      // overflow + touch targets, not fold visibility). Left/right/top
      // clipping cannot be scrolled into view and stays a failure.
      return r.left < -4 || r.right > vw + 4 || r.top < -4;
    }).map((el) => el.getAttribute("data-testid") ?? el.tagName);
  });
  expect(clipped, `these DOM controls are clipped by the viewport: ${clipped.join(", ")}`).toEqual([]);
}

/** Check only the shared Pixi canvas box. This does not inspect internal scene geometry. */
async function pixiCanvasFits(page: import("@playwright/test").Page): Promise<void> {
  const canvas = page.getByTestId("ambient-stage");
  if (await canvas.count() === 0) return;
  const rect = await canvas.boundingBox();
  if (!rect || rect.width === 0 || rect.height === 0) return;
  expect(rect.x, "Pixi canvas left edge").toBeGreaterThanOrEqual(-1);
  expect(rect.y, "Pixi canvas top edge").toBeGreaterThanOrEqual(-1);
  expect(rect.x + rect.width, "Pixi canvas right edge").toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  expect(rect.y + rect.height, "Pixi canvas bottom edge").toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  if (screenNameUsesLetterbox(page.url())) {
    expect(Math.abs(rect.width / rect.height - 16 / 9), "Pixi menu/library canvas keeps its 16:9 ratio").toBeLessThan(0.02);
  }
}

function screenNameUsesLetterbox(url: string): boolean {
  const parsed = new URL(url);
  return parsed.pathname === "/" || parsed.pathname === "/library";
}

/** A committed screenshot under `e2e/screenshots/` (the brief's named matrix;
 *  the run also captures the Playwright artifacts in test-results/).
 *
 *  `process.cwd()` is the `e2e/` directory when Playwright runs from the
 *  repo root (`pnpm --filter @airhythm/web exec playwright test`), so
 *  `join(process.cwd(), "screenshots")` resolves to `e2e/screenshots/`
 *  without needing `import.meta.url` (CJS transpile context). */
async function shot(
  page: import("@playwright/test").Page,
  screen: Screen,
  w: number,
  h: number,
): Promise<void> {
  const shotDir = join(process.cwd(), "screenshots");
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({
    path: join(shotDir, `w5-${screen}-${w}x${h}.png`),
    fullPage: false,
  });
}

// ---------------------------------------------------------------------------
// @floor — the named matrix.
// ---------------------------------------------------------------------------

for (const { width, height } of VIEWPORTS) {
  for (const screen of SCREENS) {
    test(`w5-viewport: ${screen} at ${width}x${height} — no horizontal scroll, DOM controls in bounds, Pixi canvas fits (FLOOR)`, { tag: "@floor" }, async ({ page }) => {
      test.setTimeout(TIMEOUT_MS);
      await page.setViewportSize({ width, height });
      await go(screen, page);
      await noHorizontalScroll(page);
      await noClippedDomControls(page);
      await pixiCanvasFits(page);
      await shot(page, screen, width, height);
      // The game row is explicitly a pre-game overlay surface. Active gameplay,
      // the two-player highway and results need separate action-driven journeys.
    });
  }
}
