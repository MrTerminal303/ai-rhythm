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

self.onmessage = (e: MessageEvent<PeakInMessage>): void => {
  const { type } = e.data;
  if (type === "peaks") {
    const channels = e.data.channels.map((buf) => new Float32Array(buf));
    const peaks = aggregatePeaks(channels, e.data.sampleRate, e.data.pixels);
    // Return the peaks buffer detached — the main thread owns it after this.
    self.postMessage({ type: "peaks", peaks: peaks.buffer }, [peaks.buffer]);
    return;
  }
  if (type === "flush") {
    self.postMessage({ type: "done" });
    return;
  }
};
