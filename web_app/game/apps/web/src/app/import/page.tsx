"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { canonicalizeBeatmap } from "@airhythm/shared";
import { decodeAudio, type AudioPCM } from "@ensomi/runtime";
import { importChartWithAudio, sha256Hex, type AudioMeta } from "../../library/db.js";
import { decideGenerateUi, GENERATE_TIMEOUT_MS, GENERATOR_ID, type GenerateUiDecision } from "./generate-q10.js";
import { runEnsomi } from "./generate-ensomi.js";
import { RouteShell } from "../../components/route-shell.js";

type ImportWarning = { code: string; message: string };

// W3 T20 (B3): durable upload flow. /import validates + decodes audio and chart files, then
// stores through the T18 library store (importChartWithAudio). The W2 sessionStorage hand-off
// is GONE — Play links via /play?libraryChartId=<id>.

// Q18 caps: audio ≤ 10 MB and ≤ 6 min. .osz gate mirrors osz-import's DEFAULT_ZIP_LIMITS
// (100 MB); .osu text files stay at 10 MB (beatmaps are KB-scale).
const AUDIO_EXTENSIONS = [".mp3", ".ogg", ".wav", ".m4a", ".webm"] as const;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_MS = 6 * 60 * 1000;
// DECODED-MEMORY CAP (round 3 P2): the file-size/duration limits do NOT bound PCM — after
// decodeAudioData, reject when decoded.numberOfChannels > 2 OR decoded.length × channels >
// 40_000_000 samples (~160 MB of f32 PCM). The committed 240 s mono fixtures sit far below.
const MAX_DECODED_CHANNELS = 2;
const MAX_DECODED_SAMPLES = 40_000_000;
const MAX_OSU_FILE_BYTES = 10 * 1024 * 1024;
const MAX_OSZ_FILE_BYTES = 100 * 1024 * 1024;

const MISSING_AUDIO_SONG_KEY = "file:missing-audio";

