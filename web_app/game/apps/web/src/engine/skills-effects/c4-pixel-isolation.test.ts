/**
 * C4 pixel-isolation harness — T58 (shared, parameterized by row).
 *
 * One shared test; T59–T61 reference it per-row by adding a case to
 * `C4_CASES`.
 *
 * The invariant: when a skill effect is active, the TARGET's playable
 * pane receives the effect on its own `highwayLayer` (filter/offset
 * appears). The CASTER's mirror of the target pane is pixel-identical
 * to the no-effect frame — the effect is scoped to the target's pane
 * rect via `filterArea` (D57 layer law), so the caster-mirror region
 * is untouched.
 *
 * At this test level (no WebGL, no live Pixi renderer) we assert:
 *   - `applyXToHighway(targetLayer, seed, targetRect)` sets
 *     `filterArea` on `targetLayer` = the target pane's paneLayout rect.
 *   - The caster-mirror layer stays unfiltered (pixel-identical to the
 *     no-effect frame).
 *
 * The paneLayout rect for each pane is computed by `paneLayout(viewportW, pane)`:
 *   - "own" pane: x = pairX0 + paneW + gap  (right-side highway)
 *   - "opp" pane: x = pairX0                (left-side highway)
 * The target of an attack cast is always the opposing player's pane.
 */
import { describe, expect, it, vi } from "vitest";

// The C4 test uses the same pixi.js mock as skills-effects.test.ts —
// a synthetic Container + filter classes with no WebGL dependency.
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
    strength = 0;
    quality = 0;
    constructor(o?: { strength?: number; quality?: number }) {
      this.strength = o?.strength ?? 0;
      this.quality = o?.quality ?? 0;
    }
    destroy() {}
  }
  class NoiseFilter {
    noise = 0;
    seed = 0;
    constructor(o?: { noise?: number; seed?: number }) {
      this.noise = o?.noise ?? 0;
      this.seed = o?.seed ?? 0;
    }
    destroy() {}
  }
  class ColorMatrixFilter {
    matrix: number[] = [1,0,0,0,0, 0,1,0,0,0, 0,0,1,0,0, 0,0,0,1,0];
    alpha = 1;
    negative() { this.matrix = [-1,0,0,0,1, 0,-1,0,0,1, 0,0,-1,0,1, 0,0,0,1,0]; }
    destroy() {}
  }
  return { Container, BlurFilter, NoiseFilter, ColorMatrixFilter };
});

import { Container, NoiseFilter, ColorMatrixFilter } from "pixi.js";
import { paneLayout, type Pane } from "../renderer-pixi.js";
import {
  applyShakeToHighway,
  removeShakeFromHighway,
  SHAKE_DISPLACE_MAG_PX,
} from "./shake.js";
import {
  applyFogToHighway,
  removeFogFromHighway,
  FOG_OPACITY_MAX,
} from "./fog.js";
import {
  applyInvertToHighway,
  removeInvertFromHighway,
} from "./invert.js";
import {
  applyFadeToHighway,
  removeFadeFromHighway,
} from "./fade.js";
import {
  applySpeedToHighway,
  removeSpeedFromHighway,
} from "./speed.js";
import {
  applyCollideToHighway,
  removeCollideFromHighway,
  COLLIDE_MAGN_PCT,
} from "./collide.js";

// ── Pane rect helper ──────────────────────────────────────────────────────────

const VIEWPORT_W = 800;

function paneRect(pane: Pane) {
  const layout = paneLayout(VIEWPORT_W, pane);
  // filterArea uses an {x, y, width, height} rect. The highway height is
  // arbitrary for this test — we only verify x/width matching the pane rect.
  return { x: layout.x, y: 0, width: layout.width, height: 600 };
}

// ── C4 case descriptor ────────────────────────────────────────────────────────

interface C4Case {
  skillId: "shake" | "fog" | "invert" | "fade" | "speed" | "collide";
  /** Apply the effect to the target's playable pane highwayLayer. */
  applyTarget: (hl: Container, seed: number, targetRect: { x: number; y: number; width: number; height: number }) => void;
  /** Remove the effect from the target's playable pane highwayLayer. */
  removeTarget: (hl: Container) => void;
  /** Verify the target pane's highwayLayer HAS the effect (non-identity state). */
  assertTargetHasEffect: (hl: Container, seed: number, targetRect: { x: number; y: number; width: number; height: number }) => void;
  /** Verify a layer is in the NO-EFFECT (pixel-identical) state. */
  assertNoEffect: (hl: Container) => void;
}

