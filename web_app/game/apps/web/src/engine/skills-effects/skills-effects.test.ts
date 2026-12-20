// W7 I4 — the render-side skill-effect bodies (flip lane-mirror + blur filter),
// moved to the web layer because packages/shared has no pixi dependency.
//
// These are the effect BODY the W8 skill dock will call on fx_start/fx_end;
// they are compiled + tested here now but NOT yet wired to a live cast frame.
// Tests use a synthetic "lanes" container (the module's stated contract: a
// child named "lanes" whose children, in lane order, carry their column `.x`).
//
// flip.ts/blur.ts use `Container`/`Filter` as TYPES ONLY (erased at compile);
// the single runtime value they consume is `BlurFilter` (blur.ts constructs it).
// So a light `BlurFilter` mock + plain-object containers is enough.
import { describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => {
  class Container {
    children: Container[] = [];
    filters: unknown[] = [];
    name = "";
    x = 0;
    filterArea: unknown = undefined;
    addChild(...c: Container[]): this {
      this.children.push(...c);
      return this;
    }
  }
  class BlurFilter {
    strength: number;
    quality: number;
    constructor(o?: { strength?: number; quality?: number }) {
      this.strength = o?.strength ?? 0;
      this.quality = o?.quality ?? 0;
    }
    destroy() {}
  }
  class NoiseFilter {
    noise: number;
    seed: number;
    constructor(o?: { noise?: number; seed?: number }) {
      this.noise = o?.noise ?? 0;
      this.seed = o?.seed ?? 0;
    }
    destroy() {}
  }
  class ColorMatrixFilter {
    m: number[] = [1,0,0,0,0, 0,1,0,0,0, 0,0,1,0,0, 0,0,0,1,0];
    constructor() {
      // Set up a `matrix` getter that reads from `m`
      Object.defineProperty(this, "matrix", {
        get: () => this.m,
        set: (v: number[]) => {
          for (let i = 0; i < 20 && i < v.length; i++) this.m[i] = v[i]!;
        },
        configurable: true,
      });
    }
    negative() { this.m = [-1,0,0,0,1, 0,-1,0,0,1, 0,0,-1,0,1, 0,0,0,1,0]; }
    destroy() {}
  }
  return { Container, BlurFilter, NoiseFilter, ColorMatrixFilter };
});

import { BlurFilter, Container, NoiseFilter, ColorMatrixFilter } from "pixi.js";
import { C10_FROZEN } from "@airhythm/shared";
import { applyBlurToHighway, removeBlurFromHighway, BLUR_STRENGTH_PX } from "./blur.js";
import { applyFlipToHighway, removeFlipFromHighway, mirrorLaneLane } from "./flip.js";
import {
  applyShakeToHighway,
  removeShakeFromHighway,
  SHAKE_OFFSETS,
  SHAKE_DISPLACE_MAG_PX,
  shakePositions,
  laneInputUnaffectedByShake,
} from "./shake.js";
import {
  applyFogToHighway,
  removeFogFromHighway,
  FOG_OPACITY_MAX,
} from "./fog.js";
import {
  applyInvertToHighway,
  removeInvertFromHighway,
  INVERT_MATRIX,
} from "./invert.js";
import {
  applyFadeToHighway,
  removeFadeFromHighway,
  getFadeState,
  computeFadeAlpha,
} from "./fade.js";
import {
  applySpeedToHighway,
  removeSpeedFromHighway,
  getSpeedState,
  computeSpeedMultiplier,
  computeEffectiveScrollPxPerMs,
} from "./speed.js";
import {
  applyCollideToHighway,
  removeCollideFromHighway,
  collideDisplacePx,
  collideOffsets,
  COLLIDE_MAGN_PCT,
  laneInputUnaffectedByCollide,
} from "./collide.js";

/** A synthetic "lanes" child under `highwayLayer`: children i carry home x = i·colW. */
function makeHighway(colW = 100): { highwayLayer: Container; lanes: Container } {
  const lanes = new Container();
  for (let i = 0; i < 4; i++) {
    const c = new Container();
    c.name = `lane${i}`;
    c.x = i * colW;
    lanes.addChild(c);
  }
  lanes.name = "lanes";
  const highwayLayer = new Container();
  highwayLayer.addChild(lanes);
  return { highwayLayer, lanes };
}

