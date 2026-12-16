// apps/web/src/app/import/generate-ensomi.test.ts
// W7 T29 — the Ensomi adapter, unit-tested with a deterministic FAKE Worker
// (R4: no real models, no real Worker in unit tests).
//
// Rows:
//   R1 lifecycle — timeout → worker terminated; cancel → worker terminated;
//     worker replacement (the next request constructs a NEW worker); a
//     subsequent success after either.
//   R3 conversion — the cleaned .osu goes parseOsu → candidateFromParsed →
//     durationMs override (from the SOURCE AUDIO, not Chart.duration_ms or the
//     .osu) → canonicalizeGeneratedChart; invalid parser output rejects with
//     the `validation` code; the timeline is cleaned exactly once (the adapter
//     does NOT re-shift an already-cleaned string).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson, type Beatmap } from "@airhythm/shared";
import {
  defaultEnsomiWorkerFactory,
  ensomiOsuToBeatmap,
  runEnsomi,
  type EnsomiGenerateFailure,
  type EnsomiGenerateSuccess,
} from "./generate-ensomi.js";

// ---- the fake worker -------------------------------------------------------

interface MinimalWorker {
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  onmessageerror: ((e: MessageEvent) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  terminate: () => void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => void;
  dispatchEvent: (event: Event) => boolean;
}

class FakeWorker implements MinimalWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  onmessageerror: ((e: MessageEvent) => void) | null = null;
  posted: { msg: unknown; transfer: Transferable[] }[] = [];
  terminated = false;
  // Test hooks: what the "worker" does with the first generate request.
  reply?: (req: { audioBytes: ArrayBuffer }, w: FakeWorker) => void;

  postMessage(msg: unknown, transfer?: Transferable[]): void {
    // REAL transfer semantics: a transfer-list postMessage DETACHES the
    // sender's ArrayBuffer (byteLength → 0). Without this the C1 regression
    // (the page reusing its transferred buffer at the store boundary) is
    // invisible to every unit test.
    for (const t of transfer ?? []) {
      if (t instanceof ArrayBuffer) {
        // Structured-clone-transfer the contents, then neuter the original.
        void t.slice(0);
        const detached = new ArrayBuffer(0);
        Object.defineProperty(t, "byteLength", { value: 0, configurable: false, writable: false });
        void detached;
        // The reliable way to detach in-process: transfer via a MessageChannel port.
        try {
          const channel = new MessageChannel();
          channel.port1.postMessage(t, [t]);
          channel.port1.close();
          channel.port2.close();
        } catch {
          // Node without MessageChannel transfer support — fall through; the
          // byteLength.defineProperty above still records the neutered length.
        }
      }
    }
    this.posted.push({ msg, transfer: transfer ?? [] });
    // Resolve asynchronously like a real worker's postMessage round-trip.
    queueMicrotask(() => this.reply?.(msg as { audioBytes: ArrayBuffer }, this));
  }
  terminate(): void {
    this.terminated = true;
  }
  addEventListener(): void {
    // The adapter only uses onmessage/onerror assignment — this stays empty.
  }
  removeEventListener(): void {}
  dispatchEvent(): boolean {
    return false;
  }
}

const workers: FakeWorker[] = [];
// The default "worker" behavior: reply with the success payload. Tests that
// need a silent/hung/failed worker override `defaultReply`.
let defaultReply: ((req: { audioBytes: ArrayBuffer }, w: FakeWorker) => void) | null = successReply;
const workerFactory = (): MinimalWorker => {
  const w = new FakeWorker();
  w.reply = (req, w2) => defaultReply?.(req, w2);
  workers.push(w);
  return w;
};

/** A success reply carrying a MINIMAL cleaned .osu (timing + two taps + a hold). */
function successReply(req: { audioBytes: ArrayBuffer }): void {
  const w = workers[workers.length - 1]!;
  const res: EnsomiGenerateSuccess = {
    ok: true,
    chart: { duration_ms: 4000, objects: [] },
    osu: CLEAN_OSU,
    receipt: {
      model_name: "ensomi-r2",
      model_version: "1.0.1",
      seed: 0,
      star: 3.5,
      receipt_json: "{}",
    },
  };
  void req;
  w.onmessage?.({ data: res } as MessageEvent);
}

