// W4 T14 — two-highway geometry, asserted from the RENDERED vertex buffer (not by eyeballing
// a screenshot): paneLayout's pair geometry, the --opp identity tint resolved from the token,
// renderDual drawing both panes at the same y (the FNF contract), and the solo path unchanged.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Beatmap } from "@airhythm/shared";
import {
  HIT_LINE_H,
  NOTE_H,
  RECEPTOR_H,
  WebGLRenderer,
  noteY,
  paneLayout,
} from "./renderer-webgl.js";
import type { OppFlashEntry } from "./opp-flash.js";
import type { NoteState } from "./types.js";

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

const VIEWPORT_W = 800;
const VIEWPORT_H = 600;

// Distinct token values (NOT the committed CSS literals) so these tests prove the renderer
// READS the token — a hardcoded magenta would fail here.
const YOU_TOKEN = "#0a0b0c";
const OPP_TOKEN = "#102030";
const expectRgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

function stubDom(): void {
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (name: string) => (name === "--opp" ? OPP_TOKEN : name === "--you" ? YOU_TOKEN : ""),
  }));
  vi.stubGlobal("window", { devicePixelRatio: 1 });
}

function makeFakeGL(): WebGL2RenderingContext {
  const noop = () => undefined;
  return {
    createShader: () => ({}), shaderSource: noop, compileShader: noop,
    getShaderParameter: () => true, getShaderInfoLog: () => null,
    createProgram: () => ({}), attachShader: noop, linkProgram: noop,
    getProgramParameter: () => true, getProgramInfoLog: () => null,
    createBuffer: () => ({}), bindBuffer: noop, bufferData: noop, bufferSubData: noop,
    createTexture: () => ({}), bindTexture: noop, activeTexture: noop,
    texImage2D: noop, texParameteri: noop, pixelStorei: noop,
    getAttribLocation: (_p: unknown, name: string) => (name === "a_pos" ? 0 : 1),
    getUniformLocation: () => ({}),
    enableVertexAttribArray: noop, disableVertexAttribArray: noop, vertexAttribPointer: noop,
    enable: noop, disable: noop, blendFunc: noop,
    useProgram: noop, uniform2f: noop, uniform1i: noop,
    viewport: noop, clearColor: noop, clear: noop, drawArrays: noop,
    deleteBuffer: noop, deleteProgram: noop, deleteTexture: noop,
    ARRAY_BUFFER: 34962, DYNAMIC_DRAW: 35044, FLOAT: 5126,
    BLEND: 3042, SRC_ALPHA: 770, ONE_MINUS_SRC_ALPHA: 771,
    COLOR_BUFFER_BIT: 16384, TRIANGLES: 4,
    VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713, LINK_STATUS: 35714,
    TEXTURE_2D: 3553, TEXTURE0: 33984,
    TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243,
    LINEAR: 9729, CLAMP_TO_EDGE: 33071,
  } as unknown as WebGL2RenderingContext;
}

function makeFakeCanvas(): HTMLCanvasElement {
  const gl = makeFakeGL();
  return {
    getContext: (kind: string) => (kind === "webgl2" ? gl : null),
    addEventListener: () => undefined,
    clientWidth: VIEWPORT_W,
    clientHeight: VIEWPORT_H,
    width: 0,
    height: 0,
    dataset: {},
  } as unknown as HTMLCanvasElement;
}

