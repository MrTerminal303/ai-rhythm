import { expect, test } from "@playwright/test";

test("landing menu opens the chart importer from BEATMAP IMPORT", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s0", {
    timeout: 60_000,
  });

  // The Pixi menu order is PLAY SOLO, DUEL, MUSIC LIBRARY, BEATMAP IMPORT.
  // Keyboard navigation exercises the actual menu callback and router.
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(/\/import(?:\?.*)?$/);
  await expect(page.getByTestId("import-file-input")).toBeVisible();
});
