// S1: Song select — the bundled-track picker, now the visible /library UI.
// A thin Next shell that mounts the PixiJS song-select screen the same way
// `page.tsx` mounts S0: a fixed 1920×1080 backing buffer pinned before
// app.init, CSS 16:9 letterbox, rAF loop calling screen.update(dt) +
// renderer.render, cleanup via screen.destroy().
//
// Data layer (W3 T19 store + E2E seam) is preserved as NON-visible: the
// __lib.importForTest seam is still registered under NEXT_PUBLIC_E2E and the
// listCharts/deleteChart reads below keep the T18 store live, but there is no
// DOM list/delete UI — the Pixi S1 screen is the visible surface.
"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Application } from "pixi.js";
import { bakeSpriteAtlas } from "../../engine/atlas.js";
import { buildSongSelectScreen, type ImportedEntry, type Screen1Dependencies } from "../../engine/screens-songselect.js";
import { COLORS } from "../../engine/widgets.js";
import { importChartWithAudio, listCharts, getAudioForChart, type ChartRecord, type AudioMeta } from "../../library/db.js";
import { parseBeatmap, type Beatmap } from "@airhythm/shared";

/** Project a stored chart into an S1 row. Bins mirror the 48-bin NPS histogram
 * algorithm (48 bins over chartEndMs, note heads only). getAudio reads the T18
 * audio store back so PREVIEW can decode the imported chart's own audio. */
function toImportedEntry(rec: ChartRecord): ImportedEntry | null {
  try {
    const chart = parseBeatmap(JSON.parse(rec.chartJson)) as Beatmap;
    const end = chart.notes.reduce((m, n) => Math.max(m, n.t + (n.d ?? 0)), 0) || chart.song.durationMs;
    const bins = new Array<number>(48).fill(0);
    for (const n of chart.notes) {
      const i = Math.min(47, Math.floor((n.t / end) * 48));
      bins[i] = (bins[i] ?? 0) + 1;
    }
    return {
      id: rec.chartId,
      title: rec.title,
      artist: chart.meta.artist || rec.difficulty,
      bpm: chart.timing[0]?.bpm ?? 120,
      durationMs: rec.durationMs || chart.song.durationMs,
      noteCount: rec.noteCount || chart.notes.length,
      previewMs: chart.meta.previewMs,
      difficulty: rec.difficulty,
      bins,
      getAudio: () => getAudioForChart(rec.chartId).then((r) => (r ? r.bytes : null)),
    };
  } catch {
    return null; // corrupt chartJson — skip the row rather than crash the shell
  }
}

const DESIGN_W = 1920;
const DESIGN_H = 1080;

// W3 T19 (B2) E2E seam — same NEXT_PUBLIC_E2E gate as the calibrate page's
// __calibrateTest and the play page's __w2 hook (inlined at build; the Playwright
// webServer sets it, prod builds leave it unset → seam absent). The seam is
// registered once on mount (not per-render) and never deleted: e2e drives it
// before navigating away, and a later re-mount re-registers the same reference.
declare global {
  interface Window {
    __lib?: {
      importForTest(
        chart: unknown,
        audioBytes: ArrayBuffer,
        audioMeta?: AudioMeta,
      ): Promise<string>;
    };
  }
}

export default function LibraryPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const router = useRouter();

  // Data layer (non-visible), registered in its own effect so it works even when
  // the Pixi shell below can't init (headless test env): keep the T18 store read
  // live and the E2E seam registered under NEXT_PUBLIC_E2E. No DOM UI from this.
  useEffect(() => {
    void listCharts().then((rows: ChartRecord[]) => {
      // Read-only: keep the verifying store path exercised; nothing is shown.
      void rows;
    });
    if (process.env.NEXT_PUBLIC_E2E === "1") {
      window.__lib = {
        importForTest: (chart, audioBytes, audioMeta) =>
          importChartWithAudio({
            chart,
            audioBytes,
            audioMeta: audioMeta ?? { durationMs: 60_000, sampleRate: 44_100, channels: 1 },
          }).then((r) => r.chartId),
      };
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const app = new Application();
    let disposed = false;
    let rafId = 0;
    let inited = false;
    let screen: ReturnType<typeof buildSongSelectScreen> | null = null;

    void (async () => {
      try {
        canvas.width = DESIGN_W;
        canvas.height = DESIGN_H;
        await app.init({
          canvas,
          width: DESIGN_W,
          height: DESIGN_H,
          background: COLORS.BG,
          autoStart: false,
          antialias: true,
          resolution: 1,
          autoDensity: false,
        });
        inited = true;
      } catch {
        // Headless / no-WebGL env (e.g. the RTL data-layer test): the Pixi shell
        // can't init, but the data layer (seam + store) is independent and still
        // works. Contain the failure so it is not an unhandled rejection.
        return;
      }

      const atlas = bakeSpriteAtlas();

      // Load user-imported charts so the library lists ONLY imported rows.
      // listCharts verifies audio by default, so damaged rows are skipped
      // (they cannot be played).
      let imported: ImportedEntry[] = [];
      try {
        const rows = await listCharts();
        if (disposed) return;
        imported = rows
          .filter((r) => r.state === "playable")
          .map(toImportedEntry)
          .filter((e): e is ImportedEntry => e !== null);
      } catch {
        // Store unavailable — nothing to list (empty state renders instead).
      }

      const deps: Screen1Dependencies = {
        onLaunchDuel: (poolId) => router.push(`/play?song=${poolId}`),
        onPlaySolo: (poolId) => router.push(`/play?song=${poolId}`),
        onPlayLibraryChart: (chartId) => router.push(`/play?libraryChartId=${chartId}`),
        onBack: () => router.push("/"),
        onImport: () => router.push("/import"),
        onDuelWithTrack: (id) => router.push(`/room?preselect=${encodeURIComponent(id)}`),
      };

      screen = buildSongSelectScreen(app.stage, deps, atlas, imported);
      let last = performance.now();

      const loop = (): void => {
        if (disposed) return;
        const now = performance.now();
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        screen!.update(dt);
        app.renderer.render({ container: app.stage });
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    })();

    return () => {
      disposed = true;
      if (inited) {
        cancelAnimationFrame(rafId);
        screen?.destroy();
        app.destroy({ removeView: false });
      }
    };
  }, [router]);

  return (
    <main
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "var(--bg)" }}
    >
      <canvas
        ref={canvasRef}
        data-testid="library-canvas"
        style={{
          display: "block",
          maxWidth: "100%",
          maxHeight: "100%",
          aspectRatio: "16 / 9",
          width: "auto",
          height: "auto",
          background: "#0a0c10",
          boxShadow: "0 0 0 1px rgba(255,255,255,0.08)",
        }}
      />
    </main>
  );
}
