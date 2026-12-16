// apps/web/src/app/import/generate-ensomi.ts
//
// W7 T29 — the app's call into the Ensomi R2 generator, replacing flux-v1
// (generate-run.ts, deleted). The actual generation runs in the EXISTING
// /ensomi demo worker (src/app/ensomi/ensomi.worker.ts) — same URL, same
// protocol; this module only drives it.
//
// T29 rulings:
// - R1 lifecycle: the Worker is spawned LAZILY on the first request (it does
//   not pre-exist before Generate). The first request's timeout covers Worker
//   startup + model load + generation; a warm Worker gets a fresh per-request
//   timeout. Timeout or cancel TERMINATES the Worker; the next request creates
//   a replacement (and reloads models). Idle time never consumes the timeout.
// - R3 conversion: the worker's `osu` string is a shiftTimeline-CLEANED .osu
//   TEXT INPUT to the adapter — the timeline is cleaned exactly ONCE, in the
//   worker (shiftTimeline), and this adapter must NOT clean again. The string
//   goes through parseOsu → candidateFromParsed → durationMs override →
//   canonicalizeGeneratedChart. A direct worker-Chart mapping is forbidden.
// - R6 decode: the caller (page) decodes audio on the MAIN thread via
//   @ensomi/runtime's decodeAudio and hands PCM + raw bytes here — the page's
//   AudioContext decodeAudioData path is gone from the generate flow.

import type { AudioPCM, Chart, GenerationReceipt } from "@ensomi/runtime";
import { EnsomiGenerateError } from "./generate-q10.js";

/**
 * The request the worker accepts (mirrors ensomi.worker.ts's GenerateRequest;
 * re-typed here so the adapter does not import a worker module into the page
 * bundle — importing the worker file would also pull fflate/loadModels into
 * the main chunk).
 */
export interface EnsomiGenerateRequest {
  kind: "generate";
  audioBytes: ArrayBuffer;
  pcm: AudioPCM;
  sampleRate: number;
  star: number;
  seed: number;
  title?: string;
  artist?: string;
}

/** The worker's reply on success (its GenerateResult with ok: true). */
export interface EnsomiGenerateSuccess {
  ok: true;
  chart: Chart;
  osu: string;
  osz?: Uint8Array;
  receipt: GenerationReceipt;
}

/** The worker's reply on failure (its GenerateResult with ok: false). */
export interface EnsomiGenerateFailure {
  ok: false;
  error: string;
}

export type EnsomiGenerateResult = EnsomiGenerateSuccess | EnsomiGenerateFailure;

/** The raw worker reply as the worker actually posts it (union may be widened). */
type WorkerReply = EnsomiGenerateResult;

/**
 * The Worker factory seam — `new Worker(new URL("./ensomi.worker.ts",
 * import.meta.url), { type: "module" })` in production. Unit tests inject a
 * deterministic fake (R4: no real models, no real Worker).
 */
export type EnsomiWorkerFactory = () => {
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  terminate: () => void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => void;
  dispatchEvent: (event: Event) => boolean;
};

/** The audio the caller has already prepared for generation. */
export interface EnsomiAudioInput {
  /** The ORIGINAL file bytes — hashed for songKey and embedded in the .osz. */
  bytes: ArrayBuffer;
  /** Main-thread decodeAudio() output (Mel@24000 + BeatThis@22050 streams). */
  pcm: AudioPCM;
  /** The Mel sample rate decodeAudio returns (24000). */
  sampleRate: number;
  /** The SOURCE AUDIO's known duration (ms) — computed at decode time; the
   * stored beatmap's durationMs comes from HERE, never from Chart.duration_ms
   * or the .osu alone. */
  durationMs: number;
}

export interface RunEnsomiOptions {
  star: number;
  seed: number;
  title?: string;
  artist?: string;
  /** The per-request budget in ms (covers Worker startup + model load + generation). */
  timeoutMs: number;
  /**
   * The songKey the stored chart carries — `file:<sha256>` of the SAME bytes
   * being sent to the worker. The caller hashes BEFORE calling (the transfer
   * below detaches `audio.bytes`); the adapter never re-reads the bytes.
   */
  songKey: string;
  /** Fired when the USER cancels — the adapter terminates the Worker. */
  signal?: AbortSignal;
  /** Worker factory override for tests. */
  createWorker?: EnsomiWorkerFactory;
  /** The audio the caller has already prepared for generation. */
  audio: EnsomiAudioInput;
}

/** A structured generation failure lives in generate-q10.ts beside the decision
 * table (the FluxGenerateError precedent); the adapter rejects with it. */

/**
 * The production Worker factory. Kept in a function so importing this module
 * never constructs a Worker (R1: the worker is spawned lazily, per request).
 * It reuses the /ensomi demo worker's URL — the SAME protocol and module.
 */
export const defaultEnsomiWorkerFactory = (): Worker =>
  new Worker(new URL("../ensomi/ensomi.worker.ts", import.meta.url), { type: "module" });

/**
 * The worker's .osu is ALREADY cleaned exactly once (shiftTimeline in the
 * worker). This adapter must NOT shift again — the parser/canonicalizer
 * reject any invalid output below with the `validation` code (Q10).
 */

