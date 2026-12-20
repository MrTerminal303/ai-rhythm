// T58.5 — the fx frame handler: fx_start/fx_end → renderer arms.
//
// The handler is the only consumer of live cast frames: an opponent's
// fx_start must invoke the skill's renderer arm (IMPLEMENTED_RENDERERS)
// with the target pane's rect, and the matching fx_end must remove the
// effect and restore the full-canvas filter pass. C4 caster-mirror law:
// a cast whose target is NOT this client applies nothing.
//
// Same synthetic pixi mock as skills-effects.test.ts (no WebGL), plus a
// Rectangle for the filterArea rects.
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
      Object.defineProperty(this, "matrix", {
        get: () => this.m,
        set: (v: number[]) => {
          for (let i = 0; i < 20 && i < v.length; i++) this.m[i] = v[i]!;
        },
        configurable: true,
      });
    }
    destroy() {}
  }
  class Rectangle {
    x: number;
    y: number;
    width: number;
    height: number;
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x;
      this.y = y;
      this.width = width;
      this.height = height;
    }
  }
  return { Container, BlurFilter, NoiseFilter, ColorMatrixFilter, Rectangle };
});

import { Container, NoiseFilter } from "pixi.js";
import { createFxFrameHandler, type FxSurface } from "./frame-handler.js";

const MY_ID = "me";
const OPP_ID = "opp";

function makeSurface(hl: Container | null): FxSurface {
  return {
    myPlayerId: () => MY_ID,
    highwayLayer: () => hl,
    viewport: () => ({ width: 800, height: 600 }),
  };
}

// 800×600 desktop: paneW 240, gap 64, pairX0 128 → own pane x 432.
const OWN_X = 432;
const OWN_W = 240;

