// §6.3 — every effect function is a PURE function of song time: f(t,…) === f(t,…)
// for identical inputs, and `intensity: "off"` returns the neutral value (0) rather
// than a different shape (C10 static-equivalent).

import { describe, expect, it } from "vitest";
import {
  beatDecoration,
  beatPulse,
  chromaticAberration,
  globalBloom,
  hitBloom,
  PARTICLE_CAP,
  scanlineShimmer,
  scaleForTier,
} from "./effects.js";

const BPM = 120; // beat interval = 500 ms

describe("purity: f(t, …) === f(t, …) for identical inputs", () => {
  const tNow = 12_345;
  const startSongMs = 0;
  const seed = 42;

  it("hitBloom is deterministic for identical inputs", () => {
    const a = hitBloom({ tNow, startSongMs, durMs: 200, seed });
    const b = hitBloom({ tNow, startSongMs, durMs: 200, seed });
    expect(a).toBe(b);
  });

  it("beatPulse is deterministic for identical inputs", () => {
    const a = beatPulse({ tNow, startSongMs, bpm: BPM });
    const b = beatPulse({ tNow, startSongMs, bpm: BPM });
    expect(a).toBe(b);
  });

  it("chromaticAberration is deterministic for identical inputs", () => {
    const a = chromaticAberration({ tNow, startSongMs, durMs: 2000, seed });
    const b = chromaticAberration({ tNow, startSongMs, durMs: 2000, seed });
    expect(a).toBe(b);
  });

  it("scanlineShimmer is deterministic for identical inputs", () => {
    const a = scanlineShimmer({ tNow, startSongMs, seed });
    const b = scanlineShimmer({ tNow, startSongMs, seed });
    expect(a).toBe(b);
  });

  it("globalBloom is deterministic for identical inputs", () => {
    const a = globalBloom({ tNow, startSongMs, durMs: 3000 });
    const b = globalBloom({ tNow, startSongMs, durMs: 3000 });
    expect(a).toBe(b);
  });

  it("beatDecoration is deterministic for identical inputs", () => {
    const a = beatDecoration({ tNow, startSongMs, bpm: BPM, seed });
    const b = beatDecoration({ tNow, startSongMs, bpm: BPM, seed });
    expect(a).toBe(b);
  });
});

describe("intensity: 'off' returns the neutral value (0), not a different shape", () => {
  it("scaleForTier('off', any) === 0", () => {
    for (const v of [0, 0.5, 1]) {
      expect(scaleForTier("off", v)).toBe(0);
    }
  });

  it("scaleForTier('low', v) === 0.5*v — same shape, half amplitude", () => {
    expect(scaleForTier("low", 0.8)).toBeCloseTo(0.4, 10);
    expect(scaleForTier("low", 1)).toBeCloseTo(0.5, 10);
  });

  it("scaleForTier('full', v) === v — identity", () => {
    for (const v of [0, 0.3, 0.7, 1]) {
      expect(scaleForTier("full", v)).toBe(v);
    }
  });
});

describe("PARTICLE_CAP is the frozen §6.6.2 table", () => {
  it("full=10, low=4, off=0", () => {
    expect(PARTICLE_CAP).toEqual({ full: 10, low: 4, off: 0 });
  });
});

describe("beatPulse shape", () => {
  it("peaks at the exact beat instant and decays to 0 at the next beat", () => {
    // BPM 120 → 500 ms per beat; startSongMs = 0
    expect(beatPulse({ tNow: 500, startSongMs: 0, bpm: BPM })).toBeCloseTo(1, 10);
    expect(beatPulse({ tNow: 999, startSongMs: 0, bpm: BPM })).toBeCloseTo(0.002, 3);
  });

  it("wraps: tNow just before the beat boundary reads ~1 (next beat about to fire)", () => {
    // 1000 ms = 2 beats elapsed → beatPos = 0 → pulse = 1
    expect(beatPulse({ tNow: 1000, startSongMs: 0, bpm: BPM })).toBeCloseTo(1, 10);
  });
});
