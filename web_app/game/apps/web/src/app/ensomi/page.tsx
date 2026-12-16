// /ensomi page — runs Ensomi R2 (audio → osu!mania 4K chart) in a Worker, the same
// flow the import page's flux-v1 generation uses but driven by @ensomi/runtime.
//
// Worker boundary: the Wasm core + ORT-web run in a dedicated worker so the UI stays
// responsive. The worker fetches the model package from /ensomi-r2/ (Hugging Face's
// `sed-i/ensomi-r2` onnx/ directory, committed to apps/web/public/ensomi-r2/), loads
// the Wasm core from /ensomi/, decodes the audio with Symphonia, and generates the chart.
//
// CSP: same rule as /ort/ — connect-src 'self' lets the worker fetch same-origin model
// files and the Wasm core. COOP+COEP headers enable SharedArrayBuffer for threaded ORT.
"use client";
import { useCallback, useRef, useState } from "react";
import { RouteShell } from "../../components/route-shell.js";
import { decodeAudio, type AudioPCM } from "@ensomi/runtime";

// Q18 caps (same as import page): audio ≤ 10 MB and ≤ 6 min.
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_MS = 6 * 60 * 1000;

// Decoded PCM handed to the worker: the Mel/BeatThis streams from @ensomi/runtime's
// decodeAudio (WebAudio, runs on the main thread so it handles Opus/MP3 in webm/mp3,
// which the Wasm Symphonia decoder in the worker cannot).
interface DecodedForWorker {
  pcm: AudioPCM;
  sampleRate: number;
}

interface EnsomiWorkerResult {
  ok: boolean;
  chart?: { duration_ms: number; objects: unknown[] };
  osu?: string;
  osz?: Uint8Array;
  receipt?: { model_name: string; model_version: string; seed: number | bigint; star: number; receipt_json: string };
  error?: string;
}

