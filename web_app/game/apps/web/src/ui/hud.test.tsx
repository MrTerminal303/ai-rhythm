// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Hud } from "./hud.js";
import type { GameSnapshot } from "../engine/types.js";

// RTL auto-cleanup only registers when a global `afterEach` exists; vitest runs
// without `globals: true`, so DOM from earlier renders would leak into later tests
afterEach(cleanup);

const snap: GameSnapshot = {
  chartTimeMs: 1000,
  score: 123_456,
  combo: 7,
  accuracy: 0.95,
  frozen: false,
  endTimeMs: 60_000,
  events: [{ type: "hit", grade: "perfect", lane: 0, dt: 5, noteId: 3 }],
  maxCombo: 7,
  judgementCounts: { perfect: 1, great: 0, good: 0, miss: 0 },
};

describe("Hud (B4: engine event → HUD text)", () => {
  it("renders score, combo, accuracy, popup, key labels", () => {
    render(<Hud snapshot={snap} activeLanes={[]} />);
    expect(screen.getByText("123,456")).toBeTruthy();
    expect(screen.getByText(/COMBO 7/)).toBeTruthy();
    expect(screen.getByText("95.00%")).toBeTruthy();
    expect(screen.getByText("PERFECT")).toBeTruthy();
    for (const k of ["D", "F", "J", "K"]) expect(screen.getByText(k)).toBeTruthy();
  });

  it("miss event renders MISS popup, combo 0 shown", () => {
    render(
      <Hud
        snapshot={{ ...snap, combo: 0, events: [{ type: "miss", lane: 2, chartTime: 900 }] }}
        activeLanes={[]}
      />,
    );
    expect(screen.getByText("MISS")).toBeTruthy();
    expect(screen.getByText(/COMBO 0/)).toBeTruthy();
  });

  it("null snapshot renders zeroed HUD with keys", () => {
    render(<Hud snapshot={null} activeLanes={[]} />);
    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("0.00%")).toBeTruthy();
    expect(screen.getByText(/COMBO 0/)).toBeTruthy();
    expect(screen.queryByText(/PERFECT/)).toBeNull();
  });

  it("popup survives the next frame's empty events (HUD-state retention)", () => {
    const { rerender } = render(<Hud snapshot={snap} activeLanes={[]} />);
    expect(screen.getByText("PERFECT")).toBeTruthy();
    rerender(<Hud snapshot={{ ...snap, chartTimeMs: 1016, events: [] }} activeLanes={[]} />);
    expect(screen.getByText("PERFECT")).toBeTruthy(); // still within POPUP_MS
  });

  it("chord: two lanes lit simultaneously (J+K both styled active)", () => {
    render(<Hud snapshot={snap} activeLanes={[1, 2]} />);
    const styleOf = (k: string) => screen.getByText(k).getAttribute("style") ?? "";
    expect(styleOf("F")).toContain("var(--you)"); // lane 1
    expect(styleOf("J")).toContain("var(--you)"); // lane 2 — second keydown not overwritten
    expect(styleOf("D")).toContain("var(--surface)"); // lane 0 idle
    expect(styleOf("K")).toContain("var(--surface)"); // lane 3 idle
  });
});

// G4: Duel's side readouts (opp-hud/own-hud) own the top rail, so the centered
// header is suppressed — only the judge popup + the KEYS strip remain.
describe("Hud (G4: duel suppressHeader)", () => {
  it("suppressHeader hides the score/accuracy/combo header, keeps popup + keys", () => {
    render(<Hud snapshot={snap} activeLanes={[]} suppressHeader />);
    expect(screen.queryByTestId("score")).toBeNull();
    expect(screen.queryByTestId("accuracy")).toBeNull();
    expect(screen.queryByTestId("combo")).toBeNull();
    expect(screen.getByTestId("judge-popup")).toBeTruthy(); // PERFECT popup still shown
    for (const k of ["D", "F", "J", "K"]) expect(screen.getByText(k)).toBeTruthy();
  });

  it("suppressHeader still lights the KEYS strip from activeLanes", () => {
    render(<Hud snapshot={snap} activeLanes={[0, 3]} suppressHeader />);
    const styleOf = (k: string) => screen.getByText(k).getAttribute("style") ?? "";
    expect(styleOf("D")).toContain("var(--you)"); // lane 0 lit
    expect(styleOf("K")).toContain("var(--you)"); // lane 3 lit
    expect(styleOf("F")).toContain("var(--surface)"); // lane 1 idle
    expect(styleOf("J")).toContain("var(--surface)"); // lane 2 idle
  });

  it("suppressHeader=false (default) keeps the full header", () => {
    render(<Hud snapshot={snap} activeLanes={[]} suppressHeader={false} />);
    expect(screen.getByTestId("score")).toBeTruthy();
    expect(screen.getByTestId("accuracy")).toBeTruthy();
    expect(screen.getByTestId("combo")).toBeTruthy();
  });
});