/** The full conversion path: cleaned .osu text → Beatmap ready to store. */
export async function ensomiOsuToBeatmap(
  osu: string,
  songKey: string,
  durationMs: number,
): Promise<import("@airhythm/shared").Beatmap> {
  const { parseOsu, candidateFromParsed } = await import(
    "../../../../../packages/beatmap-formats/src/index.js"
  );
  const parsed = parseOsu(osu);
  const candidate = candidateFromParsed(parsed, songKey) as {
    song: { durationMs: number };
  };
  // T29 Step 8: the stored beatmap's duration comes from the SOURCE AUDIO's
  // known duration, NOT candidateFromParsed's last-note+1 heuristic and not
  // Chart.duration_ms. Overriding before canonicalization means pulses
  // (derived against the .osu's own duration inside candidateFromParsed) stay
  // valid: audio durationMs ≥ last-note time for a real generation, and
  // canonicalizeBeatmap's superRefine re-checks every note against the final
  // value (a stray note past the audio's end is a `validation` failure, the
  // correct Q10 code).
  candidate.song.durationMs = Math.max(1, Math.round(durationMs));
  const { canonicalizeGeneratedChart } = await import("./generate-boundary.js");
  return canonicalizeGeneratedChart(candidate);
}

/**
 * Run one Ensomi R2 generation under the caller's budget.
 *
 * Resolves with the worker's success payload PLUS the converted `beatmap`
 * (the R3 conversion path applied). Rejects with `EnsomiGenerateError`:
 * `timeout` (over budget), `cancelled` (user abort), `internal` (worker
 * error), `validation` (parser/canonicalization rejected the .osu).
 *
 * Worker lifecycle (R1): every request creates its OWN Worker and terminates
 * it at the end — timeout or cancel TERMINATE (mandatory); success ALSO
 * terminates (the /ensomi page's pattern). Fresh-worker-per-request
 * trivially satisfies "the next request creates a replacement (and reloads
 * models)", and the timeout always covers startup + model load + generation
 * because every request gets a fresh Worker; idle time never touches the
 * clock. Nothing pre-exists before the caller runs a request (lazy spawn:
 * the Worker is constructed inside `runEnsomi`).
 */
export async function runEnsomi(opts: RunEnsomiOptions): Promise<{
  beatmap: Awaited<ReturnType<typeof ensomiOsuToBeatmap>>;
  osu: string;
  chart: Chart;
  osz?: Uint8Array;
  receipt: GenerationReceipt;
}> {
  const createWorker = opts.createWorker ?? defaultEnsomiWorkerFactory;
  const worker = createWorker();

  // R1: timeout or cancel TERMINATES the worker — AND rejects the pending
  // reply promise (a terminated worker never posts again, so without an
  // explicit reject the await would hang forever).
  let timedOut = false;
  let pendingReject: ((err: EnsomiGenerateError) => void) | null = null;
  const timer = setTimeout(() => {
    timedOut = true;
    worker.terminate();
    pendingReject?.(new EnsomiGenerateError("timeout", `ensomi request exceeded ${opts.timeoutMs} ms`));
  }, opts.timeoutMs);

  const abort = (): void => {
    worker.terminate();
    pendingReject?.(new EnsomiGenerateError("cancelled", "generation cancelled"));
  };
  opts.signal?.addEventListener("abort", abort, { once: true });

  try {
    const reply = await new Promise<WorkerReply>((resolve, reject) => {
      pendingReject = reject;
      worker.onmessage = (e: MessageEvent) => {
        resolve(e.data as WorkerReply);
      };
      worker.onerror = (e: ErrorEvent) => {
        reject(new EnsomiGenerateError("internal", e.message || "worker error"));
      };
      const req: EnsomiGenerateRequest = {
        kind: "generate",
        audioBytes: opts.audio.bytes,
        pcm: opts.audio.pcm,
        sampleRate: opts.audio.sampleRate,
        star: opts.star,
        seed: opts.seed,
        title: opts.title,
        artist: opts.artist,
      };
      // The worker owns audioBytes after this (transferred) — the page must
      // have read/hashed its copy beforehand.
      worker.postMessage(req, [opts.audio.bytes]);
    });
    pendingReject = null;

    if (!reply.ok) {
      // The worker catches its own errors and posts { ok:false, error }.
      throw new EnsomiGenerateError("internal", reply.error);
    }

    // ---- R3 conversion path (NOT a direct Chart mapping) ----
    // opts.songKey was hashed by the caller over the SAME bytes BEFORE the
    // transfer detached them — the adapter never re-reads the bytes.
    let beatmap: Awaited<ReturnType<typeof ensomiOsuToBeatmap>>;
    try {
      beatmap = await ensomiOsuToBeatmap(reply.osu, opts.songKey, opts.audio.durationMs);
    } catch (err) {
      // R3: parser/canonicalizer rejections carry the Q10 `validation` code —
      // the worker produced an .osu the beatmap pipeline cannot accept.
      if (err instanceof EnsomiGenerateError) throw err;
      throw new EnsomiGenerateError(
        "validation",
        err instanceof Error ? err.message : "ensomi .osu failed beatmap conversion",
      );
    }
    return {
      beatmap,
      osu: reply.osu,
      chart: reply.chart,
      osz: reply.osz,
      receipt: reply.receipt,
    };
  } catch (err) {
    if (timedOut) {
      throw err instanceof EnsomiGenerateError
        ? err
        : new EnsomiGenerateError("timeout", `ensomi request exceeded ${opts.timeoutMs} ms`);
    }
    if (opts.signal?.aborted) {
      throw err instanceof EnsomiGenerateError
        ? err
        : new EnsomiGenerateError("cancelled", "generation cancelled");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", abort);
    // Success ALSO terminates: fresh-worker-per-request (see docstring).
    worker.terminate();
  }
}
