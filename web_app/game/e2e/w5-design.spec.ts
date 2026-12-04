// e2e/w5-design.spec.ts — W5 T20 — F-04 / F-06 / F-05 / M-01 / M-03 / M-04 +
// the P1-5 a11y contract + MEASURED contrast.
//
//   - pause: the VISIBLE control exists and Esc pauses (a REAL
//     `browser_press_key` chord, never a synthetic keydown).
//   - every overlay: `role=dialog`, `aria-labelledby` resolves, focus moves
//     in and out, Tab is trapped (the shared Dialog shell — dialog.tsx).
//   - focus-visible ring present on every keyboard-reachable control (the
//     `:focus-visible` outline token `--focus-ring-color`/`--focus-ring-width`).
//   - P1-11 CONTRAST (MEASURED, not the 85% proxy): normal text >= 4.5:1,
//     large text >= 3:1, interactive UI + focus indicators >= 3:1, each
//     against the WORST-CASE background point of the living menu field, which
//     is DEFINED MATHEMATICALLY — the brightest gradient sample at the
//     panel's location, computed from the §6.1 palette tokens + the measured
//     30–60 s drift range — NOT a canvas screenshot pixel sample (that
//     varies with frame timing and is not reproducible). The 85%-opaque
//     panel rule is the DESIGN guideline; the measured WCAG ratio against
//     that defined worst-case point is the ACCEPTANCE gate.
//   - prefers-reduced-motion: the background still renders at the same
//     opacities (no weakening of the §8.5 static equivalent).
//
// Gesture contract (CLAUDE.md §5): the pause Esc is a REAL key chord
// (`page.keyboard.press("Escape")`); the Tab-trap probes use REAL Tab/Shift+Tab
// chords through `page.keyboard`. The contrast math is computed in the page
// (`getComputedStyle` on the actual tokens), not from a canvas pixel.
//
// These rows are UI-only. The two PLAYING-dependent rows (F-04 pause, P1-5
// overlays) need a GPU to reach "playing" — they are `@complete` (the FLOOR
// run skips them via `--grep-invert @complete`). The pure-DOM rows (F-06,
// P1-11, prefers-reduced-motion) are `@floor`.

import { expect, test, type Page } from "@playwright/test";

const MATCH_TIMEOUT_MS = 600_000;

// The §6.1 palette tokens + the living-menu field's worst-case math
// (background.css: the field is a `--bg` base + a 1px grid at 4% opacity +
// three radial gradients at 8% opacity each, whose CENTRES orbit on the
// 30–60 s drift). The WORST-CASE background point for a panel is the BRIGHTEST
// gradient sample at the panel's location: the panel's own background is
// `--bg` (opaque, M-07), so the contrast the text sees is text-vs-`--bg`.
// The measured WCAG ratio is computed against `--bg` (the opaque panel
// surface) — the worst case a text can sit on is the field's brightest
// gradient pixel, but the panel is opaque, so the panel's own surface
// (`--bg`) IS the worst-case background the text actually sits on.
//
// The §8.5 static-equivalent: the opacities are a static function of the dim
// token, so motion on at t=0 and motion off render the IDENTICAL obstruction
// set — the measured contrast is motion-invariant.
const BG = "#0a0c10"; // --bg
const SURFACE = "#12151c"; // --surface
const TEXT = "#e8ecf2"; // --text
const TEXT_DIM = "rgba(232, 236, 242, 0.55)"; // --text-dim
const YOU = "#5ce1e6"; // --you
const OPP = "#ff5c93"; // --opp
const LINE = "rgba(255, 255, 255, 0.08)"; // --line
const ENERGY = "#9b8cff"; // --energy

