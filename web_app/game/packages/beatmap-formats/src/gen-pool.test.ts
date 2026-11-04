import { readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { generatePoolSource } from "./gen-pool.js";

const OUT = new URL("../../shared/src/multiplayer/pool.generated.ts", import.meta.url);

it("pool.generated.ts matches its source charts", async () => {
  const expected = await generatePoolSource();
  if (process.env.UPDATE_POOL === "1") await writeFile(OUT, expected, "utf8");
  expect(await readFile(OUT, "utf8")).toBe(expected);
});

it("the generated module imports nothing from @airhythm/beatmap-formats", async () => {
  expect(await readFile(OUT, "utf8")).not.toMatch(/^import .*beatmap-formats/m);
});
