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
  return { Container, BlurFilter };
});

import { BlurFilter, Container } from "pixi.js";
import { applyBlurToHighway, removeBlurFromHighway, BLUR_STRENGTH_PX } from "./blur.js";
import { applyFlipToHighway, removeFlipFromHighway, mirrorLaneLane } from "./flip.js";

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
