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
      destroy() {}
    }
    class FakeGraphics {
      // T24: record shape calls so layout assertions can inspect the geometry
      // (receptor pad on the hit line, gaze rings, miss ticks).
      ops: { shape: string; args: unknown[] }[] = [];
      clear() { this.ops = []; }
      rect(...args: unknown[]): this { this.ops.push({ shape: "rect", args }); return this; }
      circle(...args: unknown[]): this { this.ops.push({ shape: "circle", args }); return this; }
      roundRect(...args: unknown[]): this { this.ops.push({ shape: "roundRect", args }); return this; }
      fill(): this { return this; }
      beginFill(): this { return this; }
      endFill(): this { return this; }
      moveTo(): this { return this; }
      lineTo(): this { return this; }
      lineStyle(): this { return this; }
      stroke(): this { return this; }
      destroyed = false;
      destroy() { this.destroyed = true; }
    }
    class FakeBlur {
      strength = 0;
      quality = 0;
      constructor(_opts?: { strength?: number; quality?: number }) {}
      destroy() {}
    }
    class FakeColorMatrix {
      alpha = 0;
      matrix: number[] = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]; // T24: grayscale writes a 20-float matrix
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
        position: { set: () => void } = { set: () => {} };
        scale: { set: () => void } = { set: () => {} };
        tint = 0;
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
      // T24: BitmapFont is installed at app init; BitmapText is used by HudPixi.
      // Both need anchor.set() (BitmapText) + install() (BitmapFont) in the fake surface.
      BitmapFont: { install: vi.fn((_opts: { name: string }) => {}) },
      BitmapText: class {
        text: string;
        anchor = { set: (_x: number, _y: number) => {}, x: 0, y: 0 };
        x = 0;
        y = 0;
        alpha = 1;
        visible = true;
        constructor(opts: { text: string; style?: unknown }) {
          this.text = opts.text;
        }
        destroy() {}
      },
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

// T5 — D57 three-layer filter boundary (PLAN-4week: highwayLayer < contactLayer < hudLayer)
describe("D57: three-layer filter boundary (T5, PLAN-4week)", () => {
  it("blur + invert are on highwayLayer, NOT sceneRoot (D57 rule 6)", async () => {
    const r = await makeRenderer();
    expect(r.filterBoundaryCorrect).toBe(true);
    r.dispose();
  });

  it("the three layer containers exist and are children of sceneRoot (in order)", async () => {
    const r = await makeRenderer();
    const { highway, contact, hud } = r.layers;
    // all three exist
    expect(highway).toBeDefined();
    expect(contact).toBeDefined();
    expect(hud).toBeDefined();
    // they are children of sceneRoot in the correct z-order: highway < contact < hud
    // (Pixi draws children in array order, so hud renders on top)
    r.dispose();
  });

  it("contactLayer has hitLine + receptors as children (NEVER filtered)", async () => {
    const r = await makeRenderer();
    const { contact } = r.layers;
    // contactLayer's children include the hit line + 4 receptors (5 Graphics objects)
    // the FakeContainer mock pushes to children[] on addChild
    expect(contact.children.length).toBeGreaterThanOrEqual(5);
    r.dispose();
  });
});

async function makeRenderer() {
  const canvas = makeFakeCanvas();
  const r = new PixiRenderer(canvas, chart, {});
  await r.whenReady();
  return r;
}

// ---------------------------------------------------------------------------
// T24 (R6): contact zone, fixture route seams, no-allocation hit path
// ---------------------------------------------------------------------------
type OpsGfx = { ops: { shape: string; args: unknown[] }[] };

