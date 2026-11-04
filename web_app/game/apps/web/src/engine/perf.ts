// performance.now() here is §2.10 benchmark instrumentation, NOT gameplay timing.
export const RENDER_BUDGET_MS = 16.7;

/** A6/D35: `DOMHighResTimeStamp` resolves to ~0.1 ms. A reported interval is therefore only
 *  meaningful to this quantum — a 16.8 ms report is a frame that took between 16.75 and
 *  16.849 ms, i.e. within ONE clock tick of the 16.6667 ms vsync period, not a dropped frame
 *  (a drop reports 33.3). Consumers that compare against the budget at the clock's own
 *  resolution (D37) use this; the budget itself is never widened. */
export const PERF_QUANTUM_MS = 0.1;

/** A6: DOMHighResTimeStamp is quantized to ~0.1 ms; sub-0.1 ms deltas are float64 readback
 *  noise (eps × t), not frame cost. Report the value the clock actually resolved. */
export const quantizeMs = (v: number): number => Math.round(v * 10) / 10;

export class PerfMonitor {
  private frameIntervals: number[] = [];
  private renderDurations: number[] = [];
  private updateDurations: number[] = [];
  // A13: the event's OWN timestamp (e.timeStamp) → the moment right after engine.judge
  // returned (the page reads performance.now() after rawKey(e)). It is NOT "dispatch →
  // handler completion": e.timeStamp is the event CREATION time, and the measured end is
  // post-judgement — the HUD's store.set happens in the frame loop, outside this interval.
  private inputLatencies: number[] = []; // A13: event-timeStamp → post-judgement (ms), accepted lane keys only

  recordFrameInterval(ms: number): void { this.frameIntervals.push(ms); }
  recordRenderDuration(ms: number): void { this.renderDurations.push(ms); }
  recordUpdateDuration(ms: number): void { this.updateDurations.push(ms); }
  recordInputLatency(ms: number): void { this.inputLatencies.push(ms); }
  p95FrameIntervalMs(): number { return p95(this.frameIntervals); }
  p99FrameIntervalMs(): number { return p99(this.frameIntervals); }
  p95RenderDurationMs(): number { return p95(this.renderDurations); }
  p95UpdateDurationMs(): number { return p95(this.updateDurations); }
  p95InputLatencyMs(): number { return p95(this.inputLatencies); }
  inputLatencyCount(): number { return this.inputLatencies.length; }
  frameIntervalsOver(budgetMs: number) {
    // A6: compare the QUANTIZED interval — sub-0.1 ms excess over the budget is clock readback noise.
    const over = this.frameIntervals.filter((v) => quantizeMs(v) > budgetMs);
    return { over16_7Count: over.length, over16_7Share: this.frameIntervals.length ? over.length / this.frameIntervals.length : 0, maxFrameIntervalMs: this.frameIntervals.length ? quantizeMs(Math.max(...this.frameIntervals)) : 0 };
  }
  sampleCounts() {
    return {
      frames: this.frameIntervals.length,
      renders: this.renderDurations.length,
      updates: this.updateDurations.length,
    };
  }
}

export function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return quantizeMs(sorted[Math.max(idx, 0)]!);
}

export function p99(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.99) - 1);
  return quantizeMs(sorted[Math.max(idx, 0)]!);
}

/**
 * W4 T14: THE `[perf]` report shape (T16/A6, frozen). `emitPerfReport` in the play page logs this
 * object as one serialized line; the room (two-pane) path emits the SAME shape so the W4 gate reads
 * the existing perf surface, not a second one. Moved verbatim out of the page so the two paths
 * cannot drift.
 */
export function buildPerfReport(
  perf: PerfMonitor,
  opts: { completion: "natural" | "forced"; chart: "benchmark" | "w1" },
): Record<string, unknown> {
  const tail = perf.frameIntervalsOver(16.7); // T12 helper — already carries the report's key names
  return {
    p95RenderDurationMs: perf.p95RenderDurationMs(),
    p95UpdateDurationMs: perf.p95UpdateDurationMs(),
    p95FrameIntervalMs: perf.p95FrameIntervalMs(),
    p99FrameIntervalMs: perf.p99FrameIntervalMs(),
    p95InputLatencyMs: perf.p95InputLatencyMs(),
    inputLatencySamples: perf.inputLatencyCount(),
    heapUsedMB: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
      ? Math.round(((performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize) / 1048576)
      : null,
    samples: perf.sampleCounts(),
    // A6 gate field (T16): pass = FRAME-INTERVAL p95 ≤ 16.7 ms; render duration is data (renderPass)
    pass: perf.p95FrameIntervalMs() <= RENDER_BUDGET_MS,
    renderPass: perf.p95RenderDurationMs() <= RENDER_BUDGET_MS,
    // Report-shape tail (T16). The T12 helper already returns the report's threshold-specific
    // key names (a recorded T12 minor: they hardcode 16.7 while the method takes budgetMs —
    // left alone here on purpose, not reshaped by T16); only p99 is added on this side.
    tail: {
      over16_7Count: tail.over16_7Count,
      over16_7Share: tail.over16_7Share,
      p99FrameIntervalMs: perf.p99FrameIntervalMs(),
      maxFrameIntervalMs: tail.maxFrameIntervalMs,
    },
    completion: opts.completion,
    chart: opts.chart,
  };
}