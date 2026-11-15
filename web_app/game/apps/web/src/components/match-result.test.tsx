// @vitest-environment jsdom
// W5 T15 — the MatchResult overlay: the a11y dialog contract, the
// winner-or-draw headline, the per-round TABLE from the T5 `match_result`
// frame's `rounds[]` (song, winner/forfeit, per-player scores), and the
// button contract: Rematch + Leave are the ONLY two buttons
// (`round_done` is NOT a client control).

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MatchResult, type RoundSummary } from "./match-result.js";

afterEach(() => cleanup());

function rounds(): RoundSummary[] {
  const mk = (roundId: string, songKey: string, winner: "p1" | "p2" | "draw", forfeitedSlots: ("p1" | "p2")[]): RoundSummary => ({
    roundId,
    songKey,
    winner,
    forfeitedSlots,
    players: [
      { playerId: "a", score: 100, accuracy: 0.95, maxCombo: 20, judgements: { perfect: 50, great: 5, good: 0, miss: 0 } },
      { playerId: "b", score: 90, accuracy: 0.9, maxCombo: 18, judgements: { perfect: 40, great: 10, good: 0, miss: 0 } },
    ],
  });
  return [
    mk("r1", "short", "p1", []),
    mk("r2", "medium", "p2", ["p1"]),
    mk("r3", "long", "draw", ["p1", "p2"]),
  ];
}

const BASE = {
  matchId: "m1",
  format: "BO5" as const,
  winner: "p1" as "p1" | "p2" | null,
  player1Wins: 3,
  player2Wins: 1,
  rounds: rounds(),
  slotNames: { p1: "Ada", p2: "Bo" },
  onRematch: vi.fn(),
  onLeave: vi.fn(),
};

describe("MatchResult a11y + headline", () => {
  it("announces the dialog and shows the winner headline", () => {
    render(<MatchResult {...BASE} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-labelledby")).toBe("match-result-title");
    expect(screen.getByTestId("match-result-headline").textContent).toContain("Ada wins 3–1");
    // the T17 fix: aria-labelledby names the panel from a HEADING, not a <p>
    expect(screen.getByRole("heading", { name: "Match result" })).toBeTruthy();
  });

  it("a DRAW headline when winner is null", () => {
    render(<MatchResult {...BASE} winner={null} player1Wins={2} player2Wins={2} />);
    expect(screen.getByTestId("match-result-headline").textContent).toBe("Draw");
  });

  it("renders a per-round table with song, result and both players' scores", () => {
    render(<MatchResult {...BASE} />);
    const table = screen.getByTestId("match-result-table");
    const rows = screen.getAllByTestId(/^match-result-round-\d$/);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("short");
    expect(rows[0]!.textContent).toContain("Ada wins");
    expect(rows[1]!.textContent).toContain("Ada forfeited"); // single forfeit
    expect(rows[2]!.textContent).toContain("double forfeit"); // P0-6-B
    expect(rows[2]!.textContent).toContain("100"); // per-player score cells
    expect(table.querySelectorAll("th").length).toBeGreaterThanOrEqual(4);
  });
});

describe("MatchResult button contract", () => {
  it("Rematch and Leave are the ONLY two buttons", () => {
    render(<MatchResult {...BASE} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Rematch", "Leave room"]);
    expect(screen.queryByTestId("match-result-round-done")).toBeNull();
  });

  it("Rematch and Leave fire their callbacks", () => {
    const onRematch = vi.fn();
    const onLeave = vi.fn();
    render(<MatchResult {...BASE} onRematch={onRematch} onLeave={onLeave} />);
    fireEvent.click(screen.getByTestId("match-result-rematch"));
    expect(onRematch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("match-result-leave"));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});
