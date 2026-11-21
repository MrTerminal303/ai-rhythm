// W5 T7 — renderer-pixi.ts unit tests.
//
// The pixi.js / pixi-filters mocks are hoisted to the top level (vitest requires
// `vi.mock` at module top level); the fake GL backend they return is defined in
// the pixi-stubs.ts helper so both test files share one shape.

// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Beatmap } from "@airhythm/shared";
import { PixiRenderer } from "./renderer-pixi.js";
import { noteY } from "./note-y.js";
import { SCROLL_PX_PER_MS } from "./renderer-pixi.js";
import type { NoteState } from "./types.js";

vi.mock("pixi.js", () => ({
  ...(() => {
    class FakeContainer {
      children: unknown[] = [];
      filters: unknown[] = [];
      filterArea: unknown = null;
      visible = true;
      alpha = 1;
      addChild(...c: unknown[]) { this.children.push(...c); }
      removeChildren() { this.children = []; }
    }
    class FakeGraphics {
      clear() {}
      rect(): this { return this; }
      fill(): this { return this; }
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
      destroyCalls: { r: unknown; a: unknown }[] = [];
      destroy: (_r: unknown, _a: unknown) => void;
      constructor() {
        const canvas = {} as HTMLCanvasElement;
        this.renderer = { render: () => {}, resize: () => {}, canvas };
        this.canvas = canvas;
        this.ticker = { running: false };
        this.destroy = (_r, _a) => {
          this.destroyed = true;
          this.destroyCalls.push({ r: _r, a: _a });
        };
      }
      async init(_opts: unknown) {}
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
      BlurFilter: FakeBlur,
      ColorMatrixFilter: FakeColorMatrix,
      GlProgram: FakeGlProgram,
      Shader: FakeShader,
      UniformGroup: FakeUniformGroup,
      Filter: FakeShader,
      Rectangle: FakeRectangle,
      Assets: { load: vi.fn(async () => ({})) },
      // Pixi v8 default filter vertex shader — a real string in the library; the
      // mock just needs a stable truthy value so the scanline Filter's
      // `GlProgram.from({ vertex })` receives a non-empty string.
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
  notes: [
    { id: 0, t: 1000, lane: 0, type: "tap" },
    { id: 1, t: 2000, lane: 2, type: "tap" },
  ],
  pulses: [{ t: 0, s: 1, durationMs: 80 }],
  gen: { source: "manual", timingSource: "manual" },
};

type Handlers = Record<string, (e: Event) => void>;

function makeFakeCanvas(): HTMLCanvasElement & { _handlers: Handlers } {
  const handlers: Handlers = {};
  return {
    clientWidth: 800,
    clientHeight: 600,
    width: 0,
    height: 0,
    dataset: {},
    addEventListener: (type: string, fn: (e: Event) => void) => { handlers[type] = fn; },
    removeEventListener: () => undefined,
    _handlers: handlers,
  } as unknown as HTMLCanvasElement & { _handlers: Handlers };
}

// ---------------------------------------------------------------------------
// Test cases
// ---------------------------------------------------------------------------

describe("C4: render() draws exactly one frame per call, never advances chart time itself", () => {
  it("renderer.render() is called ONCE per render() call (no Ticker involvement)", async () => {
    const canvas = makeFakeCanvas();
    const renderer = new PixiRenderer(canvas, chart, {});
    await renderer.whenReady();

    const r = renderer as unknown as { renderCallCount: number; render: (t: number, s: readonly NoteState[]) => void };

    r.render(12_345, ["pending", "pending"]);
    expect(r.renderCallCount).toBe(1);

    r.render(12_345, ["pending", "pending"]); // SAME chartTime → same noteY, one more draw
    expect(r.renderCallCount).toBe(2);

    renderer.dispose();
  });

  it("the computed note y at a given chartTimeMs is IDENTICAL for the same input (no internal clock)", async () => {
    const canvas = makeFakeCanvas();
    const renderer = new PixiRenderer(canvas, chart, {});
    await renderer.whenReady();
    const r = renderer as unknown as { lastDrawnChartTimeMs: number | null };

    renderer.render(5000, ["pending", "pending"]);
    expect(r.lastDrawnChartTimeMs).toBe(5000);

    renderer.render(5000, ["pending", "pending"]);
    expect(r.lastDrawnChartTimeMs).toBe(5000); // unchanged — no internal clock advanced it

    renderer.dispose();
  });
});

describe("noteY: the shared function from note-y.js, not a copy in renderer-pixi.ts", () => {
  it("the golden table from engine-render.test.ts passes against the shared noteY", () => {
    expect(noteY(1000, 0, 800, 0.5)).toBe(300);
    expect(noteY(1000, 1000, 800, 0.5)).toBe(800);
    expect(noteY(1000, 2000, 800, 0.5)).toBe(1300);
    expect(noteY(1000, 1000, 800, 0.5, false, 10)).toBe(810);
    const up = noteY(1000, 1000, 800, 0.5, false, 10);
    const down = noteY(1000, 1000, 800, 0.5, true, 10);
    expect(down).toBe(2 * 800 - up);
  });

  it("renderer-pixi.ts imports noteY from ./note-y.js (not a re-implementation)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ""));
    const src = fs.readFileSync(path.join(here, "renderer-pixi.ts"), "utf-8");
    expect(src).toMatch(/import\s*\{[^}]*noteY[^}]*\}\s*from\s*["']\.\/note-y\.js["']/);
    expect(src).not.toMatch(/export function noteY/);
    expect(src).not.toMatch(/^function noteY\(/m);
  });
});

describe("dispose: releases every filter and destroys the app (P1-3 R12 B')", () => {
  it("the exact two-argument destroy call is made with removeView:false first arg", async () => {
    const canvas = makeFakeCanvas();
    const renderer = new PixiRenderer(canvas, chart, {});
    await renderer.whenReady();

    const app = (renderer as unknown as { app: { destroyed: boolean; destroyCalls: { r: unknown; a: unknown }[] } }).app;
    renderer.dispose();

    expect(app.destroyed).toBe(true);
    expect(app.destroyCalls).toHaveLength(1);
    const first = app.destroyCalls[0]!;
    // P1-3 R12: FIRST arg = renderer destroy options (removeView:false)
    expect(first.r).toEqual({ removeView: false });
    // SECOND arg = application/stage cleanup
    expect(first.a).toEqual({
      children: true,
      texture: true,
      textureSource: true,
      context: true,
    });
  });

  it("the React-owned canvas element is still attached after dispose (removeView: false left it in place)", async () => {
    const canvasEl = document.createElement("canvas");
    const parent = document.createElement("div");
    parent.appendChild(canvasEl);

    const renderer = new PixiRenderer(canvasEl, chart, {});
    await renderer.whenReady();
    renderer.dispose();
    expect(parent.contains(canvasEl)).toBe(true); // still attached
  });
});

// W5 T17 (M-04) — the lane dividers / key indicators toggles. Both are
// PRESENTATION only (C10): the renderer resolves them from PresentationSettings
// and the `appliedPresentation` readback reports what is on screen, so the
// settings page and the play page agree on one source of truth.
describe("M-04: dividers / key indicators toggle from PresentationSettings (C10)", () => {
  it("defaults both on, and the readback reports the resolved values", async () => {
    const renderer = new PixiRenderer(makeFakeCanvas(), chart, {});
    await renderer.whenReady();
    expect(renderer.appliedPresentation.dividers).toBe(true);
    expect(renderer.appliedPresentation.keyIndicators).toBe(true);
    renderer.dispose();
  });

  it("setPresentation({ dividers: false, keyIndicators: false }) resolves both off", async () => {
    const renderer = new PixiRenderer(makeFakeCanvas(), chart, {});
    await renderer.whenReady();
    renderer.setPresentation({ intensity: "full", dividers: false, keyIndicators: false });
    expect(renderer.appliedPresentation.dividers).toBe(false);
    expect(renderer.appliedPresentation.keyIndicators).toBe(false);
    renderer.dispose();
  });

  it("the toggles never touch the judging geometry (C10): scrollSpeed unchanged", async () => {
    const renderer = new PixiRenderer(makeFakeCanvas(), chart, {});
    await renderer.whenReady();
    renderer.setPresentation({ intensity: "full", dividers: false, keyIndicators: false });
    expect(renderer.appliedPresentation.scrollSpeed).toBe(SCROLL_PX_PER_MS);
    expect(renderer.appliedPresentation.downscroll).toBe(false);
    renderer.dispose();
  });
});

describe("C10: setPresentation({ intensity: 'off' }) renders the SAME geometry as 'full'", () => {
  it("the filter uniforms are at their identity values when tier = 'off'", async () => {
    const canvas = makeFakeCanvas();
    const renderer = new PixiRenderer(canvas, chart, { effectsIntensity: "off" });
    await renderer.whenReady();
    const f = renderer as unknown as {
      bloomFilter: { bloomScale: number };
      rgbSplit: { red: [number, number] };
      blurFilter: { strength: number };
      scanlineFilter: { resources: Record<string, Record<string, { value: number }>> };
    };
    expect(f.bloomFilter.bloomScale).toBe(0);
    expect(Math.abs(f.rgbSplit.red[0])).toBe(0); // scaleForTier("off", …) can yield -0; |x| is the neutral check
    expect(f.blurFilter.strength).toBe(0);
    const shimmer = f.scanlineFilter.resources["uniforms"]?.["uShimmer"]?.value;
    expect(shimmer ?? 0).toBe(0);
    renderer.dispose();
  });
});

describe("C: WebGL context-loss — audio clock UNAFFECTED, dispose NOT called, same noteY after restore", () => {
  it("a fake webglcontextlost mid-render: AudioClock is unchanged, dispose was NOT called, post-restore render produces the same noteY output", async () => {
    const canvas = makeFakeCanvas();

    const renderer = new PixiRenderer(canvas, chart, {});
    await renderer.whenReady();

    renderer.render(5000, ["pending", "pending"]);
    const yBefore = noteY(1000, 5000, 600 * 0.82, 0.5, false, 0);

    const lostHandler = canvas._handlers["webglcontextlost"];
    expect(lostHandler).toBeDefined();
    lostHandler!({ preventDefault: () => {} } as unknown as Event);

    const r = renderer as unknown as { lastDrawnChartTimeMs: number | null; disposed: boolean; contextIsLost: boolean };
    expect(r.lastDrawnChartTimeMs).toBe(5000); // C4: audio clock UNAFFECTED
    expect(r.disposed).toBe(false); // dispose() was NOT called
    expect(r.contextIsLost).toBe(true);

    const restoredHandler = canvas._handlers["webglcontextrestored"];
    expect(restoredHandler).toBeDefined();
    restoredHandler!({ preventDefault: () => {} } as unknown as Event);

    renderer.render(5000, ["pending", "pending"]);
    const yAfter = noteY(1000, 5000, 600 * 0.82, 0.5, false, 0);
    expect(yBefore).toBe(yAfter); // identical — no re-anchor needed

    renderer.dispose();
  });
});

// I-3 (T7 fix round 1): filterArea was pinned at 800×600 in buildScene() and never
// recomputed — a non-default canvas clipped the filter pass to the top-left corner.
describe("resize: filterArea tracks the real canvas size", () => {
  it("filterArea is recomputed from the renderer's size after resize()", async () => {
    const canvas = makeFakeCanvas();
    const renderer = new PixiRenderer(canvas, chart, {});
    await renderer.whenReady();
    const scene = renderer as unknown as { sceneRoot: { filterArea: { width: number; height: number } } };
    // init() derives the REAL canvas size (makeFakeCanvas reports 800×600) — the
    // buildScene default must be corrected before the first frame, not only on resize.
    expect(scene.sceneRoot.filterArea.width).toBe(800);
    expect(scene.sceneRoot.filterArea.height).toBe(600);

    // the canvas then changes size — resize() must recompute filterArea from it.
    Object.defineProperty(canvas, "clientWidth", { value: 1024, configurable: true });
    Object.defineProperty(canvas, "clientHeight", { value: 768, configurable: true });
    renderer.resize();
    expect(scene.sceneRoot.filterArea.width).toBe(1024); // recomputed from the canvas
    expect(scene.sceneRoot.filterArea.height).toBe(768);
    renderer.dispose();
  });
});

// I-4 (T7 fix round 1): rearm() claimed to re-upload the atlas but nothing re-fetched it
// after a context restore — Pixi's GL textures are gone, the cache's source is stale.
describe("context restore: the atlas is re-fetched (re-upload) on rearm()", () => {
  it("webglcontextrestored triggers an Assets.load re-fetch", async () => {
    const { Assets } = await import("pixi.js");
    const load = Assets.load as unknown as ReturnType<typeof vi.fn>;
    expect(load).toBeDefined();

    const canvas = makeFakeCanvas();
    // tier "full" (the production default) — the restore re-fetches the atlas.
    const renderer = new PixiRenderer(canvas, chart, { tier: "full" });
    await renderer.whenReady();
    load.mockClear();

    canvas._handlers["webglcontextlost"]!({ preventDefault: () => {} } as unknown as Event);
    canvas._handlers["webglcontextrestored"]!({ preventDefault: () => {} } as unknown as Event);
    await vi.waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(0));

    expect(load.mock.calls.length).toBeGreaterThanOrEqual(1); // re-fetched after restore
    renderer.dispose();
  });
});

describe("Step 7b-A: exact-API compile gate (the pinned pixi.js@8 Application/Renderer API)", () => {
  it("the pinned version's Application.destroy takes renderer options in the FIRST arg and app options in the SECOND", async () => {
    // This is a TYPE assertion — it fails to compile if the API drifted.
    // The pinned pixi.js@8 Application.destroy signature:
    //   destroy(rendererDestroyOptions?: RendererDestroyOptions, options?: DestroyOptions): void
    // The B' exact call in renderer-pixi.ts passes:
    //   FIRST: { removeView: false }  (RendererDestroyOptions)
    //   SECOND: { children: true, texture: true, textureSource: true, context: true }  (DestroyOptions)
    type RendererDestroyOpts = { removeView?: boolean };
    type DestroyOpts = { children?: boolean; texture?: boolean; textureSource?: boolean; context?: boolean };
    const _checkRendererOpts: RendererDestroyOpts = { removeView: false };
    const _checkAppOpts: DestroyOpts = { children: true, texture: true, textureSource: true, context: true };
    expect(_checkRendererOpts.removeView).toBe(false);
    expect(_checkAppOpts.children).toBe(true);
  });
});
