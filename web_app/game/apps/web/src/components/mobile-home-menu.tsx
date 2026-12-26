"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";
import { bundledPoolEntries } from "../engine/screens-songselect.js";
import { trackPool } from "../engine/screens.js";
import { lastRunStore } from "../ui/last-run.js";

function parseDuration(str: string): number {
  const parts = str.split(":").map(Number);
  const mm = parts[0] ?? 0;
  const ss = parts[1] ?? 0;
  return (mm * 60 + ss) * 1000;
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Phone-first equivalent of the desktop Pixi S0 menu. The information hierarchy
 * is preserved (identity, featured track, player signal, quick track selection and
 * entry points), but the desktop three-column canvas is reflowed into a scrollable
 * DOM surface with thumb-sized targets.
 */
export function MobileHomeMenu(): React.JSX.Element {
  const tracks = useMemo(() => {
    const all = bundledPoolEntries();
    const order = trackPool.map((t) => t.id);
    return order
      .map((id) => {
        const entry = all.find((t) => t.id === id);
        const meta = trackPool.find((t) => t.id === id);
        return entry && meta
          ? { ...entry, title: meta.title, artist: meta.artist, bpm: meta.bpm, durationMs: meta.durationStr ? parseDuration(meta.durationStr) : entry.durationMs, noteCount: entry.noteCount }
          : null;
      })
      .filter(Boolean) as typeof all;
  }, []);
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const featured = tracks[featuredIndex] ?? tracks[0];
  const lastRun = useSyncExternalStore(lastRunStore.subscribe, () => lastRunStore.get(), () => null);
  const featuredHref = featured?.poolId
    ? `/play?song=${encodeURIComponent(featured.poolId)}`
    : "/library";

  return (
    <main className="mobile-home" data-testid="mobile-home">
      <header className="mobile-home__brand">
        <span className="mobile-home__equalizer" aria-hidden="true"><i /><i /><i /><i /></span>
        <span>
          <strong>DUELBEAT</strong>
          <small>THE DIGITAL RHYTHM ARENA</small>
        </span>
        <span className="mobile-home__session">SESSION / 001</span>
      </header>

      <section className="mobile-home__hero">
        <p className="mobile-eyebrow">SELECT YOUR ENTRY</p>
        <h1>FIND YOUR<br /><em>RHYTHM.</em></h1>
        <p className="mobile-home__sub">Four lanes. One signal. Make every beat count.</p>
      </section>

      <section className="mobile-home__featured" aria-label="Featured frequency" data-testid="mobile-featured-panel">
        <div className="mobile-home__section-head">
          <span>FEATURED FREQUENCY</span>
          <span>ROTATING SELECTION</span>
        </div>
        <div className="mobile-home__track-switcher" role="group" aria-label="Choose featured track">
          {tracks.slice(0, 3).map((track, index) => (
            <button
              key={track.id}
              type="button"
              aria-pressed={featuredIndex === index}
              aria-label={`Feature track ${index + 1}: ${track.title}`}
              onClick={() => setFeaturedIndex(index)}
            >
              {String(index + 1).padStart(2, "0")}
            </button>
          ))}
        </div>
        <div className="mobile-home__featured-body">
          <div className="mobile-home__orbit" aria-hidden="true">
            <span /><i /><b>♪</b>
          </div>
          <div className="mobile-home__featured-info">
            <small>DB / TRACK {String(featuredIndex + 1).padStart(3, "0")}</small>
            <strong data-testid="mobile-featured-title">{featured?.title ?? "POOL ASCEND"}</strong>
            <span>{featured?.artist ?? "duelbeat"}</span>
            <span className="mobile-home__track-stats">
              {Math.round(featured?.bpm ?? 142)} BPM <i /> {duration(featured?.durationMs ?? 226_000)} <i /> {featured?.noteCount.toLocaleString("en-US") ?? "—"} NOTES
            </span>
          </div>
        </div>
        <Link href={featuredHref} className="mobile-home__primary" data-testid="mobile-play-solo">
          <span><small>01 / SOLO SESSION</small><strong>PLAY FEATURED TRACK</strong></span>
          <b aria-hidden="true">↗</b>
        </Link>
      </section>

      <div className="mobile-home__action-grid">
        <Link href="/room" className="mobile-home__action mobile-home__action--duel" data-testid="mobile-duel">
          <small>02 / LIVE MATCH</small><strong>DUEL</strong><span>Challenge a player ↗</span>
        </Link>
        <Link href="/library" className="mobile-home__action" data-testid="mobile-library">
          <small>03 / YOUR TRACKS</small><strong>MUSIC LIBRARY</strong><span>Browse all tracks ↗</span>
        </Link>
      </div>

      <section className="mobile-home__profile" aria-label="Player signal">
        <div className="mobile-home__profile-head">
          <span>PLAYER SIGNAL</span>
          <strong>DEVICE // SESSION DATA</strong>
        </div>
        <div className="mobile-home__profile-grid">
          <div><small>LAST RUN SCORE</small><strong>{lastRun ? lastRun.score.toLocaleString("en-US") : "—"}</strong></div>
          <div><small>ACCURACY</small><strong>{lastRun ? `${(lastRun.accuracy * 100).toFixed(2)}%` : "—"}</strong></div>
          <div><small>MAX COMBO</small><strong>{lastRun ? `${lastRun.maxCombo}x` : "—"}</strong></div>
        </div>
        {lastRun && <div className="mobile-home__accuracy-track" aria-label={`Last run accuracy ${(lastRun.accuracy * 100).toFixed(2)} percent`}><span style={{ width: `${Math.max(0, Math.min(100, lastRun.accuracy * 100))}%` }} /></div>}
      </section>

      <section className="mobile-home__recent" aria-label="Track quick select">
        <div className="mobile-home__section-head"><span>TRACK FREQUENCIES</span><span>QUICK SELECT</span></div>
        <div className="mobile-home__recent-list">
          {tracks.map((track, index) => (
            <Link key={track.id} href={`/play?song=${encodeURIComponent(track.poolId ?? track.id)}`} className="mobile-home__recent-card" data-testid={`mobile-recent-${index}`}>
              <span className={`mobile-home__recent-mark mobile-home__recent-mark--${index}`} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span className="mobile-home__recent-copy"><strong>{track.title}</strong><small>{Math.round(track.bpm)} BPM · {duration(track.durationMs)}</small></span>
              <b aria-hidden="true">↗</b>
            </Link>
          ))}
        </div>
      </section>

      <div className="mobile-home__utility-row">
        <Link href="/import" data-testid="mobile-import">＋ BEATMAP IMPORT</Link>
        <Link href="/settings" data-testid="mobile-settings">SETTINGS ⚙</Link>
      </div>

      <footer className="mobile-home__footer">
        <span>DUELBEAT // MOBILE INTERFACE</span>
        <span>CYAN SIGNAL · MAGENTA SIGNAL</span>
      </footer>
    </main>
  );
}