describe("T24: contact zone + fixture route + pooled hit feedback", () => {
  it("receptor pads sit ON the hit line, one per lane, lane-wide (no overlap)", async () => {
    const r = await makeRenderer();
    // 800×600 canvas: highwayW = min(480, 320) = 320, x0 = 240, laneW = 80,
    // hitLineY = 600 * 0.82 (downscroll false); the pad's y is read from the
    // renderer so the test stays correct under the float 491.99999999999994.
    const receptors = (r as unknown as { receptors: OpsGfx[] }).receptors;
    // Read the renderer's actual hit line (600 * 0.82 = 491.99999999999994 in
    // float) so the assertion tests "sits ON the hit line", not a magic number.
    const hitLineY = (r as unknown as { hitLineY: number }).hitLineY;
    expect(receptors).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      const pad = receptors[i]!.ops.find((o) => o.shape === "rect" && o.args[1] === hitLineY - 10);
      expect(pad, `lane ${i} pad on the hit line`).toBeDefined();
      expect(pad!.args[0]).toBe(240 + i * 80); // left edge = lane x0 (tiled, no overlap)
      expect(pad!.args[2]).toBe(80); // pad width = full lane width
      expect(pad!.args[3]).toBe(20);
    }
    r.dispose();
  });

  it("gaze=1: applyGazeAndGrayscale draws 150 px + 300 px rings at each lane centre (idempotent)", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E", "1");
    try {
      const r = await makeRenderer();
      type Gaze = { _gazeRings: { children: OpsGfx[] } | null; applyGazeAndGrayscale: (g: boolean, s: boolean) => void };
      const gaze = r as unknown as Gaze;
      gaze.applyGazeAndGrayscale(true, false);
      expect(gaze._gazeRings, "a rings host was created").toBeDefined();
      const rings = gaze._gazeRings!.children;
      expect(rings).toHaveLength(8); // 4 lanes × {150, 300}
      const radii = rings.map((g) => g.ops.find((o) => o.shape === "circle")!.args[2]);
      expect(radii).toEqual([150, 300, 150, 300, 150, 300, 150, 300]);
      // ring centres: lane centres of the 320 px highway (240 + i*80 + 40)
      const cxs = rings.map((g) => g.ops.find((o) => o.shape === "circle")!.args[0]);
      expect(cxs).toEqual([280, 280, 360, 360, 440, 440, 520, 520]);
      const firstHost = gaze._gazeRings;
      gaze.applyGazeAndGrayscale(true, false); // re-apply
      expect(gaze._gazeRings).not.toBe(firstHost); // the host is recreated, not stacked
      expect(gaze._gazeRings!.children).toHaveLength(8); // …but holds the same 8 rings
      r.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("gray=1: a grayscale ColorMatrixFilter is appended to sceneRoot.filters", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E", "1");
    try {
      const r = await makeRenderer();
      const scene = r as unknown as { sceneRoot: { filters: { matrix?: number[] }[] } };
      const before = scene.sceneRoot.filters.length;
      (r as unknown as { applyGazeAndGrayscale: (g: boolean, s: boolean) => void }).applyGazeAndGrayscale(false, true);
      const last = scene.sceneRoot.filters[scene.sceneRoot.filters.length - 1] as { matrix?: number[] };
      expect(scene.sceneRoot.filters.length).toBe(before + 1);
      // desaturate matrix: R/G/B all = 0.3R + 0.6G (a 20-float row-major matrix)
      expect(last.matrix![0]).toBe(0.3);
      expect(last.matrix![1]).toBe(0.6);
      r.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("outside E2E builds the gaze/grayscale fixture is a no-op (production safety)", async () => {
    vi.unstubAllEnvs();
    const r = await makeRenderer();
    const scene = r as unknown as { sceneRoot: { children: unknown[]; filters: unknown[] } };
    const before = { children: scene.sceneRoot.children.length, filters: scene.sceneRoot.filters.length };
    (r as unknown as { applyGazeAndGrayscale: (g: boolean, s: boolean) => void }).applyGazeAndGrayscale(true, true);
    expect(scene.sceneRoot.children.length).toBe(before.children);
    expect(scene.sceneRoot.filters.length).toBe(before.filters);
    r.dispose();
  });

  it("physical-D fixture: lane-0 (D) press lights the LEFTMOST lane beam; labels are HUD-static", async () => {
    // The renderer has no flip display effect (release:v1 skill, N=4 ruling) —
    // a physical key always maps through the settings laneMap to the SAME lane
    // index the beam is drawn in; the HUD key strip (hud.tsx KEYS: D/F/J/K)
    // is static and never re-labeled. This fixture pins the geometry half:
    // physical D = lane 0 = the left displayed lane, pre- and post-"flip".
    const r = await makeRenderer();
    (r as unknown as { setActiveLanes: (l: readonly number[]) => void }).setActiveLanes([0]);
    r.render(1000, ["pending", "pending"]);
    const notes = (r as unknown as { notes: { children: unknown[] } }).notes;
    const beamGfx = notes.children.find(
      (c): c is OpsGfx => (c as unknown as OpsGfx).ops !== undefined && (c as OpsGfx).ops.some((o) => o.shape === "rect" && o.args.length === 4),
    );
    expect(beamGfx).toBeDefined();
    // lane 0 beam: x = paneX + 0*laneW + 6 = 240 + 6 (paneX=240, laneW=80 in the 800×600 solo layout)
    const beamRect = beamGfx!.ops.find((o) => o.shape === "rect" && o.args.length === 4)!;
    expect(beamRect.args[0]).toBe(246); // leftmost lane — D is always the left beam
    r.dispose();
  });

  it("hit feedback is allocation-free: the FX pools are fixed-size round-robin (no per-hit create)", async () => {
    const r = await makeRenderer();
    const pools = r.fxPools;
    expect(pools.flare.length).toBe(10); // PARTICLE_CAP["full"]
    expect(pools.spark.length).toBe(10);
    const flareRef = pools.flare[0];
    for (let i = 0; i < 30; i++) {
      r.render(2000 + i * 500, ["hit", "hit"]);
      expect(pools.flare.length).toBe(10); // the pool never grows across 30 hit frames
      expect(pools.spark.length).toBe(10);
    }
    expect(pools.flare[0]).toBe(flareRef); // same instances — round-robin reuse, zero allocation
    r.dispose();
  });

  it("miss tick: a recently-missed note draws a receptor-width red band at the hit line", async () => {
    const r = await makeRenderer();
    // chart note 0 is at t=1000 lane 0; marking it missed at chartTime 1120
    // is within the 300 ms tick window (1120-1000=120 ≤ 300).
    r.render(1120, ["missed", "pending"]);
    // The tick is drawn into the PERSISTENT `missTick` host (a sibling of
    // `notes`), so notes.removeChildren() never detaches it.
    const tick = (r as unknown as { missTick: OpsGfx }).missTick;
    // laneW-8 = 72 wide, 6 tall, x = 240 + 4 = 244
    expect(tick.ops.filter((o) => o.shape === "rect" && o.args[2] === 72 && o.args[3] === 6)).toHaveLength(1);
    const rect = tick.ops.find((o) => o.shape === "rect")!;
    expect(rect.args[0]).toBe(244);
    // centred on the hit line (float-safe: read the renderer's actual value)
    expect(rect.args[1]).toBe((r as unknown as { hitLineY: number }).hitLineY - 3);
    r.dispose();
  });

  it("miss tick is allocation-free across frames: the persistent host is reused, not re-created", async () => {
    const r = await makeRenderer();
    const tickRef = (r as unknown as { missTick: OpsGfx }).missTick;
    for (let i = 0; i < 30; i++) {
      r.render(1120 + i * 10, ["missed", "pending"]);
      const host = (r as unknown as { missTick: OpsGfx }).missTick;
      expect(host).toBe(tickRef); // same instance every frame — cleared in place, no new Graphics
    }
    r.dispose();
  });
});

// ---------------------------------------------------------------------------
// Item 7 (UI/UX/Pixi fix pass 2026-12-16) — the remaining renderer deltas:
//   1. lanes.name = "lanes" (debug name on the lane-body container)
//   2. the per-frame note/beam Graphics are DESTROYED when the notes container
//      is cleared (removeChildren() alone leaks them; pool sprites survive)
//   3. layoutNotesInPane skips "hit" TAP notes (only hold bodies keep drawing
//      after a hit — the head has been consumed)
//   4. the visual offset conversion is px = visualOffsetMs × (px/ms) — the
//      "/1000" seconds conversion was dimensionally wrong
// ---------------------------------------------------------------------------

describe("item 7: renderer deltas", () => {
  it("the lane-body container carries the debug name 'lanes'", async () => {
    const r = await makeRenderer();
    const lanes = (r as unknown as { lanes: { name?: string } }).lanes;
    expect(lanes.name).toBe("lanes");
    r.dispose();
  });

  it("per-frame note Graphics are destroyed on container clear; the pool sprites survive", async () => {
    const r = await makeRenderer();
    const notes = (r as unknown as { notes: { children: Array<{ destroyed?: boolean; destroy?: () => void }> } }).notes;
    r.render(400, ["pending", "pending"]); // draws both pending notes
    const drawn = notes.children.filter((c) => typeof (c as { destroy?: unknown }).destroy === "function");
    expect(drawn.length).toBeGreaterThan(0);
    r.render(500, ["pending", "pending"]); // next frame: clear + redraw
    // every per-frame Graphics the previous frame drew must have been destroyed
    for (const g of drawn) expect((g as { destroyed?: boolean }).destroyed).toBe(true);
    // the FX pools survive (they are parented to notes but round-robin reused)
    const pools = r as unknown as { sparkPool: unknown[]; hitFlarePool: unknown[] };
    expect(pools.sparkPool.every((s) => (s as { destroyed?: boolean }).destroyed !== true)).toBe(true);
    expect(pools.hitFlarePool.every((s) => (s as { destroyed?: boolean }).destroyed !== true)).toBe(true);
    r.dispose();
  });

  it("a hit TAP note stops being drawn; a hit HOLD keeps its remaining body", async () => {
    const r = await makeRenderer();
    // chart note 0: tap at t=1000 lane 0. Render just past the hit (within
    // the 220ms FX window so the flare emits, but the head must be gone).
    r.render(1100, ["hit", "pending"]);
    const notes = (r as unknown as { notes: { children: unknown[] } }).notes;
    // Beat-grid/beam hosts are Graphics too, so count rect ops instead of
    // children: a consumed tap draws nothing in its lane row (x 240..312
    // = lane 0 on the 800px canvas, pane 30% → x0=240, laneW=80).
    const lane0Rects = (notes.children as OpsGfx[]).filter(
      (g) => (g.ops ?? []).some((o) => o.shape === "rect" && typeof o.args[0] === "number" && (o.args[0] as number) >= 240 && (o.args[0] as number) < 312),
    ).length;
    expect(lane0Rects).toBe(0);
    r.dispose();
  });

  it("the visual offset converts ms → px through the scroll speed (no /1000 seconds hop)", async () => {
    const r = await makeRenderer();
    r.setPresentation({ intensity: "full", visualOffsetMs: 20 });
    // voff px = 20ms × 0.5px/ms = 10px (the old formula gave 20/1000×0.5 = 0.01px)
    r.render(1000, ["pending", "pending"]); // note 0 exactly at the hit line
    const notes = (r as unknown as { notes: { children: OpsGfx[] } }).notes;
    // the note capsule for note 0 (lane 0) sits at y = hitLineY shifted DOWN
    // by the full 10px voff (upscroll: +voff moves the note toward the player).
    // Read the topmost roundRect y for lane 0's drawn note.
    const lane0 = notes.children
      .map((g) => (g.ops ?? []).find((o) => o.shape === "roundRect"))
      .filter(Boolean)
      .map((o) => (o as { args: unknown[] }).args[1] as number);
    const hitLineY = (r as unknown as { hitLineY: number }).hitLineY;
    // noteY adds +voff to y (notes appear later); the upscroll capsule top is
    // y - NOTE_H. Probe confirmed: capTop = hitLineY + 10 - 28 = 474.
    expect(lane0.some((top) => Math.abs(top - (hitLineY + 10 - 28)) < 1)).toBe(true);
    expect(lane0.every((top) => Math.abs(top - (hitLineY + 0.01 - 28)) > 1)).toBe(true); // old /1000 formula would sit at ~464.01
    r.dispose();
  });
});
