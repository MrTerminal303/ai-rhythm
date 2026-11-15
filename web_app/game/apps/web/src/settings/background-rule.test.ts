// @vitest-environment jsdom
// W5 T16 — the BackgroundRule contract: the default, the clamp, and the
// permissive read (a malformed envelope value degrades to the default, never
// throws). The rule is PRESENTATION only (C10) — it must never reach the
// input path, and the dim clamp keeps a bad value out of the opacity math.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BACKGROUND_RULE, normalizeBackgroundRule } from "./background-rule.js";
import { DEFAULT_SETTINGS, SETTINGS_KEY, getSetting, setSetting } from "./settings.js";

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  localStorage.clear();
});

describe("BackgroundRule — defaults", () => {
  it("ships the documented default (grid / half-dimmed / drifting)", () => {
    expect(DEFAULT_BACKGROUND_RULE).toEqual({ style: "grid", dim: 50, motion: true });
    expect(DEFAULT_SETTINGS.backgroundRule).toEqual(DEFAULT_BACKGROUND_RULE);
  });

  it("the envelope round-trips the rule through setSetting/getSetting", () => {
    expect(getSetting("backgroundRule")).toEqual(DEFAULT_BACKGROUND_RULE);
    setSetting("backgroundRule", { style: "art", dim: 20, motion: false });
    expect(getSetting("backgroundRule")).toEqual({ style: "art", dim: 20, motion: false });
    // Persisted as an envelope (the same shape as every other key).
    const doc = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    expect(doc.backgroundRule.value).toEqual({ style: "art", dim: 20, motion: false });
  });
});

describe("normalizeBackgroundRule — the permissive read", () => {
  it("a null/absent value degrades to the default", () => {
    expect(normalizeBackgroundRule(undefined)).toEqual(DEFAULT_BACKGROUND_RULE);
    expect(normalizeBackgroundRule(null)).toEqual(DEFAULT_BACKGROUND_RULE);
  });

  it("clamps dim into 0–100", () => {
    expect(normalizeBackgroundRule({ style: "grid", dim: -5, motion: true }).dim).toBe(0);
    expect(normalizeBackgroundRule({ style: "grid", dim: 500, motion: true }).dim).toBe(100);
    expect(normalizeBackgroundRule({ style: "grid", dim: Number.NaN, motion: true }).dim).toBe(
      DEFAULT_BACKGROUND_RULE.dim,
    );
  });

  it("rejects an unknown style and a non-boolean motion", () => {
    expect(normalizeBackgroundRule({ style: "photo", dim: 50, motion: true }).style).toBe(
      DEFAULT_BACKGROUND_RULE.style,
    );
    expect(normalizeBackgroundRule({ style: "grid", dim: 50, motion: "yes" }).motion).toBe(
      DEFAULT_BACKGROUND_RULE.motion,
    );
  });

  it("the wire shape the DO pins (set_presentation_settings) is exactly this", () => {
    // P1-2: each player's own pane uses their OWN rule; the frame carries
    // style/dim/motion only.
    expect(Object.keys(DEFAULT_BACKGROUND_RULE).sort()).toEqual(["dim", "motion", "style"]);
  });
});
