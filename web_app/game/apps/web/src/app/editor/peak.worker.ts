// apps/web/src/app/editor/peak.worker.ts
// T32 — Web Worker peak-aggregation entry.
// Receives owned channel-buffer copies (transferred) and returns per-pixel peaks.
//
// Ownership contract (spec §3): the caller transfers COPIES, never the buffers
// the AudioBuffer/playback still references. This worker's buffers are detached
// after postMessage returns; the originals stay attached on the main thread.

import { aggregatePeaks } from "./peak-aggregator.js";

type PeakInMessage =
  | {
      type: "peaks";
      channels: ArrayBuffer[];
      sampleRate: number;
      pixels: number;
    }
  | { type: "flush" };

const workerSelf = self as unknown as { onmessage: ((e: MessageEvent<PeakInMessage>) => void) | null; postMessage: (msg: { type: string; peaks?: ArrayBuffer } | { type: string }, transfer?: ArrayBuffer[]) => void };
workerSelf.onmessage = (e: MessageEvent<PeakInMessage>): void => {
  const { type } = e.data;
  if (type === "peaks") {
    const channels = e.data.channels.map((buf) => new Float32Array(buf));
    const peaks = aggregatePeaks(channels, e.data.sampleRate, e.data.pixels);
    // Return the peaks buffer detached — the main thread owns it after this.
    workerSelf.postMessage({ type: "peaks", peaks: peaks.buffer as ArrayBuffer }, [peaks.buffer as ArrayBuffer]);
    return;
  }
  if (type === "flush") {
    workerSelf.postMessage({ type: "done" });
    return;
  }
};
