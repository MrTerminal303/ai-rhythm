// @vitest-environment node
// T32 — /editor page tests (waveform + timeline).
//
// Uses jsdom DOM + fake-indexeddb for the T18 store, via setup-dom.js.
// Mocks:
//   - ../../library/db.js  — loadVerifiedChart / loadVerifiedAudio (no real store)
//   - AudioContext         — decodeAudioData returns a synthetic buffer
//   - Worker               — peak.worker.ts factory (owned copies, no detach)
//   - next/navigation      — useSearchParams / useRouter stub
//
// RED before implementation; GREEN after.
import "fake-indexeddb/auto";
import "../../library/setup-dom.js";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { aggregatePeaks, peakIndexForTime, peakTimeMs } from "./peak-aggregator.js";
import EditorPage from "./page.js";

process.env.NEXT_PUBLIC_E2E = "1";

// ---- next/navigation stub (useSearchParams / useRouter) ----
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("?chart=chart-abc"),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

// ---- db mock ----
const loadVerifiedChartMock = vi.fn();
const loadVerifiedAudioMock = vi.fn();
vi.mock("../../library/db.js", () => ({
  loadVerifiedChart: (...args: unknown[]) => loadVerifiedChartMock(...args),
  loadVerifiedAudio: (...args: unknown[]) => loadVerifiedAudioMock(...args),
}));

// ---- AudioContext fake ----
class FakeAudioContext {
  state = "running";
  async decodeAudioData(): Promise<AudioBuffer> {
    return {
      duration: 10,
      sampleRate: 1000,
      numberOfChannels: 1,
      length: 1000,
      copyFromChannel: () => {},
      getChannelData: (_ch: number) => {
        // channel data with a spike at sample 500
        const data = new Float32Array(1000);
        data[500] = 0.75;
        return data;
      },
    } as unknown as AudioBuffer;
  }
  close(): void {
    this.state = "closed";
  }
}
Object.defineProperty(globalThis, "AudioContext", {
  value: FakeAudioContext,
  configurable: true,
  writable: true,
});

// ---- Worker fake ----
// Captures the last message the page posted TO the fake Worker (main→worker direction).
// The Worker's onmessage is wired up by page.tsx; the fake just records the input.
let lastWorkerPost: { type: string; channels?: ArrayBuffer[] } | null = null;
class FakeWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  postMessage = (msg: { type: string; channels?: ArrayBuffer[] }): void => {
    lastWorkerPost = msg;
  };
  terminate = (): void => {};
  addEventListener = (): void => {};
  removeEventListener = (): void => {};
  dispatchEvent = (): boolean => true;
}
Object.defineProperty(globalThis, "Worker", {
  value: FakeWorker,
  configurable: true,
  writable: true,
});

const chartId = "chart-abc";
const chartRecord = {
  chartId,
  title: "Test Chart",
  difficulty: "Normal",
  audioHash: "hash",
  chartJson: JSON.stringify({ version: 1, meta: { title: "Test", artist: "A" }, song: { durationMs: 10_000 }, timing: [{ t: 0, bpm: 120, meter: 4 }], keys: 4, notes: [], pulses: [], gen: {} }),
  chartHash: "hash",
  nps: 0,
  noteCount: 0,
  durationMs: 10_000,
  state: "playable" as const,
  addedAt: 0,
  schemaVersion: 1,
};

beforeEach(() => {
  loadVerifiedChartMock.mockResolvedValue({ ok: true, chart: chartRecord });
  loadVerifiedAudioMock.mockResolvedValue({
    ok: true,
    bytes: new ArrayBuffer(0),
  });
  lastWorkerPost = null;
});

afterEach(() => {
  cleanup();
});

describe("/editor — waveform + timeline", () => {
  it("loads chart + audio from the persisted record on mount", async () => {
    render(<EditorPage />);
    await waitFor(() => expect(loadVerifiedChartMock).toHaveBeenCalledWith(chartId));
    await waitFor(() => expect(loadVerifiedAudioMock).toHaveBeenCalledWith(chartId));
  });

  it("spawns the peak Worker with an owned copy of the decoded channel data", async () => {
    render(<EditorPage />);
    await waitFor(() => expect(lastWorkerPost).not.toBeNull());
    const posted = lastWorkerPost!;
    expect(posted.type).toBe("peaks");
    // The spike at sample 500 (t=500ms) should land in peak index 5 of 10 pixels
    // (samples-per-pixel = 100). Peak at index 5 covers samples 500-599.
    // posted.channels[0] is an owned ArrayBuffer copy (transferable; detached
    // inside the Worker, so rewrap the same memory before asserting).
    const ch0 = new Float32Array(posted.channels?.[0] ?? new ArrayBuffer(0));
    expect(ch0[500]).toBeCloseTo(0.75, 5);
    expect(ch0[499]).toBe(0);
    expect(ch0[501]).toBe(0);
  });

  it("renders the waveform panel with a canvas", async () => {
    render(<EditorPage />);
    await waitFor(() => screen.getByTestId("editor-waveform"));
    const canvas = screen.getByTestId("editor-waveform") as HTMLCanvasElement;
    expect(canvas).not.toBeNull();
  });

  it("maps waveform peaks to correct time positions", () => {
    expect(peakTimeMs(0, 10, 10_000)).toBeCloseTo(500, 0);
    expect(peakTimeMs(5, 10, 10_000)).toBeCloseTo(5_500, 0);
    expect(peakIndexForTime(500, 10, 10_000)).toBe(0);
    expect(peakIndexForTime(5_500, 10, 10_000)).toBe(5);
  });
});
