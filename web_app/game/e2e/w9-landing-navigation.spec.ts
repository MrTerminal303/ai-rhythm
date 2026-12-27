import { expect, test, type Page } from "@playwright/test";

async function focusLandingMenu(page: Page, index: number): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s0", {
    timeout: 60_000,
  });
  // S0 initializes at menu item 0. The menu owns keyboard focus internally,
  // so this drives the same callback used by a pointer activation.
  for (let i = 0; i < index; i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
}

async function expectRouteReady(page: Page, pathname: string): Promise<void> {
  switch (pathname) {
    case "/play":
      await expect(page.getByTestId("highway")).toBeVisible();
      break;
    case "/room":
      await expect(page.getByTestId("room-create")).toBeVisible();
      await expect(page.getByTestId("room-join")).toBeVisible();
      break;
    case "/library":
      await expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s1", {
        timeout: 60_000,
      });
      break;
    case "/import":
      await expect(page.getByTestId("import-file-input")).toBeVisible();
      break;
    case "/settings":
      await expect(page.getByTestId("settings-credits")).toBeVisible();
      break;
  }
}

const landingActions = [
  { index: 0, pathname: "/play", url: /\/play\?song=/ },
  { index: 1, pathname: "/room", url: /\/room$/ },
  { index: 2, pathname: "/library", url: /\/library$/ },
  { index: 3, pathname: "/import", url: /\/import(?:\?.*)?$/ },
  { index: 4, pathname: "/settings", url: /\/settings$/ },
] as const;

test.describe("W9 S0 landing navigation", () => {
  for (const route of landingActions) {
    test(`menu action ${route.pathname} reaches its intended route`, async ({ page }) => {
      await focusLandingMenu(page, route.index);
      await expect(page).toHaveURL(route.url);
      await expectRouteReady(page, route.pathname);
    });
  }

  test("every landing destination supports direct navigation, refresh, back and forward", async ({ page }) => {
    for (const route of landingActions) {
      await page.goto("/");
      await expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s0", {
        timeout: 60_000,
      });
      const destination = route.pathname === "/play" ? "/play?song=pool-ascend" : route.pathname;

      await page.goto(destination);
      await expect(page).toHaveURL(route.url);
      await expectRouteReady(page, route.pathname);

      await page.reload();
      await expect(page).toHaveURL(route.url);
      await expectRouteReady(page, route.pathname);

      await page.goBack();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s0", {
        timeout: 60_000,
      });

      await page.goForward();
      await expect(page).toHaveURL(route.url);
      await expectRouteReady(page, route.pathname);
    }
  });
});
