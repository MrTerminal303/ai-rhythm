// T33 — snap + timing math unit tests.
// RED: failing before implementation; GREEN after.
import { describe, expect, it } from "vitest";
import {
  type GridDivision,
  type SnapContext,
  gridLine,
  gridLinesInRange,
  gridSpacingMs,
  isOnGrid,
  snapToGrid,
} from "../engine/snap-time.js";

const ctx = (overrides: Partial<SnapContext> = {}): SnapContext => ({
  bpm: 120,
  meter: 4,
  offsetMs: 0,
  division: 4,
  ...overrides,
});

describe("snap grid — 1/1..1/16 divisions per measure", () => {
  it("1/2 at 120 bpm: measure 2000 ms, spacing 1000 ms", () => {
    expect(gridSpacingMs(ctx({ division: 2 }))).toBe(1000);
  });
  it("1/4 at 120 bpm: spacing 500 ms", () => {
    expect(gridSpacingMs(ctx({ division: 4 }))).toBe(500);
  });
  it("1/16 at 120 bpm: spacing 125 ms", () => {
    expect(gridSpacingMs(ctx({ division: 16 }))).toBe(125);
  });
  it("1/1 at 120 bpm: spacing 2000 ms", () => {
    expect(gridSpacingMs(ctx({ division: 1 }))).toBe(2000);
  });
  it("different bpm re-derives spacing: 60 bpm → 1/4 spacing 1000 ms", () => {
    expect(gridSpacingMs(ctx({ bpm: 60, division: 4 }))).toBe(1000);
  });
});

describe("snap — nearest grid line", () => {
  it("snaps t=0 to grid line 0", () => {
    expect(snapToGrid(ctx(), 0)).toBe(0);
  });
  it("snaps midway to nearest line", () => {
    expect(snapToGrid(ctx(), 120)).toBe(0);
    expect(snapToGrid(ctx(), 380)).toBe(500);
  });
  it("snaps exactly on a grid line to itself", () => {
    expect(snapToGrid(ctx(), 1000)).toBe(1000);
  });
  it("snaps at song end (near duration boundary)", () => {
    const c = ctx({ division: 4 });
    expect(snapToGrid(c, 20_000)).toBe(20_000);
  });
});

describe("offset editing shifts every grid line", () => {
  it("offset moves grid origin", () => {
    const c = ctx({ offsetMs: 300, division: 4 }); // spacing 500
    expect(gridLine(c, 0)).toBe(300);
    expect(gridLine(c, 1)).toBe(800);
    expect(gridLine(c, -1)).toBe(-200);
  });
  it("snap respects offset: t=500 → nearest line 300 (offset 300, spacing 500)", () => {
    const c = ctx({ offsetMs: 300, division: 4 }); // lines at ..., -200, 300, 800
    expect(snapToGrid(c, 500)).toBe(300);
  });
  it("snap after bpm change keeps offset origin", () => {
    const before = ctx({ bpm: 120, offsetMs: 100, division: 4 }); // spacing 500 → lines 100, 600, 1100
    const after = ctx({ bpm: 60, offsetMs: 100, division: 4 }); // spacing 1000 → lines 100, 1100
    expect(snapToGrid(before, 600)).toBe(600); // on grid line 600
    expect(snapToGrid(after, 500)).toBe(100); // lines at 100/1100 → nearest 100
  });
});

describe("boundary cases", () => {
  it("note at t=0 stays at 0", () => {
    expect(snapToGrid(ctx(), 0)).toBe(0);
    expect(isOnGrid(ctx(), 0)).toBe(true);
  });
  it("note exactly on a grid line returns itself", () => {
    const c = ctx({ division: 8 }); // spacing 250
    expect(snapToGrid(c, 750)).toBe(750);
    expect(isOnGrid(c, 750)).toBe(true);
  });
});

describe("deterministic half-grid tie-break", () => {
  it("exactly half a grid spacing snaps to the LATER grid line", () => {
    const c = ctx({ division: 4 }); // spacing 500; half = 250
    // t=250 is exactly between lines 0 and 500 → later line 500
    expect(snapToGrid(c, 250)).toBe(500);
    // t=750 between 500 and 1000 → later line 1000
    expect(snapToGrid(c, 750)).toBe(1000);
  });
  it("tie-break holds at negative times too (toward +∞)", () => {
    const c = ctx({ division: 4 }); // spacing 500
    expect(snapToGrid(c, -250)).toBe(0); // between -500 and 0 → later line 0
  });
  it("tie-break is documented and order-independent", () => {
    const c = ctx({ division: 4 });
    const a = snapToGrid(c, 250);
    const b = snapToGrid(c, 250);
    expect(a).toBe(b);
    expect(a).toBe(500);
  });
});

describe("grid lines in range", () => {
  it("lists lines ascending within [from, to]", () => {
    const c = ctx({ division: 4 }); // spacing 500
    expect(gridLinesInRange(c, 200, 1200)).toEqual([500, 1000]);
  });
  it("offset shifts the listed lines", () => {
    const c = ctx({ offsetMs: 100, division: 4 }); // spacing 500, lines 100,600,1100
    expect(gridLinesInRange(c, 0, 1200)).toEqual([100, 600, 1100]);
  });
});