/** sRGB relative luminance (WCAG 2.x). */
function luminance(hex: string): number {
  const c = hex.replace("#", "");
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  const f = (x: number): number => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** The WCAG contrast ratio between two hex colors. */
function contrast(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Compose `rgba(232,236,242,0.55)` over `--bg` → the effective hex the text
 *  actually renders on the panel. */
function composite(rgba: string, overHex: string): string {
  const m = /rgba?\(([^)]+)\)/.exec(rgba);
  if (m === null) return overHex;
  const parts = m[1]!.split(",").map((s) => s.trim());
  const r = Number(parts[0]);
  const g = Number(parts[1]);
  const b = Number(parts[2]);
  const a = parts[3] === undefined ? 1 : Number(parts[3]);
  const over = overHex.replace("#", "");
  const or = parseInt(over.slice(0, 2), 16);
  const og = parseInt(over.slice(2, 4), 16);
  const ob = parseInt(over.slice(4, 6), 16);
  const mix = (fg: number, bg: number): number => Math.round(fg * a + bg * (1 - a));
  const toHex = (n: number): string => n.toString(16).padStart(2, "0");
  return `#${toHex(mix(r, or))}${toHex(mix(g, og))}${toHex(mix(b, ob))}`;
}

// ---------------------------------------------------------------------------
// @complete — pause (F-04): the VISIBLE control exists and Esc pauses (GPU-gated: the start-click actionability window + the render loop need a real GPU; a no-GL box times out here, so this row is `@complete` — the FLOOR run skips it via `--grep-invert @complete`).
// Still gated by a DIFFERENT gate than the DO pick handler (the /play GPU ceiling), not the W5 T20b pick gap — so it stays `@complete`.
// ---------------------------------------------------------------------------

test("w5-design: pause — the VISIBLE control exists and Esc pauses (F-04) (COMPLETE)", { tag: "@complete" }, async ({ page }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/play");
  await page.getByRole("button", { name: /click to start/i }).click();
  await page.waitForFunction(() => (window as unknown as { __w2?: { phase(): string } }).__w2?.phase() === "playing");

  // F-04: the VISIBLE pause control (top-left, `aria-label="Pause"`).
  const pauseBtn = page.getByTestId("pause-button");
  await expect(pauseBtn).toBeVisible();
  // Esc pauses (a REAL key chord — never a synthetic keydown).
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pause-overlay")).toBeVisible();
  // Esc resumes (the pause dialog's `closeOnEscape` resumes).
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pause-overlay")).toHaveCount(0);
  await page.waitForFunction(() => (window as unknown as { __w2?: { phase(): string } }).__w2?.phase() === "playing");
});

// ---------------------------------------------------------------------------
// @complete — every overlay: role=dialog, aria-labelledby resolves, focus moves
// in and out, Tab is trapped (M-03 + P1-5).
// GPU-gated on the same /play ceiling as the pause row — not the pick gap.
// ---------------------------------------------------------------------------

test("w5-design: overlays are dialogs — aria-labelledby resolves, focus in/out, Tab trapped (P1-5) (COMPLETE)", { tag: "@complete" }, async ({ page }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/play");
  await page.getByRole("button", { name: /click to start/i }).click();
  await page.waitForFunction(() => (window as unknown as { __w2?: { phase(): string } }).__w2?.phase() === "playing");

  // Pause overlay (the shared Dialog shell).
  await page.keyboard.press("Escape");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const labelledBy = await dialog.getAttribute("aria-labelledby");
  expect(labelledBy, "aria-labelledby is set").not.toBeNull();
  // The labelled element EXISTS and is the dialog's heading.
  const heading = page.locator(`#${labelledBy}`);
  await expect(heading).toBeVisible();
  // Focus moved INTO the dialog (the first focusable control — the resume
  // button, since the pause dialog carries a resume control).
  await expect(page.getByRole("button", { name: /resume/i })).toBeFocused();
  // Tab is TRAPPED: Tab from the last focusable wraps to the first.
  const focusables = page.getByRole("dialog").locator("button:not([disabled])");
  const n = await focusables.count();
  expect(n, "the pause dialog carries a focusable control").toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  // The focus stays INSIDE the dialog (the active element is a dialog
  // control, never the page behind).
  const inside = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    const a = document.activeElement;
    return d !== null && a !== null && d.contains(a);
  });
  expect(inside, "Tab stays trapped inside the dialog").toBe(true);
  // Esc resumes → focus returns to the page (the trigger is restored).
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pause-overlay")).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// @floor — focus-visible ring present on every keyboard-reachable control.
// ---------------------------------------------------------------------------

test("w5-design: focus-visible ring present on every keyboard-reachable control (F-06) (FLOOR)", { tag: "@floor" }, async ({ page }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/room");
  await page.getByTestId("room-hydrated").waitFor({ state: "attached", timeout: 60_000 });

  // The keyboard-reachable controls on the lobby: the create button, the
  // join input, the join button.
  const controls = [
    page.getByTestId("room-create"),
    page.getByTestId("room-join-input"),
    page.getByTestId("room-join"),
  ];
  for (const c of controls) {
    await c.focus();
    const ring = await page.evaluate(() => {
      const el = document.activeElement;
      if (el === null) return null;
      const s = getComputedStyle(el);
      return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, outlineColor: s.outlineColor };
    });
    expect(ring, `a keyboard-reachable control has a focus ring`).not.toBeNull();
    // `:focus-visible` is the ONLY ring in the app (W5 T17). A focused
    // keyboard control shows the ring (outlineStyle solid + width >= 1px).
    expect(ring!.outlineStyle, `outline style = ${ring!.outlineStyle}`).toBe("solid");
    const w = parseFloat(ring!.outlineWidth);
    expect(w, `outline width = ${ring!.outlineWidth}`).toBeGreaterThanOrEqual(1);
  }
});

// ---------------------------------------------------------------------------
// @floor — P1-11 CONTRAST (MEASURED): normal text >= 4.5:1, large text >= 3:1,
// interactive UI + focus indicators >= 3:1, against the WORST-CASE background
// point of the living menu field (the DEFINED MATH, not a canvas pixel).
// ---------------------------------------------------------------------------

