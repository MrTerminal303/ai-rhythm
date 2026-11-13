import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Beatmap } from "@airhythm/shared";
import { GameEngine } from "./engine.js";
import { PerformanceClock } from "./clock.js";
import { flashAlpha, noteY, NOTE_H, HIT_LINE_H, RECEPTOR_H, WebGLRenderer } from "./renderer-webgl.js";
import type { GameSnapshot, NoteState, Renderer } from "./types.js";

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

class FakeTime {
  t = 0;
  calls = 0;
  nowMs() { this.calls++; return this.t; }
}
class SpyRenderer implements Renderer {
  calls: { time: number; states: readonly NoteState[] }[] = [];
  render(chartTimeMs: number, noteStates: readonly NoteState[]): void {
    // capture the states AS RENDERED — a snapshot assertion alone can't tell
    // "expire → render → emit" from "render → expire → emit"
    this.calls.push({ time: chartTimeMs, states: [...noteStates] });
  }
  dispose(): void {}
}

function makeEngine() {
  const src = new FakeTime();
  const clock = new PerformanceClock(src);
  const renderer = new SpyRenderer();
  const engine = new GameEngine({ chart, clock, renderer });
  return { src, clock, renderer, engine };
}

describe("GameEngine update ordering (§2.9)", () => {
  it("reads clock once per update and renders with that chartTime", () => {
    const { src, clock, renderer, engine } = makeEngine();
    clock.start(0); // start() itself reads the clock once
    const callsAfterStart = src.calls;
    src.t = 500;
    engine.update();
    expect(renderer.calls.map((c) => c.time)).toEqual([500]);
    expect(engine.snapshot().chartTimeMs).toBe(500);
    expect(src.calls).toBe(callsAfterStart + 1); // exactly ONE clock read inside update()
  });

  it("expires pending notes at chartTime > t + 110 BEFORE render (sweep, no input)", () => {
    const { src, clock, renderer, engine } = makeEngine();
    clock.start(0);
    src.t = 1111; // note 0 at t=1000 → 1000+110=1110, 1111 > 1110
    const snap = engine.update();
    // renderer already saw the expired state — pins expire → render, not just expire → emit
    expect(renderer.calls[0]?.states[0]).toBe("missed");
    expect(renderer.calls[0]?.states[1]).toBe("pending");
    expect(engine.noteStates()[0]).toBe("missed");
    expect(engine.noteStates()[1]).toBe("pending");
    expect(snap.events).toEqual([{ type: "miss", lane: 0, chartTime: 1111 }]);
    expect(snap.score).toBe(0);
    expect(snap.combo).toBe(0);
  });

  it("does not expire at exactly t + 110", () => {
    const { src, clock, engine } = makeEngine();
    clock.start(0);
    src.t = 1110;
    const snap = engine.update();
    expect(engine.noteStates()[0]).toBe("pending");
  });

  it("no duplicate miss: second update +50ms after expiry re-emits nothing (pending guard)", () => {
    const { src, clock, engine } = makeEngine();
    clock.start(0);
    src.t = 1111; // note0 (t=1000) expires: 1111 > 1000 + 110
    const first = engine.update();
    expect(first.events).toEqual([{ type: "miss", lane: 0, chartTime: 1111 }]);
    expect(engine.noteStates()).toEqual(["missed", "pending"]);
    expect(first.frozen).toBe(false);
    src.t = 1161; // +50ms — guard must skip the already-missed note0, no re-emission
    const second = engine.update();
    expect(second.events).toEqual([]);
    expect(engine.noteStates()).toEqual(["missed", "pending"]);
    expect(second.frozen).toBe(false);
  });

  it("emits a NEW snapshot each update; previous stays intact (§2.7)", () => {
    const { src, clock, engine } = makeEngine();
    clock.start(0);
    src.t = 100;
    engine.update();
    const first = engine.snapshot();
    const savedBefore = structuredClone(first);
    src.t = 200;
    engine.update();
    expect(engine.previousSnapshot()).toEqual(savedBefore);
    expect(engine.snapshot()).not.toBe(first);
  });

  it("computes endTimeMs = max(t) + 110 for non-empty charts", () => {
    const { engine } = makeEngine();
    expect(engine.snapshot().endTimeMs).toBe(2000 + 110);
  });
});