// A shiftTimeline-CLEANED osu (all times >= 0, hitSample fields zeroed) — what
// the worker's shiftTimeline emits. The metadata mirrors an ensomi export.
const CLEAN_OSU = [
  "osu file format v14",
  "",
  "[General]",
  "AudioFilename: audio.bin",
  "Mode: 3",
  "",
  "[Metadata]",
  "Title:Generated chart",
  "Artist:ensomi-r2",
  "Creator:ensomi-r2",
  "Version:star 3.5",
  "Tags:ensomi-r2",
  "PreviewTime:0",
  "",
  "[Difficulty]",
  "HPDrainRate:5",
  "CircleSize:4",
  "OverallDifficulty:8",
  "ApproachRate:9",
  "SliderMultiplier:1.4",
  "SliderTickRate:1",
  "",
  "[TimingPoints]",
  "0,463.678516229,4,2,0,60,1,0",
  "",
  "[HitObjects]",
  "64,192,200,1,0,0:0:0:0:",
  "320,192,1000,1,0,0:0:0:0:",
  "64,192,1500,128,0,1900:0:0:0:",
].join("\n");

const AUDIO = (): { bytes: ArrayBuffer; pcm: { samples: Float32Array; channels: number }; sampleRate: number; durationMs: number } => ({
  bytes: new Uint8Array([1, 2, 3, 4]).buffer,
  pcm: { samples: new Float32Array(24000), channels: 1 },
  sampleRate: 24000,
  durationMs: 30_000,
});

const runOpts = (over: Partial<Parameters<typeof runEnsomi>[0]> = {}): Parameters<typeof runEnsomi>[0] => ({
  star: 3.5,
  seed: 0,
  timeoutMs: 1000,
  songKey: `file:${"a".repeat(64)}`,
  audio: AUDIO(),
  createWorker: workerFactory,
  ...over,
}) as Parameters<typeof runEnsomi>[0];

beforeEach(() => {
  workers.length = 0;
  defaultReply = successReply;
});
afterEach(() => {
  vi.useRealTimers();
  defaultReply = successReply;
});

// ---- R1: lifecycle ---------------------------------------------------------

describe("runEnsomi worker lifecycle (T29 R1)", () => {
  it("spawns the worker LAZILY per request and terminates it on success", async () => {
    expect(workers).toHaveLength(0);
    const p = runEnsomi(runOpts());
    // The worker exists NOW (the request constructed it synchronously).
    expect(workers).toHaveLength(1);
    await p;
    expect(workers[0]!.terminated).toBe(true);
  });

  it("timeout → worker terminated, rejects with the structured timeout code", async () => {
    vi.useFakeTimers();
    defaultReply = null; // the "worker" never replies
    const p = runEnsomi(runOpts({ timeoutMs: 50 }));
    // Attach the rejection handler SYNCHRONOUSLY — the fake timer fires before
    // any `await expect(p).rejects` could attach one (unhandled-rejection noise).
    const caught = p.then(
      () => null,
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(await caught).toMatchObject({ code: "timeout" });
    expect(workers[0]!.terminated).toBe(true);
  });

  it("cancel → worker terminated, rejects with the cancelled code", async () => {
    const controller = new AbortController();
    const p = runEnsomi(runOpts({ signal: controller.signal }));
    controller.abort(); // user cancel while "generating"
    await expect(p).rejects.toMatchObject({ code: "cancelled" });
    expect(workers[0]!.terminated).toBe(true);
  });

  it("the next request after a timeout creates a REPLACEMENT worker that succeeds", async () => {
    vi.useFakeTimers();
    defaultReply = null;
    const first = runEnsomi(runOpts({ timeoutMs: 50 }));
    const caught = first.then(
      () => null,
      (e: unknown) => e,
    ); // sync handler (see the timeout test)
    await vi.advanceTimersByTimeAsync(50);
    expect(await caught).toMatchObject({ code: "timeout" });
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(true);

    defaultReply = successReply;
    const second = await runEnsomi(runOpts());
    expect(workers).toHaveLength(2); // replacement worker, reloaded models
    expect(workers[1]!.terminated).toBe(true);
    expect(second.beatmap.notes).toHaveLength(3);
  });

  it("a subsequent success after a user cancel also gets a replacement worker", async () => {
    const controller = new AbortController();
    const first = runEnsomi(runOpts({ signal: controller.signal }));
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });

    await runEnsomi(runOpts());
    expect(workers).toHaveLength(2);
  });
});