export default function EnsomiPage() {
  const [audio, setAudio] = useState<File | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [decoded, setDecoded] = useState<DecodedForWorker | null>(null);
  const [star, setStar] = useState(3.5);
  const [seed, setSeed] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EnsomiWorkerResult | null>(null);
  const workerRef = useRef<Worker | null>(null);

  const onAudioChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      setError(null);
      setResult(null);
      if (file.size > MAX_AUDIO_BYTES) {
        setError(`Audio too large (${(file.size / 1024 / 1024).toFixed(1)} MB) — limit is ${MAX_AUDIO_BYTES / 1024 / 1024} MB`);
        return;
      }
      // Decode on the main thread with @ensomi/runtime's decodeAudio (WebAudio /
      // OfflineAudioContext — handles Opus/MP3 that the worker's Wasm decoder can't).
      // It produces the Mel (24000 Hz) + BeatThis (22050 Hz) streams the R2 pipeline needs.
      let decoded: DecodedForWorker | null = null;
      try {
        const buf = await file.arrayBuffer();
        const d = await decodeAudio(buf);
        // pcm.samples is the 24000 Hz Mel stream; sampleRate is 24000.
        const ms = (d.pcm.samples.length / d.sampleRate) * 1000;
        if (ms > MAX_AUDIO_MS) {
          setError(`Audio longer than 6:00 — got ${Math.ceil(ms / 1000)}s`);
          return;
        }
        decoded = { pcm: d.pcm, sampleRate: d.sampleRate };
        setAudio(file);
        setDecoded(decoded);
        setDurationMs(ms);
      } catch (err) {
        setError(`Could not decode audio: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [],
  );

  const runGenerate = useCallback(async () => {
    if (!audio || !decoded || generating) return;
    setGenerating(true);
    setError(null);
    setResult(null);

    // Terminate any prior worker
    workerRef.current?.terminate();
    workerRef.current = null;

    try {
      // Re-read the original bytes (for embedding in the .osz) and pass the main-thread
      // decoded PCM (handles Opus/MP3 the worker's Wasm decoder can't) alongside it.
      const audioBytes = await audio.arrayBuffer();
      const worker = new Worker(new URL("./ensomi.worker.ts", import.meta.url), { type: "module" });
      workerRef.current = worker;

      const res: EnsomiWorkerResult = await new Promise((resolve, reject) => {
        worker.onmessage = (e) => {
          const d = e.data as EnsomiWorkerResult;
          if (!d.ok) reject(new Error(d.error ?? "worker error"));
          else resolve(d);
        };
        // The Wasm core can throw synchronously (not just reject the Promise).
        // Catch both: the worker's own onerror (WebAssembly.RuntimeError, etc.)
        // AND any unhandled exception that bubbles up as a worker-level error.
        worker.onerror = (e) => {
          const msg = e instanceof ErrorEvent ? e.message : "worker error";
          reject(new Error(msg));
        };
        worker.postMessage(
          {
            kind: "generate",
            audioBytes,
            pcm: decoded.pcm,
            sampleRate: decoded.sampleRate,
            star,
            seed,
            title: audio.name.replace(/\.\w+$/, ""),
            artist: "Ensomi R2",
          },
          [audioBytes],
        );
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      workerRef.current?.terminate();
      workerRef.current = null;
      setGenerating(false);
    }
  }, [audio, decoded, generating, star, seed]);

  const downloadOsz = useCallback(() => {
    if (!result?.osz || !audio) return;
    const blob = new Blob([result.osz.buffer as ArrayBuffer], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${audio.name.replace(/\.\w+$/, "")}.osz`;
    a.click();
    URL.revokeObjectURL(url);
  }, [result, audio]);

  const noteCount = result?.chart?.objects.length ?? 0;

  return (
    <RouteShell title="Ensomi R2" backHref="/import">
      <label className="flex flex-col gap-1 text-sm" style={{ color: "var(--text-dim)" }}>
        Audio file (.mp3 / .ogg / .wav / .m4a / .webm, ≤ 10 MB, ≤ 6:00)
        <input
          type="file"
          accept=".mp3,.ogg,.wav,.m4a,.webm"
          onChange={(e) => void onAudioChange(e)}
          data-testid="ensomi-audio-input"
          className="db-file cursor-pointer rounded-[6px] border px-3 py-2 text-sm hover:border-[var(--you)]"
          style={{ color: "var(--text)", borderColor: "var(--line)", background: "var(--surface)" }}
        />
      </label>

      {audio && !result && (
        <p data-testid="ensomi-audio-selected" className="text-sm" style={{ color: "var(--text-dim)" }}>
          Audio: {audio.name} ({durationMs ? (durationMs / 1000).toFixed(1) : "?"} s)
        </p>
      )}

      <div className="flex flex-wrap gap-6 text-sm" style={{ color: "var(--text-dim)" }}>
        <label>
          Star
          <input
            type="number"
            min={1}
            max={10}
            step={0.5}
            value={star}
            onChange={(e) => setStar(Number(e.target.value))}
            data-testid="ensomi-star"
            className="ml-2 w-20 rounded-[6px] border px-2 py-1"
            style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
          />
        </label>
        <label>
          Seed
          <input
            type="number"
            min={0}
            value={seed}
            onChange={(e) => setSeed(Number(e.target.value))}
            data-testid="ensomi-seed"
            className="ml-2 w-24 rounded-[6px] border px-2 py-1"
            style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
          />
        </label>
      </div>

      <button
        type="button"
        onClick={() => void runGenerate()}
        disabled={!audio || !decoded || generating || !!result}
        data-testid="ensomi-generate-button"
        className="db-chamfer-sm w-fit cursor-pointer border px-6 py-3 text-lg disabled:cursor-not-allowed disabled:opacity-50"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--you)", fontFamily: "var(--font-mono)" }}
      >
        {generating ? "Generating…" : "Generate with Ensomi R2"}
      </button>

      {generating && (
        <p data-testid="ensomi-progress" className="text-sm" style={{ color: "var(--text-dim)" }}>
          Running Ensomi R2 in worker… (model load + generate, may take a few seconds on first run)
        </p>
      )}

      {error && (
        <p role="alert" data-testid="ensomi-error" style={{ color: "var(--warn)", fontFamily: "var(--font-mono)" }}>
          {error}
        </p>
      )}

      {result && (
        <div data-testid="ensomi-result" className="flex flex-col gap-3 text-sm" style={{ color: "var(--text-dim)" }}>
          <p data-testid="ensomi-summary">
            Chart generated: {noteCount} notes, {result.chart?.duration_ms ? `${(result.chart.duration_ms / 1000).toFixed(1)}s` : "?"}
          </p>
          <p>
            Model: {result.receipt?.model_name} {result.receipt?.model_version} — star {result.receipt?.star}, seed {result.receipt?.seed}
          </p>
          <button
            type="button"
            onClick={downloadOsz}
            data-testid="ensomi-download-osz"
            className="db-chamfer-sm w-fit cursor-pointer border px-6 py-3 text-lg"
            style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--you)", fontFamily: "var(--font-mono)" }}
          >
            Download .osz
          </button>
        </div>
      )}
    </RouteShell>
  );
}