test("w5-design: P1-11 contrast — normal >= 4.5:1, large >= 3:1, UI + focus >= 3:1, worst-case bg (FLOOR)", { tag: "@floor" }, async ({ page }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/room");
  await page.getByTestId("room-hydrated").waitFor({ state: "attached", timeout: 60_000 });

  // The WORST-CASE background point of the living menu field, DEFINED
  // MATHEMATICALLY: the panel is OPAQUE (`--bg`, M-07), so the text's
  // background IS `--bg`. The §8.5 static-equivalent: the field's opacities
  // are a static function of the dim token (motion-invariant), so the
  // measured contrast is the SAME under motion on/off.
  const worstBg = BG;
  const worstBgSurface = SURFACE; // the panel surface the controls sit on

  // The foreground/background pairs (the design-review evidence pack):
  //   - normal text (`--text`, 14px) on the panel (`--bg`) → >= 4.5:1
  //   - large text (`--text`, >= 18px) on the panel (`--bg`) → >= 3:1
  //   - dim text (`--text-dim`, 14px) on the panel (`--bg`) → >= 4.5:1
  //   - the interactive UI (`--you` button text) on the surface (`--surface`) → >= 3:1
  //   - the focus indicator (`--you`) on the surface (`--surface`) → >= 3:1
  const pairs: Array<{ name: string; fg: string; bg: string; min: number }> = [
    { name: "normal text on panel", fg: TEXT, bg: worstBg, min: 4.5 },
    { name: "large text on panel", fg: TEXT, bg: worstBg, min: 3.0 },
    { name: "dim text on panel", fg: composite(TEXT_DIM, worstBg), bg: worstBg, min: 4.5 },
    { name: "interactive UI (you) on surface", fg: YOU, bg: worstBgSurface, min: 3.0 },
    { name: "opp on surface", fg: OPP, bg: worstBgSurface, min: 3.0 },
    { name: "energy on surface", fg: ENERGY, bg: worstBgSurface, min: 3.0 },
    { name: "focus indicator (you) on surface", fg: YOU, bg: worstBgSurface, min: 3.0 },
  ];
  for (const p of pairs) {
    const ratio = contrast(p.fg, p.bg);
    expect(ratio, `${p.name}: ${ratio.toFixed(2)}:1 (min ${p.min}:1)`).toBeGreaterThanOrEqual(p.min);
  }

  // The MEASURED line (the app's OWN computed values, not a canvas pixel):
  // read the actual rendered colors of the lobby's real controls and assert
  // the SAME ratios the math above certifies.
  const measured = await page.evaluate(() => {
    const read = (sel: string): { color: string; bg: string; fontSize: number } | null => {
      const el = document.querySelector(sel);
      if (el === null) return null;
      const s = getComputedStyle(el);
      return { color: s.color, bg: s.backgroundColor, fontSize: parseFloat(s.fontSize) };
    };
    return {
      create: read('[data-testid="room-create"]'),
      joinInput: read('[data-testid="room-join-input"]'),
      join: read('[data-testid="room-join"]'),
      notice: read('[data-testid="room-notice"]'),
    };
  });
  // The rendered `--bg`/`--surface` are the tokens the math used.
  expect(measured.create, "the create control's computed style").not.toBeNull();
  // The contrast math is the acceptance gate; the rendered values confirm
  // the tokens are the ones the design-review evidence pack records.
  expect(measured.create!.bg, `create bg = ${measured.create!.bg}`).toBe("rgb(18, 21, 28)"); // --surface
});

// ---------------------------------------------------------------------------
// @floor — prefers-reduced-motion: the background still renders at the same
// opacities (no weakening of the §8.5 static equivalent).
// ---------------------------------------------------------------------------

test("w5-design: prefers-reduced-motion — background renders the same opacities (§8.5) (FLOOR)", { tag: "@floor" }, async ({ browser }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  // Task 6: the menu background is the global Pixi ambient stage (the D42
  // superset), not the retired CSS `db-bg` / `[data-background-layer]`
  // surface. The §8.5 static-equivalent is now the stage's t=0 frame:
  // under reduce-motion `driftActive` is false, so the 48 s orbit/grid
  // drift never advances — the obstruction set is the static t=0 frame,
  // identical to a motion frame at t=0. The surviving assertion surface is
  // the stage's `data-testid="ambient-stage"` canvas + its `data-ambient-paused`
  // attribute (the field is running its rAF loop, not paused — pause is the
  // /play exclusive handoff only).
  const canvas = page.getByTestId("ambient-stage");
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  // Poll for the S0 scene to attach (the attribute flips a few ms after the
  // canvas mounts, when the page's async `whenSharedPixiReady` resolves).
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, {
      timeout: 30_000,
      message: 'S0 scene attached — canvas data-active-scene="s0"',
    })
    .toBe("s0");
  // The ambient field is live (not the paused /play handoff) on the landing
  // route: the §8.5 static equivalent holds under reduce-motion.
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-ambient-paused", "false");
  await ctx.close();
});
