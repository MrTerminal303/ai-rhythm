import { expect, it } from "vitest";
import { POOL, poolSlot, targetList, totalTargets } from "./pool.js";
import { TAIL_WINDOW_MS, JUDGE_WINDOWS } from "../constants.js";

it("pool has exactly the two bundled slots", () => {
  expect(POOL.map((s) => s.id)).toEqual(["short", "taps"]);
});

it("short carries a real hold: one head and one tail 1000 ms apart", () => {
  const holds = poolSlot("short")!.chart.notes.filter((n) => n.type === "hold");
  expect(holds).toHaveLength(1);
  expect(holds[0]!.d).toBe(1000);
  expect(targetList(poolSlot("short")!.chart).filter((t) => t.kind !== "tap")).toHaveLength(2);
});

it("maxWindowMs is per kind: tap/head 110, tail 150", () => {
  const t = targetList(poolSlot("short")!.chart);
  expect(t.find((x) => x.kind === "head")!.maxWindowMs).toBe(JUDGE_WINDOWS.good);
  expect(t.find((x) => x.kind === "tail")!.maxWindowMs).toBe(TAIL_WINDOW_MS);
});

it("totalTargets = taps + 2*holds and matches targetList length", () => {
  for (const s of POOL) expect(totalTargets(s.chart)).toBe(targetList(s.chart).length);
});

it("chartEndMs is the last target's own time", () => {
  const taps = poolSlot("taps")!;
  expect(taps.chartEndMs).toBe(Math.max(...targetList(taps.chart).map((x) => x.tMs)));
});
