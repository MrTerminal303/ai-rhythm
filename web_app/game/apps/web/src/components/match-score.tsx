"use client";

// W5 T11 — the lobby's series scoreboard: one row of pips per player,
// requiredWins legible (BO3 → 2, BO5 → 3). Renders from the snapshot's
// match-series fields (format / player1Wins / player2Wins); the pip COUNT is
// requiredWins, the pip FILL is the win count.

export interface MatchScoreProps {
  format: "BO3" | "BO5";
  player1Wins: number;
  player2Wins: number;
  slotNames: { p1: string; p2: string };
}

/** requiredWins: BO3 → 2, BO5 → 3 (the first to requiredWins clinches). */
export function requiredWins(format: "BO3" | "BO5"): number {
  return format === "BO3" ? 2 : 3;
}

export function MatchScore(p: MatchScoreProps) {
  const wins = requiredWins(p.format);
  return (
    <section data-testid="match-score" className="flex flex-col gap-2" style={{ width: "100%", maxWidth: 540 }}>
      <span className="text-xs" style={{ color: "var(--text-dim)" }}>
        {p.format} — first to {wins}
      </span>
      {(["p1", "p2"] as const).map((slot) => {
        const n = slot === "p1" ? p.player1Wins : p.player2Wins;
        return (
          <div key={slot} className="flex items-center gap-2" data-testid={`match-score-${slot}`}>
            <span className="text-xs min-w-[88px] truncate" style={{ color: slot === "p1" ? "var(--you)" : "var(--opp)" }}>
              {p.slotNames[slot]}
            </span>
            <span className="text-xs font-mono" data-testid={`wins-${slot}`}>
              {n}
            </span>
            <div data-testid={`pips-${slot}`} className="flex gap-1" aria-label={`${slot === "p1" ? p.slotNames.p1.slice(0, 1) + "★" : p.slotNames.p2.slice(0, 1) + "★"} pips`}>
              {Array.from({ length: wins }, (_, i) => (
                <span
                  key={i}
                  data-testid={`pip-${slot}-${i}`}
                  className="h-2 w-2 rotate-45 border"
                  style={
                    i < n
                      ? { borderStyle: "none", background: slot === "p1" ? "var(--you)" : "var(--opp)" }
                      : { background: "transparent", borderColor: "var(--line-bright)" }
                  }
                />
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}
