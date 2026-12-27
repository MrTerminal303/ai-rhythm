import { useEffect, useRef, useState } from "react";
import type { GameSnapshot, JudgementEvent } from "../engine/types.js";

export const JUDGE_LABEL: Record<string, string> = { perfect: "PERFECT", great: "GREAT", good: "GOOD", miss: "MISS" };
const JUDGE_VAR: Record<string, string> = {
  perfect: "var(--judge-perfect)",
  great: "var(--judge-great)",
  good: "var(--judge-good)",
  miss: "var(--judge-miss)",
};
const KEYS: [string, number][] = [["D", 0], ["F", 1], ["J", 2], ["K", 3]];
const POPUP_MS = 350; // popup retention (HUD state, not engine) — next frame's events:[] must not erase it
const HIT_ERROR_WINDOW_MS = 110; // ±110 ms solo hit-error window (brief Step 6 boundary)

function latestJudge(events: readonly JudgementEvent[]): JudgementEvent | null {
  return events.length ? events[events.length - 1]! : null;
}
/** G4: in Duel mode the side readouts (`opp-hud`/`own-hud`) own the top rail, so the
 *  centered header is suppressed; solo keeps the full block. */
export function Hud({
  snapshot,
  activeLanes,
  suppressHeader = false,
  showHitErrorBar = false,
  approachTime = "normal",
  keyLabels,
}: {
  snapshot: GameSnapshot | null;
  activeLanes: number[];
  suppressHeader?: boolean;
  showHitErrorBar?: boolean;
  approachTime?: "fast" | "normal" | "slow";
  /** Item 6 — the 4 lane key labels (the user's keybinds); the lane index is
   *  the position in the array. Falls back to the D/F/J/K default. */
  keyLabels?: readonly string[];
}) {
  const score = snapshot?.score ?? 0;
  const combo = snapshot?.combo ?? 0;
  const accuracy = snapshot?.accuracy ?? 0;

  // popup lives in HUD state for POPUP_MS — snapshots arrive every frame with events:[],
  // so deriving the popup from snapshot.events directly would show it for ~1 frame
  const [popup, setPopup] = useState<string | null>(null);
  const popupTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!snapshot || snapshot.events.length === 0) return;
    const judge = latestJudge(snapshot.events)!;
    setPopup(judge.type === "hit" ? judge.grade : "miss");
    window.clearTimeout(popupTimer.current);
    popupTimer.current = window.setTimeout(() => setPopup(null), POPUP_MS);
  }, [snapshot]);
  useEffect(() => () => window.clearTimeout(popupTimer.current), []); // unmount cleanup only

  // Solo hit-error bar: ±110 ms window around the hit line, redrawn only on new hits
  const [hitErrorMs, setHitErrorMs] = useState<number | null>(null);
  useEffect(() => {
    // Hit error bar is redrawn only when a new hit event arrives (not every render)
    // The engine emits hit feedback on each judge; we track the latest hit dt
    if (!snapshot || snapshot.events.length === 0) return;
    const lastHit = snapshot.events.find((e) => e.type === "hit");
    if (lastHit) {
      // The dt is the deviation from the note's target time in ms
      setHitErrorMs(lastHit.dt);
    }
  }, [snapshot]);

  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center gap-2 p-4"
      data-testid="hud-dom"
    >
      {!suppressHeader && (
        <>
          {/* F-08: below 848px the 480px row's right edge reaches the pinned key strip — keys
              reflow into the column instead (see below); below 584px the row's left edge reaches
              the top-left pause button, so pad it clear. 1920 (and every width ≥848) unchanged. */}
          <div className="flex w-full max-w-[480px] items-baseline justify-between text-sm max-[584px]:pl-14">
            <span data-testid="score" className="text-xl" style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>
              {score.toLocaleString("en-US")}
            </span>
            <span data-testid="accuracy" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
              {(accuracy * 100).toFixed(2)}%
            </span>
          </div>
          <div data-testid="combo" className="text-2xl" style={{ color: "var(--you)", fontFamily: "var(--font-mono)" }}>
            COMBO {combo}
          </div>
          {/* T24: solo hit-error bar (±110 ms, redrawn on hit only) */}
          {showHitErrorBar && hitErrorMs !== null && Math.abs(hitErrorMs) <= HIT_ERROR_WINDOW_MS && (
            <div
              data-testid="hit-error-bar"
              className="flex items-center justify-center gap-1 text-xs mt-1"
              style={{
                color: hitErrorMs > 0 ? "var(--judge-great)" : hitErrorMs < 0 ? "var(--judge-perfect)" : "var(--text-dim)",
                fontFamily: "var(--font-mono)",
              }}
            >
              {/* Show ±110ms error window: negative = early (before note), positive = late (after note) */}
              {hitErrorMs < 0 ? `Early ${Math.abs(hitErrorMs)}ms` : hitErrorMs > 0 ? `Late ${hitErrorMs}ms` : "On-time"}
            </div>
          )}
        </>
      )}
      {popup && (
        <div data-testid="judge-popup" className="text-lg font-semibold" style={{ color: JUDGE_VAR[popup] }}>
          {JUDGE_LABEL[popup]}
        </div>
      )}
      {/* F-08: pinned top-right only at ≥848px (the width where the centered row can no
          longer reach it); below that the strip flows under COMBO — same anchor model,
          different anchor, never overlapping the readouts at any width ≥320 */}
      <div className="absolute right-4 top-4 flex gap-2 max-[848px]:static" data-testid="hud-key-strip">
        {KEYS.map(([label, lane]) => {
          const k = keyLabels?.[lane] ?? label;
          return (
            <span
              key={label}
              /* data-key is the e2e hook (w2-hud F-08) — keep it the canonical
                 D/F/J/K so the selector is stable; the DISPLAYED label stays
                 the user's bind (k). */
              data-key={label}
              className="flex h-9 w-9 items-center justify-center rounded-[6px] border text-sm"
              style={{
                borderColor: "var(--line)",
                background: activeLanes.includes(lane) ? "var(--you)" : "var(--surface)",
                color: activeLanes.includes(lane) ? "var(--bg)" : "var(--text-dim)",
                transition: "background 120ms cubic-bezier(0.22,1,0.36,1)",
              }}
            >
              {k}
            </span>
          );
        })}
      </div>
      {/* T24: approach-time preset indicator. Gated on !suppressHeader (M9): it pairs
          with the solo-only header block (score/accuracy/combo + hit-error bar), which
          duel's side readouts replace — so it must not leak into the duel HUD. The
          `approachTime &&` alone is always truthy (default "normal"). */}
      {!suppressHeader && approachTime && (
        <div
          data-testid="approach-preset"
          className="absolute left-16 top-4 flex h-9 items-center justify-center rounded-[4px] px-2.5 text-xs"
          style={{
            background: approachTime === "fast" ? "var(--judge-perfect)" : approachTime === "normal" ? "var(--judge-great)" : "var(--judge-good)",
            color: "var(--bg)",
          }}
        >
          {approachTime.charAt(0).toUpperCase() + approachTime.slice(1)}
        </div>
      )}
    </div>
  );
}
