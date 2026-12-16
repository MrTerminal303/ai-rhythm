// @vitest-environment jsdom
// Item 2 — dimVisibility01() RED test: dim=100 must mean DIMMEST (visibility 0),
// not brightest (the pre-fix dim01() returned dim/100).
import { describe, expect, it, vi } from "vitest";

vi.mock("../settings/settings.js", () => ({
  getSetting: () => ({ style: "grid", dim: 100, motion: false }),
}));
vi.mock("../settings/background-rule.js", () => ({
  normalizeBackgroundRule: (rule: { style: string; dim: number; motion: boolean }) => rule,
}));

import { dimVisibility01 } from "./pixi-ambient-stage.js";

describe("dimVisibility01 — the dim rule's visibility multiplier", () => {
  it("dim=100 → dimmest → 0 (the spec's inversion)", () => {
    expect(dimVisibility01({ style: "grid", dim: 100, motion: false })).toBe(0);
  });
  it("dim=50 → half-dimmed → 0.5", () => {
    expect(dimVisibility01({ style: "grid", dim: 50, motion: false })).toBe(0.5);
  });
  it("dim=0 → undimmed → 1", () => {
    expect(dimVisibility01({ style: "grid", dim: 0, motion: false })).toBe(1);
  });
  it("clamps the out-of-range dim", () => {
    expect(dimVisibility01({ style: "grid", dim: -5, motion: false })).toBe(1);
    expect(dimVisibility01({ style: "grid", dim: 140, motion: false })).toBe(0);
  });
});