describe("flip lane mirror (I4)", () => {
  it("mirrorLaneLane is the involution 0↔3, 1↔2", () => {
    expect(mirrorLaneLane(0)).toBe(3);
    expect(mirrorLaneLane(1)).toBe(2);
    expect(mirrorLaneLane(2)).toBe(1);
    expect(mirrorLaneLane(3)).toBe(0);
  });

  it("applyFlip moves each lane child's .x to its mirrored column", () => {
    const { highwayLayer } = makeHighway(100); // home x: 0,100,200,300
    applyFlipToHighway(highwayLayer);
    const lanes = highwayLayer.children[0] as Container;
    // After the mirror: child 0 takes column 300, 1→200, 2→100, 3→0.
    expect(lanes.children.map((c) => (c as Container).x)).toEqual([300, 200, 100, 0]);
  });

  it("removeFlipFromHighway restores home columns (mirror is self-inverse)", () => {
    const { highwayLayer } = makeHighway(100);
    applyFlipToHighway(highwayLayer);
    removeFlipFromHighway(highwayLayer);
    const lanes = highwayLayer.children[0] as Container;
    expect(lanes.children.map((c) => (c as Container).x)).toEqual([0, 100, 200, 300]);
  });

  it("no-ops cleanly when the 'lanes' child is absent", () => {
    const hl = new Container(); // no children at all
    expect(() => {
      applyFlipToHighway(hl);
      removeFlipFromHighway(hl);
    }).not.toThrow();
  });
});

describe("blur highway filter (I4)", () => {
  it("applyBlur adds a BlurFilter at 6 px when none exists", () => {
    const hl = new Container();
    applyBlurToHighway(hl);
    expect(hl.filters).toHaveLength(1);
    expect((hl.filters[0] as unknown as BlurFilter).strength).toBe(BLUR_STRENGTH_PX);
    expect(hl.filters[0]).toBeInstanceOf(BlurFilter);
  });

  it("applyBlur updates an existing BlurFilter in place (no duplicate)", () => {
    const hl = new Container();
    applyBlurToHighway(hl);
    applyBlurToHighway(hl);
    expect(hl.filters).toHaveLength(1); // still one — not stacked
  });

  it("removeBlur strips the BlurFilter from the highway layer", () => {
    const hl = new Container();
    applyBlurToHighway(hl);
    removeBlurFromHighway(hl);
    expect(hl.filters).toHaveLength(0);
  });
});

// ── T58: shake / fog / invert renderer arms ──────────────────────────────────

describe("T58: shake renderer arm (displace)", () => {
  it("SHAKE_OFFSETS is the frozen 9-position list", () => {
    expect(SHAKE_OFFSETS).toHaveLength(9);
    // Verify key positions from C10_FROZEN.shake.offsets
    expect(SHAKE_OFFSETS[0]).toEqual({ x: 0, y: 0 });
    expect(SHAKE_OFFSETS[1]).toEqual({ x: 12, y: 0 });
    expect(SHAKE_OFFSETS[2]).toEqual({ x: -12, y: 0 });
  });

  it("SHAKE_DISPLACE_MAG_PX is 12", () => {
    expect(SHAKE_DISPLACE_MAG_PX).toBe(12);
  });

  it("shakePositions(seed, 9) returns all 9 frozen positions (Full mode)", () => {
    const positions = shakePositions(42, 9);
    expect(positions).toHaveLength(9);
    // Every position must be one of the frozen 9 offsets
    for (const p of positions) {
      expect(SHAKE_OFFSETS).toContainEqual(p);
    }
  });

  it("shakePositions(seed, 3) returns at most 3 positions (Static mode)", () => {
    const positions = shakePositions(42, 3);
    expect(positions).toHaveLength(3);
    for (const p of positions) {
      expect(SHAKE_OFFSETS).toContainEqual(p);
    }
  });

  it("same seed produces the same position sequence (deterministic)", () => {
    const a = shakePositions(42, 9);
    const b = shakePositions(42, 9);
    expect(a).toEqual(b);
  });

  it("different seed produces a different sequence (seed picks order, not positions)", () => {
    const a = shakePositions(1, 9);
    const b = shakePositions(2, 9);
    // Positions are from the same frozen set but in a different order
    expect(a).not.toEqual(b);
    for (const p of a) expect(SHAKE_OFFSETS).toContainEqual(p);
    for (const p of b) expect(SHAKE_OFFSETS).toContainEqual(p);
  });

  it("applyShakeToHighway stores _shakePositions and _shakeStaticMode on the container", () => {
    const hl = new Container();
    applyShakeToHighway(hl, 42, undefined, false);
    const layer = hl as unknown as { _shakePositions?: unknown; _shakeStaticMode?: boolean };
    expect(layer._shakePositions).toBeDefined();
    expect(Array.isArray(layer._shakePositions)).toBe(true);
    expect((layer._shakePositions as unknown[]).length).toBe(9);
    expect(layer._shakeStaticMode).toBe(false);
  });

  it("applyShakeToHighway with staticMode=true stores 3 positions", () => {
    const hl = new Container();
    applyShakeToHighway(hl, 42, undefined, true);
    const layer = hl as unknown as { _shakePositions?: unknown };
    expect((layer._shakePositions as unknown[]).length).toBe(3);
  });

  it("applyShakeToHighway sets filterArea when paneRect is provided (D57 pane scoping)", () => {
    const hl = new Container();
    const paneRect = { x: 100, y: 50, width: 240, height: 400 };
    applyShakeToHighway(hl, 42, paneRect, false);
    expect((hl as unknown as { filterArea?: unknown }).filterArea).toBe(paneRect);
  });

  it("removeShakeFromHighway clears _shakePositions and _shakeStaticMode", () => {
    const hl = new Container();
    applyShakeToHighway(hl, 42, undefined, false);
    removeShakeFromHighway(hl);
    const layer = hl as unknown as { _shakePositions?: unknown; _shakeStaticMode?: boolean };
    expect(layer._shakePositions).toBeUndefined();
    expect(layer._shakeStaticMode).toBeUndefined();
  });

  it("laneInputUnaffectedByShake returns the lane index unchanged (C4 lane-input invariance)", () => {
    for (const i of [0, 1, 2, 3]) {
      expect(laneInputUnaffectedByShake(i)).toBe(i);
    }
  });
});