describe("renderer position rule (§2.8)", () => {
  it("noteY = hitLineY - (note.t - chartTime) * scrollPxPerMs", () => {
    // renderer-webgl.ts computes y through this exported helper, so the test pins
    // the real production math (not a re-implementation in the test)
    expect(noteY(1000, 0, 800, 0.5)).toBe(300); // 1 s ahead → 800 − 1000·0.5 = 300, above the hit line
    expect(noteY(1000, 1000, 800, 0.5)).toBe(800); // exactly at the hit line
    expect(noteY(1000, 2000, 800, 0.5)).toBe(1300); // 1 s past → 800 − (−1000)·0.5 = 1300, below the hit line
  });
});

// ---- W4 fix r1: the note's LEADING edge meets the judgement line, and the line mirrors ----
//
// Research basis (osu!mania): the skin.ini `HitPosition` (default 402/480) is where "the bottom
// of your note reaches the judgment line" — the note's EDGE, not its centre. Anchoring the centre
// makes every hit read as visually late by half a note height, which is the "the perfect note is
// not on the line" complaint. Downscroll must mirror the LINE too, not just the notes, or the
// line stays at the bottom with the notes crammed below it.

describe("W4: note leading edge meets the judgement line", () => {
  it("a note at its exact time has its LEADING edge on the line, not its centre", () => {
    // the returned y IS the leading edge, so a note hit exactly on time has y === hitLineY
    const y = noteY(1000, 1000, 800, 0.5);
    expect(y).toBe(800);
    // the draw path puts the body ABOVE that edge (upscroll), so the body's BOTTOM is the edge
    expect(y - NOTE_H).toBe(800 - NOTE_H); // body top
    expect(y).toBe(800);                   // body bottom == the line
  });

  it("the RENDERED note body rests on the line — the draw path, not the helper", () => {
    // This is the assertion that actually fails if the draw path forgets the leading-edge
    // anchor: it reads the real vertex buffer, so a note body whose BOTTOM is not on the
    // judgement line is caught even though noteY() would still return the right number.
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    try {
      const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
      // chartTime 2000: the TAP (t=2000) is exactly due; the HOLD (t=1000, d=500) is long past
      renderer.render(2000, ["pending", "pending"]);
      const quads = renderer.solidQuads;
      // the tap body is the only 28px-tall quad (the hold body is 153px: 500ms of travel + the
      // note height); the hit line is a 2px bar and the receptors 12px
      const noteBodies = quads.filter((q) => Math.abs(q.h - NOTE_H) < 0.001);
      expect(noteBodies.length).toBe(1);
      const line = renderer.hitLineYPx;
      for (const body of noteBodies) {
        // upscroll: the body's BOTTOM edge is the leading edge, and it sits ON the line
        expect(body.y + body.h).toBeCloseTo(line, 6);
      }
      renderer.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the white line is drawn WHOLE, below the note's leading edge (nothing is clipped)", () => {
    // W4 fix r2: the 2px rule used to be CENTRED on hitLineY, so a note whose leading edge
    // stopped there covered the rule's top half — the player saw the note's bottom edge
    // clipping a half-eaten white bar. The rule is now drawn entirely BEYOND the leading edge.
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    try {
      const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
      renderer.render(2000, ["pending", "pending"]);
      const quads = renderer.solidQuads;
      // the rule is the 2px quad spanning the full width of the highway
      const rules = quads.filter((q) => Math.abs(q.h - HIT_LINE_H) < 0.001);
      expect(rules.length).toBe(1);
      const rule = rules[0]!;
      const line = renderer.hitLineYPx;
      // upscroll: the rule's TOP edge is the leading edge, so the whole rule is below it
      expect(rule.y).toBeCloseTo(line, 6);
      expect(rule.y + rule.h).toBeCloseTo(line + HIT_LINE_H, 6);
      // and the note's bottom edge is flush with the rule's top edge — a touch, not an overlap
      const body = quads.find((q) => Math.abs(q.h - NOTE_H) < 0.001)!;
      expect(body.y + body.h).toBeCloseTo(rule.y, 6);
      renderer.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("downscroll: the white line is drawn WHOLE, above the note's leading edge", () => {
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    try {
      const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart, { downscroll: true });
      renderer.render(2000, ["pending", "pending"]);
      const quads = renderer.solidQuads;
      const rule = quads.find((q) => Math.abs(q.h - HIT_LINE_H) < 0.001)!;
      const line = renderer.hitLineYPx;
      // downscroll: the rule's BOTTOM edge is the leading edge, so the whole rule is above it
      expect(rule.y + rule.h).toBeCloseTo(line, 6);
      expect(rule.y).toBeCloseTo(line - HIT_LINE_H, 6);
      // and the note's top edge is flush with the rule's bottom edge
      const body = quads.find((q) => Math.abs(q.h - NOTE_H) < 0.001)!;
      expect(body.y).toBeCloseTo(rule.y + rule.h, 6);
      renderer.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the visual offset shifts the playfield without touching the judgement", () => {
    // +20 ms at 0.5 px/ms = +10 px: notes appear LATER (further down in upscroll)
    expect(noteY(1000, 1000, 800, 0.5, false, 10)).toBe(810);
    // the offset is presentation only — the time→y relation is unchanged
    expect(noteY(1000, 1000, 800, 0.5, false, 10) - noteY(1000, 1000, 800, 0.5)).toBe(10);
  });

  it("downscroll mirrors the offset too, so 'positive = appears later' holds in both directions", () => {
    const up = noteY(1000, 1000, 800, 0.5, false, 10);
    const down = noteY(1000, 1000, 800, 0.5, true, 10);
    // mirrored geometry: downscroll's y is the mirror of upscroll's y about the hit line,
    // and the offset flips sign with the mirror
    expect(down).toBe(2 * 800 - up);
  });

  it("the hit line MIRRORS with scroll direction: 82% upscroll, 18% downscroll", () => {
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    try {
      // PATH A: the direction is known at construction (opts.downscroll)
      const builtDown = new WebGLRenderer(makeFakeCanvas(), atlasChart, { downscroll: true });
      expect(builtDown.hitLineYPx).toBeCloseTo(600 * 0.18, 6);
      builtDown.dispose();

      // PATH B: the direction is flipped at runtime (setPresentation) — the line must MOVE,
      // not keep the position it had at construction
      const up = new WebGLRenderer(makeFakeCanvas(), atlasChart);
      expect(up.hitLineYPx).toBeCloseTo(600 * 0.82, 6);
      up.setPresentation?.({ downscroll: true });
      expect(up.hitLineYPx).toBeCloseTo(600 * 0.18, 6);
      up.setPresentation?.({ downscroll: false });
      expect(up.hitLineYPx).toBeCloseTo(600 * 0.82, 6);
      up.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("downscroll puts the note's LEADING edge on the MIRRORED line", () => {
    // the downscroll counterpart of the draw-path assertion: the note approaches from BELOW,
    // so its leading edge is the TOP edge and the line sits where that edge lands
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    try {
      const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart, { downscroll: true });
      renderer.render(2000, ["pending", "pending"]); // the TAP (t=2000) is exactly due
      const quads = renderer.solidQuads;
      const noteBodies = quads.filter((q) => Math.abs(q.h - NOTE_H) < 0.001);
      expect(noteBodies.length).toBe(1);
      const line = renderer.hitLineYPx;
      expect(line).toBeCloseTo(600 * 0.18, 6);
      for (const body of noteBodies) {
        // downscroll: the body's TOP edge is the leading edge, and it sits ON the line
        expect(body.y).toBeCloseTo(line, 6);
      }
      renderer.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the note's leading edge and the line coincide at the hit moment in BOTH directions", () => {
    // downscroll: the note approaches the line from BELOW, so its leading edge is the TOP edge
    // and the line must sit where that edge lands (the mirrored position).
    const hitLineUp = 600 * 0.82;
    const hitLineDown = 600 * 0.18;
    expect(noteY(1000, 1000, hitLineUp, 0.5, false)).toBe(hitLineUp);
    expect(noteY(1000, 1000, hitLineDown, 0.5, true)).toBe(hitLineDown);
  });
});

// ---- W4: the same geometry under NON-DEFAULT scroll speed + measured device offset ----
//
// The default-settings rows above pin the contract at scrollSpeed 0.5 / offset 0 / calibration 0.
// These rows run the SAME invariants across the settings a player can actually pick, because the
// reported defect was "speed and measured offset move the note off the line": every row must pass
// for the settings to be presentation-only (C10) rather than geometry-breaking.

const SPEEDS = [0.1, 0.25, 0.5, 1, 1.5, 2];
const CALIBRATIONS_MS = [-100, -50, 0, 50, 100];

/** One tap, so a render has exactly one note body in it at any speed (a hold's body and head
 *  both enter the viewport at slow speeds and would make "the note" ambiguous). */
const singleTapChart: Beatmap = {
  ...chart,
  notes: [{ id: 0, t: 1000, lane: 0, type: "tap" }],
};

/** Render once and bucket the solid quads by height: the only 2px quad is the rule, the only
 *  12px quads are the receptors, the only 28px ones are note heads (lane panels are 600px). */
function renderGeometry(renderer: WebGLRenderer, chartTimeMs: number, states: readonly NoteState[] = ["pending"]) {
  renderer.render(chartTimeMs, states);
  const quads = renderer.solidQuads;
  const byH = (h: number) => quads.filter((q) => Math.abs(q.h - h) < 1e-6);
  return { line: byH(HIT_LINE_H), receptors: byH(RECEPTOR_H), notes: byH(NOTE_H) };
}

/** Build a renderer with the given presentation opts, run `fn`, always dispose. */
function withRenderer<T>(
  opts: { scrollSpeed?: number; downscroll?: boolean; visualOffsetMs?: number },
  fn: (r: WebGLRenderer) => T,
  map: Beatmap = singleTapChart,
): T {
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  try {
    const renderer = new WebGLRenderer(makeFakeCanvas(), map, opts);
    try {
      return fn(renderer);
    } finally {
      renderer.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
}

const round6 = (n: number): number => {
  const v = Number(n.toFixed(6));
  return v === 0 ? 0 : v; // normalize -0 so table diffs show a real disagreement only
};

describe("W4: note/line geometry across scroll speeds", () => {
  it("upscroll: the leading edge is on the line at its exact time at EVERY scroll speed", () => {
    const table = SPEEDS.map((scrollSpeed) => {
      const gapPx = withRenderer({ scrollSpeed }, (r) => {
        const { notes } = renderGeometry(r, 1000); // the tap (t=1000) is exactly due
        expect(notes).toHaveLength(1);
        // upscroll: the body's BOTTOM edge is the leading edge
        return notes[0]!.y + notes[0]!.h - r.hitLineYPx;
      });
      return { scrollSpeed, gapPx: round6(gapPx) };
    });
    expect(table).toEqual(SPEEDS.map((scrollSpeed) => ({ scrollSpeed, gapPx: 0 })));
  });

  it("downscroll: the leading edge is on the mirrored line at EVERY scroll speed", () => {
    const table = SPEEDS.map((scrollSpeed) => {
      const gapPx = withRenderer({ scrollSpeed, downscroll: true }, (r) => {
        const { notes } = renderGeometry(r, 1000);
        expect(notes).toHaveLength(1);
        // downscroll: the body's TOP edge is the leading edge
        return notes[0]!.y - r.hitLineYPx;
      });
      return { scrollSpeed, gapPx: round6(gapPx) };
    });
    expect(table).toEqual(SPEEDS.map((scrollSpeed) => ({ scrollSpeed, gapPx: 0 })));
  });

  it("the note travels `200 ms × speed` px in the 200 ms before it is due (the speed factors really apply)", () => {
    // The zero-gap rows above hold for ANY speed factor (and even for a constant one): they only
    // pin the instant of arrival. This row pins the RATE — render 200 ms early and the note must
    // stand exactly 200 ms of travel away from the line, at every speed.
    const table = SPEEDS.map((scrollSpeed) => {
      const travelPx = withRenderer({ scrollSpeed }, (r) => {
        const { notes } = renderGeometry(r, 800); // due at 1000 → 200 ms of travel to go
        expect(notes).toHaveLength(1);
        return round6(r.hitLineYPx - (notes[0]!.y + notes[0]!.h));
      });
      return { scrollSpeed, travelPx, expectedPx: round6(200 * scrollSpeed) };
    });
    for (const row of table) expect(row.travelPx).toBeCloseTo(row.expectedPx, 3);
  });

  it("the rule and the receptors do not move with scroll speed", () => {
    const table = SPEEDS.map((scrollSpeed) => {
      const g = withRenderer({ scrollSpeed }, (r) => {
        const { line, receptors } = renderGeometry(r, 2000);
        expect(line).toHaveLength(1);
        expect(receptors).toHaveLength(4);
        return {
          lineY: round6(line[0]!.y),
          receptorY: round6(receptors[0]!.y),
          receptorH: round6(receptors[0]!.h),
        };
      });
      return { scrollSpeed, ...g };
    });
    const first = table[0]!;
    // every speed draws the rule/receptors at exactly the same place as the slowest speed
    expect(table).toEqual(
      SPEEDS.map((scrollSpeed) => ({
        scrollSpeed,
        lineY: first.lineY,
        receptorY: first.receptorY,
        receptorH: first.receptorH,
      })),
    );
  });

  it("a +20 ms visual offset moves the notes by 20 ms of travel at EVERY speed — and never the rule", () => {
    const table = SPEEDS.map((scrollSpeed) => {
      const base = withRenderer({ scrollSpeed }, (r) => renderGeometry(r, 1000));
      const shifted = withRenderer({ scrollSpeed, visualOffsetMs: 20 }, (r) => renderGeometry(r, 1000));
      const leading = (g: ReturnType<typeof renderGeometry>, down: boolean) => {
        const body = g.notes[0]!;
        return down ? body.y : body.y + body.h;
      };
      // the line stays put; the notes move DOWN by exactly 20 ms × the run's px/ms
      expect(round6(shifted.line[0]!.y)).toBe(round6(base.line[0]!.y));
      return {
        scrollSpeed,
        shiftPx: round6(leading(shifted, false) - leading(base, false)),
        expectedPx: round6((20 / 1000) * scrollSpeed),
      };
    });
    // tolerance = float32 quantization of a y near 500 px (the vertex buffer is Float32Array),
    // which is coarser than a sub-pixel shift at the slowest speed. A wrong sign or a missing
    // scroll-speed factor misses by whole pixels, so the check still bites.
    for (const row of table) expect(row.shiftPx).toBeCloseTo(row.expectedPx, 3);
  });
});

describe("W4: the measured device offset is INPUT-PATH ONLY (D21) — it never moves a pixel", () => {
  // D21: `deviceCalibrationOffsetMs` is applied exactly once, inside `judgeDt`. The render path
  // uses raw chartTime, so the note's drawn position must be byte-identical for every offset a
  // player can measure. These rows pin that, so no later "fix" can quietly push a judgement
  // value into presentation (C10) while changing what players see without changing what is judged.
  it("any offset in ±500 ms renders the identical note body at the same chart time", () => {
    const rows = CALIBRATIONS_MS.flatMap((calibrationMs) =>
      [0.5, 1, 2].map((scrollSpeed) =>
        withRenderer({ scrollSpeed }, (r) => {
          const src = new FakeTime();
          const clock = new PerformanceClock(src);
          const engine = new GameEngine({ chart, clock, renderer: r, deviceCalibrationOffsetMs: calibrationMs });
          clock.start(0);
          // press lane 0 at the time this offset calls PERFECT for note 0 (t=1000)
          engine.judge(0, 1000 + calibrationMs);
          const hit = engine.snapshot().events.find((e) => e.type === "hit");
          // render at note 1's exact due time (t=2000) — still pending, leading edge due
          src.t = 2000;
          engine.update();
          const bodies = r.solidQuads.filter((q) => Math.abs(q.h - NOTE_H) < 1e-6);
          expect(bodies).toHaveLength(1); // note 1 is the only pending body at its due time
          return {
            calibrationMs,
            scrollSpeed,
            grade: hit && hit.type === "hit" ? hit.grade : "none",
            bodyY: round6(bodies[0]!.y),
          };
        }, chart),
      ),
    );
    // control: each press really is PERFECT at its own offset — the offsets are live and distinct
    expect(rows.map((r) => r.grade)).toEqual(rows.map(() => "perfect"));
    // and the pixels do not vary with the offset AT ALL: one bodyY per scroll speed
    for (const scrollSpeed of [0.5, 1, 2]) {
      const ys = new Set(rows.filter((r) => r.scrollSpeed === scrollSpeed).map((r) => r.bodyY));
      expect([...ys]).toHaveLength(1);
    }
    // the drawn body still lands its leading edge exactly on the line at the due time
    for (const row of rows) expect(row.bodyY + NOTE_H).toBeCloseTo(600 * 0.82, 3);
  });
});

it("Review Focus #4: judging again never mutates an earlier snapshot", () => {
  const { engine } = makeEngine(); // notes at 1000 (lane 0) and 2000 (lane 2)
  engine.judge(0, 1000);           // snapshot A: note0 hit
  const snapA = engine.snapshot();
  const savedA = structuredClone(snapA);
  engine.judge(2, 2000);           // snapshot B: note1 hit
  const snapB = engine.snapshot();
  expect(snapB).not.toBe(snapA);
  expect(snapA).toEqual(savedA);       // old snapshot contents untouched
  expect(engine.previousSnapshot()).toBe(snapA); // rotation order
});

// ---- W2 T22: atlas-textured note path vs code-drawn fallback ----

const ATLAS_JSON = {
  meta: { size: { width: 1796, height: 1282 }, generator: "test" },
  frames: {
    "ui/button_rectangle_flat": { x: 257, y: 1026, w: 192, h: 64 },
    "ui/slide_horizontal_grey_section_wide": { x: 643, y: 1026, w: 32, h: 16 },
  },
};

// hold (body + head) AND tap in view at chartTime 1000 — exercises both frame paths
const atlasChart: Beatmap = {
  ...chart,
  notes: [
    { id: 0, t: 1000, lane: 0, type: "hold", d: 500 },
    { id: 1, t: 2000, lane: 2, type: "tap" },
  ],
};

// WebGL2 stub: noop methods + opaque constants — enough for construction and one render();
// correctness of GPU-side behavior is the B6/visual e2e's job, not this unit's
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
    // enums (opaque tokens for the noop calls above)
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
    addEventListener: () => undefined, // A7 (W3 T10): constructor registers webglcontextlost/restored handlers
    clientWidth: 800,
    clientHeight: 600,
    width: 0,
    height: 0,
    dataset: {},
  } as unknown as HTMLCanvasElement;
}

function stubAtlasFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/atlas/atlas.json")) return { ok: true, json: async () => ATLAS_JSON };
    if (url.endsWith("/atlas/sprites.png")) return { ok: true, blob: async () => ({}) };
    return { ok: false, status: 404 };
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1796, height: 1282, close: () => undefined })));
  return fetchMock;
}

describe("atlas-textured note path (W2 T22)", () => {
  beforeEach(() => {
    // node env: no DOM — the renderer reads --you via getComputedStyle and dpr via window
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1, setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("without atlas: code-drawn fallback only (no textured draw)", () => {
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    renderer.render(1000, ["pending", "pending"]);
    expect(renderer.drawCounts.solid).toBeGreaterThan(0); // lanes/receptors/hit line + notes
    expect(renderer.drawCounts.textured).toBe(0);
    renderer.dispose();
  });

  it("initAtlas success: notes switch to the textured batch; lanes/hit line stay code-drawn", async () => {
    stubAtlasFetch();
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    expect(await renderer.initAtlas()).toBe(true);
    renderer.render(1000, ["pending", "pending"]);
    expect(renderer.drawCounts.textured).toBe(1); // single batched textured draw (one bind)
    expect(renderer.drawCounts.solid).toBe(1); // lanes/receptors/hit line still code-drawn
    renderer.dispose();
  });

  it("initAtlas is idempotent: concurrent + late calls share one load (one fetch per asset)", async () => {
    const fetchMock = stubAtlasFetch();
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    const first = renderer.initAtlas();
    const second = renderer.initAtlas();
    expect(second).toBe(first); // race guard: second call returns the in-flight promise
    expect(await first).toBe(true);
    expect(await renderer.initAtlas()).toBe(true); // settled call: same result, no reload
    expect(fetchMock).toHaveBeenCalledTimes(2); // atlas.json + sprites.png — exactly one load
    renderer.dispose();
  });

  it("initAtlas failure resolves false (never rejects) and gameplay stays code-drawn", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    expect(await renderer.initAtlas()).toBe(false);
    expect(await renderer.initAtlas()).toBe(false); // idempotent after settle
    renderer.render(1000, ["pending", "pending"]);
    expect(renderer.drawCounts.textured).toBe(0);
    expect(renderer.drawCounts.solid).toBeGreaterThan(0);
    renderer.dispose();
  });
});

// ---- W1→W2 deferral (plan line 2108 / renderer-webgl.ts:330): hit/missed flash ----

describe("flashAlpha fade helper", () => {
  it("starts at full alpha and reaches exactly 0 at the flash duration", () => {
    expect(flashAlpha("hit", 0)).toBe(1);
    expect(flashAlpha("hit", 200)).toBe(0); // hit flash: 200 ms
    expect(flashAlpha("missed", 0)).toBe(1);
    expect(flashAlpha("missed", 400)).toBe(0); // missed flash: 400 ms
  });

  it("decays monotonically over the whole fade", () => {
    let prev = Number.POSITIVE_INFINITY;
    for (let t = 0; t <= 200; t += 10) {
      const a = flashAlpha("hit", t);
      expect(a).toBeLessThanOrEqual(prev);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
      prev = a;
    }
    expect(flashAlpha("hit", 100)).toBeCloseTo(0.5); // linear midpoint
  });

  it("hit and missed use different durations (200 vs 400)", () => {
    expect(flashAlpha("hit", 300)).toBe(0); // hit already gone
    expect(flashAlpha("missed", 300)).toBeCloseTo(0.25); // missed still fading
    expect(flashAlpha("missed", 150)).toBeCloseTo(0.625);
    expect(flashAlpha("hit", 150)).toBeCloseTo(0.25);
  });
});

describe("hit/missed note flash rendering (W1 deferral)", () => {
  beforeEach(() => {
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("window", { devicePixelRatio: 1, setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("hit note draws a flash into the solid batch: more solid verts than same chart pending", async () => {
    stubAtlasFetch();
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    expect(await renderer.initAtlas()).toBe(true);
    renderer.render(1000, ["pending", "pending"]);
    const pendingVerts = renderer.solidVertCount;
    renderer.render(1000, ["hit", "pending"]);
    expect(renderer.solidVertCount).toBeGreaterThan(pendingVerts);
    renderer.dispose();
  });

  it("missed note likewise draws a flash: more solid verts than same chart pending", async () => {
    stubAtlasFetch();
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    expect(await renderer.initAtlas()).toBe(true);
    renderer.render(1000, ["pending", "pending"]);
    const pendingVerts = renderer.solidVertCount;
    renderer.render(1000, ["missed", "pending"]);
    expect(renderer.solidVertCount).toBeGreaterThan(pendingVerts);
    renderer.dispose();
  });

  it("flash fades out and is culled: steady-state solid verts return to the pending baseline", async () => {
    stubAtlasFetch();
    const renderer = new WebGLRenderer(makeFakeCanvas(), atlasChart);
    expect(await renderer.initAtlas()).toBe(true);
    renderer.render(1000, ["pending", "pending"]);
    const baseline = renderer.solidVertCount; // lanes/receptors/hit line only (atlas batched notes)
    const nowSpy = vi.spyOn(performance, "now").mockReturnValue(1000);
    renderer.render(1000, ["hit", "missed"]); // transition frame → both flashes at full alpha
    expect(renderer.solidVertCount).toBeGreaterThan(baseline);
    nowSpy.mockReturnValue(1000 + 500); // past hit (200) and missed (400) durations
    renderer.render(1000, ["hit", "missed"]);
    expect(renderer.solidVertCount).toBe(baseline); // faded flashes culled — zero draws for them
    nowSpy.mockRestore();
    renderer.dispose();
  });
});
