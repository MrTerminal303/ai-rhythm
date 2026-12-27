"use client";

// T32 — /editor route: waveform + timeline.
// Refresh-resilient: reconstructs audio from the persisted record on every mount.
// Peak aggregation runs in a dedicated Web Worker (no main-thread jank >50 ms).

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  loadVerifiedChart,
  loadVerifiedAudio,
  type ChartRecord,
} from "../../library/db.js";
import { RouteShell } from "../../components/route-shell.js";
import { PanelFrame } from "../../components/PanelFrame.js";
import { SectionLabel } from "../../components/SectionLabel.js";
import { CutButton } from "../../components/CutButton.js";
import { parseBeatmap } from "@airhythm/shared";
import { startTestPlay, type TestPlayRun } from "./test-play.js";

const WAVEFORM_PIXELS = 10;
const WAVEFORM_HEIGHT = 64;

function EditorPageInner() {
  const searchParams = useSearchParams();
  const chartId = searchParams.get("chart");

  const [chart, setChart] = useState<ChartRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<Float32Array | null>(null);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(1.0);
  const [testPlay, setTestPlay] = useState<TestPlayRun | null>(null);
  const [testPlayPending, setTestPlayPending] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const testPlayCanvasRef = useRef<HTMLCanvasElement>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const bufferRef = useRef<AudioBuffer | null>(null);
  const startedAtRef = useRef<number>(0);
  const pausedAtRef = useRef<number>(0);
  const workerRef = useRef<Worker | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);

  // Load chart + audio from the persisted record on mount (refresh-resilient).
  useEffect(() => {
    if (!chartId) {
      setError("No chart id provided (?chart=<id> is required)");
      return;
    }

    let disposed = false;

    const load = async () => {
      try {
        const chartRes = await loadVerifiedChart(chartId);
        if (!chartRes.ok) {
          if (!disposed) setError("Chart not found or damaged");
          return;
        }
        if (disposed) return;
        setChart(chartRes.chart);

        const audioRes = await loadVerifiedAudio(chartId);
        if (!audioRes.ok) {
          if (!disposed) setError("Audio not found or damaged");
          return;
        }
        if (disposed) return;

        // Decode audio on the main thread (pre-existing W7 path).
        const ctx = new AudioContext();
        const buffer = await ctx.decodeAudioData(audioRes.bytes);
        if (disposed) {
          void ctx.close();
          return;
        }
        audioCtxRef.current = ctx;
        bufferRef.current = buffer;
        setAudioReady(true);

        // Compute peaks via Worker with owned copies (never detach the
        // AudioBuffer's channel data — the original stays attached).
        const pixels = WAVEFORM_PIXELS;
        const ownedCopies = Array.from({ length: buffer.numberOfChannels }, (_, i) => {
          const data = buffer.getChannelData(i);
          const copy = new Float32Array(data.length);
          copy.set(data);
          return copy;
        });

        const worker = new Worker(new URL("./peak.worker.ts", import.meta.url), {
          type: "module",
        });
        workerRef.current = worker;
        worker.onmessage = (e: MessageEvent<{ type: string; peaks?: ArrayBuffer }>) => {
          if (e.data.type === "peaks" && e.data.peaks && !disposed) {
            setPeaks(new Float32Array(e.data.peaks as ArrayBuffer));
            worker.terminate();
          }
        };
        const transferables: Transferable[] = ownedCopies.map((c) => c.buffer);
        worker.postMessage(
          { type: "peaks", channels: transferables, sampleRate: buffer.sampleRate, pixels },
          transferables,
        );
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : String(err));
      }
    };

    void load();

    return () => {
      disposed = true;
      workerRef.current?.terminate();
      void audioCtxRef.current?.close();
    };
  }, [chartId]);

  const doPlay = (): void => {
    if (playing || !bufferRef.current || !audioCtxRef.current) return;
    const ctx = audioCtxRef.current;
    void ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = bufferRef.current;
    if (!gainNodeRef.current) {
      const gainNode = ctx.createGain();
      gainNodeRef.current = gainNode;
      gainNode.gain.value = volume;
      src.connect(gainNode).connect(ctx.destination);
    } else {
      gainNodeRef.current.gain.value = volume;
      src.connect(gainNodeRef.current);
    }
    src.start(0, pausedAtRef.current / 1000);
    sourceRef.current = src;
    startedAtRef.current = ctx.currentTime;
    setPlaying(true);
  };

  const doPause = (): void => {
    if (!playing || !sourceRef.current || !audioCtxRef.current) return;
    const elapsedMs =
      (audioCtxRef.current.currentTime - startedAtRef.current) * 1000 + pausedAtRef.current;
    sourceRef.current.stop();
    sourceRef.current = null;
    pausedAtRef.current = elapsedMs;
    setPlaying(false);
  };

  const doStop = (): void => {
    doPause();
    pausedAtRef.current = 0;
  };

  // Update gain when volume changes while playing
  useEffect(() => {
    if (gainNodeRef.current && playing) {
      gainNodeRef.current.gain.value = volume;
    }
  }, [volume, playing]);

  const currentMs = (): number => {
    if (!audioCtxRef.current) return 0;
    const elapsed = (audioCtxRef.current.currentTime - startedAtRef.current) * 1000;
    const buf = bufferRef.current;
    return Math.min(pausedAtRef.current + elapsed, buf ? buf.duration * 1000 : 0);
  };

  const durationMs = bufferRef.current ? bufferRef.current.duration * 1000 : (chart?.durationMs ?? 0);

  const handleSeek = (ms: number): void => {
    pausedAtRef.current = ms;
    if (playing && sourceRef.current && audioCtxRef.current) {
      sourceRef.current.stop();
      const src = audioCtxRef.current.createBufferSource();
      if (bufferRef.current) src.buffer = bufferRef.current;
      // ponytail: routes through the gain node so volume stays applied post-seek
      if (gainNodeRef.current) src.connect(gainNodeRef.current);
      else src.connect(audioCtxRef.current.destination);
      src.start(0, ms / 1000);
      sourceRef.current = src;
      startedAtRef.current = audioCtxRef.current.currentTime;
    }
  };

  // Draw peaks to canvas on state change
  useEffect(() => {
    if (!peaks) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const max = Math.max(...Array.from(peaks), 0.001);
    const barW = canvas.width / peaks.length;
    for (let i = 0; i < peaks.length; i++) {
      const v = peaks[i];
      if (v === undefined) continue;
      const h = (v / max) * canvas.height;
      ctx.fillStyle = "var(--you)";
      ctx.fillRect(i * barW, (canvas.height - h) / 2, barW - 1, h);
    }
  }, [peaks]);

  // T37: Esc leaves test-play (explicit-leave contract: button + Esc). The wiring's
  // own keydown listener judges lane keys only — Esc never reaches the engine.
  useEffect(() => {
    if (!testPlayPending && testPlay === null) return;
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      testPlay?.dispose();
      setTestPlay(null);
      setTestPlayPending(false);
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [testPlayPending, testPlay]);

  // T37 test-play: spawn the real renderer + engine once the overlay canvas is mounted.
  // startTestPlay is async (GL init); on leave-before-ready the run is disposed on arrival.
  useEffect(() => {
    if (!testPlayPending || testPlay) return;
    const canvas = testPlayCanvasRef.current;
    const buffer = bufferRef.current;
    if (!canvas || !chart || !buffer) return;
    let cancelled = false;
    void (async () => {
      try {
        const beatmap = parseBeatmap(JSON.parse(chart.chartJson));
        const run = await startTestPlay({
          canvas,
          chart: beatmap,
          audioBuffer: buffer,
        });
        if (cancelled) {
          run.dispose();
          return;
        }
        setTestPlay(run);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setTestPlayPending(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [testPlayPending, testPlay, chart]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  if (error) {
    return (
      <RouteShell title="Beatmap Editor" backHref="/library">
        <div role="alert" data-testid="editor-error" style={{ color: "var(--warn)" }}>
          {error}
        </div>
      </RouteShell>
    );
  }
  return (
    <RouteShell title="Beatmap Editor" backHref="/library">
      <PanelFrame aria-label="Beatmap Editor">
        <SectionLabel data-testid="editor-waveform-label">Waveform</SectionLabel>
        <canvas
          ref={canvasRef}
          data-testid="editor-waveform"
          width={WAVEFORM_PIXELS}
          height={WAVEFORM_HEIGHT}
          style={{ height: WAVEFORM_HEIGHT, width: "100%", background: "var(--surface-alt)" }}
          aria-label="Waveform"
        />

        <SectionLabel data-testid="editor-timeline-label">Timeline</SectionLabel>
        <div data-testid="editor-timeline" style={{ width: "100%" }}>
          <input
            type="range"
            min={0}
            max={Math.max(1, durationMs)}
            value={playing ? currentMs() : pausedAtRef.current}
            onChange={(e) => handleSeek(Number(e.target.value))}
            style={{ width: "100%" }}
            aria-label="Timeline seek"
          />
        </div>

        <div data-testid="editor-controls" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <CutButton data-testid="editor-play" onClick={playing ? doPause : doPlay} variant="primary">
            {playing ? "Pause" : "Play"}
          </CutButton>
          <CutButton data-testid="editor-stop" onClick={doStop} variant="secondary">
            Stop
          </CutButton>
          <CutButton
            data-testid="editor-volume"
            variant="secondary"
            onClick={() => setVolume((v) => (v === 1.0 ? 0.5 : 1.0))}
          >
            Vol {Math.round(volume * 100)}%
          </CutButton>
        </div>

        <p data-testid="editor-chart-title" style={{ color: "var(--text)" }}>
          {chart?.title ?? "…"}
        </p>

        {chartId && (
          <div style={{ marginTop: "var(--layout-section-gap)" }}>
            {testPlay !== null || testPlayPending ? (
              <div data-testid="editor-test-play" style={{ gap: 8, display: "flex", flexDirection: "column" }}>
                <canvas
                  ref={testPlayCanvasRef}
                  data-testid="editor-test-play-canvas"
                  width="800"
                  height="450"
                  style={{ width: "100%", height: "100%", background: "var(--surface)" }}
                />
                <CutButton
                  data-testid="test-play-leave"
                  onClick={() => {
                    testPlay?.dispose();
                    setTestPlay(null);
                    setTestPlayPending(false);
                  }}
                  variant="secondary"
                  disabled={testPlay === null}
                >
                  Leave Test-Play
                </CutButton>
              </div>
            ) : (
              <CutButton
                data-testid="test-play-enter"
                onClick={() => {
                  if (!bufferRef.current || !chart) return;
                  setTestPlayPending(true);
                }}
                variant="primary"
                disabled={!audioReady}
              >
                Test Play
              </CutButton>
            )}
          </div>
        )}
      </PanelFrame>
    </RouteShell>
  );
}

export default function EditorPage() {
  return (
    <Suspense
      fallback={
        <RouteShell title="Beatmap Editor" backHref="/library">
          <p>Loading…</p>
        </RouteShell>
      }
    >
      <EditorPageInner />
    </Suspense>
  );
}