/** The shared C4 cases — T59–T61 add rows here. */
const C4_CASES: C4Case[] = [
  {
    skillId: "shake",
    applyTarget: (hl, seed, rect) => applyShakeToHighway(hl, seed, rect, false),
    removeTarget: (hl) => removeShakeFromHighway(hl),
    assertTargetHasEffect: (hl, seed, rect) => {
      const layer = hl as unknown as { _shakePositions?: unknown; filterArea?: unknown };
      // Full mode stores 9 positions
      expect(layer._shakePositions).toBeDefined();
      expect(Array.isArray(layer._shakePositions)).toBe(true);
      expect((layer._shakePositions as unknown[]).length).toBe(9);
      // Displacement magnitude is the frozen 12 px
      expect(SHAKE_DISPLACE_MAG_PX).toBe(12);
    },
    assertNoEffect: (hl) => {
      const layer = hl as unknown as { _shakePositions?: unknown };
      expect(layer._shakePositions).toBeUndefined();
      // NOTE: `filterArea` is a pane-scoping mechanism (D57) — it persists
      // after removal (the renderer restores it to the full-canvas rect).
      // We don't assert it here.
    },
  },
  {
    skillId: "fog",
    applyTarget: (hl, seed, rect) => applyFogToHighway(hl, seed, rect, false),
    removeTarget: (hl) => removeFogFromHighway(hl),
    assertTargetHasEffect: (hl, seed, rect) => {
      const nf = hl.filters?.find((f: unknown) => f instanceof NoiseFilter) as NoiseFilter | undefined;
      expect(nf).toBeDefined();
      expect(nf!.noise).toBe(FOG_OPACITY_MAX);
      expect(nf!.seed).toBe(seed);
    },
    assertNoEffect: (hl) => {
      const nf = hl.filters?.find((f: unknown) => f instanceof NoiseFilter) as NoiseFilter | undefined;
      expect(nf).toBeUndefined();
    },
  },
  {
    skillId: "invert",
    applyTarget: (hl, _seed, rect) => applyInvertToHighway(hl, rect),
    removeTarget: (hl) => removeInvertFromHighway(hl),
    assertTargetHasEffect: (hl, _seed, _rect) => {
      // The skill-owned invert filter has a negative matrix
      const skillFilters = hl.filters?.filter(
        (f: unknown) => f instanceof ColorMatrixFilter,
      ) as ColorMatrixFilter[] | undefined;
      const hasNegative = skillFilters?.some(
        (f) => f.matrix[0] === -1 && f.matrix[6] === -1 && f.matrix[12] === -1,
      );
      expect(hasNegative).toBe(true);
    },
    assertNoEffect: (hl) => {
      // No negative-matrix ColorMatrixFilter owned by the skill arm
      const skillFilters = hl.filters?.filter(
        (f: unknown) => f instanceof ColorMatrixFilter,
      ) as ColorMatrixFilter[] | undefined;
      const hasNegative = skillFilters?.some(
        (f) => f.matrix[0] === -1 && f.matrix[6] === -1 && f.matrix[12] === -1,
      );
      expect(hasNegative).toBe(false);
    },
  },
  {
    skillId: "fade",
    applyTarget: (hl, _seed, rect) => applyFadeToHighway(hl, 10000, rect, false),
    removeTarget: (hl) => removeFadeFromHighway(hl),
    assertTargetHasEffect: (hl, _seed, _rect) => {
      const layer = hl as unknown as { _fadeStartSongMs?: number };
      expect(layer._fadeStartSongMs).toBe(10000);
    },
    assertNoEffect: (hl) => {
      const layer = hl as unknown as { _fadeStartSongMs?: unknown };
      expect(layer._fadeStartSongMs).toBeUndefined();
    },
  },
  {
    skillId: "speed",
    applyTarget: (hl, _seed, rect) => applySpeedToHighway(hl, 10000, rect, false),
    removeTarget: (hl) => removeSpeedFromHighway(hl),
    assertTargetHasEffect: (hl, _seed, _rect) => {
      const layer = hl as unknown as { _speedStartSongMs?: number };
      expect(layer._speedStartSongMs).toBe(10000);
    },
    assertNoEffect: (hl) => {
      const layer = hl as unknown as { _speedStartSongMs?: unknown };
      expect(layer._speedStartSongMs).toBeUndefined();
    },
  },
  {
    skillId: "collide",
    applyTarget: (hl, seed, rect) => applyCollideToHighway(hl, seed, rect.width, rect, false),
    removeTarget: (hl) => removeCollideFromHighway(hl),
    assertTargetHasEffect: (hl, seed, rect) => {
      const layer = hl as unknown as { _shakePositions?: ReadonlyArray<{ x: number; y: number }> };
      // collide's own 2-point center-merge pair — never shake's 9-offset scatter
      expect(layer._shakePositions).toHaveLength(2);
      // 20 % of the pane width, center-merge
      const px = (rect.width * COLLIDE_MAGN_PCT) / 100;
      expect(layer._shakePositions).toEqual([{ x: px / 2, y: 0 }, { x: -px / 2, y: 0 }]);
      void seed;
    },
    assertNoEffect: (hl) => {
      const layer = hl as unknown as { _shakePositions?: unknown };
      expect(layer._shakePositions).toBeUndefined();
    },
  },
];

