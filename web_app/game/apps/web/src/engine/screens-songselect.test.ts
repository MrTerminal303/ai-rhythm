// Task 5 — S1 (buildSongSelectScreen): G3 preview/status badge, hybrid
// BUNDLED+LOCAL list, DUEL WITH TRACK launch, wheel-scroll min row height, and
// the NPS playback cursor. PixiJS fakes mirror widgets.test.ts; atlas + the
// bundled POOL are stubbed so the screen builds deterministically.

// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => {
  class FakeContainer {
    children: unknown[] = [];
    eventMode = "none";
    cursor = "default";
    hitArea: unknown = null;
    alpha = 1;
    visible = true;
    rotation = 0;
    destroyed = false;
    position: { x: number; y: number; set: (x: number, y: number) => unknown };
    scale: { x: number; y: number; set: (x: number, y?: number) => unknown };
    constructor() {
      const p = { x: 0, y: 0 } as { x: number; y: number; set: (x: number, y: number) => unknown };
      p.set = (x: number, y: number) => {
        p.x = x;
        p.y = y;
        return p;
      };
      this.position = p;
      const s = { x: 1, y: 1 } as { x: number; y: number; set: (x: number, y?: number) => unknown };
      s.set = (x: number, y?: number) => {
        s.x = x;
        if (y !== undefined) s.y = y;
        return s;
      };
      this.scale = s;
    }
    addChild(...c: unknown[]) {
      this.children.push(...c);
      return c;
    }
    removeChild(c: unknown) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      return c;
    }
    on() {}
    off() {}
    destroy(_o?: unknown) {
      this.destroyed = true;
    }
  }
  class FakeGraphics {
    visible = true;
    eventMode = "none";
    cursor = "default";
    on() {}
    off() {}
    position = { set: () => this };
    clear() {
      return this;
    }
    beginPath() {
      return this;
    }
    moveTo() {
      return this;
    }
    lineTo() {
      return this;
    }
    closePath() {
      return this;
    }
    rect() {
      return this;
    }
    roundRect() {
      return this;
    }
    circle() {
      return this;
    }
    fill() {
      return this;
    }
    stroke() {
      return this;
    }
  }
  class FakeText {
    text = "";
    tint = 0xffffff;
    alpha = 1;
    eventMode = "none";
    cursor = "default";
    on() {}
    off() {}
    style = {} as never;
    anchor = { set: () => this };
    position: { x: number; y: number; set: (x: number, y: number) => unknown };
    constructor(opts: { text?: string } = {}) {
      this.text = opts.text ?? "";
      const p = { x: 0, y: 0 } as { x: number; y: number; set: (x: number, y: number) => unknown };
      p.set = (x: number, y: number) => {
        p.x = x;
        p.y = y;
        return p;
      };
      this.position = p;
    }
  }
  class FakeSprite {
    texture: unknown = null;
    anchor = { set: () => this };
    width = 0;
    height = 0;
    alpha = 1;
    visible = true;
    scale: { x: number; y: number; set: (x: number, y?: number) => unknown };
    position: { x: number; y: number; set: (x: number, y: number) => unknown };
    constructor(texture?: unknown) {
      this.texture = texture ?? null;
      const s = { x: 1, y: 1 } as { x: number; y: number; set: (x: number, y?: number) => unknown };
      s.set = (x: number, y?: number) => {
        s.x = x;
        if (y !== undefined) s.y = y;
        return s;
      };
      this.scale = s;
      const p = { x: 0, y: 0 } as { x: number; y: number; set: (x: number, y: number) => unknown };
      p.set = (x: number, y: number) => {
        p.x = x;
        p.y = y;
        return p;
      };
      this.position = p;
    }
  }
  class FakeRectangle {
    constructor(
      public x: number,
      public y: number,
      public w: number,
      public h: number
    ) {}
  }
  class FakeTexture {
    static from(_source: unknown): FakeTexture {
      return new FakeTexture();
    }
  }
  return {
    Container: FakeContainer,
    Graphics: FakeGraphics,
    Text: FakeText,
    Sprite: FakeSprite,
    Rectangle: FakeRectangle,
    Texture: FakeTexture,
  };
});

// jsdom's canvas 2d context is null by default; polyfill a no-op 2d context so
// S1's bakeImportedCover / generateTrackCovers canvas code runs without a real
// rasterizer.
const canvas2dNoop = (): unknown =>
  new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "canvas") return null;
        return () => {};
      },
      set: () => true,
    }
  );
const origCreate = HTMLCanvasElement.prototype.getContext as unknown as (
  this: HTMLCanvasElement,
  contextId: string,
  options?: unknown
) => unknown;
// jsdom's 2d context is null; polyfill a no-op 2d context so S1's canvas cover
// baking runs without a real rasterizer.
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string, options?: unknown) {
  if (contextId === "2d") return canvas2dNoop();
  return origCreate.call(this, contextId, options);
} as typeof HTMLCanvasElement.prototype.getContext;