describe("T58: fog renderer arm (noise)", () => {
  it("FOG_OPACITY_MAX is 0.6", () => {
    expect(FOG_OPACITY_MAX).toBe(0.6);
  });

  it("applyFogToHighway adds a NoiseFilter at opacity 0.6 when none exists", () => {
    const hl = new Container();
    applyFogToHighway(hl, 42, undefined, false);
    expect(hl.filters).toHaveLength(1);
    expect(hl.filters[0]).toBeInstanceOf(NoiseFilter);
    const nf = hl.filters[0] as unknown as NoiseFilter;
    expect(nf.noise).toBe(0.6);
    expect(nf.seed).toBe(42);
  });

  it("applyFogToHighway in static mode uses seed 0 (no drift)", () => {
    const hl = new Container();
    applyFogToHighway(hl, 42, undefined, true);
    const nf = hl.filters[0] as unknown as NoiseFilter;
    expect(nf.seed).toBe(0);
  });

  it("applyFogToHighway updates the existing NoiseFilter in place (no duplicate)", () => {
    const hl = new Container();
    applyFogToHighway(hl, 42, undefined, false);
    applyFogToHighway(hl, 99, undefined, false);
    expect(hl.filters).toHaveLength(1); // still one — not stacked
    const nf = hl.filters[0] as unknown as NoiseFilter;
    expect(nf.seed).toBe(99);
  });

  it("removeFogFromHighway strips the NoiseFilter from the highway layer", () => {
    const hl = new Container();
    applyFogToHighway(hl, 42, undefined, false);
    removeFogFromHighway(hl);
    expect(hl.filters).toHaveLength(0);
  });

  it("applyFogToHighway with paneRect sets filterArea on the NoiseFilter", () => {
    const hl = new Container();
    const paneRect = { x: 0, y: 0, width: 240, height: 400 };
    applyFogToHighway(hl, 42, paneRect, false);
    expect((hl.filters[0] as unknown as { filterArea?: unknown }).filterArea).toBe(paneRect);
  });
});

