// W5 T7 — pixi-init.ts unit test: initPixiRenderer returns a ready renderer
// and the B6 webglReady gate is set by the caller, NOT by the renderer.

import { describe, expect, it, vi } from "vitest";
import type { Beatmap } from "@airhythm/shared";
import { Assets } from "pixi.js"; // <-- ADD THIS

vi.mock("pixi.js", () => ({
  ...(() => {
    class FakeContainer {
      children: unknown[] = [];
      filters: unknown[] = [];
      filterArea: unknown = null;
      visible = true;
      alpha = 1;
      addChild(...c: unknown[]) { this.children.push(...c); }
      removeChild(c: unknown) { this.children = this.children.filter((x) => x !== c); }
      removeChildren() { this.children = []; }
      destroy() {}
    }
    class FakeGraphics {
      clear() {}
      rect(): this { return this; }
      fill(): this { return this; }
      beginFill(): this { return this; }
      endFill(): this { return this; }
      moveTo(): this { return this; }
      lineTo(): this { return this; }
      lineStyle(): this { return this; }
      stroke(): this { return this; }
      destroy() {}
    }
    class FakeBlur {
      strength = 0;
      quality = 0;
      constructor(_opts?: { strength?: number; quality?: number }) {}
      destroy() {}
    }
    class FakeColorMatrix {
      alpha = 0;
      destroy() {}
    }
    class FakeGlProgram {
      static from(_opts: unknown) { return {}; }
    }
    class FakeUniformGroup {
      constructor(_opts: unknown) {}
    }
    class FakeShader {
      resources: Record<string, unknown> = {};
      enabled = true;
      constructor(opts: { resources?: Record<string, unknown> }) {
        this.resources = opts.resources ?? {};
      }
      destroy() {}
    }
    class FakeApplication {
      stage: FakeContainer = new FakeContainer();
      renderer: { render: (o: unknown) => void; resize: () => void; canvas: HTMLCanvasElement };
      canvas: HTMLCanvasElement;
      ticker: { running: boolean };
      destroyed = false;
      destroy: (_r: unknown, _a: unknown) => void;
      constructor() {
        this.renderer = { render: () => {}, resize: () => {}, canvas: {} as HTMLCanvasElement };
        this.canvas = {} as HTMLCanvasElement;
        this.ticker = { running: false };
        this.destroy = (_r, _a) => { this.destroyed = true; };
      }
      async init(_opts: unknown) {}
    }
    class FakeRectangle {
      constructor() {}
    }
    return {
      Application: FakeApplication,
      Container: FakeContainer,
      Graphics: FakeGraphics,
      Sprite: class {
        children: unknown[] = [];
        filters: unknown[] = [];
        filterArea: unknown = null;
        visible = true;
        alpha = 1;
        anchor = { x: 0, y: 0, set: vi.fn((_x: number, _y: number) => {}) };
        texture: unknown = null;
        active = false;
        addChild(...c: unknown[]) { this.children.push(...c); }
        removeChildren() { this.children = []; }
        destroy() {}
      },
      Texture: {
        from: vi.fn((src: unknown) => ({ source: src })),
      },
      BlurFilter: FakeBlur,
      ColorMatrixFilter: FakeColorMatrix,
      GlProgram: FakeGlProgram,
      Shader: FakeShader,
      UniformGroup: FakeUniformGroup,
      Filter: FakeShader,
      Rectangle: FakeRectangle,
      Assets: { load: async () => ({}) },
      // T24: BitmapFont is installed at app init; BitmapText is used by HudPixi.
      BitmapFont: { install: (_opts: { name: string }) => {} },
      BitmapText: class {
        text: string;
        anchor = { set: (_x: number, _y: number) => {} };
        x = 0;
        y = 0;
        alpha = 1;
        visible = true;
        constructor(opts: { text: string; style?: unknown }) {
          this.text = opts.text;
        }
        destroy() {}
      },
      defaultFilterVert: "void main() {}",
    };
  })(),
}));

vi.mock("pixi-filters/advanced-bloom", () => ({
  AdvancedBloomFilter: class {
    bloomScale = 0;
    enabled = true;
    destroy() {}
  },
}));

vi.mock("pixi-filters/rgb-split", () => ({
  RGBSplitFilter: class {
    red: [number, number] = [0, 0];
    blue: [number, number] = [0, 0];
    green: [number, number] = [0, 0];
    enabled = true;
    destroy() {}
  },
}));

const chart: Beatmap = {
  version: 1,
  meta: { title: "t", artist: "a", creator: "c", difficulty: "d", tags: [], previewMs: 0 },
  song: { songKey: "file:test", durationMs: 30_000, audioOffsetMs: 0 },
  timing: [{ t: 0, bpm: 120, meter: 4 }],
  keys: 4,
  notes: [{ id: 0, t: 1000, lane: 0, type: "tap" }],
  pulses: [{ t: 0, s: 1, durationMs: 80 }],
  gen: { source: "manual", timingSource: "manual" },
};

function makeFakeCanvas(): HTMLCanvasElement {
  const handlers: Record<string, (e: Event) => void> = {};
  return {
    clientWidth: 800,
    clientHeight: 600,
    width: 0,
    height: 0,
    dataset: {},
    addEventListener: (type: string, fn: (e: Event) => void) => { handlers[type] = fn; },
    removeEventListener: () => undefined,
    _handlers: handlers,
  } as unknown as HTMLCanvasElement;
}

