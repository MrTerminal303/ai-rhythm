import { describe, expect, it } from "vitest";
import { dualLaneLayout, soloLaneLayout, usesMobilePlayLayout } from "./play-layout.js";

describe("mobile playfield geometry", () => {
  it.each([320, 390, 760])("uses one wide, centered solo geometry at %i px", (width) => {
    expect(usesMobilePlayLayout(width, false)).toBe(true);
    const layout = soloLaneLayout(width, true);
    expect(layout.width).toBeCloseTo(width * 0.88);
    expect(layout.laneWidth).toBeCloseTo(width * 0.22);
    expect(layout.x).toBeCloseTo((width - layout.width) / 2);
    expect(layout.x + layout.width).toBeCloseTo(width - layout.x);
  });

  it("uses the mobile layout on a coarse-pointer tablet up to 900 px", () => {
    expect(usesMobilePlayLayout(768, true)).toBe(true);
    expect(usesMobilePlayLayout(900, true)).toBe(true);
    expect(usesMobilePlayLayout(901, true)).toBe(false);
    expect(usesMobilePlayLayout(800, false)).toBe(false);
  });

  it("keeps desktop geometry on a non-touch desktop viewport", () => {
    expect(usesMobilePlayLayout(1280, false)).toBe(false);
    const layout = soloLaneLayout(1280, false);
    expect(layout.width).toBe(480);
    expect(layout.laneWidth).toBe(120);
  });

  it.each([320, 390, 768])("centers both duel panes and keeps four equal lanes at %i px", (width) => {
    const layout = dualLaneLayout(width, true);
    expect(layout.opponent.x).toBeGreaterThanOrEqual(0);
    expect(layout.own.x).toBeGreaterThan(layout.opponent.x);
    expect(layout.opponent.width).toBeCloseTo(width * 0.42);
    expect(layout.own.width).toBeCloseTo(width * 0.42);
    expect(layout.opponent.laneWidth).toBeCloseTo(width * 0.105);
    expect(layout.own.x + layout.own.width).toBeCloseTo(width - layout.opponent.x);
    expect(layout.own.x - (layout.opponent.x + layout.opponent.width)).toBeCloseTo(width * 0.06);
  });
});
