"use client";

// W5 T15 — the MATCH_RESULT overlay: the winner-or-draw headline, the
// per-round TABLE (round, song, winner/forfeit) from the T5 `match_result`
// frame's `rounds[]` (the DEFINITIVE per-round forfeit state — the W4
// `round_result` frame carries only the single-`forfeitBy` field, P1-14),
// and exactly TWO buttons: Rematch (the T12 `conn.requestRematch` sender)
// and Leave (`conn.leaveRoom`). `round_done` is NOT a client control — the
// server advances on its own alarm.
//
// T17 — the `role="dialog"` shell is the shared Dialog (focus-in/trap/restore,
// inert backdrop, opaque panel, M-03 + M-07 + P1-5).

import type { ReactElement } from "react";
import type { ServerMessage } from "@airhythm/shared";
import { Dialog } from "./dialog.js";

// The T5 `match_result` frame's per-round entry, verbatim (the wire shape).
export interface RoundSummary {
  roundId: string;
  songKey: string;
  winner: "p1" | "p2" | "draw";
  forfeitedSlots: ("p1" | "p2")[];
  players: Array<{
    playerId: string;
    score: number;
    accuracy: number;
    maxCombo: number;
    judgements: { perfect: number; great: number; good: number; miss: number };
  }>;
}

export interface MatchResultProps {
  matchId: string;
  format: "BO3" | "BO5";
  winner: "p1" | "p2" | null;
  player1Wins: number;
  player2Wins: number;
  rounds: RoundSummary[];
  slotNames: { p1: string; p2: string };
  onRematch: () => void;
  onLeave: () => void;
  /** M-03: the playfield wrapper to `inert` while this overlay is open (the
   *  Dialog's `inertHost`) — the room page passes its own playfield wrapper. */
  inertHost?: HTMLElement | { readonly current: HTMLElement | null } | null;
}

export function MatchResult(p: MatchResultProps): ReactElement {
  const headline =
    p.winner === null
      ? "Draw"
      : `${p.slotNames[p.winner]} wins ${p.winner === "p1" ? p.player1Wins : p.player2Wins}–${p.winner === "p1" ? p.player2Wins : p.player1Wins}`;

  const roundLabel = (r: RoundSummary, i: number): string => {
    const forfeitCopy =
      r.forfeitedSlots.length === 2 ? "double forfeit" : r.forfeitedSlots.length === 1 ? `${r.forfeitedSlots[0] === "p1" ? p.slotNames.p1 : p.slotNames.p2} forfeited` : "";
    if (r.winner === "draw") return forfeitCopy !== "" ? `Round ${i + 1} — ${forfeitCopy}` : `Round ${i + 1} — draw`;
    return `Round ${i + 1} — ${p.slotNames[r.winner]} wins${forfeitCopy !== "" ? ` (${forfeitCopy})` : ""}`;
  };

  return (
    <Dialog
      open
      size="lg"
      labelledBy="match-result-title"
      data-testid="match-result-overlay"
      inertHost={p.inertHost}
    >
      <h2 id="match-result-title" data-testid="match-result-title" style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>
        Match result
      </h2>
      <p data-testid="match-result-headline" style={{ color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: "1.5rem" }}>
        {headline}
      </p>
      <p className="text-xs" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {p.format} · {p.player1Wins}–{p.player2Wins}
      </p>
      <div className="w-full overflow-x-auto">
        <table data-testid="match-result-table" style={{ fontFamily: "var(--font-mono)", color: "var(--text)", borderCollapse: "collapse" }}>
        <caption className="sr-only">Per-round results</caption>
        <thead>
          <tr style={{ color: "var(--text-dim)", fontSize: "0.75rem", textAlign: "left" }}>
            <th scope="col" style={{ padding: "0 0.75rem 0.25rem 0" }}>Song</th>
            <th scope="col" style={{ padding: "0 0.75rem 0.25rem 0" }}>Result</th>
            <th scope="col" style={{ padding: "0 0.75rem 0.25rem 0" }}>{p.slotNames.p1}</th>
            <th scope="col" style={{ padding: "0 0.75rem 0.25rem 0" }}>{p.slotNames.p2}</th>
          </tr>
        </thead>
        <tbody>
          {p.rounds.map((r, i) => (
            <tr key={r.roundId} data-testid={`match-result-round-${i}`}>
              <td style={{ padding: "0.25rem 0.75rem", borderLeft: "3px solid var(--you)", color: "var(--text)" }}>{r.songKey}</td>
              <td style={{ padding: "0.25rem 0.75rem", color: "var(--text-dim)", fontSize: "0.75rem" }}>{roundLabel(r, i)}</td>
              {r.players.map((pl, j) => (
                <td key={pl.playerId} style={{ padding: "0.25rem 0.75rem" }}>
                  <span style={{ color: j === 0 ? "var(--you)" : "var(--opp)" }}>{pl.score}</span>{" "}
                  <span style={{ color: "var(--text-dim)", fontSize: "0.75rem" }}>
                    {(pl.accuracy * 100).toFixed(1)}% · miss {pl.judgements.miss}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div className="flex" style={{ gap: "var(--layout-control-gap)" }}>
        <button
          type="button"
          data-testid="match-result-rematch"
          onClick={p.onRematch}
          className="cursor-pointer rounded-[10px] border text-sm"
          style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)", fontFamily: "var(--font-mono)" }}
        >
          Rematch
        </button>
        <button
          type="button"
          data-testid="match-result-leave"
          onClick={p.onLeave}
          className="cursor-pointer rounded-[10px] border text-sm"
          style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}
        >
          Leave room
        </button>
      </div>
    </Dialog>
  );
}

export type MatchResultFrame = Extract<ServerMessage, { type: "match_result" }>;
