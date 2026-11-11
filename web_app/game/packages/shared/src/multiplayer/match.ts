// W5 T5 — the match decision algorithm (spec §2.2 verbatim) + the round-score
// comparator. Pure functions: the DO persists the inputs, these decide.
//
// `requiredWins` / `decideMatch` drive the ROUND_RESULT advance transition
// (PICKING | PICKING_FINAL | MATCH_RESULT) and the match_result endReason;
// `compareRound` grades one round (0 = DRAW — no random tiebreak).

/** BO3 needs 2 wins; BO5 needs 3. */
export function requiredWins(format: "BO3" | "BO5"): 2 | 3 {
  return format === "BO3" ? 2 : 3;
}

export type MatchDecision =
  | { kind: "winner"; winner: "p1" | "p2" }
  | { kind: "no_winner" }
  | { kind: "advance" };

/** spec §2.2 verbatim: a clinch ends the series; an exhausted schedule with
 *  no clinch is `no_winner` (the P1-2 R30 removed duplicate); otherwise the
 *  series advances to the next round. */
export function decideMatch(a: {
  format: "BO3" | "BO5";
  player1Wins: number;
  player2Wins: number;
  scheduledRounds: number;
  roundsFinalized: number;
}): MatchDecision {
  const required = requiredWins(a.format);
  if (a.player1Wins >= required) return { kind: "winner", winner: "p1" };
  if (a.player2Wins >= required) return { kind: "winner", winner: "p2" };
  if (a.roundsFinalized >= a.scheduledRounds) return { kind: "no_winner" };
  return { kind: "advance" };
}

/** One player's round totals (the compare inputs). */
export interface RoundScore {
  perfect: number;
  great: number;
  good: number;
  totalCombo: number;
  accuracy: number;
}

/** Lexicographic over (perfect, great, good, totalCombo, accuracy); 0 =
 *  DRAW. No random tiebreak — a 0 means all five fields are equal. */
export function compareRound(a: RoundScore, b: RoundScore): -1 | 0 | 1 {
  const fields: Array<[number, number]> = [
    [a.perfect, b.perfect],
    [a.great, b.great],
    [a.good, b.good],
    [a.totalCombo, b.totalCombo],
    [a.accuracy, b.accuracy],
  ];
  for (const [x, y] of fields) {
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}
