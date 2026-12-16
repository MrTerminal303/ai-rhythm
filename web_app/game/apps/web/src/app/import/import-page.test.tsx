// @vitest-environment node
// W3 T25b fix r1 — the /import page's Generate wiring, at the PAGE level.
//
// This pins the three behaviours the browser journey could not pin cheaply:
// - the Generate button's enable rule (audio && !submitting && !generating && !done);
// - re-picking the audio ABORTS the in-flight run (review r1 finding 4: the old
//   run used to finish and publish its chart against the NEW selection);
// - the generated chart is STORED through the canonical boundary (review r1
//   finding 1: a stored generated row must carry `tier` like every imported row).
//
// W7 T29 — the generator is the Ensomi R2 adapter (`runEnsomi`), so the stub
// moved with it: `vi.mock` on ./generate-ensomi.js (the adapter drives a real
// Worker — which does not exist here) and on `@ensomi/runtime`'s `decodeAudio`
// (the pick-time main-thread decode the generate flow needs; the plain import
// flow keeps its own AudioContext, faked below). The stub still exercises the
// real page code — the abort, the boundary and the store call all run for real.
// The stub's beatmap is ALREADY canonicalized (runEnsomi's conversion path ends
// in canonicalizeGeneratedChart), so the stored row carries `tier`.
//
// ENVIRONMENT: the node env + `setup-dom.js` (jsdom DOM for RTL) is the
// repo's established pattern for a page that touches the T18 store — see
// `library/library.test.tsx` for why the store's `crypto.subtle.digest` hashing
// path needs Node's webcrypto and a node-realm ArrayBuffer.
import "../../library/setup-dom.js";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NEXT_PUBLIC_E2E = "1";

/** The adapter stub: records the calls; `holdGenerate` keeps a run in flight. */
type GenerateCall = { songKey: string; signal?: AbortSignal; timeoutMs?: number };
const generateCalls: GenerateCall[] = [];
let holdGenerate: ((value: unknown) => void) | null = null;
// Resolved by `vi.mock`'s factory; each test overrides per-run behavior here.
let runImpl: (opts: GenerateCall & { audio: { durationMs: number } }) => Promise<unknown> = async () => {
  throw new Error("runImpl not installed");
};

vi.mock("./generate-ensomi.js", () => ({
  runEnsomi: (opts: GenerateCall & { audio: { durationMs: number } }) => {
    generateCalls.push({ songKey: opts.songKey, signal: opts.signal, timeoutMs: opts.timeoutMs });
    if (holdGenerate) {
      const gate = new Promise((resolve) => { holdGenerate = resolve; });
      return gate.then(() => runImpl(opts));
    }
    return runImpl(opts);
  },
}));

// R6 — the pick-time main-thread decode the generate flow needs. jsdom has no
// audio decoder; the fake returns a 30 s mono 24 kHz Mel stream.
vi.mock("@ensomi/runtime", () => ({
  decodeAudio: async () => ({
    pcm: { samples: new Float32Array(24_000), channels: 1 },
    sampleRate: 24_000,
  }),
}));

/** A minimal AudioContext — the plain import flow decodes the picked file in one. */
class FakeAudioContext {
  state = "running";
  async decodeAudioData(): Promise<unknown> {
    return { duration: 1, sampleRate: 44_100, numberOfChannels: 1, length: 44_100 };
  }
  close(): void {
    this.state = "closed";
  }
}
Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext, configurable: true });

import ImportPage from "./page.js";

/** A small WAV file — the page only reads its name/size and decodes it. */
function makeAudioFile(name = "song.wav"): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type: "audio/wav" });
}

function pickAudio(input: HTMLInputElement, name = "song.wav"): void {
  Object.defineProperty(input, "files", { value: [makeAudioFile(name)], configurable: true });
  fireEvent.change(input);
}

/** The beatmap the adapter stub resolves with — already canonicalized (tier filled),
 *  as runEnsomi's conversion path ends in canonicalizeGeneratedChart. */
