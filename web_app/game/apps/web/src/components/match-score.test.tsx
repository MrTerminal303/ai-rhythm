// @vitest-environment jsdom
// W5 T11 — MatchScore: one row of pips per player, requiredWins legible
// (BO3 → 2, BO5 → 3). Asserts the pip counts through the data-testid the
// component pins (no jest-dom in this workspace).

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MatchScore, type MatchScoreProps } from "./match-score.js";

const names = { p1: "Alice", p2: "Bob" };

describe("MatchScore", () => {
  it("BO3 → 2 required wins (two pips per player)", () => {
    const { unmount } = render(
      <MatchScore format="BO3" player1Wins={0} player2Wins={0} slotNames={names} />,
    );
    const score = screen.getByTestId("match-score");
    expect(score.textContent).toContain("BO3");
    expect((score.querySelector('[data-testid="pips-p1"]') as HTMLElement).children.length).toBe(2);
    expect((score.querySelector('[data-testid="pips-p2"]') as HTMLElement).children.length).toBe(2);
    // Wins are legible: the labels carry the win counts.
    expect(score.textContent).toContain("0");
    unmount();
  });

  it("BO5 → 3 required wins (three pips per player)", () => {
    const { unmount } = render(
      <MatchScore format="BO5" player1Wins={0} player2Wins={0} slotNames={names} />,
    );
    const score = screen.getByTestId("match-score");
    expect(score.textContent).toContain("BO5");
    expect((score.querySelector('[data-testid="pips-p1"]') as HTMLElement).children.length).toBe(3);
    expect((score.querySelector('[data-testid="pips-p2"]') as HTMLElement).children.length).toBe(3);
    unmount();
  });

  it("renders each player's slot name", () => {
    render(<MatchScore format="BO3" player1Wins={0} player2Wins={0} slotNames={names} />);
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
  });
});
