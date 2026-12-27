// @vitest-environment node
// T37 — /editor test-play mode: real renderer + GameEngine from cursor, no score saved
//
// Uses jsdom DOM + fake-indexeddb for the T18 store, via setup-dom.js.
// Mocks:
//   - ../../library/db.js  — loadVerifiedChart / loadVerifiedAudio (no real store)
//   - AudioContext         — decodeAudioData returns a synthetic buffer
//   - Worker               — peak.worker.ts factory (owned copies, no detach)
//   - ../../engine/renderer-pixi.js — initPixiRenderer returns a fake Renderer
//   - ../../engine/test-play.js — startTestPlay returns a fake TestPlayRun
//   - next/navigation      — useSearchParams / useRouter stub
//
// RED before implementation; GREEN after.
import "fake-indexeddb/auto";
import "../../library/setup-dom.js";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  async decodeAudioData(): Promise<any> {
    return {
      duration: 10,
      sampleRate: 1000,
      numberOfChannels: 1,
      length: 1000,
      copyFromChannel: () => {},
      getChannelData: (_ch: number) => {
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

// ---- renderer-pixi.js mock: initPixiRenderer returns a fake Renderer ----
const initPixiRendererMock = vi.fn();
vi.mock("../../engine/renderer-pixi.js", () => ({
  initPixiRenderer: (...args: unknown[]) => initPixiRendererMock(...args),
}));

// ---- test-play.js mock: startTestPlay returns a fake run ----
const startTestPlayMock = vi.fn();
vi.mock("./test-play.js", () => ({
  startTestPlay: (...args: unknown[]) => startTestPlayMock(...args),
}));

// lastRunStore spy — test-play must never call set.
import { lastRunStore } from "../../ui/last-run.js";

const fakeRender = vi.fn();
const fakeSetPresentation = vi.fn();
const fakeUpdateHUD = vi.fn();
const fakeResize = vi.fn();
const fakeDispose = vi.fn();

const fakeRenderer: any = {
  render: fakeRender,
  setPresentation: fakeSetPresentation,
  updateHUD: fakeUpdateHUD,
  resize: fakeResize,
  dispose: fakeDispose,
  atlasState: "loaded",
  appliedPresentation: {
    scrollSpeed: 0.5,
    downscroll: false,
    visualOffsetMs: 0,
    dividers: true,
    keyIndicators: true,
  },
};

initPixiRendererMock.mockResolvedValue(fakeRenderer);

const fakeTestPlayRun = {
  engine: {},
  clock: {},
  renderer: fakeRenderer,
  dispose: vi.fn(),
};

startTestPlayMock.mockReturnValue(fakeTestPlayRun);

const chartId = "chart-abc";
const chartRecord = {
  chartId,
  title: "Test Chart",
  difficulty: "Normal",
  audioHash: "hash",
  chartJson: JSON.stringify({
    version: 1,
    meta: { title: "Test", artist: "A", creator: "C", difficulty: "Normal", tags: [], previewMs: 0 },
    song: { songKey: "test-song", durationMs: 10_000, audioOffsetMs: 0 },
    timing: [{ t: 0, bpm: 120, meter: 4 }],
    keys: 4,
    notes: [
      { id: 0, t: 2000, lane: 0, type: "tap" },
      { id: 1, t: 2500, lane: 1, type: "tap" },
    ],
    pulses: [],
    gen: { source: "manual", timingSource: "manual" },
  }),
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
  fakeRender.mockClear();
  fakeSetPresentation.mockClear();
  fakeUpdateHUD.mockClear();
  fakeResize.mockClear();
  fakeDispose.mockClear();
  initPixiRendererMock.mockClear();
  startTestPlayMock.mockClear();
  vi.spyOn(lastRunStore, "set");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("/editor — test-play mode", () => {
  it("renders the test-play enter button once the chart is loaded", async () => {
    render(<EditorPage />);
    await waitFor(() => screen.getByRole("button", { name: /test play/i }));
    expect(screen.getByRole("button", { name: /test play/i })).toBeInTheDocument();
  });

  it("enters test-play mode, renders the test-play overlay, and keeps editor state mounted", async () => {
    render(<EditorPage />);
    await waitFor(() => screen.getByRole("button", { name: /test play/i }));
    fireEvent.click(screen.getByRole("button", { name: /test play/i }));
    // Test-play overlay appears
    await waitFor(() => screen.getByTestId("editor-test-play"));
    // Editor chart title remains mounted (editor state preserved)
    expect(screen.getByTestId("editor-chart-title")).toBeInTheDocument();
  });

  it("spawns the real renderer + GameEngine from the cursor chart-time on enter", async () => {
    render(<EditorPage />);
    await waitFor(() => screen.getByRole("button", { name: /test play/i }));
    fireEvent.click(screen.getByRole("button", { name: /test play/i }));
    await waitFor(() => expect(startTestPlayMock).toHaveBeenCalled());
    expect(startTestPlayMock).toHaveBeenCalledTimes(1);
  });

  it("leaves test-play and returns to the editor with unsaved state intact", async () => {
    render(<EditorPage />);
    await waitFor(() => screen.getByRole("button", { name: /test play/i }));
    fireEvent.click(screen.getByRole("button", { name: /test play/i }));
    await waitFor(() => screen.getByTestId("editor-test-play"));
    const leaveBtn = screen.getByRole("button", { name: /leave test-play/i });
    fireEvent.click(leaveBtn);
    await waitFor(() => expect(screen.queryByTestId("editor-test-play")).toBeNull());
    // Editor chart title still mounted — unsaved editor state intact
    expect(screen.getByTestId("editor-chart-title")).toBeInTheDocument();
  });

  it("does NOT publish a score to lastRunStore during test-play", async () => {
    render(<EditorPage />);
    await waitFor(() => screen.getByRole("button", { name: /test play/i }));
    fireEvent.click(screen.getByRole("button", { name: /test play/i }));
    await waitFor(() => screen.getByTestId("editor-test-play"));
    // Simulate test-play lifecycle
    fireEvent.click(screen.getByRole("button", { name: /leave test-play/i }));
    await waitFor(() => expect(screen.queryByTestId("editor-test-play")).toBeNull());
    expect(lastRunStore.set).not.toHaveBeenCalled();
  });
});
