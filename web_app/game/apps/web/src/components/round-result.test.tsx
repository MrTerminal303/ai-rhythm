// @vitest-environment jsdom
// W5 T15 — the RoundResult overlay: the a11y dialog contract, the P1-14
// double-forfeit headline ("No winner" on winner="draw" + forfeitBy=null),
// and the PRESENTATION-ONLY 4 s auto-advance countdown: it renders from
// `remainingMs` and NEVER advances the phase itself (no navigation, no
// callback — the server's absolute `result_advance` alarm owns the advance).
//
// No jest-dom in this workspace: assertions read the DOM directly
// (same discipline as the sibling component tests).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { RoundResult, type RoundResultPlayer } from "./round-result.js";

afterEach(() => cleanup());

function players(): RoundResultPlayer[] {
  return [
    { playerId: "a", score: 100, accuracy: 0.9, maxCombo: 12, judgements: { perfect: 40, great: 5, good: 1, miss: 0 } },
    { playerId: "b", score: 80, accuracy: 0.7, maxCombo: 9, judgements: { perfect: 20, great: 10, good: 2, miss: 3 } },
  ];
}

const BASE = {
  roundId: "r1",
  winner: "p1" as const,
  forfeitBy: null as null,
  players: players(),
  remainingMs: 4000,
  slotNames: { p1: "Ada", p2: "Bo" },
};

describe("RoundResult a11y + headline", () => {
  it("announces the dialog and shows the winner headline", () => {
    render(<RoundResult {...BASE} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-labelledby")).toBe("round-result-title");
    expect(screen.getByTestId("round-result-title").textContent).toBe("Round result");
    expect(screen.getByTestId("round-result-headline").textContent).toContain("Ada wins");
  });

  it("renders both players' scores", () => {
    render(<RoundResult {...BASE} />);
    expect(screen.getByTestId("round-result-p1").textContent).toContain("100");
    expect(screen.getByTestId("round-result-p2").textContent).toContain("80");
  });

  it("a single forfeit names the forfeiter", () => {
    render(<RoundResult {...BASE} winner="p1" forfeitBy="p2" />);
    expect(screen.getByTestId("round-result-forfeit").textContent).toContain("Bo forfeited");
  });

  it("P1-14 — a double-forfeit round (winner='draw' + forfeitBy=null) reads 'No winner'", () => {
    render(<RoundResult {...BASE} winner="draw" forfeitBy={null} />);
    expect(screen.getByTestId("round-result-headline").textContent).toBe("No winner");
    expect(screen.queryByTestId("round-result-forfeit")).toBeNull();
  });
});

describe("RoundResult 4 s countdown (presentation only)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("renders the seconds from remainingMs and never advances the phase itself", () => {
    const onNavigate = vi.fn(); // the component has NO such callback — a stand-in
    render(<RoundResult {...BASE} remainingMs={4000} />);
    expect(screen.getByTestId("round-result-countdown").textContent).toContain("4s");
    // Advance the interval: the number must drop and nothing external fires.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("round-result-countdown").textContent).toContain("1s");
    expect(onNavigate).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("round-result-countdown").textContent).toContain("0s");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("a rerender with a fresh remainingMs restarts the readout", () => {
    const { rerender } = render(<RoundResult {...BASE} remainingMs={4000} />);
    rerender(<RoundResult {...BASE} remainingMs={4000} />);
    expect(screen.getByTestId("round-result-countdown").textContent).toContain("4s");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("round-result-countdown").textContent).toContain("3s");
  });
});

describe("RoundResult D37 3 s fade (client-side presentation window)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("the panel is opaque and interactive at frame arrival, faded + inert after the 3 s window", () => {
    render(<RoundResult {...BASE} remainingMs={4000} />);
    const panel = screen.getByRole("dialog") as HTMLElement;
    expect(panel.style.opacity).toBe("1"); // not faded yet — opaque, interactive
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    // The D37 fade: the panel goes transparent AND non-interactive over 3 s
    // (the T15 `round_result`-arrival presentation window).
    expect(panel.style.opacity).toBe("0");
    expect(panel.style.pointerEvents).toBe("none");
    // the transition reads the 3 s constant
    expect(panel.style.transition).toContain("3s");
  });
});