describe("T58.5 fx frame handler", () => {
  it("opponent fx_start invokes the arm with the own-pane rect (shake)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "shake", playerId: OPP_ID });
    const layer = hl as unknown as { _shakePositions?: unknown[]; filterArea?: { x: number; y: number; width: number; height: number } };
    expect(layer._shakePositions).toBeDefined();
    expect(layer._shakePositions!.length).toBe(9);
    // D57/C4: the filterArea is scoped to the target pane's rect.
    expect(layer.filterArea).toMatchObject({ x: OWN_X, y: 0, width: OWN_W, height: 600 });
  });

  it("own attack cast applies nothing (C4 caster-mirror law)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p1", seq: 1, skillId: "shake", playerId: MY_ID });
    const layer = hl as unknown as { _shakePositions?: unknown; filterArea?: unknown };
    expect(layer._shakePositions).toBeUndefined();
    expect(layer.filterArea).toBeUndefined();
  });

  it("fx_end removes the effect and restores the full-canvas filter pass", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 3, skillId: "shake", playerId: OPP_ID });
    fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 3 });
    const layer = hl as unknown as { _shakePositions?: unknown; filterArea?: { x: number; width: number; height: number } };
    expect(layer._shakePositions).toBeUndefined();
    // The renderer only re-derives filterArea on resize — the handler restores it.
    expect(layer.filterArea).toMatchObject({ x: 0, y: 0, width: 800, height: 600 });
  });

  it("fx_end for an unknown slot:seq is a no-op", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 99 });
    expect(hl.filterArea).toBeUndefined();
  });

  it("reserved v1.1 skillId is ignored (fail-closed)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "score", playerId: OPP_ID });
    expect(hl.filters).toEqual([]);
    expect(hl.filterArea).toBeUndefined();
    // and its fx_end restores nothing
    fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 1 });
    expect(hl.filterArea).toBeUndefined();
  });

  it("opponent fx_start invokes the fade arm with pane rect (T59)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    const FX_START_MS = 10000;
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "fade", playerId: OPP_ID, songTimestampMs: FX_START_MS });
    const layer = hl as unknown as {
      _fadeStartSongMs?: number;
      _fadeStaticMode?: boolean;
      filterArea?: { x: number; y: number; width: number; height: number };
    };
    expect(layer._fadeStartSongMs).toBe(FX_START_MS);
    expect(layer.filterArea).toMatchObject({ x: OWN_X, y: 0, width: OWN_W, height: 600 });
  });

  it("opponent fx_start invokes the speed arm with pane rect (T59)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    const FX_START_MS = 10000;
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "speed", playerId: OPP_ID, songTimestampMs: FX_START_MS });
    const layer = hl as unknown as {
      _speedStartSongMs?: number;
      _speedStaticMode?: boolean;
      filterArea?: { x: number; y: number; width: number; height: number };
    };
    expect(layer._speedStartSongMs).toBe(FX_START_MS);
    expect(layer.filterArea).toMatchObject({ x: OWN_X, y: 0, width: OWN_W, height: 600 });
  });

  it("fade fx_end removes state and restores full-canvas pass", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    const FX_START_MS = 10000;
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "fade", playerId: OPP_ID, songTimestampMs: FX_START_MS });
    fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 1 });
    const layer = hl as unknown as { _fadeStartSongMs?: number; filterArea?: unknown };
    expect(layer._fadeStartSongMs).toBeUndefined();
    expect(layer.filterArea).toMatchObject({ x: 0, width: 800, height: 600 });
  });

  it("speed fx_end removes state and restores full-canvas pass", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    const FX_START_MS = 10000;
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "speed", playerId: OPP_ID, songTimestampMs: FX_START_MS });
    fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 1 });
    const layer = hl as unknown as { _speedStartSongMs?: number; filterArea?: unknown };
    expect(layer._speedStartSongMs).toBeUndefined();
    expect(layer.filterArea).toMatchObject({ x: 0, width: 800, height: 600 });
  });

  it("opponent fx_start invokes the collide arm with pane rect (T61)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "collide", playerId: OPP_ID });
    const layer = hl as unknown as {
      _shakePositions?: ReadonlyArray<{ x: number; y: number }>;
      filterArea?: { x: number; y: number; width: number; height: number };
    };
    // collide's 2-point center-merge pair at 20 % of the 240 px pane → ±24 px
    expect(layer._shakePositions).toEqual([{ x: 24, y: 0 }, { x: -24, y: 0 }]);
    expect(layer.filterArea).toMatchObject({ x: OWN_X, y: 0, width: OWN_W, height: 600 });
  });

  it("collide fx_end removes state and restores full-canvas pass (T61)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "collide", playerId: OPP_ID });
    fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 1 });
    const layer = hl as unknown as { _shakePositions?: unknown; filterArea?: unknown };
    expect(layer._shakePositions).toBeUndefined();
    expect(layer.filterArea).toMatchObject({ x: 0, width: 800, height: 600 });
  });

  it("self-buff (shield) cast applies no filter state; its fx_end matches", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p1", seq: 2, skillId: "shield", playerId: MY_ID });
    expect(hl.filters).toEqual([]);
    expect(hl.filterArea).toBeUndefined();
    fx.end({ type: "fx_end", loadoutSlot: "p1", seq: 2 }); // must not throw
  });

  it("dispose removes still-active effects and restores the full pass (fog)", () => {
    const hl = new Container();
    const fx = createFxFrameHandler(makeSurface(hl));
    fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 5, skillId: "fog", playerId: OPP_ID });
    expect(hl.filters.some((f) => f instanceof NoiseFilter)).toBe(true);
    fx.dispose();
    expect(hl.filters.some((f) => f instanceof NoiseFilter)).toBe(false);
    expect(hl.filterArea).toMatchObject({ x: 0, width: 800, height: 600 });
  });

  it("null highway layer (renderer not built yet) drops the frame safely", () => {
    const fx = createFxFrameHandler(makeSurface(null));
    expect(() =>
      fx.start({ type: "fx_start", loadoutSlot: "p2", seq: 1, skillId: "invert", playerId: OPP_ID }),
    ).not.toThrow();
    expect(() => fx.end({ type: "fx_end", loadoutSlot: "p2", seq: 1 })).not.toThrow();
    expect(() => fx.dispose()).not.toThrow();
  });
});
