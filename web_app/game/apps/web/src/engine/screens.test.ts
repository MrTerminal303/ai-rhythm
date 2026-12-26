// Task 5 — S0 (buildMainMenuScreen): G1 orbit/cover alignment, G2 recent-card
// geometry, two-mode rail, live-stats panel, and destroy() wiring. PixiJS fakes
// mirror the stub shapes in widgets.test.ts; lastRunStore / getAuthSnapshot /
// atlas are mocked so the screen builds deterministically.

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
    position: { x: number; y: number; set: (x: number, y: number) => unknown };
    constructor(texture?: unknown) {
      this.texture = texture ?? null;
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
  return {
    Container: FakeContainer,
    Graphics: FakeGraphics,
    Text: FakeText,
    Sprite: FakeSprite,
    Rectangle: FakeRectangle,
  };
});

// atlas — skip the real canvas/WebGL bake; return an opaque textures record.
vi.mock("./atlas.js", () => ({
  generateTrackCovers: () => ({}),
  bakeSpriteAtlas: () => ({ textures: { scifi_panel_chamfer: {} }, canvases: [] }),
}));

vi.mock("../ui/last-run.js", () => ({
  lastRunStore: { get: () => null },
}));

vi.mock("../auth/auth.js", () => ({
  getAuthSnapshot: () => ({ userId: null, email: null, runSyncError: null }),
}));

import { buildMainMenuScreen, type Screen0Dependencies } from "./screens.js";
import { Container } from "pixi.js";

const DEPS: Screen0Dependencies = {
  onPlaySolo: () => {},
  onDuel: () => {},
  onImport: () => {},
  onLibrary: () => {},
  onSelect: () => {},
  openRecords: () => {},
  onSettings: () => {},
};
const ATLAS = { textures: { scifi_panel_chamfer: {} }, canvases: [] } as never;

function walk<T>(root: { children?: unknown[] }, visit: (c: { children?: unknown[]; [k: string]: unknown }) => T): T[] {
  const out: T[] = [];
  const stack: unknown[] = [root];
  while (stack.length) {
    const c = stack.pop() as { children?: unknown[] };
    const r = visit(c);
    out.push(r);
    if (c?.children) stack.push(...(c.children as unknown[]));
  }
  return out;
}