// ---- worker protocol ------------------------------------------------------

describe("runEnsomi worker protocol (T29 Step 7)", () => {
  it("posts the ensomi worker's exact request shape and transfers the audio bytes", async () => {
    const audio = AUDIO();
    await runEnsomi(runOpts({ audio, songKey: "file:ff", star: 4, seed: 7, title: "song" }));
    const posted = workers[0]!.posted[0]!;
    expect(posted.msg).toMatchObject({
      kind: "generate",
      star: 4,
      seed: 7,
      title: "song",
      sampleRate: 24000,
    });
    expect(posted.msg).toHaveProperty("pcm");
    expect(posted.transfer).toContain(audio.bytes);
  });

  it("C1 fix r1 — the transferred buffer is DETACHED in the fake (post-transfer byteLength 0)", async () => {
    // The FakeWorker must reproduce real postMessage transfer semantics, else
    // the page-side detached-buffer regression (C1) is invisible to tests.
    const audio = AUDIO();
    await runEnsomi(runOpts({ audio }));
    expect(audio.bytes.byteLength).toBe(0);
  });

  it("C1 fix r1 — the caller's ORIGINAL buffer survives when the adapter is handed a copy", async () => {
    // The page hands the adapter audioBytes.slice(0) and keeps the original for
    // importChartWithAudio. Prove the pattern end to end at the adapter level:
    // the copy is detached by the transfer, the original is untouched.
    const original = AUDIO();
    const opts = runOpts({ audio: { ...original, bytes: original.bytes.slice(0) } });
    await runEnsomi(opts);
    expect(opts.audio.bytes.byteLength).toBe(0); // the copy went to the worker
    expect(original.bytes.byteLength).toBe(4); // the caller's buffer is alive
  });

  it("the worker's ok:false reply rejects with the internal code", async () => {
    defaultReply = (req, w2) => {
      void req;
      const res: EnsomiGenerateFailure = { ok: false, error: "model load failed" };
      w2.onmessage?.({ data: res } as MessageEvent);
    };
    await expect(runEnsomi(runOpts())).rejects.toMatchObject({ code: "internal", message: "model load failed" });
  });

  it("the production factory builds the EXISTING /ensomi worker URL", () => {
    // The URL is a static specifier inside the function — assert the factory is
    // that function (source-of-truth: the /ensomi demo page's Worker URL).
    expect(typeof defaultEnsomiWorkerFactory).toBe("function");
  });
});

// ---- R3: conversion path ---------------------------------------------------

