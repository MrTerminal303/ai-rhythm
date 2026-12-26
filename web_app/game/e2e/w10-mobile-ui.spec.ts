import { expect, test } from "@playwright/test";
import { startRun } from "./journey-helpers";

// W10 mobile product pass: verify the phone-specific DOM surfaces are used,
// the room lobby fits a narrow viewport, and a real /play run exposes touch
// lanes only after the game is actually playing.
test.describe("mobile playable interface", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("home and library use the touch-first screens without horizontal overflow", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("mobile-home")).toBeVisible();
    const solo = page.getByTestId("mobile-play-solo");
    await expect(solo).toBeVisible();
    for (const control of [solo, page.getByTestId("mobile-duel"), page.getByTestId("mobile-library"), page.getByTestId("mobile-import"), page.getByTestId("mobile-settings")]) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    const featuredSecond = page.getByRole("button", { name: /Feature track 2:/ });
    const featuredBox = await featuredSecond.boundingBox();
    expect(featuredBox).not.toBeNull();
    expect(featuredBox!.height).toBeGreaterThanOrEqual(44);
    await featuredSecond.click();
    await expect(page.getByTestId("mobile-play-solo")).toHaveAttribute("href", /pool-starting-over/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByTestId("mobile-library").click();
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByTestId("mobile-library")).toBeVisible();
    await expect(page.locator(".mobile-track-card").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("mobile library phone layout: row rendering, scroll within viewport, and primary action reachable", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("mobile-home")).toBeVisible();
    await page.getByTestId("mobile-library").click();
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByTestId("mobile-library")).toBeVisible();
    await expect(page.locator(".mobile-track-card").first()).toBeVisible();
    // Row rendering: at least one card visible
    // Scroll: no horizontal overflow on 390px viewport
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // Primary action reachable: first track card's play button is visible
    await expect(page.getByRole("button", { name: /Play/ })).toBeVisible();
    // Scroll down and verify cards still render
    await page.evaluate(() => {
      const container = document.querySelector(".mobile-library__list");
      if (container) container.scrollBy(0, 200);
    });
    await expect(page.locator(".mobile-track-card").first()).toBeVisible();
    // Return to home
    await page.goto("/");
  });

  test("room create/join controls have phone-sized targets and fit the viewport", async ({ page }) => {
    await page.goto("/room");
    const create = page.getByTestId("room-create");
    const join = page.getByTestId("room-join");
    const input = page.getByTestId("room-join-input");
    await expect(create).toBeVisible();
    await expect(join).toBeVisible();
    await expect(input).toBeVisible();

    for (const control of [create, join, input]) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(48);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("solo gameplay exposes four touch lanes with usable targets and pointer down/up", async ({ page }) => {
    await page.goto("/play?song=pool-ascend");
    await startRun(page);

    const dock = page.getByTestId("mobile-lane-dock");
    await expect(dock).toBeVisible();
    const pads = [0, 1, 2, 3].map((lane) => page.getByTestId(`mobile-lane-${lane}`));
    for (const pad of pads) {
      await expect(pad).toBeVisible();
      const box = await pad.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(56);
      expect(box!.height).toBeGreaterThanOrEqual(56);
      expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    }

    // Pointer Events are the same event family emitted by mobile touch input.
    // The component unit test also covers pointer capture, cancellation and
    // simultaneous fingers; this browser assertion proves the game page wires
    // a lane press into its live active-lane state.
    const first = pads[0]!;
    await first.dispatchEvent("pointerdown", { pointerId: 41, pointerType: "touch", isPrimary: true });
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await first.dispatchEvent("pointerup", { pointerId: 41, pointerType: "touch", isPrimary: true });
    await expect(first).toHaveAttribute("aria-pressed", "false");

    // Two simultaneous fingers on different lanes must remain independently
    // held; releasing one must not release its neighbor.
    const left = pads[0]!;
    const right = pads[3]!;
    await left.dispatchEvent("pointerdown", { pointerId: 51, pointerType: "touch", isPrimary: true });
    await right.dispatchEvent("pointerdown", { pointerId: 52, pointerType: "touch", isPrimary: false });
    await expect(left).toHaveAttribute("aria-pressed", "true");
    await expect(right).toHaveAttribute("aria-pressed", "true");
    await right.dispatchEvent("pointerup", { pointerId: 52, pointerType: "touch", isPrimary: false });
    await expect(right).toHaveAttribute("aria-pressed", "false");
    await expect(left).toHaveAttribute("aria-pressed", "true");
    await left.dispatchEvent("pointerup", { pointerId: 51, pointerType: "touch", isPrimary: true });
    await expect(left).toHaveAttribute("aria-pressed", "false");
  });

  test("compact 320px portrait keeps the home and four-lane controls inside the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/");
    await expect(page.getByTestId("mobile-home")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const solo = page.getByTestId("mobile-play-solo");
    const soloBox = await solo.boundingBox();
    expect(soloBox).not.toBeNull();
    expect(soloBox!.height).toBeGreaterThanOrEqual(44);

    await page.goto("/play?song=pool-ascend");
    await startRun(page);
    for (const lane of [0, 1, 2, 3]) {
      const box = await page.getByTestId(`mobile-lane-${lane}`).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(56);
      expect(box!.height).toBeGreaterThanOrEqual(56);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    }
  });

  test("a real mobile touchscreen tap can score an upcoming chart note", async ({ page }) => {
    await page.goto("/play?song=pool-ascend");
    await startRun(page);

    const target = await page.evaluate(() => {
      const w = (window as unknown as { __w2?: { chartTimeMs(): number; notes(): { t: number; lane: number; d?: number }[] } }).__w2;
      if (!w) throw new Error("mobile gameplay probe is unavailable");
      const now = w.chartTimeMs();
      return w.notes().find((note) => note.d === undefined && note.t > now + 400) ?? null;
    });
    expect(target).not.toBeNull();

    const pad = page.getByTestId(`mobile-lane-${target!.lane}`);
    const box = await pad.boundingBox();
    expect(box).not.toBeNull();

    // Wait until the selected tap note is 70 ms away, then use Playwright's
    // touchscreen API (not a synthetic DOM dispatch) to generate touch input.
    await page.waitForFunction(
      (noteTime) => {
        const w = (window as unknown as { __w2?: { chartTimeMs(): number } }).__w2;
        return !!w && w.chartTimeMs() >= noteTime - 70;
      },
      target!.t,
    );
    await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect.poll(() => page.evaluate(() => {
      const w = (window as unknown as { __w2?: { score(): number } }).__w2;
      return w?.score() ?? 0;
    }), { timeout: 2_000 }).toBeGreaterThan(0);
  });

  test("landscape gameplay keeps lane targets at least 48px high", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/play?song=pool-ascend");
    await startRun(page);
    const dock = page.getByTestId("mobile-lane-dock");
    await expect(dock).toBeVisible();
    const dockBox = await dock.boundingBox();
    expect(dockBox).not.toBeNull();
    expect(dockBox!.height).toBeLessThanOrEqual(110);
    for (const lane of [0, 1, 2, 3]) {
      const box = await page.getByTestId(`mobile-lane-${lane}`).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(48);
      expect(box!.y + box!.height).toBeLessThanOrEqual(390);
    }
  });
});