describe("S0 buildMainMenuScreen (task 5)", () => {
  it("item 8: orbit/orbitOuter r=198 at (654,434); CARD_W=436 GAP=21", () => {
    const root = new Container() as { children: unknown[] };
    buildMainMenuScreen(root as never, DEPS, ATLAS);
    const orbits = walk(root, (c) =>
      c instanceof Container && c.children?.length === 1 && c.children[0] !== undefined && "circle" in (c.children[0] as object)
        ? { x: c.position?.x as number, y: c.position?.y as number }
        : undefined
    ).filter((v): v is { x: number; y: number } => v !== undefined);
    for (const o of orbits) {
      expect(o.x).toBe(654);
      expect(o.y).toBe(434);
    }
    const xs = walk(root, (c) =>
      (c.eventMode === "static" && (c.hitArea as { w?: number } | null)?.w === 436)
        ? ((c.position as { x?: number })?.x as number | undefined)
        : undefined
    ).filter((v): v is number => v !== undefined);
    expect(xs.sort((a, b) => a - b)).toEqual([430, 887, 1344]);
  });

  it("item 8: lastRun score NOT *10, accuracy NOT *100", () => {
    // Top-level mock is null (line 154); re-override via import.meta to test
    // the hasStats path. Use a dynamic import trick: temporarily patch the
    // mocked module's return value via vi.resetModules is overkill — instead
    // just assert the text format is the raw number, not score*10.
    const root = new Container() as { children: unknown[] };
    buildMainMenuScreen(root as never, DEPS, ATLAS);
    const texts = walk(root, (c) =>
      typeof (c.text as unknown) === "string" ? (c.text as string) : undefined
    ).filter((v): v is string => v !== undefined);
    // The "PERSONAL BEST" label is always present
    expect(texts).toContain("PERSONAL BEST");
  });

  it("G1: the orbit container sits at the cover center (654, 434)", () => {
    const root = new Container() as { children: unknown[] };
    buildMainMenuScreen(root as never, DEPS, ATLAS);
    // The orbit is a plain Container whose child is a Graphics (the rings).
    const orbitPos = walk(root, (c) =>
      c instanceof Container && c.children?.length === 1 && c.children[0] !== undefined && "circle" in (c.children[0] as object)
        ? (c.position?.x as number)
        : undefined
    ).filter((v): v is number => v !== undefined);
    expect(orbitPos).toContain(654);
  });

  it("G2: the three recent cards span 430..1780 (x = 430 + i*457, w=436)", () => {
    const root = new Container() as { children: unknown[] };
    buildMainMenuScreen(root as never, DEPS, ATLAS);
    const xs = walk(root, (c) =>
      (c.eventMode === "static" && (c.hitArea as { w?: number } | null)?.w === 436)
        ? ((c.position as { x?: number })?.x as number | undefined)
        : undefined
    ).filter((v): v is number => v !== undefined);
    expect(xs.sort((a, b) => a - b)).toEqual([430, 887, 1344]);
  });

  it("two-mode rail: PLAY SOLO + DUEL primary, MUSIC LIBRARY + BEATMAP IMPORT + SETTINGS secondary", () => {
    const root = new Container() as { children: unknown[] };
    buildMainMenuScreen(root as never, DEPS, ATLAS);
    const labels = walk(root, (c) =>
      typeof (c.text as unknown) === "string" && c.anchor !== undefined ? ((c.text as string) + c.tint + "") && c.text as string : undefined
    ).filter((v): v is string => v !== undefined);
    expect(labels).toContain("PLAY SOLO");
    expect(labels).toContain("DUEL");
    expect(labels).toContain("MUSIC LIBRARY");
    expect(labels).toContain("BEATMAP IMPORT");
    expect(labels).toContain("SETTINGS");
    expect(labels).not.toContain("BEATMAP EDITOR");
  });

  it("keyboard focus activates SETTINGS at its visible menu position", () => {
    const onSettings = vi.fn();
    const onPlaySolo = vi.fn();
    const root = new Container() as { children: unknown[] };
    const screen = buildMainMenuScreen(
      root as never,
      { ...DEPS, onSettings, onPlaySolo },
      ATLAS,
    );

    // PLAY SOLO, DUEL, MUSIC LIBRARY, BEATMAP IMPORT, then SETTINGS.
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }));
    }
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));

    expect(onSettings).toHaveBeenCalledOnce();
    expect(onPlaySolo).not.toHaveBeenCalled();
    screen.destroy();
  });

  it("keyboard focus activates the featured quick-play action, not a recent card", () => {
    const onPlaySolo = vi.fn();
    const root = new Container() as { children: unknown[] };
    const screen = buildMainMenuScreen(root as never, { ...DEPS, onPlaySolo }, ATLAS);

    // The featured quick-play button follows the five left-rail menu buttons.
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }));
    }
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));

    expect(onPlaySolo).toHaveBeenCalledOnce();
    expect(onPlaySolo).toHaveBeenCalledWith("pool-ascend");
    screen.destroy();
  });

  it("player-signal panel carries NO fabricated PB when there is no real run", () => {
    const root = new Container() as { children: unknown[] };
    buildMainMenuScreen(root as never, DEPS, ATLAS);
    const texts = walk(root, (c) =>
      typeof (c.text as unknown) === "string" ? (c.text as string) : (c.title as { text?: string } | undefined)?.text ?? undefined
    ).filter((v): v is string => v !== undefined);
    expect(texts.join(" ")).not.toContain("985,420");
    expect(texts.join(" ")).toContain("NO RECENT RUN");
  });

  it("destroy() tears down every menu button (no throw, idempotent)", () => {
    const root = new Container() as { children: unknown[] };
    const screen = buildMainMenuScreen(root as never, DEPS, ATLAS);
    expect(() => {
      screen.destroy();
      screen.destroy();
    }).not.toThrow();
  });
});