// W2 contract carried over: archive audio is hashed for songKey only — never stored, never played.
async function songKeyFor(
  audioFilename: string | null,
  entries: Map<string, Uint8Array> | null,
): Promise<string> {
  if (!audioFilename || !entries) return MISSING_AUDIO_SONG_KEY;
  const target = audioFilename.toLowerCase();
  for (const [name, bytes] of entries) {
    if (name.endsWith("/")) continue; // directory entry
    if (name.toLowerCase().endsWith(".osu")) continue;
    const base = name.split("/").pop()?.toLowerCase(); // archives often prefix paths
    if (base === target) {
      const copy = new Uint8Array(bytes); // ArrayBuffer-backed copy — satisfies BufferSource typing
      const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
      return `file:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return MISSING_AUDIO_SONG_KEY;
}

interface AudioPick {
  file: File;
  durationMs: number;
  meta: AudioMeta;
  // W7 T29 — the Ensomi generate flow's decode artifacts, produced by
  // @ensomi/runtime's MAIN-THREAD decodeAudio (R6) at pick time: the Mel
  // (24000 Hz) + BeatThis (22050 Hz) streams the worker needs and the Mel
  // rate. The plain import-chart flow keeps its own AudioContext decode.
  pcm: AudioPCM;
  sampleRate: number;
  // W7 T30 — display fields for the done card (generated vs imported)
  title: string;
  artist: string;
}
interface ChartPick {
  parsed: unknown; // canonicalized Beatmap (or the object the store's parseBeatmap accepts)
  warnings: ImportWarning[];
}

// Collapse run-on warning floods (e.g. an ensomi .osz emits one "hitSample data at N ms
// dropped" line per note). Group by code, count, and summarize the message so a 2,000-note
// chart renders as one "2,000× hitSample data dropped" line instead of 2,000.
interface GroupedWarning {
  code: string;
  count: number;
  message: string;
  sampleTimes: number[];
}
function aggregateWarnings(warnings: ImportWarning[]): GroupedWarning[] {
  const byCode = new Map<string, { count: number; times: number[]; message: string }>();
  for (const w of warnings) {
    const g = byCode.get(w.code) ?? { count: 0, times: [], message: w.message };
    g.count += 1;
    // Extract the trailing "at N ms" time for collapsible summarization.
    const m = /at (\d+) ms/.exec(w.message);
    if (m) g.times.push(Number(m[1]));
    byCode.set(w.code, g);
  }
  return Array.from(byCode.entries()).map(([code, g]) => ({
    code,
    count: g.count,
    // For repeated "… at N ms" messages, show the range instead of the first one.
    message:
      g.count > 1 && g.times.length === g.count
        ? `${g.message.replace(/\s*at \d+ ms/, "")} (${g.times[0]}–${g.times[g.times.length - 1]} ms)`
        : g.message,
    sampleTimes: g.times,
  }));
}

// W3 T25b fix r1 — the e2e seam (same NEXT_PUBLIC_E2E gate as `__lib` / `__w2`).
// W7 T29 Step 9 adds `holdGeneration`/`releaseGeneration`: a deterministic
// barrier that parks an in-flight run so Playwright can inspect the visible
// SYNTHESIZING… state and the disabled Generate button BEFORE releasing —
// it never relies on real inference timing.
declare global {
  interface Window {
    __importTest?: {
      /** Set the Q10 budget the NEXT generation run uses (ms). */
      setTimeoutMs(ms: number): void;
      /** The highest progress percentage reported so far (0 when no run started). */
      progressPeak(): number;
      /** How many generation runs have been STARTED on this page. */
      generationCount(): number;
      /** Park the NEXT generation before it starts (returns once parked). */
      holdGeneration(): void;
      /** Release a generation parked by holdGeneration(). */
      releaseGeneration(): void;
    };
  }
}

export default function ImportPage() {
  const [audio, setAudio] = useState<AudioPick | null>(null);
  const [chart, setChart] = useState<ChartPick | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ chartId: string; source: "import" | "generate" } | null>(null);
  // W3 T25 (B8b) — Generate state. W7 T29: the generator is Ensomi R2 (worker,
  // no per-chunk progress — the progress bar holds at its value while the run
  // is in flight). `generating` gates the button, `genDecision` is the Q10
  // failure surface (Retry / Cancel), and `abortRef` holds the AbortController
  // for the in-flight run.
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  // W3 T25b fix r1 — the Q10 decision is stored WHOLE, not just its message: the
  // pure `decideGenerateUi` table decides whether the error block, Retry and Cancel
  // are shown, so the decision module is load-bearing rather than advisory.
  const [genDecision, setGenDecision] = useState<GenerateUiDecision | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // W3 T25b fix r1 — the CURRENTLY selected audio (the same object the `audio`
  // state holds). A generation run captures the pick it started with and checks
  // this ref before it stores its chart: if the user re-picked the audio in the
  // meantime, the chart belongs to a selection that no longer exists and is
  // discarded instead of landing in the library.
  const audioRef = useRef<AudioPick | null>(null);
  // W3 T25b fix r1 — the Q10 budget the NEXT run uses. It lives in a REF, not in
  // state, so the e2e seam can set it SYNCHRONOUSLY: a state update would need a
  // re-render before the next run could read it, and the run could start first.
  const timeoutMsRef = useRef(GENERATE_TIMEOUT_MS);
  // The generator's progress is reported in percentages; the seam records the
  // HIGHEST value seen so a fast run cannot be missed by a polling observer.
  // T29: there is no per-chunk progress from the worker, so the peak jumps to
  // 100 only when the run settles; the bar itself is indeterminate-looking
  // (holds at a value) during the run.
  const progressPeakRef = useRef(0);
  // How many generation runs have been STARTED — the e2e seam reads it to prove
  // that Retry really starts ANOTHER run.
  const generationCountRef = useRef(0);
  // W7 T29 Step 9 — the deterministic in-flight barrier: when armed (holdGateRef
  // holds a pending promise), the next run parks until releaseGeneration() and
  // Playwright can inspect the visible in-flight state first.
  const holdGateRef = useRef<Promise<void> | null>(null);
  const holdReleaseRef = useRef<(() => void) | null>(null);
  // T29 Step 3 — the star/seed request knobs (defaults match the /ensomi page:
  // star 3.5, seed 0). Refs, not state: a run reads them once at start, and the
  // seam-free inputs update them without re-rendering an in-flight run.
  const starRef = useRef(3.5);
  const seedRef = useRef(0);
  // .osz archives with >1 difficulty stay in pending state; the user picks one, then parses.
  const [difficulties, setDifficulties] = useState<string[]>([]);
  const [difficulty, setDifficulty] = useState("");
  const [pending, setPending] = useState<{ entries: Map<string, Uint8Array> | null; text: string | null }>({
    entries: null,
    text: null,
  });

  // W3 T25 (B8b): unmounting mid-generation aborts the run — the Worker is terminated
  // by the generator's own cleanup path, so no orphan keeps streaming chunks.
  useEffect(() => () => abortRef.current?.abort(), []);

  // W3 T25b fix r1 — the e2e seam. Same NEXT_PUBLIC_E2E gate as the library
  // page's `__lib` and the play page's `__w2` (inlined at build by the
  // Playwright webServer's NEXT_PUBLIC_E2E=1). It lets the journey drive the
  // Q10 over-budget path with a TINY budget and — T29 Step 9 — park an
  // in-flight run deterministically. Production builds leave it unset → the
  // seam is absent.
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_E2E === "1") {
      window.__importTest = {
        setTimeoutMs: (ms: number) => {
          timeoutMsRef.current = ms;
        },
        progressPeak: () => progressPeakRef.current,
        generationCount: () => generationCountRef.current,
        holdGeneration: () => {
          holdGateRef.current = new Promise<void>((resolve) => {
            holdReleaseRef.current = resolve;
          });
        },
        releaseGeneration: () => {
          holdReleaseRef.current?.();
          holdReleaseRef.current = null;
          holdGateRef.current = null;
        },
      };
    }
  }, []);

  const fail = (msg: string): void => {
    setError(msg);
    setChart(null);
    setDone(null);
  };

  // ---- audio: extension + size gates, then decode in a THROWAWAY AudioContext (Q18 caps +
  // the authoritative decoded-memory cap live at this decoder boundary — see module caps).
  const onAudioChange = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    // W3 T25b fix r1: a NEW pick ABORTS the in-flight run. Without this the old
    // run kept going and its `setDone` fired against the new selection — the
    // user would be handed a chart built from the file they just replaced.
    abortRef.current?.abort();
    setError(null);
    setAudio(null);
    audioRef.current = null;
    setDone(null);
    setGenDecision(null); // W3 T25b fix r1: a fresh pick clears the previous generation failure
    const name = file.name.toLowerCase();
    const ext = name.slice(name.lastIndexOf("."));
    if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
      fail(`Unsupported audio type "${ext}" — expected .mp3, .ogg, .wav, .m4a, or .webm`);
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      fail(`Audio too large (${(file.size / (1024 * 1024)).toFixed(1)} MB) — limit is ${MAX_AUDIO_BYTES / (1024 * 1024)} MB`);
      return;
    }
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext();
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
      const durationMs = decoded.duration * 1000;
      if (durationMs > MAX_AUDIO_MS) {
        fail(`Audio longer than 6:00 (Q18) — got ${Math.ceil(durationMs / 1000)}s`);
        return;
      }
      // DECODED-MEMORY CAP: authoritative at this decoder boundary (round 3 P2).
      if (decoded.numberOfChannels > MAX_DECODED_CHANNELS) {
        fail(`Audio has ${decoded.numberOfChannels} channels — only ${MAX_DECODED_CHANNELS} (mono/stereo) are supported`);
        return;
      }
      if (decoded.length * decoded.numberOfChannels > MAX_DECODED_SAMPLES) {
        fail(`Audio exceeds the decoded-memory cap (~160 MB of PCM) — ${decoded.length} samples × ${decoded.numberOfChannels} ch > ${MAX_DECODED_SAMPLES}`);
        return;
      }
      // W7 T29 (R6): the GENERATE flow decodes with @ensomi/runtime's
      // main-thread decodeAudio — it produces the Mel (24000 Hz) + BeatThis
      // (22050 Hz) streams the worker's pipeline needs and handles Opus/MP3
      // the worker's Wasm decoder cannot. The plain import-chart flow above
      // keeps its own AudioContext decode. If the Ensomi decode fails (an
      // exotic container WebAudio accepts but Symphonia's codec table does
      // not), the pick still imports — Generate is the only thing disabled.
      let pcm: AudioPCM | null = null;
      let melRate = 0;
      try {
        const ensomi = await decodeAudio(await file.arrayBuffer());
        pcm = ensomi.pcm;
        melRate = ensomi.sampleRate;
      } catch {
        pcm = null;
        melRate = 0;
      }
      if (!pcm) {
        fail("Audio decoded for import, but the Ensomi generator cannot read this container — try .wav / .mp3 / .ogg");
        return;
      }
      const baseTitle = file.name.replace(/\.\w+$/, "");
      const pick: AudioPick = {
        file,
        durationMs,
        meta: { durationMs, sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels },
        pcm,
        sampleRate: melRate,
        title: baseTitle,
        artist: GENERATOR_ID,
      };
      audioRef.current = pick;
      setAudio(pick);
    } catch (err) {
      fail(`Could not decode audio: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (ctx && ctx.state !== "closed") void ctx.close();
    }
  };

  // ---- chart: .osu → parseOsu (A8 line-number messages flow through verbatim); .osz →
  // extractOsz + listOsuDifficulties (>1 → pick one); canonicalize → the object importChartWithAudio stores.
  const runParse = async (text: string, entries: Map<string, Uint8Array> | null): Promise<void> => {
    // Relative dynamic import: @airhythm/beatmap-formats is a sibling workspace package not
    // declared in @airhythm/web's dependencies (Files list forbids touching package.json).
    const { parseOsu, candidateFromParsed } = await import("../../../../../packages/beatmap-formats/src/index.js");
    const parsed = parseOsu(text); // throws (mode/4K violations) → caller catches
    const songKey = await songKeyFor(parsed.audioFilename, entries);
    const beatmap = canonicalizeBeatmap(candidateFromParsed(parsed, songKey));
    setChart({ parsed: beatmap, warnings: parsed.warnings });
  };

  const resetChartState = (): void => {
    setChart(null);
    setDifficulties([]);
    setDifficulty("");
    setPending({ entries: null, text: null });
    setDone(null);
    setError(null);
  };

  const onChartChange = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    resetChartState();
    const name = file.name.toLowerCase();
    const sizeCap = name.endsWith(".osz") ? MAX_OSZ_FILE_BYTES : MAX_OSU_FILE_BYTES;
    try {
      if (file.size > sizeCap) {
        fail(`file too large — limit is ${Math.round(sizeCap / (1024 * 1024))} MB`);
        return;
      }
      if (name.endsWith(".osz")) {
        const { extractOsz, listOsuDifficulties } = await import(
          "../../../../../packages/beatmap-formats/src/osz-import.js"
        );
        const { entries } = extractOsz(new Uint8Array(await file.arrayBuffer()));
        const diffs = listOsuDifficulties(entries);
        if (diffs.length === 0) throw new Error("osz: no .osu difficulty inside archive");
        if (diffs.length === 1) {
          const bytes = entries.get(diffs[0]!);
          if (!bytes) throw new Error("osz: difficulty entry missing from archive");
          await runParse(new TextDecoder().decode(bytes), entries);
          return;
        }
        setDifficulties(diffs); // >1 → difficulty select; parse on user pick
        setPending({ entries, text: null });
        setDifficulty("");
        return;
      }
      if (name.endsWith(".osu")) {
        await runParse(await file.text(), null);
        return;
      }
      fail(`Unsupported chart type "${name.slice(name.lastIndexOf("."))}" — expected .osu or .osz`);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  };

  const onDifficultyChange = async (value: string): Promise<void> => {
    setDifficulty(value);
    const bytes = pending.entries?.get(value);
    if (!bytes) return;
    const text = new TextDecoder().decode(bytes);
    setPending({ entries: pending.entries, text });
    try {
      setError(null);
      setChart(null);
      setDone(null);
      await runParse(text, pending.entries);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  };

  // ---- submit: both selected → importChartWithAudio (single-transaction atomic store write)
  const onSubmit = async (): Promise<void> => {
    if (!audio || !chart || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const audioBytes = await audio.file.arrayBuffer();
      const { chartId } = await importChartWithAudio({
        chart: chart.parsed,
        audioBytes,
        audioMeta: audio.meta, // decode already happened for the Q18 caps (T18 metadata contract)
      });
      setDone({ chartId, source: "import" });
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  // ---- W7 T29 — Generate with Ensomi R2: audio only, no chart file needed.
  //
  // The audio was ALREADY decoded at pick time (R6: @ensomi/runtime's
  // main-thread decodeAudio — the pick carries pcm + sampleRate). Here the
  // original bytes are re-read, hashed for the songKey (the hash importChart
  // will compute over the same bytes), and handed to the adapter, which
  // transfers them into the worker. The worker's cleaned .osu comes back and
  // the adapter converts it parseOsu → candidateFromParsed → durationMs
  // override → canonicalizeGeneratedChart — the SAME boundary an imported
  // chart crosses (one validation boundary, one atomic store write).
  const runGenerate = async (): Promise<void> => {
    // The ref is the guard, not the state: `generating` in this closure is the value
    // from the render that produced the handler, so two rapid clicks could both pass
    // a state check. `abortRef.current` is set synchronously, before any await, and
    // it is CLEARED by the `finally` below — so it marks "a run is in flight".
    if (!audio || abortRef.current !== null) return;
    const controller = new AbortController();
    abortRef.current = controller;
    generationCountRef.current++;
    setGenerating(true);
    setGenDecision(null);
    setProgress(0);
    progressPeakRef.current = 0;
    // The pick this run belongs to. If the user re-picks the audio while the run
    // is in flight, `audioRef.current` no longer points at this object and the
    // run's result is discarded instead of being published for the new pick.
    const pick = audio;
    // T29 Step 9 — the e2e barrier: an armed gate parks the run (visible
    // SYNTHESIZING…, Generate disabled) until releaseGeneration() fires.
    if (holdGateRef.current) {
      const gate = holdGateRef.current;
      holdGateRef.current = null;
      await gate;
      // A cancel (or unmount) while parked must NOT resume into a run.
      if (controller.signal.aborted) {
        abortRef.current = null;
        setGenerating(false);
        return;
      }
    }
    try {
      const audioBytes = await pick.file.arrayBuffer();
      // Hash BEFORE the adapter's transfer detaches the buffer: the songKey
      // here and the audioHash importChartWithAudio computes must agree.
      const audioHash = await sha256Hex(audioBytes);
      // The adapter's transfer-list postMessage DETACHES the buffer it sends —
      // hand it its OWN copy, so this scope's audioBytes stays alive for the
      // store call below (a detached buffer throws DataCloneError in
      // IndexedDB and silently hashes to the empty digest — C1 fix r1).
      const { beatmap } = await runEnsomi({
        star: starRef.current,
        seed: seedRef.current,
        title: pick.file.name.replace(/\.\w+$/, ""),
        artist: GENERATOR_ID,
        timeoutMs: timeoutMsRef.current,
        songKey: `file:${audioHash}`,
        signal: controller.signal,
        audio: {
          bytes: audioBytes.slice(0),
          pcm: pick.pcm,
          sampleRate: pick.sampleRate,
          durationMs: pick.durationMs,
        },
      });
      // Persist through the SAME boundary as an imported chart — one validation
      // boundary, one atomic store write, one Play link. The chart arrives
      // ALREADY canonicalized (the adapter's conversion path ends in
      // canonicalizeGeneratedChart), so both origins share one chartJson shape
      // and one chartHash convention.
      //
      // The user re-picked the audio while this run was in flight → the chart
      // belongs to a selection that no longer exists. Discard it BEFORE it is
      // stored, so no orphan library row is created for a replaced file. (The
      // abort in `onAudioChange` already stopped the generation; this covers the
      // window where it had already finished generating.)
      if (audioRef.current !== pick) return;
      const { chartId } = await importChartWithAudio({
        chart: beatmap,
        audioBytes,
        audioMeta: pick.meta, // decode already happened for the Q18 caps (T18 metadata contract)
      });
      progressPeakRef.current = 100;
      setProgress(100);
      setDone({ chartId, source: "generate" });
    } catch (err) {
      // Q10: a failure (or the budget) is a VISIBLE state with Retry / Cancel —
      // never a silent generator switch. ensomi-r2 stays the only generator.
      // The DECISION is the pure `decideGenerateUi` table (unit-tested); this is
      // only the wiring. A USER-initiated cancel is not a failure: the run simply
      // stops (the progress block disappears and Generate re-enables). The
      // request budget timeout does NOT set the abort flag, so it surfaces here
      // as a failure with a `timeout` code.
      const decision = decideGenerateUi({ cancelled: controller.signal.aborted, error: err });
      setGenDecision(decision.showError ? decision : null);
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  };

  // Cancel: aborts the AbortController of the in-flight run (the generator's own
  // cleanup terminates the Worker) and dismisses a surfaced failure. The two Cancel
  // buttons share the testid but never coexist — a run clears `genDecision` before it
  // sets `generating`, and the failure block only renders when no run is in flight.
  const cancelGenerate = (): void => {
    abortRef.current?.abort();
    setGenDecision(null);
  };

  // Visual-upgrade Task 9b — the dropzone status badge. "loaded" = a pick was accepted,
  // "pending" = nothing yet (or a pick failed). `--green` / `--warn` keep the house
  // tokens; the badge carries NO testid — the `audio-selected` readout is the status
  // of record (the e2e asserts it).
  const badge = (loaded: boolean, label: string): React.ReactNode => (
    <span
      className="db-chamfer-sm px-2 py-0.5 text-[10px] tracking-[0.14em]"
      style={{
        color: loaded ? "var(--green)" : "var(--text-dim)",
        border: `1px solid ${loaded ? "rgba(74, 222, 128, 0.4)" : "var(--line)"}`,
        background: "var(--surface)",
        fontFamily: "var(--font-mono)",
      }}
    >
      {loaded ? `● ${label}` : `○ ${label}`}
    </span>
  );

  return (
    <RouteShell title="Import" backHref="/">
      {/* Task 9b — two-column tactical layout: 01 source dropzones left, the
          Ensomi R2 synthesis panel right. */}
      <div className="grid w-full grid-cols-1 md:grid-cols-2" style={{ gap: "var(--layout-grid-gap)" }}>
        <section aria-label="Source files" className="flex flex-col" style={{ gap: "var(--layout-section-gap)" }}>
          <h2 className="text-xs tracking-[0.2em]" style={{ color: "var(--you)", fontFamily: "var(--font-mono)" }}>
            01 // SOURCE FILES
          </h2>
          <div
            className="db-chamfer-sm flex flex-col"
            style={{
              border: "1px dashed var(--line-bright)",
              background: "var(--surface)",
              transition: "border-color 200ms cubic-bezier(0.22,1,0.36,1), box-shadow 200ms cubic-bezier(0.22,1,0.36,1)",
              padding: "var(--layout-card-padding)",
              gap: "var(--layout-card-gap)"
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs" style={{ color: "var(--text-soft)" }}>Audio file (.mp3 / .ogg / .wav / .m4a / .webm)</span>
              {badge(audio !== null, "AUDIO")}
            </div>
            <label className="flex flex-col gap-1 text-sm">
              <input
                type="file"
                accept={AUDIO_EXTENSIONS.join(",")}
                onChange={(e) => void onAudioChange(e)}
                data-testid="import-audio-input"
                className="db-file w-full max-w-full min-w-0 cursor-pointer rounded-[6px] border px-3 py-2 text-sm hover:border-[var(--you)]"
                style={{ color: "var(--text)", borderColor: "var(--line)", background: "var(--bg)" }}
              />
            </label>
            {audio !== null && !done && (
              <p data-testid="audio-selected" className="text-sm" style={{ color: "var(--text-soft)" }}>
                Audio: {audio.file.name} ({(audio.durationMs / 1000).toFixed(1)} s · {(audio.file.size / 1024).toFixed(0)} KB)
              </p>
            )}
          </div>
          <div
            className="db-chamfer-sm flex flex-col"
            style={{
              border: "1px dashed var(--line-bright)",
              background: "var(--surface)",
              transition: "border-color 200ms cubic-bezier(0.22,1,0.36,1), box-shadow 200ms cubic-bezier(0.22,1,0.36,1)",
              padding: "var(--layout-card-padding)",
              gap: "var(--layout-card-gap)"
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs" style={{ color: "var(--text-soft)" }}>Chart file (.osu / .osz)</span>
              {badge(chart !== null || pending.entries !== null, "CHART")}
            </div>
            <label className="flex flex-col gap-1 text-sm">
              <input
                type="file"
                accept=".osu,.osz"
                onChange={(e) => void onChartChange(e)}
                data-testid="import-file-input"
                className="db-file w-full max-w-full min-w-0 cursor-pointer rounded-[6px] border px-3 py-2 text-sm hover:border-[var(--you)]"
                style={{ color: "var(--text)", borderColor: "var(--line)", background: "var(--bg)" }}
              />
            </label>
            {difficulties.length > 1 && (
              <label className="flex items-center gap-2 text-sm" style={{ color: "var(--text-dim)" }}>
                Difficulty
                <select
                  value={difficulty}
                  onChange={(e) => void onDifficultyChange(e.target.value)}
                  data-testid="difficulty-select"
                  className="rounded-[6px] border px-2 py-1"
                  style={{ borderColor: "var(--line)", background: "var(--bg)", color: "var(--text)" }}
                >
                  <option value="" disabled>
                    Pick a difficulty…
                  </option>
                  {difficulties.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {error && (
            <p role="alert" data-testid="import-error" style={{ color: "var(--warn)", fontFamily: "var(--font-mono)" }}>
              {error}
            </p>
          )}
          {audio && chart && !done && (
            <button
              type="button"
              onClick={() => void onSubmit()}
              disabled={submitting}
              data-testid="import-submit"
              className="db-chamfer-sm w-fit cursor-pointer border text-base disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                padding: "var(--layout-button-padding)",
                borderColor: "var(--line-bright)",
                background: "var(--surface-alt)",
                color: "var(--you)",
                fontFamily: "var(--font-mono)",
              }}
            >
              {submitting ? "Importing…" : "Import"}
            </button>
          )}
        </section>

        <section aria-label="Ensomi R2 synthesis" className="flex flex-col" style={{ gap: "var(--layout-section-gap)" }}>
          <h2 className="text-xs tracking-[0.2em]" style={{ color: "var(--energy)", fontFamily: "var(--font-mono)" }}>
            02 // ENSOMI R2 SYNTHESIS
          </h2>
          <p className="max-w-md text-xs" style={{ color: "var(--text-dim)" }}>
            No chart? Synthesize one from the audio — {GENERATOR_ID} runs locally, audio never leaves
            this device.
          </p>
          {/* Visual separator showing this is only needed when no .osu/.osz chart is provided */}
          <div className="relative" style={{ marginBottom: "var(--layout-section-gap)" }}>
            <div className="absolute inset-0 flex items-center" style={{ borderBottom: "1px dashed var(--line)" }} />
            <span className="relative bg-surface px-2 text-xs" style={{ color: "var(--text-dim)" }}>
              OPTIONAL: Only needed without .osu/.osz chart
            </span>
          </div>
          <div className="flex flex-wrap text-sm" style={{ color: "var(--text-dim)", gap: "var(--layout-control-gap)" }}>
            <label>
              Star (1.0–10.0)
              <input
                type="number"
                min={1.0}
                max={10.0}
                step={0.5}
                defaultValue={3.5}
                onChange={(e) => {
                  starRef.current = Number(e.target.value);
                }}
                data-testid="generate-star"
                className="ml-2 w-20 rounded-[6px] border px-2 py-1"
                style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
              />
            </label>
            <label>
              Seed (≥0, 0 = random)
              <input
                type="number"
                min={0}
                defaultValue={0}
                onChange={(e) => {
                  seedRef.current = Number(e.target.value);
                }}
                data-testid="generate-seed"
                className="ml-2 w-24 rounded-[6px] border px-2 py-1"
                style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
              />
            </label>
            <button
              type="button"
              data-testid="generate-seed-random"
              onClick={() => {
                seedRef.current = Math.floor(Math.random() * 2147483647);
              }}
              className="db-chamfer-sm cursor-pointer border px-3 py-1.5 text-xs self-end"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
            >
              Randomize
            </button>
          </div>
          <div style={{ marginTop: "var(--layout-section-gap)" }}>
            <button
              type="button"
              data-testid="generate-button"
              onClick={() => void runGenerate()}
              disabled={!audio || submitting || generating || done !== null}
              className="db-chamfer-sm w-fit cursor-pointer border disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                borderColor: "var(--line-bright)",
                background: "var(--surface-alt)",
                color: "var(--you)",
                fontFamily: "var(--font-mono)",
                letterSpacing: "0.08em",
                padding: "var(--layout-button-padding)",
                fontSize: "0.875rem"
              }}
            >
              {generating ? "Generating…" : "Generate with Ensomi R2"}
            </button>
          </div>
          {!audio && (
            <p className="text-xs" style={{ color: "var(--text-dim)", marginTop: "var(--layout-control-gap)" }}>
              Select an audio file first to enable generation
            </p>
          )}

          {generating && (
            <div data-testid="generate-progress" className="flex flex-col text-sm" style={{ marginTop: "var(--layout-section-gap)", gap: "var(--layout-control-gap)" }}>
              <p style={{ color: "var(--text-soft)", fontFamily: "var(--font-mono)" }}>SYNTHESIZING…</p>
              {/* Task 9b — the waveform progress bar: a 32-bar spectrum whose
                  bars rise/fall on the db-wave keyframe (frozen under
                  reduced-motion at the 50% mid-height, the spec's static
                  equivalent). The native <progress> is kept as the value of
                  record (aria-progressbar); the bars are the decoration. */}
              <div aria-hidden className="flex h-10 items-end gap-1">
                {Array.from({ length: 32 }, (_, i) => (
                  <span
                    key={i}
                    className="db-wave h-1/2 flex-1"
                    style={{
                      background: i % 4 === 0 ? "var(--energy)" : "var(--you)",
                      opacity: 0.55,
                      animationDelay: `${(i % 8) * 90}ms`,
                    }}
                  />
                ))}
              </div>
              {/* T29: the Ensomi worker reports no per-chunk progress, so the bar is
                  indeterminate while the run is in flight; the seam's progressPeak
                  jumps to 100 when the run settles. The native <progress> is kept as
                  the aria-progressbar of record. */}
              <progress className="w-full" />
              {/* Cancel aborts the AbortController of the in-flight run — the adapter
                  TERMINATES the worker on abort (R1). The error block's Cancel carries
                  the same testid, but the two never coexist: a run clears `genDecision`
                  before it sets `generating`. */}
              <button
                type="button"
                data-testid="generate-cancel"
                onClick={cancelGenerate}
                className="db-chamfer-sm w-fit cursor-pointer border text-sm"
                style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
              >
                Cancel
              </button>
            </div>
          )}

          {genDecision?.showError && (
            // Q10: a failed or over-budget generation is a VISIBLE state offering Retry and
            // Cancel. ensomi-r2 is the only generator and stays the one used — never a silent
            // switch to another generator. `data-generator` names the generator the run
            // actually used, so the "no silent switch" rule is observable in the DOM.
            <div
              data-testid="generate-error"
              data-generator={GENERATOR_ID}
              role="alert"
              className="flex flex-col gap-2 text-sm"
            >
              <p style={{ color: "var(--warn)" }}>{genDecision.message}</p>
              <div className="flex" style={{ gap: "var(--layout-control-gap)" }}>
                {genDecision.showRetry && (
                  <button
                    type="button"
                    data-testid="generate-retry"
                    onClick={() => void runGenerate()}
                    className="db-chamfer-sm w-fit cursor-pointer border text-sm"
                    style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line-bright)", background: "var(--surface-alt)", color: "var(--you)" }}
                  >
                    Retry
                  </button>
                )}
                {genDecision.showCancel && (
                  <button
                    type="button"
                    data-testid="generate-cancel"
                    onClick={cancelGenerate}
                    className="db-chamfer-sm w-fit cursor-pointer border text-sm"
                    style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Task 9b — the structured warnings accordion: one <details> per
              grouped code, count in the summary, the aggregated message
              inside. The no-warnings state reads "clean". */}
          {chart && (
            <details className="db-chamfer-sm border p-3 text-sm" style={{ borderColor: "var(--line)", background: "var(--surface)" }} data-testid="import-warnings">
              <summary className="cursor-pointer text-xs tracking-[0.14em]" style={{ color: "var(--text-soft)", fontFamily: "var(--font-mono)" }}>
                {chart.warnings.length === 0 ? "CHART // NO WARNINGS" : `CHART // ${chart.warnings.length} WARNING${chart.warnings.length === 1 ? "" : "S"}`}
              </summary>
              <div className="mt-2 flex flex-col gap-1">
                {chart.warnings.length === 0 ? (
                  <p style={{ color: "var(--text-dim)" }}>
                    Chart: {String((chart.parsed as { meta?: { title?: string } }).meta?.title ?? "parsed")} — no warnings
                  </p>
                ) : (
                  aggregateWarnings(chart.warnings).map((g, i) => (
                    <p key={`${g.code}-${i}`}>
                      <code style={{ color: "var(--warn)" }}>{g.code}</code>
                      {g.count > 1 && <span style={{ color: "var(--text-dim)" }}> — {g.count}×</span>}{" "}
                      <span style={{ color: "var(--text-soft)" }}>{g.message}</span>
                    </p>
                  ))
                )}
              </div>
            </details>
          )}

          {done && (
            /* Task 9b — the dual-action completion card: Play (primary) routes
               /play?libraryChartId=, Library (secondary) routes /library. */
            <div className="db-hud-panel db-chamfer flex flex-col" style={{ gap: "var(--layout-card-gap)", padding: "var(--layout-card-padding)" }} data-testid="import-done">
              <p data-testid="import-summary" style={{ color: "var(--you)", fontFamily: "var(--font-mono)" }}>
                {done.source === "generate" ? "Chart generated." : "Import complete."}
              </p>
              <p
                style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginBottom: 8 }}
              >
                {done.source === "generate"
                  ? `Title: ${audioRef.current?.title ?? "Generated"} • Artist: ${audioRef.current?.artist ?? GENERATOR_ID}`
                  : `Title: ${(chart?.parsed as { meta?: { title?: string; artist?: string } } | null)?.meta?.title ?? audioRef.current?.file.name} • Artist: ${(chart?.parsed as { meta?: { artist?: string } } | null)?.meta?.artist ?? "imported"}`}
              </p>
              <div className="flex" style={{ gap: "var(--layout-control-gap)" }}>
                <Link
                  href={`/play?libraryChartId=${done.chartId}`}
                  className="db-chamfer-sm border text-base"
                  style={{
                    padding: "var(--layout-button-padding)",
                    borderColor: "var(--line-bright)",
                    background: "var(--surface-alt)",
                    color: "var(--you)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  Play
                </Link>
                <Link
                  href="/library"
                  className="db-chamfer-sm border text-base"
                  style={{
                    padding: "var(--layout-button-padding)",
                    borderColor: "var(--line)",
                    background: "var(--surface)",
                    color: "var(--text-dim)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  Library
                </Link>
                <Link
                  href={`/editor?chart=${done.chartId}`}
                  className="db-chamfer-sm border text-base"
                  style={{
                    padding: "var(--layout-button-padding)",
                    borderColor: "var(--line-bright)",
                    background: "var(--surface)",
                    color: "var(--you)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  Editor
                </Link>
              </div>
            </div>
          )}
        </section>
      </div>
    </RouteShell>
  );
}
