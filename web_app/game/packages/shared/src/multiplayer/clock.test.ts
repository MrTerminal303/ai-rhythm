import { expect, it } from "vitest";

it("CLOCK_PING_SAMPLES is 8 and is importable from the package root", async () => {
  const root = await import("../index.js");
  expect(root.CLOCK_PING_SAMPLES).toBe(8);
});