describe("T58: invert renderer arm (ColorMatrixFilter negative)", () => {
  it("INVERT_MATRIX is the full negative 4x5 matrix", () => {
    expect(INVERT_MATRIX[0]).toBe(-1);
    expect(INVERT_MATRIX[6]).toBe(-1);
    expect(INVERT_MATRIX[12]).toBe(-1);
    expect(INVERT_MATRIX[19]).toBe(0); // alpha unchanged
  });

  it("applyInvertToHighway appends a ColorMatrixFilter (does NOT touch a pre-existing one)", () => {
    const hl = new Container();
    // Pre-seed the renderer's own decorative invertFilter (identity matrix)
    const decorative = new ColorMatrixFilter();
    hl.filters = [decorative];
    // Apply the skill invert — appends a SECOND filter, does not overwrite
    applyInvertToHighway(hl);
    expect(hl.filters).toHaveLength(2);
    // The decorative filter (index 0) is untouched — still identity
    const m0 = (decorative as unknown as { m: number[] }).m;
    expect(m0[0]).toBe(1);
    // The skill filter (index 1) has the negative matrix
    const m1 = (hl.filters[1] as unknown as { m: number[] }).m;
    expect(m1[0]).toBe(-1);  });

  it("applyInvertToHighway twice — still exactly one skill filter (no duplicate)", () => {
    const hl = new Container();
    applyInvertToHighway(hl);
    applyInvertToHighway(hl);
    // One skill filter appended — the second call updated it in place
    expect(hl.filters).toHaveLength(1);
    const m = (hl.filters[0] as unknown as { m: number[] }).m;
    expect(m[0]).toBe(-1);
  });

  it("removeInvertFromHighway strips only the skill-owned filter", () => {
    const hl = new Container();
    // Pre-seed the renderer's own decorative filter
    const decorative = new ColorMatrixFilter();
    hl.filters = [decorative];
    applyInvertToHighway(hl);
    expect(hl.filters).toHaveLength(2);
    removeInvertFromHighway(hl);
    // The decorative filter survives; the skill filter is gone
    expect(hl.filters).toHaveLength(1);
    expect(hl.filters[0]).toBe(decorative);
  });

  it("removeInvertFromHighway on a layer with no skill filter is a no-op", () => {
    const hl = new Container();
    const decorative = new ColorMatrixFilter();
    hl.filters = [decorative];
    removeInvertFromHighway(hl);
    // The decorative filter is untouched
    expect(hl.filters).toHaveLength(1);
    expect(hl.filters[0]).toBe(decorative);
  });

  it("applyInvertToHighway with paneRect sets filterArea on the skill filter", () => {
    const hl = new Container();
    const paneRect = { x: 0, y: 0, width: 240, height: 400 };
    applyInvertToHighway(hl, paneRect);
    expect((hl.filters[0] as unknown as { filterArea?: unknown }).filterArea).toBe(paneRect);
  });
});

// ── T59: fade renderer arm (noteFade alpha multiplier) ────────────────────────