// T24 (R6): solo hit-error bar (±110 ms, redrawn on hit only) + approach-time presets.
describe("Hud (T24: hit-error bar + approach preset)", () => {
  it("showHitErrorBar renders the early/late cue from the latest hit dt", () => {
    const { rerender } = render(
      <Hud snapshot={{ ...snap, events: [] }} activeLanes={[]} showHitErrorBar />,
    );
    expect(screen.queryByTestId("hit-error-bar")).toBeNull(); // no hit yet → no bar
    rerender(
      <Hud
        snapshot={{ ...snap, events: [{ type: "hit", grade: "great", lane: 1, dt: -42, noteId: 9 }] }}
        activeLanes={[]}
        showHitErrorBar
      />,
    );
    expect(screen.getByTestId("hit-error-bar").textContent).toContain("Early 42ms");
  });

  it("late hit (>0 dt) renders the Late cue; on-time renders On-time", () => {
    render(
      <Hud
        snapshot={{ ...snap, events: [{ type: "hit", grade: "good", lane: 2, dt: 88, noteId: 4 }] }}
        activeLanes={[]}
        showHitErrorBar
      />,
    );
    expect(screen.getByTestId("hit-error-bar").textContent).toContain("Late 88ms");
    cleanup();
    render(
      <Hud
        snapshot={{ ...snap, events: [{ type: "hit", grade: "perfect", lane: 0, dt: 0, noteId: 5 }] }}
        activeLanes={[]}
        showHitErrorBar
      />,
    );
    expect(screen.getByTestId("hit-error-bar").textContent).toContain("On-time");
  });

  it("miss events do not draw the hit-error bar (hit-only redraw)", () => {
    render(
      <Hud
        snapshot={{ ...snap, events: [{ type: "miss", lane: 0, chartTime: 900 }] }}
        activeLanes={[]}
        showHitErrorBar
      />,
    );
    expect(screen.queryByTestId("hit-error-bar")).toBeNull();
  });

  it("showHitErrorBar=false keeps the bar hidden even on a hit", () => {
    render(<Hud snapshot={snap} activeLanes={[]} showHitErrorBar={false} />);
    expect(screen.queryByTestId("hit-error-bar")).toBeNull();
  });

  it("hit-error bar respects the ±110 ms window: boundaries are inclusive, out-of-window hides", () => {
    const hit = (dt: number) =>
      render(
        <Hud
          snapshot={{ ...snap, events: [{ type: "hit", grade: "good", lane: 1, dt, noteId: 1 }] }}
          activeLanes={[]}
          showHitErrorBar
        />,
      );
    // in-window boundaries (±110) render
    hit(-110);
    expect(screen.getByTestId("hit-error-bar").textContent).toContain("Early 110ms");
    cleanup();
    hit(110);
    expect(screen.getByTestId("hit-error-bar").textContent).toContain("Late 110ms");
    cleanup();
    // out-of-window (±111) is clamped out — cannot render
    hit(-111);
    expect(screen.queryByTestId("hit-error-bar")).toBeNull();
    cleanup();
    hit(111);
    expect(screen.queryByTestId("hit-error-bar")).toBeNull();
    cleanup();
  });

  it("approach preset badge renders the three presets with the judge tokens", () => {
    for (const preset of ["fast", "normal", "slow"] as const) {
      const { unmount } = render(
        <Hud snapshot={snap} activeLanes={[]} showHitErrorBar approachTime={preset} />,
      );
      const badge = screen.getByTestId("approach-preset");
      expect(badge.textContent).toContain(
        preset.charAt(0).toUpperCase() + preset.slice(1),
      );
      expect(badge.getAttribute("style")).toContain("var(--judge-");
      unmount();
    }
  });

  it("combo sits below the header row without overlapping the hit-error bar (H8 A placement)", () => {
    render(
      <Hud
        snapshot={{ ...snap, events: [{ type: "hit", grade: "great", lane: 1, dt: -12, noteId: 7 }] }}
        activeLanes={[]}
        showHitErrorBar
      />,
    );
    // Both exist in the same centered column; the bar is the immediate sibling
    // after COMBO, so no crowding: the combo readout stays the text-2xl anchor.
    const combo = screen.getByTestId("combo");
    const bar = screen.getByTestId("hit-error-bar");
    expect(combo.parentElement).toBe(bar.parentElement); // one column, no side rail
    expect(combo.className).toContain("text-2xl");
  });
});