function withRenderer<T>(fn: (r: WebGLRenderer) => T): T {
  stubDom();
  try {
    const r = new WebGLRenderer(makeFakeCanvas(), chart);
    try {
      return fn(r);
    } finally {
      r.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;
const inPane = (x: number, pane: { x: number; width: number }): boolean => x >= pane.x - 1e-6 && x < pane.x + pane.width;

describe("paneLayout — two equal highways, centred as a pair (§6.2)", () => {
  it("each pane is ~30% of the viewport width and both widths are equal", () => {
    for (const w of [320, 800, 1280, 1920]) {
      const own = paneLayout(w, "own");
      const opp = paneLayout(w, "opp");
      expect(own.width).toBeCloseTo(w * 0.3, 6);
      expect(opp.width).toBeCloseTo(w * 0.3, 6);
      expect(own.width).toBeCloseTo(opp.width, 6);
    }
  });

  it("the two panes sit side by side: distinct x, never overlapping", () => {
    for (const w of [320, 800, 1280, 1920]) {
      const own = paneLayout(w, "own");
      const opp = paneLayout(w, "opp");
      expect(own.x).not.toBe(opp.x);
      const [left, right] = own.x < opp.x ? [own, opp] : [opp, own];
      expect(left.x + left.width).toBeLessThanOrEqual(right.x); // a real gap, no overlap
    }
  });

  it("the PAIR is centred: equal margins, opponent on the left (FNF)", () => {
    for (const w of [320, 800, 1280, 1920]) {
      const own = paneLayout(w, "own");
      const opp = paneLayout(w, "opp");
      const leftMargin = opp.x;
      const rightMargin = w - (own.x + own.width);
      expect(leftMargin).toBeCloseTo(rightMargin, 6);
      expect(opp.x).toBeLessThan(own.x); // opponent left, own right
    }
  });
});

describe("renderDual — one context, two instances worth of geometry (§5.7)", () => {
  it("resolves the opponent tint from the --opp token (not a literal)", () => {
    withRenderer((r) => {
      expect([...r.opponentColor]).toEqual(expectRgb(OPP_TOKEN));
    });
  });

  it("draws BOTH panes' notes, tinted by their own identity color", () => {
    withRenderer((r) => {
      const states: NoteState[] = ["pending", "pending"];
      r.renderDual!(1000, states, states, []); // note 0 (t=1000) due, note 1 ahead
      const bodies = r.solidQuads.filter((q) => near(q.h, NOTE_H));
      const own = paneLayout(VIEWPORT_W, "own");
      const opp = paneLayout(VIEWPORT_W, "opp");
      const ownBodies = bodies.filter((q) => inPane(q.x, own));
      const oppBodies = bodies.filter((q) => inPane(q.x, opp));
      expect(ownBodies).toHaveLength(2);
      expect(oppBodies).toHaveLength(2);
      const youRgb = expectRgb(YOU_TOKEN);
      const oppRgb = expectRgb(OPP_TOKEN);
      // per-channel near-equality: the vertex buffer is Float32Array, so an exact deep-equal
      // would fail on float32 quantization of a perfectly correct color
      const expectColor = (q: { r: number; g: number; b: number }, rgb: [number, number, number]) => {
        expect(q.r).toBeCloseTo(rgb[0], 6);
        expect(q.g).toBeCloseTo(rgb[1], 6);
        expect(q.b).toBeCloseTo(rgb[2], 6);
      };
      for (const q of ownBodies) expectColor(q, youRgb);
      for (const q of oppBodies) expectColor(q, oppRgb);
    });
  });

  it("a note's y at a given chartTime is IDENTICAL in both panes (the FNF contract)", () => {
    withRenderer((r) => {
      const states: NoteState[] = ["pending", "pending"];
      r.renderDual!(1500, states, states, []);
      const own = paneLayout(VIEWPORT_W, "own");
      const opp = paneLayout(VIEWPORT_W, "opp");
      const bodies = r.solidQuads.filter((q) => near(q.h, NOTE_H));
      const ownYs = bodies.filter((q) => inPane(q.x, own)).map((q) => q.y + q.h).sort((a, b) => a - b);
      const oppYs = bodies.filter((q) => inPane(q.x, opp)).map((q) => q.y + q.h).sort((a, b) => a - b);
      expect(ownYs).toEqual(oppYs);
    });
  });

  it("a miss flash is still drawn 300 ms in (its 400 ms window) while a hit flash is gone (200 ms)", () => {
    withRenderer((r) => {
      // slow the scroll so the elapsed-300 ms flash (150 px past the line at 0.5 px/ms,
      // past the height+40 cull) stays in view — the test pins the FADE window, not travel
      r.setPresentation!({ scrollSpeed: 0.1 });
      const states: NoteState[] = ["pending", "pending"];
      const opp = paneLayout(VIEWPORT_W, "opp");
      // the flash travels with its target; its center is noteY's mirrored y
      const flashAt300 = () => {
        const fy = noteY(1000, 1300, r.hitLineYPx, 0.1, false, 0);
        return r.solidQuads.find((q) => inPane(q.x, opp) && near(q.h, NOTE_H) && near(q.y + q.h / 2, fy));
      };
      const missFlash: OppFlashEntry[] = [{ noteId: 0, kind: "tap", atMs: 1000, miss: true }];
      r.renderDual!(1300, states, states, missFlash); // 300 ms into a 400 ms miss window
      expect(flashAt300()).toBeDefined(); // alpha ~0.25 — still visible
      const hitFlash: OppFlashEntry[] = [{ noteId: 0, kind: "tap", atMs: 1000, miss: false }];
      r.renderDual!(1300, states, states, hitFlash); // 300 ms into a 200 ms hit window
      expect(flashAt300()).toBeUndefined(); // alpha 0 — not drawn
    });
  });

  it("draws the opponent's flash at its chart target time, in the opp pane", () => {
    withRenderer((r) => {
      const states: NoteState[] = ["pending", "pending"];
      const opp = paneLayout(VIEWPORT_W, "opp");
      const oppBodies = () => r.solidQuads.filter((q) => near(q.h, NOTE_H) && inPane(q.x, opp));
      r.renderDual!(1000, states, states, []);
      const baseline = oppBodies().length; // the two pending note bodies
      const flashes: OppFlashEntry[] = [{ noteId: 0, kind: "tap", atMs: 1000, miss: false }];
      r.renderDual!(1000, states, states, flashes); // the flash is due NOW → centred on the hit line
      const drawn = oppBodies();
      expect(drawn).toHaveLength(baseline + 1);
      // the flash body is the one centred on the judgement line (note bodies are edge-anchored)
      const flash = drawn.find((q) => near(q.y + q.h / 2, r.hitLineYPx));
      expect(flash).toBeDefined();
    });
  });

  it("draws lanes, receptors and ONE hit line per pane", () => {
    withRenderer((r) => {
      const states: NoteState[] = ["pending", "pending"];
      r.renderDual!(0, states, states, []);
      const quads = r.solidQuads;
      expect(quads.filter((q) => near(q.h, HIT_LINE_H))).toHaveLength(2);
      expect(quads.filter((q) => near(q.h, RECEPTOR_H))).toHaveLength(8);
      expect(r.panesDrawnLastFrame).toBe(2); // the e2e gate's proof that the dual path ran
    });
  });
});

describe("solo render() is unchanged (the ?room= branch is the only new path)", () => {
  it("still draws ONE centred highway with one hit line and four receptors", () => {
    withRenderer((r) => {
      r.render(0, ["pending", "pending"]);
      const quads = r.solidQuads;
      expect(quads.filter((q) => near(q.h, HIT_LINE_H))).toHaveLength(1);
      expect(quads.filter((q) => near(q.h, RECEPTOR_H))).toHaveLength(4);
      // the solo highway is the W1-W3 geometry: min(480, 40% of width), centred
      const highwayW = Math.min(480, VIEWPORT_W * 0.4);
      const line = quads.find((q) => near(q.h, HIT_LINE_H))!;
      expect(line.w).toBeCloseTo(highwayW, 6);
      expect(line.x).toBeCloseTo((VIEWPORT_W - highwayW) / 2, 6);
      // the e2e gate reads THIS counter to prove the dual path ran — pin both values here
      expect(r.panesDrawnLastFrame).toBe(1);
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
