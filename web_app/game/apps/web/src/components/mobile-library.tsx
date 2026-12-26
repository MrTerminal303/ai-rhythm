"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { bundledPoolEntries, type ImportedEntry } from "../engine/screens-songselect.js";

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function MobileLibrary({ imported }: { imported: readonly ImportedEntry[] }): React.JSX.Element {
  const router = useRouter();
  const bundled = useMemo(() => bundledPoolEntries(), []);
  const entries = [...bundled, ...imported];

  return (
    <main className="mobile-library" data-testid="mobile-library">
      <header className="mobile-library__header">
        <button type="button" className="mobile-library__back" onClick={() => router.push("/")} aria-label="Back to main menu">←</button>
        <div><p className="mobile-eyebrow">DUELBEAT // LIBRARY</p><h1>MUSIC LIBRARY</h1></div>
        <span className="mobile-library__count">{entries.length.toString().padStart(2, "0")} TRACKS</span>
      </header>

      <div className="mobile-library__toolbar">
        <span>SELECT A TRACK TO PLAY</span>
        <button type="button" onClick={() => router.push("/import")}>＋ IMPORT</button>
      </div>

      <div className="mobile-library__list">
        {entries.map((entry, index) => {
          const href = entry.poolId
            ? `/play?song=${encodeURIComponent(entry.poolId)}`
            : `/play?libraryChartId=${encodeURIComponent(entry.id)}`;
          const accent = entry.poolId ? "#5ce1e6" : "#9b8cff";
          return (
            <article className="mobile-track-card" key={`${entry.poolId ?? "local"}:${entry.id}`}>
              <div className="mobile-track-card__cover" style={{ "--track-accent": accent } as React.CSSProperties}>
                <span>{String(index + 1).padStart(2, "0")}</span><b>{entry.title.trim().slice(0, 1).toUpperCase() || "♪"}</b>
              </div>
              <div className="mobile-track-card__details">
                <small>{entry.poolId ? "BUNDLED TRACK" : "LOCAL IMPORT"} · {Math.round(entry.bpm)} BPM</small>
                <strong>{entry.title}</strong>
                <span>{entry.artist} · {duration(entry.durationMs)} · {entry.noteCount.toLocaleString("en-US")} NOTES</span>
              </div>
              <button type="button" className="mobile-track-card__play" aria-label={`Play ${entry.title}`} onClick={() => router.push(href)}>▶</button>
            </article>
          );
        })}
        {entries.length === 0 && <p className="mobile-library__empty">No playable tracks yet. Import a beatmap with its audio to begin.</p>}
      </div>
      <footer className="mobile-home__footer"><span>FOUR LANES / ONE RHYTHM</span><span>LOCAL DATA STAYS ON THIS DEVICE</span></footer>
    </main>
  );
}
