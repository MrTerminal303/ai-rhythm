import { test, expect } from "@playwright/test";

test("probe /play pixi cause (final)", async ({ page }) => {
  test.setTimeout(30_000);
  const logs: string[] = [];
  page.on("console", (m) => logs.push("CON " + m.type() + " " + m.text().slice(0, 500)));
  page.on("pageerror", (e) => logs.push("PE " + String(e).slice(0, 500)));

  await page.goto("/play", { waitUntil: "load", timeout: 20_000 });
  logs.push("LOAD OK");
  await new Promise((r) => setTimeout(r, 8000));

  logs.filter((l) => /play|cancelResize|WebGL|Pixi|unsafe|Graphics|init|error|LOAD/i.test(l))
      .forEach((l) => console.log(l));
  try {
    const st = await page.evaluate(() => JSON.stringify({
      ready: !!document.querySelector("canvas[data-webgl-ready='true']"),
      unsupported: !!document.querySelector('[role="alert"]'),
    }), { timeout: 3_000 });
    console.log("STATE " + st);
  } catch (e) {
    console.log("EVAL ERR " + String(e).slice(0, 200));
  }
  expect(true).toBe(true);
});