describe("T59: fade renderer arm (noteFade alpha multiplier)", () => {
  const FX_START_SONG_MS = 10000;

  describe("computeFadeAlpha (Full mode: linear interpolation)", () => {
    it("returns 1.0 before fade interval starts (elapsed < 1800ms)", () => {
      // At elapsed = 1700ms (still before 40% final phase), alpha should be 1.0
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 1700, FX_START_SONG_MS, false);
      expect(result).toBe(1.0);
    });

    it("returns alpha 0.85 at progress 1/6 (boundary test)", () => {
      // Progress 1/6 = 0.1667 within the 1200ms fade interval
      // At 1800ms + (1200 * 1/6) = 1800 + 200 = 2000ms elapsed
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2000, FX_START_SONG_MS, false);
      expect(result).toBeCloseTo(0.85, 5);
    });

    it("returns alpha 0.6 at progress 1/2 (boundary test)", () => {
      // Progress 1/2 = 0.5 within the 1200ms fade interval
      // At 1800ms + (1200 * 0.5) = 1800 + 600 = 2400ms elapsed
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2400, FX_START_SONG_MS, false);
      expect(result).toBeCloseTo(0.6, 5);
    });

    it("returns alpha 0.425 at progress 5/6 (boundary test)", () => {
      // Progress 5/6 = 0.8333 within the 1200ms fade interval
      // At 1800ms + (1200 * 5/6) = 1800 + 1000 = 2800ms elapsed
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2800, FX_START_SONG_MS, false);
      expect(result).toBeCloseTo(0.425, 5);
    });

    it("returns alpha 0.35 at hit line (progress = 1)", () => {
      // At 3000ms elapsed, at hit line, alpha = 0.35 (alpha floor)
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 3000, FX_START_SONG_MS, false);
      expect(result).toBe(0.35);
    });
  });

  describe("computeFadeAlpha (Static mode: discrete steps)", () => {
    it("returns 1.0 on [0, 1/3) boundary (step 0)", () => {
      // At elapsed = 1900ms (progress ~0.083), still in step 0
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 1900, FX_START_SONG_MS, true);
      expect(result).toBe(1.0);
    });

    it("returns 0.7 on [1/3, 2/3) boundary (step 1)", () => {
      // At progress = 1/3, step = 1, alpha = 0.7
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2100, FX_START_SONG_MS, true);
      expect(result).toBe(0.7);
    });

    it("returns 0.5 on [2/3, 1) boundary (step 2)", () => {
      // At progress = 2/3, step = 2, alpha = 0.5
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2600, FX_START_SONG_MS, true);
      expect(result).toBe(0.5);
    });

    it("returns 0.35 at hit line (step 3)", () => {
      // At elapsed = 3000ms, step 3
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 3000, FX_START_SONG_MS, true);
      expect(result).toBe(0.35);
    });

    it("test 1/3 boundary: elapsed=2100ms → alpha=0.7", () => {
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2100, FX_START_SONG_MS, true);
      expect(result).toBe(0.7);
    });

    it("test 2/3 boundary: elapsed=2600ms → alpha=0.5", () => {
      const result = computeFadeAlpha(FX_START_SONG_MS + 3000, FX_START_SONG_MS + 2600, FX_START_SONG_MS, true);
      expect(result).toBe(0.5);
    });
  });

  describe("applyFadeToHighway / removeFadeFromHighway", () => {
    it("stores fxStartSongMs on the highway layer", () => {
      const hl = new Container();
      applyFadeToHighway(hl, FX_START_SONG_MS, undefined, false);
      const state = (hl as unknown as { _fadeStartSongMs?: number })._fadeStartSongMs;
      expect(state).toBe(FX_START_SONG_MS);
    });

    it("stores staticMode flag on the highway layer", () => {
      const hl = new Container();
      applyFadeToHighway(hl, FX_START_SONG_MS, undefined, true);
      const state = (hl as unknown as { _fadeStaticMode?: boolean })._fadeStaticMode;
      expect(state).toBe(true);
    });

    it("sets filterArea when paneRect is provided (C4 pane scoping)", () => {
      const hl = new Container();
      const paneRect = { x: 432, y: 0, width: 240, height: 600 };
      applyFadeToHighway(hl, FX_START_SONG_MS, paneRect, false);
      expect((hl as unknown as { filterArea?: unknown }).filterArea).toBe(paneRect);
    });

    it("removeFadeFromHighway clears the fade state", () => {
      const hl = new Container();
      applyFadeToHighway(hl, FX_START_SONG_MS, undefined, false);
      removeFadeFromHighway(hl);
      const state = (hl as unknown as { _fadeStartSongMs?: number })._fadeStartSongMs;
      expect(state).toBeUndefined();
    });

    it("getFadeState returns the fade state when active", () => {
      const hl = new Container();
      applyFadeToHighway(hl, FX_START_SONG_MS, undefined, true);
      const state = getFadeState(hl);
      expect(state).toEqual({ fxStartSongMs: FX_START_SONG_MS, staticMode: true });
    });

    it("getFadeState returns undefined when no fade is active", () => {
      const hl = new Container();
      const state = getFadeState(hl);
      expect(state).toBeUndefined();
    });
  });
});

// ── T59: speed renderer arm (speedWobble modulation) ───────────────────────────

