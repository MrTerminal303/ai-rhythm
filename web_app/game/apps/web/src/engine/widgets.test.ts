// Task 4 — makeMenuButton (bug G7): hover/focus decoupling + press-tween
// cancellation on destroy. PixiJS fakes mirror the stub shapes used by
// pixi-init.test.ts / renderer-pixi.test.ts.

// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => {
  class FakeContainer {
    children: unknown[] = [];
    eventMode = "none";
    cursor = "default";
    hitArea: unknown = null;
    destroyed = false;
    position = { set: (x: number, y: number) => this, x: 0, y: 0 };
    scale = { set: (x: number, y?: number) => this, x: 1, y: 1 };
    listeners: Record<string, Set<unknown>> = {};
    addChild(...c: unknown[]) { this.children.push(...c); }
    on(type: string, fn: unknown) {
      (this.listeners[type] ??= new Set()).add(fn);
    }
    off(type: string, fn: unknown) {
      this.listeners[type]?.delete(fn);
    }
    emit(type: string, ..._args: unknown[]) {
      this.listeners[type]?.forEach((fn) => (fn as () => void)());
    }
    destroy(_opts?: unknown) {
      this.destroyed = true;
    }
  }
  class FakeGraphics {
    visible = true;
    clear() { return this; }
    beginPath() { return this; }
    moveTo(_x: number, _y: number) { return this; }
    lineTo(_x: number, _y: number) { return this; }
    closePath() { return this; }
    rect(_x: number, _y: number, _w: number, _h: number) { return this; }
    roundRect(_x: number, _y: number, _w: number, _h: number, _r?: number) { return this; }
    fill(_o?: unknown) { return this; }
    stroke(_o?: unknown) { return this; }
  }
  class FakeText {
    tint = 0xffffff;
    alpha = 1;
    anchor: { x: number; y: number; set: (x: number, y?: number) => unknown } = {
      x: 0, y: 0,
      set(x: number, y?: number) {
        this.x = x;
        if (y !== undefined) this.y = y;
        return this;
      },
    };
    position = { set: (x: number, y: number) => this, x: 0, y: 0 };
    constructor(opts: unknown) { void opts; }
  }
  class FakeRectangle {
    constructor(_x: number, _y: number, _w: number, _h: number) {}
  }
  return {
    Container: FakeContainer,
    Graphics: FakeGraphics,
    Text: FakeText,
    Rectangle: FakeRectangle,
  };
});

const makeButton = vi.fn(() => 0);
const { makeMenuButton, smallButton } = await import("./widgets.js");

function make() {
  return makeMenuButton({
    x: 0,
    y: 0,
    w: 300,
    h: 64,
    label: "PLAY",
    sub: "12 songs",
    accent: 0x5ce1e6,
    onClick: makeButton,
  });
}

describe("makeMenuButton (G7)", () => {
  it("focus persists when pointerout fires (hover no longer erases focus)", () => {
    const b = make();
    b.setFocused(true);
    const c = b.container as unknown as {
      emit: (t: string) => void;
      children: unknown[];
    };
    // G7: before the fix, pointerout called paint(false) with focused
    // defaulting to false — the focus ring vanished. After the fix the
    // ring survives hover-off because isFocused is tracked separately.
    c.emit("pointerout");
    const focusGfx = c.children[2];
    expect((focusGfx as { visible: boolean }).visible).toBe(true);
  });

  it("hover + focus combine: pointerover while focused keeps the focus ring", () => {
    const b = make();
    b.setFocused(true);
    const c = b.container as unknown as { emit: (t: string) => void; children: unknown[] };
    c.emit("pointerover");
    expect((c.children[2] as { visible: boolean }).visible).toBe(true);
  });

  it("destroy() stops an in-flight press tween (no further rAF callbacks run)", async () => {
    const b = make();
    const c = b.container as unknown as { emit: (t: string) => void };
    c.emit("pointerup"); // starts the press tween rAF loop
    // Count rAF callbacks scheduled by the tween: jsdom rAF = setTimeout(cb, ~16).
    const origReq = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    let scheduled = 0;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      scheduled++;
      return origReq.call(window, cb);
    }) as typeof window.requestAnimationFrame;
    let cancelled = 0;
    window.cancelAnimationFrame = ((id: number) => {
      cancelled++;
      return origCancel.call(window, id);
    }) as typeof window.cancelAnimationFrame;
    try {
      b.destroy();
      expect(cancelled).toBeGreaterThanOrEqual(1); // destroy cancelled the in-flight tween
      // No rAF frame should re-arm after disposal.
      await new Promise((r) => setTimeout(r, 40));
      expect(scheduled).toBeLessThanOrEqual(cancelled);
    } finally {
      window.requestAnimationFrame = origReq;
      window.cancelAnimationFrame = origCancel;
    }
  });
});

describe("Task 10: widgets.ts geometry fixes", () => {
  it("makeMenuButton: title uses anchor(0, 0.5) for long labels", () => {
    const b = makeMenuButton({
      x: 0, y: 0, w: 300, h: 64,
      label: "PLAY SOLO — 12 SONGS",
      sub: "test", accent: 0x5ce1e6,
      onClick: () => {},
    });
    expect((b.title as unknown as { anchor: { x?: number; y?: number } }).anchor.y).toBe(0.5);
  });

  it("smallButton: title uses center anchor (0.5, 0.5)", () => {
    const sb = smallButton({
      x: 0, y: 0, w: 120, h: 40,
      label: "OK", accent: 0x5ce1e6,
      onClick: () => {},
    });
    const children = (sb.container as unknown as { children: unknown[] }).children;
    const title = children.find(
      (c: unknown) => typeof (c as { tint?: unknown }).tint === "number"
    ) as { anchor: { x?: number; y?: number } } | undefined;
    expect(title).toBeDefined();
    expect(title!.anchor.x).toBe(0.5);
    expect(title!.anchor.y).toBe(0.5);
  });
});
