"use client";

// W5 T15 — the ROUND_RESULT overlay: score/accuracy per player, the winner
// (or "No winner" on a double forfeit: winner="draw" + forfeitBy=null), the
// 4 s RESULT_ADVANCE_MS auto-advance countdown (PRESENTATION only — the
// server advances on its absolute `result_advance` alarm), and a 3 s
// fade-in presentation window on frame arrival.
//
// P1-14: the W4 `round_result` wire frame is UNCHANGED (`players[]`,
// `winner: SlotName|"draw"`, `forfeitBy: SlotName|null`). The definitive
// per-round forfeit state lives on the `match_result` frame's
// `rounds[].forfeitedSlots` (the MatchResult overlay), not here.
//
// T17 swapped the inline `role="dialog"` shell for the shared Dialog wrapper
// (focus-in/trap/restore, inert backdrop, opaque panel — M-03 + M-07 + P1-5);
// the 3 s fade below is the D37-recorded client-side presentation window and
// composes with the opaque panel.

import { useEffect, useState, type ReactElement } from "react";
import { Dialog } from "./dialog.js";
import type { ServerMessage } from "@airhythm/shared";

// The W4 `round_result` frame's player entry, verbatim (the wire shape).
export interface RoundResultPlayer {
  playerId: string;
  score: number;
  accuracy: number;
  maxCombo: number;
  judgements: { perfect: number; great: number; good: number; miss: number };
}

export interface RoundResultProps {
  roundId: string;
  /** W4 frame field — unchanged (P1-14). */
  winner: "p1" | "p2" | "draw";
  /** W4 frame field — unchanged (P1-14: no widening). null on a played
   *  round or a double forfeit; "p1"/"p2" when exactly one player
   *  forfeited the round. */
  forfeitBy: "p1" | "p2" | null;
  players: RoundResultPlayer[];
  /** Client-domain ms until the server's `result_advance` alarm fires
   *  (presentation only — the server owns the advance). */
  remainingMs: number;
  slotNames: { p1: string; p2: string };
  /** M-03: the playfield wrapper to `inert` while this overlay is open (the
   *  Dialog's `inertHost`) — the room page passes its own `playSurfaceRef`
   *  wrapper, never its own `<main>`. */
  inertHost?: HTMLElement | { readonly current: HTMLElement | null } | null;
}

// D37 — the 3 s client-side fade: the round_result presentation window. Pure
// presentation (the server has no fade obligation), restored by the T17 fix
// round after the Dialog adoption dropped it.
const FADE_MS = 3000;

const JUDGE_LABEL = { perfect: "Perfect", great: "Great", good: "Good", miss: "Miss" } as const;

function playerFor(players: RoundResultPlayer[], index: 0 | 1): RoundResultPlayer {
  // The frame's players[] is per-slot by construction (T5 DO emit order:
  // slot 1 then slot 2); fall back to an empty entry so a malformed
  // frame renders without a crash.
  return players[index] ?? { playerId: "—", score: 0, accuracy: 0, maxCombo: 0, judgements: { perfect: 0, great: 0, good: 0, miss: 0 } };
}

/** The 4 s auto-advance countdown. PRESENTATION ONLY: it never advances the
 *  phase — the server's absolute `result_advance` alarm does. The client
 *  just renders the number from `remainingMs`. */
function useAutoAdvanceCountdown(remainingMs: number): { seconds: number; faded: boolean } {
  const [seconds, setSeconds] = useState(() => Math.max(1, Math.ceil(remainingMs / 1000)));
  // D37's fade: false while the frame is inside the presentation window, true
  // after FADE_MS — the overlay's own opacity transition reads it.
  const [faded, setFaded] = useState(false);
  useEffect(() => {
    const t0 = performance.now();
    setFaded(false);
    setSeconds(Math.max(0, Math.ceil(remainingMs / 1000)));
    const fadeTimer = window.setTimeout(() => setFaded(true), FADE_MS);
    const tick = window.setInterval(() => {
      setSeconds(Math.max(0, Math.ceil((t0 + remainingMs - performance.now()) / 1000)));
    }, 250);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearInterval(tick);
    };
  }, [remainingMs]);
  return { seconds, faded };
}

export function RoundResult(p: RoundResultProps): ReactElement {
  const { seconds, faded } = useAutoAdvanceCountdown(p.remainingMs);
  const a = playerFor(p.players, 0);
  const b = playerFor(p.players, 1);
  // P1-14 — the double-forfeit round: winner="draw" + forfeitBy=null.
  const headline =
    p.winner === "draw"
      ? p.forfeitBy === null
        ? "No winner"
        : "Draw"
      : `${p.slotNames[p.winner]} wins`;
  const forfeited = p.forfeitBy !== null ? p.slotNames[p.forfeitBy] : null;

  const row = (testId: string, label: string, pl: RoundResultPlayer, accent: string): ReactElement => (
    <div className="flex flex-col" data-testid={testId} style={{ gap: "var(--layout-control-gap)", color: accent, fontFamily: "var(--font-mono)" }}>
      <span className="text-sm" style={{ color: "var(--text-dim)" }}>{label}</span>
      <span className="text-2xl">{pl.score}</span>
      <span className="text-xs" style={{ color: "var(--text-dim)" }}>
        {(pl.accuracy * 100).toFixed(1)}% · combo {pl.maxCombo}
      </span>
      <span className="text-xs" style={{ color: "var(--text-dim)" }}>
        {(["perfect", "great", "good", "miss"] as const)
          .map((g) => `${JUDGE_LABEL[g]} ${pl.judgements[g]}`)
          .join("  ·  ")}
      </span>
    </div>
  );

  return (
    // D37: the 3 s fade rides on the panel (the Dialog owns the opaque
    // background) — after FADE_MS the panel is transparent AND non-interactive.
    <Dialog
      open
      labelledBy="round-result-title"
      data-testid="round-result-overlay"
      inertHost={p.inertHost}
      style={{ opacity: faded ? 0 : 1, transition: `opacity ${FADE_MS / 1000}s linear`, pointerEvents: "none" }}
    >
      <h2 id="round-result-title" data-testid="round-result-title" style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>
        Round result
      </h2>
      <p data-testid="round-result-headline" style={{ color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: "1.5rem" }}>
        {headline}
      </p>
      {forfeited !== null && (
        <p data-testid="round-result-forfeit" role="status" style={{ color: "var(--warn)", fontFamily: "var(--font-mono)" }}>
          {forfeited} forfeited
        </p>
      )}
      <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
        {row("round-result-p1", p.slotNames.p1, a, "var(--you)")}
        {row("round-result-p2", p.slotNames.p2, b, "var(--opp)")}
      </div>
      <p data-testid="round-result-countdown" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        Next round in {seconds}s
      </p>
    </Dialog>
  );
}

export type RoundResultFrame = Extract<ServerMessage, { type: "round_result" }>;
