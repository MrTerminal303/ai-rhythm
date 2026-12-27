// /play solo crash regression (T7 followup, 2026-12-04): the shared-app path of
// PixiRenderer.init() has no `await` before buildScene(), so buildScene() ran
// SYNCHRONOUSLY inside the constructor — before the FX preallocs
// (_preallocateHitFlareFrames/_preallocateSparkFrames/_buildSideRailPulse) had
// populated sideRailGraphics (still its `[]` default). L824
// `railHost.addChild(this.sideRailGraphics[0]!)` then passed `undefined`, and
// Pixi's Container.addChild (which detaches via `child.parent`) threw
// "Cannot read properties of undefined (reading 'parent')" — the 3 failing
// w3 /play-leg specs. The owned-app path (/room duel) always yielded at
// `await this.app.init()`, so only the solo specs crashed.
//
// The fix reorders the preallocs ahead of `this.ready = this.init(opts)`.
// This test asserts the full ctor → whenReady() → dispose() lifecycle on BOTH
// paths. The fake Container.addChild below mirrors the REAL Pixi: it reads
// `child.parent` to detach, so an `undefined` child throws the production
// error — a pre-fix ordering fails here with that exact TypeError.
//
// Self-contained mock set: mirrors the committed source's pixi.js import
// surface (incl. Sprite/Texture, which the renderer's FX pools need) without
// depending on the uncommitted WIP in renderer-pixi.test.ts.

// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Application } from "pixi.js";
import type { Beatmap } from "@airhythm/shared";
import { PixiRenderer } from "./renderer-pixi.js";

vi.mock("pixi.js", () => {
  class FakeContainer {
    children: unknown[] = [];
    parent: unknown = null;
    filters: unknown[] = [];
    filterArea: unknown = null;
    visible = true;
    alpha = 1;
    destroy() {}
    // REAL Pixi v8 Container.addChild detaches the child from its old parent
    // by reading `child.parent` FIRST — an undefined child throws exactly the
    // "/play solo crash" TypeError. Mirror that, not a lenient push.
    addChild(...c: unknown[]) {
      for (const ch of c) {
        void (ch as { parent: unknown }).parent; // undefined → "reading 'parent'"
        this.children.push(ch);
      }
    }
    removeChild(c: unknown) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
    }
    removeChildren() {
      this.children = [];
    }
  }
  class FakeGraphics extends FakeContainer {
    clear() {}
    rect(): this { return this; }
    fill(): this { return this; }
    beginFill(): this { return this; }
    endFill(): this { return this; }
    moveTo(): this { return this; }
    lineTo(): this { return this; }
    lineStyle(): this { return this; }
    stroke(): this { return this; }
  }
  class FakeSprite {
    children: unknown[] = [];
    filters: unknown[] = [];
    filterArea: unknown = null;
    visible = true;
    alpha = 1;
    active = false;
    tint = 0;
    texture: unknown = null;
    anchor = { x: 0, y: 0, set: (_x: number, _y?: number) => {} };
    position: { set: (x: number, y: number) => void } = { set: () => {} };
    scale: { set: (x: number, y: number) => void } = { set: () => {} };
    addChild(...c: unknown[]) { this.children.push(...c); }
    removeChildren() { this.children = []; }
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
    constructor(opts: Record<string, { value: number }>) {
      Object.assign(this, opts);
    }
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
    renderer: { render: (o: { container: unknown }) => void; resize: () => void; canvas: HTMLCanvasElement };
    canvas: HTMLCanvasElement;
    ticker: { running: boolean };
    destroyed = false;
    static initCalls: unknown[] = [];
    constructor() {
      const canvas = {} as HTMLCanvasElement;
      this.renderer = { render: () => {}, resize: () => {}, canvas };
      this.canvas = canvas;
      this.ticker = { running: false };
    }
    async init(opts: unknown) {
      FakeApplication.initCalls.push(opts);
    }
    destroy(_r: unknown, _a: unknown) {
      this.destroyed = true;
    }
  }
  class FakeRectangle {
    // PixiJS v8's Rectangle exposes width/height as GETTERS (not constructor fields) —
    // the mock must match, or a test reading .width gets undefined.
    constructor(public x: number, public y: number, public w: number, public h: number) {}
    get width(): number { return this.w; }
    get height(): number { return this.h; }
  }
  return {
    Application: FakeApplication,
    Container: FakeContainer,
    Graphics: FakeGraphics,
    Sprite: FakeSprite,
    Texture: { from: (_src: unknown) => ({ source: _src }) },
    BlurFilter: FakeBlur,
    ColorMatrixFilter: FakeColorMatrix,
    GlProgram: FakeGlProgram,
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
    // Pixi v8 default filter vertex shader — the mock just needs a stable
    // truthy value so the scanline Filter's `GlProgram.from({ vertex })` works.
    defaultFilterVert: "void main() {}",
  };
});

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
  notes: [
    { id: 0, t: 1000, lane: 0, type: "tap" },
    { id: 1, t: 2000, lane: 2, type: "tap" },
  ],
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
  } as unknown as HTMLCanvasElement;
}

describe("/play solo crash regression: buildScene() must never see unpopulated FX pools", () => {
  it("shared-app path (solo /play): ctor → whenReady() → dispose() does not throw", async () => {
    // The solo /play path: a shared Application is supplied, so init()'s shared
    // branch never awaits before buildScene() — pre-fix, buildScene() ran
    // inside the ctor with sideRailGraphics still [] and the ctor THREW
    // "Cannot read properties of undefined (reading 'parent')".
    const sharedApp = new Application();
    const r = new PixiRenderer(makeFakeCanvas(), chart, { sharedApp });
    await r.whenReady();
    expect(r.atlasState).toBe("loaded"); // shared path commits the caller's default
    r.dispose();
  });

  it("owned-app path (duel /room): same lifecycle does not throw", async () => {
    // The owned path awaits `app.init()` before buildScene() resumed, so it
    // always survived — this case pins that the reorder did not regress it.
    const r = new PixiRenderer(makeFakeCanvas(), chart, {});
    await r.whenReady();
    expect(r.atlasState).toBe("loaded");
    r.dispose();
  });

  it("owned-app path init() passes preference as an ARRAY ['webgl'] — webgpu excluded", async () => {
    // Firefox regression (w3-timing, 2026-12-23): the STRING "webgl" only
    // reorders pixi's autoDetect walk (webgl → webgpu → canvas); a swallowed
    // caveat throw detours into WebGPURenderer.init, which silently never
    // settles (pixijs#11928) on FF≥141/Windows. The ARRAY form is the
    // blocklist — WebGPU is never entered.
    const { Application: FakeApplication } = (await import("pixi.js")) as unknown as {
      Application: { initCalls: unknown[] };
    };
    FakeApplication.initCalls.length = 0;
    const r = new PixiRenderer(makeFakeCanvas(), chart, {});
    await r.whenReady();
    r.dispose();
    expect(FakeApplication.initCalls.length).toBeGreaterThan(0);
    for (const opts of FakeApplication.initCalls) {
      expect((opts as { preference?: unknown }).preference).toEqual(["webgl"]);
    }
  });
});