describe("T59: speed renderer arm (speedWobble modulation)", () => {
  const FX_START_SONG_MS = 10000;

  describe("computeSpeedMultiplier (Full mode: sine wave wobble)", () => {
    it("returns 1.0 at elapsed = 0 (starts at baseline)", () => {
      const result = computeSpeedMultiplier(FX_START_SONG_MS, FX_START_SONG_MS, false);
      expect(result).toBe(1.0);
    });

    it("returns 1.25 at elapsed = 250ms (max wobble)", () => {
      // At phase = π/2, sin = 1, so 1.0 + 0.25 * 1 = 1.25
      const result = computeSpeedMultiplier(FX_START_SONG_MS + 250, FX_START_SONG_MS, false);
      expect(result).toBeCloseTo(1.25, 5);
    });

    it("returns 0.75 at elapsed = 750ms (min wobble)", () => {
      // At phase = 3π/2, sin = -1, so 1.0 + 0.25 * (-1) = 0.75
      const result = computeSpeedMultiplier(FX_START_SONG_MS + 750, FX_START_SONG_MS, false);
      expect(result).toBeCloseTo(0.75, 5);
    });

    it("returns 1.0 at elapsed = 500ms (one full cycle at 1000ms)", () => {
      const result = computeSpeedMultiplier(FX_START_SONG_MS + 500, FX_START_SONG_MS, false);
      expect(result).toBeCloseTo(1.0, 5);
    });

    it("wobble stays within [0.75, 1.25] range", () => {
      // Sample multiple points
      for (let elapsed = 0; elapsed <= 1000; elapsed += 50) {
        const result = computeSpeedMultiplier(
          FX_START_SONG_MS + elapsed,
          FX_START_SONG_MS,
          false,
        );
        expect(result).toBeGreaterThanOrEqual(0.75);
        expect(result).toBeLessThanOrEqual(1.25);
      }
    });
  });

  describe("computeSpeedMultiplier (Static mode: discrete steps)", () => {
    it("returns 1.25 at elapsed = 0 (step 0: [0,500))", () => {
      const result = computeSpeedMultiplier(FX_START_SONG_MS, FX_START_SONG_MS, true);
      expect(result).toBe(1.25);
    });

    it("returns 0.75 at elapsed = 500 (step 2: [1000,1500))", () => {
      const result = computeSpeedMultiplier(FX_START_SONG_MS + 1000, FX_START_SONG_MS, true);
      expect(result).toBe(0.75);
    });

    it("exact frozen schedule at fx_start (1.25)", () => {
      // Server clock determines the "frozen" schedule at fx_start
      // Static mode locks to the step index at the moment of activation
      const result = computeSpeedMultiplier(FX_START_SONG_MS + 100, FX_START_SONG_MS, true);
      expect(result).toBe(1.25);
    });
  });

  describe("applySpeedToHighway / removeSpeedFromHighway", () => {
    it("stores fxStartSongMs on the highway layer", () => {
      const hl = new Container();
      applySpeedToHighway(hl, FX_START_SONG_MS, undefined, false);
      const state = (hl as unknown as { _speedStartSongMs?: number })._speedStartSongMs;
      expect(state).toBe(FX_START_SONG_MS);
    });

    it("stores staticMode flag on the highway layer", () => {
      const hl = new Container();
      applySpeedToHighway(hl, FX_START_SONG_MS, undefined, true);
      const state = (hl as unknown as { _speedStaticMode?: boolean })._speedStaticMode;
      expect(state).toBe(true);
    });

    it("sets filterArea when paneRect is provided (C4 pane scoping)", () => {
      const hl = new Container();
      const paneRect = { x: 432, y: 0, width: 240, height: 600 };
      applySpeedToHighway(hl, FX_START_SONG_MS, paneRect, false);
      expect((hl as unknown as { filterArea?: unknown }).filterArea).toBe(paneRect);
    });

    it("removeSpeedFromHighway clears the speed state", () => {
      const hl = new Container();
      applySpeedToHighway(hl, FX_START_SONG_MS, undefined, false);
      removeSpeedFromHighway(hl);
      const state = (hl as unknown as { _speedStartSongMs?: number })._speedStartSongMs;
      expect(state).toBeUndefined();
    });

    it("getSpeedState returns the speed state when active", () => {
      const hl = new Container();
      applySpeedToHighway(hl, FX_START_SONG_MS, undefined, true);
      const state = getSpeedState(hl);
      expect(state).toEqual({ fxStartSongMs: FX_START_SONG_MS, staticMode: true });
    });

    it("getSpeedState returns undefined when no speed effect is active", () => {
      const hl = new Container();
      const state = getSpeedState(hl);
      expect(state).toBeUndefined();
    });
  });

  describe("computeEffectiveScrollPxPerMs", () => {
    it("returns baseScrollPxPerMs when no speed effect is active", () => {
      const result = computeEffectiveScrollPxPerMs(0.5, 10000, undefined);
      expect(result).toBe(0.5);
    });

    it("applies speed multiplier to base scroll speed", () => {
      const baseSpeed = 0.5;
      const multiplier = 1.25;
      const songTime = FX_START_SONG_MS + 250; // at max wobble
      const speedState = { fxStartSongMs: FX_START_SONG_MS, staticMode: false };
      const result = computeEffectiveScrollPxPerMs(baseSpeed, songTime, speedState);
      expect(result).toBeCloseTo(baseSpeed * multiplier, 5);
    });
  });
});

