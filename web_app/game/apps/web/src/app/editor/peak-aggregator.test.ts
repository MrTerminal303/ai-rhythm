// apps/web/src/app/editor/peak-aggregator.test.ts
// T32 — peak-aggregator unit tests (pure, no Worker/DOM).
// RED before implementation; GREEN after.
import { describe, expect, it } from "vitest";
import { aggregatePeaks, peakTimeMs, peakIndexForTime } from "./peak-aggregator.js";

function silence(channels: number, samples: number): Float32Array[] {
  return Array.from({ length: channels }, () => new Float32Array(samples));
}

describe("peak-aggregator", () => {
  it("aggregates a spike at the right pixel", () => {
    const ch = new Float32Array(1000);
    ch[500] = 0.75;
    const peaks = aggregatePeaks([ch], 1000, 10);
    // samples-per-pixel = 100; spike at 500 -> pixel 5 (500/100)
    expect(peaks[5]).toBeCloseTo(0.75, 5);
    expect(peaks[4]).toBe(0);
    expect(peaks[6]).toBe(0);
  });

  it("takes the max across channels", () => {
    const a = new Float32Array(100).fill(0.1);
    const b = new Float32Array(100).fill(0.9);
    const peaks = aggregatePeaks([a, b], 1000, 1);
    expect(peaks[0]).toBeCloseTo(0.9, 5);
  });

  it("maps peak index to center time", () => {
    expect(peakTimeMs(0, 10, 1000)).toBeCloseTo(50, 5);      // (0.5/10)*1000
    expect(peakTimeMs(9, 10, 1000)).toBeCloseTo(950, 5);     // (9.5/10)*1000
  });

  it("maps time back to peak index", () => {
    expect(peakIndexForTime(50, 10, 1000)).toBe(0);
    expect(peakIndexForTime(950, 10, 1000)).toBe(9);
    // clamped at edges
    expect(peakIndexForTime(-100, 10, 1000)).toBe(0);
    expect(peakIndexForTime(2000, 10, 1000)).toBe(9);
  });
});
