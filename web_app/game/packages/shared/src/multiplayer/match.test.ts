// W5 T5 — the match decision algorithm (spec §2.2 verbatim) + the
// lexicographic round comparator. Pure functions on plain values: the DO
// persists the inputs, these decide.

import { describe, expect, it } from "vitest";
import { compareRound, decideMatch, requiredWins, type RoundScore } from "./match.js";

describe("requiredWins", () => {
  it("BO3 -> 2, BO5 -> 3", () => {
    expect(requiredWins("BO3")).toBe(2);
    expect(requiredWins("BO5")).toBe(3);
  });
});

describe("decideMatch", () => {
  it("BO3 1-0 is NOT decided - it advances (the v3 math error, pinned)", () => {
    // One played round, no clinch, rounds remain: the series continues.
    expect(decideMatch({ format: "BO3", player1Wins: 1, player2Wins: 0, scheduledRounds: 3, roundsFinalized: 1 })).toEqual({
      kind: "advance",
    });
  });

  it("BO3 1-0 + a no-winner round 3 -> no-winner MATCH_RESULT", () => {
    // Two wins are NOT on the table (1-0), but all 3 scheduled rounds are
    // finalized: the exhausted-series case, NOT a clinch.
    expect(decideMatch({ format: "BO3", player1Wins: 1, player2Wins: 0, scheduledRounds: 3, roundsFinalized: 3 })).toEqual({
      kind: "no_winner",
    });
  });

  it("BO3 early clinch at 2 wins (rounds still remain)", () => {
    expect(decideMatch({ format: "BO3", player1Wins: 2, player2Wins: 0, scheduledRounds: 3, roundsFinalized: 2 })).toEqual({
      kind: "winner",
      winner: "p1",
    });
    expect(decideMatch({ format: "BO3", player1Wins: 0, player2Wins: 2, scheduledRounds: 3, roundsFinalized: 2 })).toEqual({
      kind: "winner",
      winner: "p2",
    });
  });

  it("BO5 2-2 + a no-winner round 5 -> no-winner", () => {
    // 5 rounds played, nobody at 3 wins: the series is exhausted, no winner.
    expect(decideMatch({ format: "BO5", player1Wins: 2, player2Wins: 2, scheduledRounds: 5, roundsFinalized: 5 })).toEqual({
      kind: "no_winner",
    });
  });

  it("BO5 clinch at 3 (rounds remain)", () => {
    expect(decideMatch({ format: "BO5", player1Wins: 3, player2Wins: 1, scheduledRounds: 5, roundsFinalized: 4 })).toEqual({
      kind: "winner",
      winner: "p1",
    });
  });

  it("a mid-series no-winner round still advances when rounds remain", () => {
    // 2 of 5 finalized, nobody at 3: advance to round 3.
    expect(decideMatch({ format: "BO5", player1Wins: 1, player2Wins: 1, scheduledRounds: 5, roundsFinalized: 2 })).toEqual({
      kind: "advance",
    });
  });
});

const score = (o: Partial<RoundScore>): RoundScore => ({
  perfect: 0,
  great: 0,
  good: 0,
  totalCombo: 0,
  accuracy: 0,
  ...o,
});

describe("compareRound", () => {
  it("is lexicographic: perfect dominates, then great, then good, then totalCombo, then accuracy", () => {
    // Higher perfect wins, even when everything else is lower:
    expect(compareRound(score({ perfect: 1, great: 0 }), score({ perfect: 0, great: 99 }))).toBe(1);
    // Equal perfect, higher great wins:
    expect(compareRound(score({ perfect: 5, great: 3 }), score({ perfect: 5, great: 2 }))).toBe(1);
    expect(compareRound(score({ perfect: 5, great: 2 }), score({ perfect: 5, great: 3 }))).toBe(-1);
    // Equal perfect+great, higher good wins:
    expect(compareRound(score({ perfect: 5, great: 2, good: 9 }), score({ perfect: 5, great: 2, good: 8 }))).toBe(1);
    // Equal perfect+great+good, higher totalCombo wins:
    expect(
      compareRound(score({ perfect: 5, great: 2, good: 9, totalCombo: 50 }), score({ perfect: 5, great: 2, good: 9, totalCombo: 40 })),
    ).toBe(1);
    // Everything tied on the four counts, higher accuracy wins:
    expect(
      compareRound(score({ totalCombo: 10, accuracy: 0.95 }), score({ totalCombo: 10, accuracy: 0.94 })),
    ).toBe(1);
    // The comparison is symmetric:
    expect(compareRound(score({ totalCombo: 10, accuracy: 0.94 }), score({ totalCombo: 10, accuracy: 0.95 }))).toBe(-1);
  });

  it("0 only when all five fields are equal (DRAW)", () => {
    const a = score({ perfect: 12, great: 4, good: 1, totalCombo: 120, accuracy: 0.991 });
    expect(compareRound(a, a)).toBe(0);
    const b = score({ perfect: 12, great: 4, good: 1, totalCombo: 120, accuracy: 0.991 });
    expect(compareRound(a, b)).toBe(0);
  });

  it("a single differing field is enough for a non-zero result", () => {
    // 1 vs 2 perfect is the top of the lexicographic order:
    expect(compareRound(score({ perfect: 2 }), score({ perfect: 1 }))).toBe(1);
    // A lower perfect can still win overall ONLY if the first differing field
    // is the one that decides: here perfect decides, so the higher perfect wins.
    expect(compareRound(score({ perfect: 1 }), score({ perfect: 2, great: 100 }))).toBe(-1);
  });
});