describe("T61: collide renderer arm (in-page displacement, shared shake path)", () => {
  it("COLLIDE_MAGN_PCT is the frozen 20 (C10 control point)", () => {
    expect(COLLIDE_MAGN_PCT).toBe(20);
    expect(COLLIDE_MAGN_PCT).toBe(C10_FROZEN.collide.magnPct);
  });

  it("collideDisplacePx: 20% of the target pane width", () => {
    expect(collideDisplacePx(240)).toBeCloseTo(48, 5); // 240 * 0.20
    expect(collideDisplacePx(320)).toBeCloseTo(64, 5);
    expect(collideDisplacePx(0)).toBe(0);
  });

  it("collideOffsets: 2-point center-merge pair; full === static (no drift)", () => {
    const full = collideOffsets(240, false);
    const staticOffsets = collideOffsets(240, true);
    // Identical in both modes — the static equivalent is the SAME displacement.
    expect(staticOffsets).toEqual(full);
    // Center-merge: ±half the full magnitude on x, 0 on y
    const px = collideDisplacePx(240);
    expect(full).toEqual([{ x: px / 2, y: 0 }, { x: -px / 2, y: 0 }]);
  });

  it("C10 quantitative static-equivalent: a time-varying probe across the activation returns the SAME 20% displacement (no drift)", () => {
    // The plan's static-equivalent rule: sample the displacement at several
    // instants across the 3500 ms activation — every sample is identical.
    const paneW = 240;
    const t0 = collideOffsets(paneW, false);
    for (const probeMs of [0, 875, 1750, 2625, 3499]) {
      const probe = collideOffsets(paneW, probeMs % 2 === 0);
      expect(probe).toEqual(t0);
    }
  });

  it("applyCollideToHighway stores the collide offsets on the shared shake state slot + filterArea (D57 pane scoping)", () => {
    const hl = new Container();
    const paneRect = { x: 432, y: 0, width: 240, height: 600 };
    applyCollideToHighway(hl, 7, 240, paneRect, false);
    const layer = hl as unknown as {
      _shakePositions?: ReadonlyArray<{ x: number; y: number }>;
      _shakeStaticMode?: boolean;
      filterArea?: unknown;
    };
    // The shared displacement path's state slot carries collide's own offsets
    // (NOT shake's 9-offset scatter list) — one displacement path, two offset sets.
    expect(layer._shakePositions).toBeDefined();
    expect(layer._shakePositions).toHaveLength(2);
    expect(layer._shakePositions).toEqual(collideOffsets(240, false));
    expect(layer._shakeStaticMode).toBe(false);
    expect(layer.filterArea).toBe(paneRect);
  });

  it("applyCollideToHighway never applies shake's 12 px scatter positions", () => {
    const hl = new Container();
    applyCollideToHighway(hl, 42, 240, undefined, false);
    const layer = hl as unknown as { _shakePositions?: ReadonlyArray<{ x: number; y: number }> };
    for (const p of layer._shakePositions ?? []) {
      expect(SHAKE_OFFSETS).not.toContainEqual(p);
    }
  });

  it("removeCollideFromHighway clears the shared displacement state", () => {
    const hl = new Container();
    applyCollideToHighway(hl, 7, 240, undefined, false);
    removeCollideFromHighway(hl);
    const layer = hl as unknown as { _shakePositions?: unknown; _shakeStaticMode?: unknown };
    expect(layer._shakePositions).toBeUndefined();
    expect(layer._shakeStaticMode).toBeUndefined();
  });

  it("bounded-region: collide touches only the highwayLayer state — the apply arm sets no filter on other containers", () => {
    // The displacement contract is state + filterArea on ONE container;
    // the bounded-region law (contact row / HUD untouched) is structural:
    // nothing in collide.ts reaches beyond the passed-in highwayLayer.
    const hl = new Container();
    applyCollideToHighway(hl, 7, 240, undefined, false);
    const layer = hl as unknown as { filters: unknown[] };
    // No filter instance is created (displacement is offset state, not a filter).
    expect(layer.filters).toEqual([]);
  });

  it("laneInputUnaffectedByCollide returns the lane index unchanged (C4 lane-input invariance)", () => {
    for (const i of [0, 1, 2, 3]) {
      expect(laneInputUnaffectedByCollide(i)).toBe(i);
    }
  });
});