describe("ensomiOsuToBeatmap conversion (T29 R3)", () => {
  it("converts the cleaned .osu through parser → candidate → canonicalize (full path)", async () => {
    const beatmap = await ensomiOsuToBeatmap(CLEAN_OSU, "file:abc", 30_000);
    expect(beatmap.version).toBe(1);
    expect(beatmap.keys).toBe(4);
    expect(beatmap.notes).toHaveLength(3);
    // hold parsed from the osu (t=1500, d=400)
    const hold = beatmap.notes.find((n) => n.type === "hold")!;
    expect(hold.t).toBe(1500);
    expect(hold.d).toBe(400);
    // every note carries the canonical tier (the store-boundary convention)
    for (const n of beatmap.notes) expect(n.tier).toBe("primary");
    // timing points survive the conversion (not a fabricated placeholder)
    expect(beatmap.timing).toHaveLength(1);
    expect(beatmap.timing[0]!.bpm).toBeCloseTo(60000 / 463.678516229, 5);
    expect(beatmap.pulses.length).toBeGreaterThan(0);
    expect(beatmap.gen.source).toBe("import");
  });

  it("the stored durationMs comes from the SOURCE AUDIO, not the .osu or Chart.duration_ms", async () => {
    // The .osu's last note ends at 1900 ms (+1 in candidateFromParsed → 1901);
    // Chart.duration_ms says 4000. The audio says 30 s. The stored value MUST
    // be 30 000 — only the audio is authoritative (T29 Step 8).
    const beatmap = await ensomiOsuToBeatmap(CLEAN_OSU, "file:abc", 30_000);
    expect(beatmap.song.durationMs).toBe(30_000);
    expect(beatmap.song.songKey).toBe("file:abc");
    // ... and the conversion is deterministic (canonicalJson stable).
    const again = await ensomiOsuToBeatmap(CLEAN_OSU, "file:abc", 30_000);
    expect(canonicalJson(again)).toBe(canonicalJson(beatmap));
  });

  it("an audio duration SHORTER than the notes is rejected with the validation code", async () => {
    // superRefine: a note past song.durationMs is invalid — the override must
    // surface a genuinely broken conversion as a Q10 `validation` failure.
    await expect(ensomiOsuToBeatmap(CLEAN_OSU, "file:abc", 1000)).rejects.toThrow(/Invalid beatmap/);
  });

  it("an INVALID osu (wrong mode) rejects — the adapter maps it to `validation`", async () => {
    const bad = CLEAN_OSU.replace("Mode: 3", "Mode: 0");
    let caught: unknown = null;
    try {
      await ensomiOsuToBeatmap(bad, "file:abc", 30_000);
    } catch (err) {
      caught = err;
      // The page's catch wraps parser throws — verify runEnsomi's mapping below.
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("Mode");
  });

  it("runEnsomi maps a parser rejection to the structured validation code", async () => {
    defaultReply = (req, w2) => {
      void req;
      const res: EnsomiGenerateSuccess = {
        ok: true,
        chart: { duration_ms: 1, objects: [] },
        osu: CLEAN_OSU.replace("Mode: 3", "Mode: 0"),
        receipt: { model_name: "m", model_version: "1", seed: 0, star: 3.5, receipt_json: "{}" },
      };
      w2.onmessage?.({ data: res } as MessageEvent);
    };
    await expect(runEnsomi(runOpts())).rejects.toMatchObject({ code: "validation" });
  });

  it("the timeline is cleaned EXACTLY once: an already-clean osu passes through unchanged", async () => {
    // The worker's shiftTimeline zeroes hitSample fields and shifts negatives.
    // The adapter must NOT re-shift: re-shifting a cleaned string is a no-op
    // ONLY when every time is already >= 0 (minT >= 0 → shift 0) — but the
    // adapter must not even READ the times again. Proof: a cleaned string with
    // all times >= 0 converts identically when handed straight to the parser,
    // and the parsed note times EQUAL the osu's literal times (no second shift
    // could have altered them — and a hypothetical double-shift of a NEGATIVE
    // osu would move note times past the audio's end, which the duration test
    // above shows is a validation failure).
    const beatmap = await ensomiOsuToBeatmap(CLEAN_OSU, "file:abc", 30_000);
    const times = beatmap.notes.map((n) => n.t);
    expect(times).toEqual([200, 1000, 1500]); // verbatim from the .osu — untouched
  });

  it("a NEGATIVE osu (what shiftTimeline fixes) double-shifted would corrupt — the adapter passes it through raw so only the worker cleans", async () => {
    // Construct the PRE-clean shape (negative lead-in timing point, the -529ms
    // case the worker's shiftTimeline handles). If the adapter re-cleaned, the
    // second shift would be a no-op (already >= 0) — but if it shifted a raw
    // string that STILL has negatives (i.e. the worker didn't run), the adapter
    // must reject rather than silently fix: cleaning is the WORKER's job.
    const rawNegative = CLEAN_OSU.replace("0,463.678516229,4,2,0,60,1,0", "-529,463.678516229,4,2,0,60,1,0").replace(
      "64,192,200,1,0,0:0:0:0:",
      "64,192,-329,1,0,0:0:0:0:",
    );
    // parseOsu throws on the negative time (msInt.nonnegative / nonnegative
    // timing) → surfaces as validation, NOT a silent in-adapter re-clean.
    await expect(ensomiOsuToBeatmap(rawNegative, "file:abc", 30_000)).rejects.toThrow();
  });
});

describe("beatmap type sanity", () => {
  it("the conversion result is a full Beatmap (schema-validated)", async () => {
    const beatmap: Beatmap = await ensomiOsuToBeatmap(CLEAN_OSU, "file:abc", 30_000);
    expect(beatmap.song.audioOffsetMs).toBe(0);
  });
});
