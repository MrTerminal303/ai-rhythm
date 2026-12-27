"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Container } from "pixi.js";
import { bakeSpriteAtlas } from "../../engine/atlas.js";
import { buildSongSelectScreen, type ImportedEntry, type Screen1Dependencies } from "../../engine/screens-songselect.js";
import { getSharedPixi, whenSharedPixiReady, type SharedPixi } from "../../engine/shared-pixi.js";
import { importChartWithAudio, listCharts, getAudioForChart, type ChartRecord, type AudioMeta } from "../../library/db.js";
import { parseBeatmap, type Beatmap } from "@airhythm/shared";
import { MobileLibrary } from "../../components/mobile-library.js";

function formatDifficultyBadge(difficulty: string): string {
  const badges: Record<string, string> = {
    "W3 FIX": "W3 FIX",
    "W1": "W1",
    "AUTO": "AUTO",
    "short": "Short",
    "default": "—",
  };
  return badges[difficulty] ?? difficulty;
}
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
      title: rec.title || chart.meta.title || formatDifficultyBadge(rec.difficulty),
      artist: chart.meta.artist ?? formatDifficultyBadge(rec.difficulty),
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
  const [mobileImported, setMobileImported] = useState<ImportedEntry[]>([]);

  useEffect(() => {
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
    let disposed = false;
    let scene: Container | null = null;
    let screen: ReturnType<typeof buildSongSelectScreen> | null = null;
    let sharedRef: { detach: () => void } | null = null;

    // IndexedDB loading is independent of the shared Pixi stage. The mobile
    // library must remain usable even when WebGL initialization fails, and the
    // mobile DOM should not wait for a graphics capability probe to settle.
    const importedPromise: Promise<ImportedEntry[]> = listCharts()
      .then((rows) => rows
        .filter((r) => r.state === "playable")
        .map(toImportedEntry)
        .filter((entry): entry is ImportedEntry => entry !== null))
      .catch(() => []);
    void importedPromise.then((entries) => {
      if (!disposed) setMobileImported(entries);
    });

    void (async () => {
      let shared: SharedPixi;
      try {
        shared = await whenSharedPixiReady();
      } catch {
        return;
      }
      if (disposed) return;
      sharedRef = shared;

      const atlas = bakeSpriteAtlas();
      const imported = await importedPromise;
      if (disposed) return;

      const deps: Screen1Dependencies = {
        onLaunchDuel: (poolId) => router.push(`/play?song=${poolId}`),
        onPlaySolo: (poolId) => router.push(`/play?song=${poolId}`),
        onPlayLibraryChart: (chartId) => {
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

      scene = new Container();
      screen = buildSongSelectScreen(scene, deps, atlas, imported);
      shared.attach(scene, (dt, reduceMotion) => screen!.update(dt, reduceMotion), "s1");
    })();

    return () => {
      disposed = true;
      scene?.destroy();
      screen?.destroy();
      (getSharedPixi() ?? sharedRef)?.detach();
    };
  }, [router]);

  return (
    <>
      <MobileLibrary imported={mobileImported} />
      <div
        aria-hidden="true"
        className="fixed inset-0 flex items-center justify-center"
        style={{ background: "transparent", pointerEvents: "none" }}
      />
    </>
  );
}