const stubBeatmap = {
  version: 1,
  meta: { title: "Generated chart", artist: "ensomi-r2", creator: "ensomi-r2", difficulty: "auto", tags: ["ensomi-r2"], previewMs: 0 },
  song: { songKey: "file:x", durationMs: 30_000, audioOffsetMs: 0 },
  timing: [{ t: 0, bpm: 120, meter: 4 }],
  keys: 4,
  notes: [{ id: 0, t: 0, lane: 0, type: "tap", tier: "primary" }],
  pulses: [],
  gen: { source: "import", model: "ensomi-r2", timingSource: "manual" },
};

beforeEach(() => {
  generateCalls.length = 0;
  holdGenerate = null;
  runImpl = async (opts) => ({
    beatmap: { ...stubBeatmap, song: { ...stubBeatmap.song, songKey: opts.songKey } },
    osu: "",
    chart: { duration_ms: opts.audio.durationMs, objects: [] },
    receipt: {},
  });
});
afterEach(() => {
  cleanup();
});

describe("/import — the Generate button", () => {
  it("is DISABLED without an audio selection and ENABLED once one is picked", async () => {
    render(<ImportPage />);
    const generate = screen.getByTestId("generate-button") as HTMLButtonElement;
    expect(generate.disabled).toBe(true);

    pickAudio(screen.getByTestId("import-audio-input") as HTMLInputElement);
    await waitFor(() => expect((screen.getByTestId("generate-button") as HTMLButtonElement).disabled).toBe(false));
  });

  it("does NOT require a chart file — Generate runs on audio alone", async () => {
    render(<ImportPage />);
    pickAudio(screen.getByTestId("import-audio-input") as HTMLInputElement);
    await waitFor(() => expect((screen.getByTestId("generate-button") as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(screen.getByTestId("generate-button"));
    await waitFor(() => expect(generateCalls).toHaveLength(1));
    // No chart file was ever set on the form.
    expect((screen.getByTestId("import-file-input") as HTMLInputElement).files).toHaveLength(0);
  });

  it("re-picking the audio ABORTS the in-flight run (review r1 finding 4)", async () => {
    render(<ImportPage />);
    const input = screen.getByTestId("import-audio-input") as HTMLInputElement;
    pickAudio(input);
    await waitFor(() => expect((screen.getByTestId("generate-button") as HTMLButtonElement).disabled).toBe(false));

    // Hold the generator open so the run is genuinely in flight.
    holdGenerate = () => undefined;
    fireEvent.click(screen.getByTestId("generate-button"));
    await waitFor(() => expect(generateCalls).toHaveLength(1));
    const signal = generateCalls[0]!.signal!;
    expect(signal.aborted).toBe(false);

    // Re-pick the audio → the in-flight run is aborted.
    pickAudio(input, "other.wav");
    await waitFor(() => expect(signal.aborted).toBe(true));
  });

  it("STORES the generated chart through the canonical boundary (every note carries `tier`)", async () => {
    // The reviewer's r1 finding 1: the page handing the adapter's beatmap
    // straight to the store would skip the canonicalization — but T29's
    // conversion path (generate-ensomi.ts) ends in canonicalizeGeneratedChart,
    // so the stub's tier-less note must arrive at the store WITH `tier` filled.
    render(<ImportPage />);
    pickAudio(screen.getByTestId("import-audio-input") as HTMLInputElement);
    await waitFor(() => expect((screen.getByTestId("generate-button") as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(screen.getByTestId("generate-button"));
    await waitFor(() => expect(screen.getByTestId("import-done")).toBeTruthy());

    // Read the stored row back out of the T18 store.
    const { listCharts } = await import("../../library/db.js");
    const rows = await listCharts(undefined, { verifyAudio: false });
    const generated = rows.find((r) => r.title === "Generated chart");
    expect(generated, "the generated chart was stored").toBeTruthy();
    const stored = JSON.parse(generated!.chartJson) as { notes: Array<{ tier?: string }> };
    expect(stored.notes.length).toBeGreaterThan(0);
    for (const n of stored.notes) expect(n.tier).toBe("primary");
  });
});