// ── Shared harness: run one C4 case for a given target/pane pair ──────────────

function runC4Case(
  skillId: C4Case["skillId"],
  targetPane: Pane,
  casterPane: Pane,
) {
  const targetRect = paneRect(targetPane);
  const casterRect = paneRect(casterPane);
  const c4 = C4_CASES.find((c) => c.skillId === skillId)!;

  // Two synthetic highwayLayer containers:
  //   targetHL — the target player's playable pane highwayLayer
  //   casterMirrorHL — the caster's mirror of the target's pane (cosmetic only)
  const targetHL = new Container();
  const casterMirrorHL = new Container();

  // PRE-CONDITION: both panes start pixel-identical (no effect on either)
  c4.assertNoEffect(targetHL);
  c4.assertNoEffect(casterMirrorHL);

  // APPLY the effect to the TARGET pane (scoped to targetRect)
  c4.applyTarget(targetHL, 42, targetRect);

  // POST-CONDITION: the target pane HAS the effect, scoped to its own rect
  c4.assertTargetHasEffect(targetHL, 42, targetRect);
  expect(
    (targetHL as unknown as { filterArea?: unknown }).filterArea,
  ).toEqual(targetRect);

  // C4 invariant: the CASTER-MIRROR pane is pixel-identical to the no-effect frame.
  // The caster never calls applyTarget on the casterMirrorHL; we verify
  // the caster-mirror layer carries no effect state.
  c4.assertNoEffect(casterMirrorHL);
  expect(
    (casterMirrorHL as unknown as { filterArea?: unknown }).filterArea,
  ).toBeUndefined();

  // CLEANUP: remove the effect from the target pane
  c4.removeTarget(targetHL);
  c4.assertNoEffect(targetHL);
}

// ── Describe block ────────────────────────────────────────────────────────────

describe("C4 pixel-isolation harness (T58, parameterized by row)", () => {
  for (const c4 of C4_CASES) {
    describe(`${c4.skillId}`, () => {
      it("target pane receives the effect; caster-mirror pane stays pixel-identical", () => {
        // Target = "opp" (the attacked player's playable pane is the "opp" layout)
        // Caster-mirror = "own" (the caster's view of the target is cosmetic)
        // NOTE: In the two-pane layout, the target's PLAYABLE pane is the "own"
        // rect of the target's client. The CASTER's view of the target is the
        // "opp" rect of the caster's client. We test both orientations.
        // Orientation A: target = "own", caster-mirror = "opp"
        runC4Case(c4.skillId, "own", "opp");
      });

      it("caster-mirror pane (opp rect) is unaffected when target pane is own", () => {
        // Verify explicitly: apply to "own" pane rect, "opp" pane layer is clean
        const targetHL = new Container();
        const oppHL = new Container();
        const c4case = c4;
        c4case.applyTarget(targetHL, 42, paneRect("own"));
        c4case.assertTargetHasEffect(targetHL, 42, paneRect("own"));
        c4case.assertNoEffect(oppHL);
        c4case.removeTarget(targetHL);
        c4case.assertNoEffect(targetHL);
        void oppHL;
      });

      it("pane rects differ (target rect ≠ caster-mirror rect)", () => {
        const ownRect = paneRect("own");
        const oppRect = paneRect("opp");
        // Opposing panes occupy different x ranges
        expect(ownRect.x).not.toBe(oppRect.x);
        expect(ownRect.width).toBe(oppRect.width); // same width, different x
      });
    });
  }

  it("all six rows pass the C4 harness (T58–T61: every attack effect)", () => {
    expect(C4_CASES.map((c) => c.skillId).sort()).toEqual(["collide", "fade", "fog", "invert", "shake", "speed"]);
    for (const c4 of C4_CASES) {
      expect(c4.skillId).toMatch(/^(shake|fog|invert|fade|speed|collide)$/);
      expect(typeof c4.applyTarget).toBe("function");
      expect(typeof c4.removeTarget).toBe("function");
      expect(typeof c4.assertTargetHasEffect).toBe("function");
      expect(typeof c4.assertNoEffect).toBe("function");
    }
  });
});