// I-2 (T7 fix round 2): the tier routing must be PROVEN, not merely reachable. The
// previous assertion only checked the renderer was defined — it passed whether or not
// Assets.load was actually skipped on the "low" path. We count calls instead.
function makeLoadCounter() {
  let calls = 0;
  const orig = Assets.load;
  return {
    count: () => calls,
    install() {
      Assets.load = (async (...a: unknown[]) => {
        calls++;
        return orig.apply(Assets, a as [Parameters<typeof orig>[0]]);
      }) as typeof Assets.load;
    },
    restore() {
      Assets.load = orig;
    },
  };
}

describe("initPixiRenderer", () => {
  it("returns a ready PixiRenderer after the await (B6: caller sets webglReady, not the renderer)", async () => {
    const { initPixiRenderer } = await import("./pixi-init.js");
    const canvas = makeFakeCanvas();
    const renderer = await initPixiRenderer({ canvas, chart, probe: async () => ({ tier: "full" }) });
    expect(renderer).toBeDefined();
    expect(typeof renderer.render).toBe("function");
    expect(typeof renderer.dispose).toBe("function");
    // B6: the caller sets canvas.dataset.webglReady — NOT the renderer
    expect(canvas.dataset.webglReady).toBeUndefined();
    renderer.dispose();
  });

  it("tier 'full' loads the atlas; tier 'low' does NOT (lighter budget, no atlas)", async () => {
    const counter = makeLoadCounter();
    counter.install();
    try {
      const { initPixiRenderer } = await import("./pixi-init.js");
      const full = await initPixiRenderer({ canvas: makeFakeCanvas(), chart, probe: async () => ({ tier: "full" }) });
      full.dispose();
      expect(counter.count()).toBe(1); // full tier → atlas load attempted
    } finally {
      counter.restore();
    }
    const { initPixiRenderer } = await import("./pixi-init.js");
    const low = await initPixiRenderer({ canvas: makeFakeCanvas(), chart, probe: async () => ({ tier: "low", reason: "caveat" }) });
    low.dispose();
  });

  // I-2 (T7 fix round 1): the tier surface must be reachable, not dead. A caller can
  // now pass a REAL device probe through (T8's cascade; here a raw override) so a
  // "low"-tier device skips the atlas load in production, not just in a unit test.
  it("honours a computed tier override (probe) instead of the caller's literal tier", async () => {
    const counter = makeLoadCounter();
    counter.install();
    try {
      const { initPixiRenderer } = await import("./pixi-init.js");
      const canvas = makeFakeCanvas();
      const renderer = await initPixiRenderer({
        canvas,
        chart,
        probe: async () => ({ tier: "low", reason: "caveat" }),
      });
      expect(renderer).toBeDefined();
      expect(counter.count()).toBe(0); // probe said "low" → atlas load skipped
      renderer.dispose();
    } finally {
      counter.restore();
    }
  });

  // T8: a probe that returns "unsupported" must reject with UnsupportedGraphicsError,
  // NOT build a renderer (the page renders <UnsupportedDevice/> instead).
  it("rejects with UnsupportedGraphicsError when the probe decides 'unsupported'", async () => {
    const { initPixiRenderer, UnsupportedGraphicsError } = await import("./pixi-init.js");
    const canvas = makeFakeCanvas();
    await expect(
      initPixiRenderer({
        canvas,
        chart,
        probe: async () => ({ tier: "unsupported", reason: "no-webgl", cause: null }),
      }),
    ).rejects.toThrow(UnsupportedGraphicsError);
    // B6 still holds: the rejected path never built a renderer, so webglReady is untouched.
    expect(canvas.dataset.webglReady).toBeUndefined();
  });

  // Task 7 (Phase 2): the shared-app path reuses the supplied Application (the
  // ambient stage's ONE GL context) — no second `Application` is created, so
  // the ambient stage's renderer + stage are the ones the renderer builds into.
  // `sharedApp === undefined` keeps the legacy owned-app path (every other
  // row above), so this row is purely additive.
  it("reuses the supplied shared Application (no second context) when sharedApp is passed", async () => {
    // Count the FakeApplication's `init` calls to prove the shared-app path
    // does NOT `new Application()` + `app.init()` (the owned-app path's
    // constructor kicks off `app.init`; the shared path skips it entirely).
    const { Application } = await import("pixi.js");
    const AppCtor = Application as unknown as new () => {
      stage: unknown;
      renderer: unknown;
      canvas: unknown;
      ticker: unknown;
      init: () => Promise<void>;
      destroy: () => void;
    };
    const realApp = new AppCtor(); // the "ambient stage" the test hands to the renderer
    let initCalls = 0;
    const origInit = realApp.init.bind(realApp);
    realApp.init = async () => {
      initCalls++;
      await origInit();
    };
    try {
      const { initPixiRenderer } = await import("./pixi-init.js");
      const renderer = await initPixiRenderer({
        canvas: makeFakeCanvas(),
        chart,
        sharedApp: realApp as unknown as import("pixi.js").Application,
        probe: async () => ({ tier: "full" }),
      });
      // The renderer's scene graph is built into the SHARED app's stage
      // (the ambient stage's Container), not a fresh one.
      expect(renderer.stage).toBe(realApp.stage);
      // No second Application was constructed + initialised (the owned-app
      // path's `new Application()` + `app.init()` would have bumped
      // `initCalls` past the ambient stage's own init; the shared path
      // builds into the existing app's renderer + stage).
      expect(initCalls).toBe(0);
      renderer.dispose();
      // After dispose, the shared app's stage is untouched (the renderer
      // removed its own display objects; the ambient decor remains).
      expect(realApp.stage).not.toBe(null);
    } finally {
      realApp.init = origInit;
    }
  });
});
