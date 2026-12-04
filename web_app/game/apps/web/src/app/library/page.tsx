// S1: Song select — the user-imported chart library, now the visible
// /library UI via the S1 Pixi screen.
// Task 6: the S1 interactive scene rides the GLOBAL PixiAmbientStage
// (layout.tsx) — one shared PixiJS Application, one 1920×1080 canvas, one
// WebGL context app-wide. This page no longer owns a local `new
// Application()`: it awaits `whenSharedPixiReady()`, builds the S1 screen
// into the shared `sceneRoot` via `attach(scene, onUpdate)`, and the
// stage's shared rAF loop drives S1's `update(dt)` + `renderer.render`.
// The 1920×1080 letterbox is owned by the stage.
//
// Data layer (W3 T19 store + E2E seam) is preserved as NON-visible: the
// __lib.importForTest seam is still registered under NEXT_PUBLIC_E2E and the
// listCharts reads below keep the T18 store live, but there is no
// DOM list/delete UI — the Pixi S1 screen is the visible surface.
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Container } from "pixi.js";
import { bakeSpriteAtlas } from "../../engine/atlas.js";
import { buildSongSelectScreen, type ImportedEntry, type Screen1Dependencies } from "../../engine/screens-songselect.js";
import { getSharedPixi, whenSharedPixiReady, type SharedPixi } from "../../engine/shared-pixi.js";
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

  // Task 6: the S1 interactive scene rides the shared stage. No local
  // `new Application()`, no local canvas, no local rAF loop.
  useEffect(() => {
    let disposed = false;
    let scene: Container | null = null;
    let screen: ReturnType<typeof buildSongSelectScreen> | null = null;
    let sharedRef: { detach: () => void } | null = null;

    void (async () => {
      let shared: SharedPixi;
      try {
        shared = await whenSharedPixiReady();
      } catch {
        // Mid-flight unmount: the ambient stage's init settled into a
        // rejection while we were awaiting — cancel the attach cleanly
        // instead of an unhandled rejection.
        return;
      }
      if (disposed) return;
      sharedRef = shared;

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
        onPlayLibraryChart: (chartId) => {
          // BUNDLED rows carry PoolId prefix (e.g., "pool-..."); route /play?song= for them.
          if (chartId.startsWith("pool-")) {
            router.push(`/play?song=${chartId}`);
          } else {
            router.push(`/play?libraryChartId=${chartId}`);
          }
        },
        onBack: () => router.push("/"),
        onImport: () => router.push("/import"),
        onDuelWithTrack: (id) => router.push(`/room?preselect=${encodeURIComponent(id)}`),
      };

      // The S1 screen builds into the shared sceneRoot: `scene` is the
      // Container the stage's rAF loop renders; `screen` is the controller
      // whose update(dt) the shared loop drives + whose destroy() cleans
      // up on unmount.
      scene = new Container();
      screen = buildSongSelectScreen(scene, deps, atlas, imported);
      shared.attach(scene, (dt) => screen!.update(dt), "s1");
      // Task 6 e2e surface: the stage's attach() flipped `data-active-scene`
      // to "s1" (the w5-ambient spec polls for this + asserts the session's
      // ONE WebGL context — no second GL context from a second `Application`).
    })();

    return () => {
      disposed = true;
      scene?.destroy();
      screen?.destroy();
      (getSharedPixi() ?? sharedRef)?.detach();
    };
  }, [router]);

  // No local canvas: the stage's 1920×1080 canvas (zIndex -1, behind the
  // route shell) is the shared WebGL surface. The page body is an empty
  // transparent letterbox box so the route shell's layout is unchanged.
  return (
    <main
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: "transparent" }}
    />
  );
}