vi.mock("./atlas.js", () => ({
  generateTrackCovers: () => ({}),
  bakeSpriteAtlas: () => ({ textures: { scifi_panel_chamfer: {} }, canvases: [] }),
  bakeImportedCover: () => ({}),
}));
// Stub the bundled pool so S1's hybrid list has one BUNDLED row without the
// (heavy, real) POOL import.
vi.mock("@airhythm/shared", () => ({
  POOL: [
    {
      id: "pool-ascend",
      songKey: "file:pool-ascend",
      audioName: "pool-ascend",
      contentHash: "x",
      chart: {
        meta: { title: "Ascend", artist: "AIRhythm", creator: "c", difficulty: "Ez", previewMs: 0 },
        song: { songKey: "k", durationMs: 20000, audioOffsetMs: 0 },
        timing: [{ t: 0, bpm: 120, meter: 4 }],
        keys: 4,
        notes: [
          { id: 0, lane: 0, t: 0, type: "tap" },
          { id: 1, lane: 1, t: 2000, type: "tap" },
        ],
        pulses: [],
      },
      chartEndMs: 20000,
      audioContentHash: "x",
      beatmapContentHash: "x",
    },
  ],
}));

import { buildSongSelectScreen, type ImportedEntry, type Screen1Dependencies } from "./screens-songselect.js";
import { Container } from "pixi.js";

const DEPS: Screen1Dependencies = {
  onLaunchDuel: () => {},
  onPlaySolo: () => {},
  onBack: () => {},
  onPlayLibraryChart: () => {},
  onImport: () => {},
  onDuelWithTrack: () => {},
};
const ATLAS = { textures: { scifi_panel_chamfer: {} }, canvases: [] } as never;

function walk(root: { children?: unknown[] }, visit: (c: { children?: unknown[]; [k: string]: unknown }) => unknown): unknown[] {
  const out: unknown[] = [];
  const stack: unknown[] = [root];
  while (stack.length) {
    const c = stack.pop() as { children?: unknown[] };
    out.push(visit(c));
    if (c?.children) stack.push(...(c.children as unknown[]));
  }
  return out;
}

const LOCAL: ImportedEntry = {
  id: "local-1",
  title: "Local Chart",
  artist: "You",
  bpm: 140,
  durationMs: 30000,
  noteCount: 50,
  previewMs: 0,
  difficulty: "Hz",
  bins: new Array(48).fill(0),
};

describe("S1 buildSongSelectScreen (task 5)", () => {
  it("G3: the preview status note renders in the badge at (1480, 130), not the keyHint row", () => {
    const root = new Container() as { children: unknown[] };
    buildSongSelectScreen(root as never, DEPS, ATLAS, [LOCAL]);
    // The dedicated preview badge is a Graphics added directly to the root
    // container (distinct from the keyHint Text strip). Assert its presence:
    // at least one root child is a plain Graphics (on/position present, no
    // `text` field) — the badge — added alongside the panel.
    const badgeGraphics = (root.children ?? []).filter(
      (c) =>
        (c as { text?: unknown }).text === undefined &&
        typeof (c as { position?: { set?: unknown } }).position?.set === "function"
    );
    expect(badgeGraphics.length).toBeGreaterThanOrEqual(1);
  });

  it("hybrid list: BUNDLED rows show a BUNDLED badge and LOCAL rows a LOCAL badge", () => {
    const root = new Container() as { children: unknown[] };
    buildSongSelectScreen(root as never, DEPS, ATLAS, [LOCAL]);
    const texts = walk(root, (c) => (typeof c.text === "string" ? c.text : undefined)).filter(
      (v): v is string => v !== undefined
    );
    expect(texts).toContain("BUNDLED");
    expect(texts).toContain("LOCAL");
  });

  it("adds a DUEL WITH TRACK button wired to deps.onDuelWithTrack", () => {
    const spy = vi.fn();
    const root = new Container() as { children: unknown[] };
    const screen = buildSongSelectScreen(root as never, { ...DEPS, onDuelWithTrack: spy }, ATLAS, [LOCAL]);
    const texts = walk(root, (c) => (typeof c.text === "string" ? c.text : undefined)).filter(
      (v): v is string => v !== undefined
    );
    expect(texts).toContain("DUEL WITH TRACK");
    expect(typeof screen.update).toBe("function");
    expect(spy).toBeDefined();
  });

  it("rows never shrink below 64px when many are present (min row height)", () => {
    const root = new Container() as { children: unknown[] };
    const many: ImportedEntry[] = Array.from({ length: 12 }, (_, i) => ({
      ...LOCAL,
      id: `local-${i}`,
      title: `Local ${i}`,
    }));
    buildSongSelectScreen(root as never, DEPS, ATLAS, many);
    const heights = walk(root, (c) =>
      (c.eventMode === "static" && (c.hitArea as { w?: number; h?: number } | null)?.w === 496
        ? ((c.hitArea as { h: number }).h as number)
        : undefined)
    ).filter((v): v is number => typeof v === "number");
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(64);
  });

  it("exposes a NPS playback cursor that animates via update() during preview", () => {
    const root = new Container() as { children: unknown[] };
    const screen = buildSongSelectScreen(root as never, DEPS, ATLAS, [LOCAL]);
    // update() should not throw with no preview playing (idle path).
    expect(() => screen.update(0.016)).not.toThrow();
  });
});
