// W5 T16 — the menù background (spec §3.2, D42): the shared ambient field
// behind every menu screen.
//
// A CSS layer, not a Pixi canvas: menus are UI-time-driven (§6.6.1) and a
// CSS layer is cheaper — no GL context, no second renderer, no atlas fetch.
// The layer is pure decoration — `aria-hidden` and `pointer-events:none` —
// and it never owns the gameplay renderer.
//
// §8.5 static-equivalent: the drift is a single CSS custom property
// (`--bg-drift`, an angle) that reduce-motion and motion:false both leave at
// 0deg. The opacities are a static function of the dim token, so motion on at
// t=0 and motion off render the identical obstruction set.

"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactElement } from "react";
import "./background.css";

export type BackgroundStyle = "solid" | "grid" | "art";

/** The bundled pool's own CC0 backdrop tile (Kenney Pattern Pack — CC0).
 *  `songKey` resolves ONLY the pool's keys; an unknown key means "no art". */
export const BACKDROP_BY_SONG_KEY: Readonly<Record<string, string>> = {
  "file:w4-short": "/atlas/sprites.png",
  "file:w1-fixture": "/atlas/sprites.png",
};

export interface BackgroundProps {
  style: BackgroundStyle;
  /** 0–100. Scales the ambient field's obstruction (higher = dimmer). */
  dim: number;
  /** false pins the drift at t=0 (the §8.5 static-equivalent). */
  motion: boolean;
  /** The bundled pool's song key — the song-aware art variant. Absent (or
   *  an unknown key) means "no art": the plain field renders instead. */
  songKey?: string;
  /** A reduced-motion override (the browser's own preference is also
   *  honoured, so a caller that already resolved it can pass the verdict). */
  reduceMotion?: boolean;
}

export function Background(p: BackgroundProps): ReactElement {
  const [systemReduced, setSystemReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || window.matchMedia === undefined) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setSystemReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent): void => setSystemReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const motionEnabled = p.motion && !systemReduced && !p.reduceMotion;
  const dim01 = useMemo(() => Math.max(0, Math.min(1, p.dim / 100)), [p.dim]);
  // `art` with a songKey the bundled pool does NOT own degrades to the plain
  // field: a user-uploaded song never becomes a backdrop (W11 cosmetics).
  const artSrc = p.style === "art" ? (BACKDROP_BY_SONG_KEY[p.songKey ?? ""] ?? null) : null;

  return (
    <div
      data-testid="background"
      aria-hidden="true"
      data-background-style={artSrc === null ? p.style : "art"}
      className={`db-bg${motionEnabled ? " db-bg--motion" : ""}`}
      style={
        {
          // Non-interactive is part of the decoration contract, not a styling
          // detail: inline it so it survives without the stylesheet.
          pointerEvents: "none",
          // --bg-dim: the field's obstruction multiplier (0–1). The art
          // variant publishes the dim value itself: the veil's opacity is
          // `calc(1 - var(--bg-dim))`, so dim=100 hides the tile.
          "--bg-dim": dim01,
        } as CSSProperties
      }
    >
      {p.style !== "solid" && <div className="db-bg__grid" data-background-layer="grid" data-background-tint="grid" />}
      {artSrc !== null && (
        <div className="db-bg__art" data-background-layer="art" data-background-tint="art">
          <div
            aria-hidden
            style={{
              position: "absolute",
              inset: 0,
              backgroundImage: `url(${artSrc})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          />
        </div>
      )}
      {p.style !== "solid" && (
        <>
          <div className="db-bg__g db-bg__g--cyan" data-background-layer="cyan" data-background-tint="var(--you)" />
          <div className="db-bg__g db-bg__g--magenta" data-background-layer="magenta" data-background-tint="var(--opp)" />
          <div className="db-bg__g db-bg__g--energy" data-background-layer="energy" data-background-tint="var(--energy)" />
        </>
      )}
    </div>
  );
}
