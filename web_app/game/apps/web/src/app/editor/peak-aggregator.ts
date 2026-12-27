// T32 peak-aggregator - handles owned copies of AudioBuffer channel data
export function aggregatePeaks(
  channels: Float32Array[],
  sampleRate: number,
  pixels: number,
): Float32Array {
  if (channels.length === 0 || pixels <= 0) return new Float32Array(0);
  const first = channels[0];
  if (!first) return new Float32Array(0);
  const len = first.length;
  const peaks = new Float32Array(pixels);
  const samplesPerPixel = Math.max(1, Math.floor(len / pixels));
  for (let p = 0; p < pixels; p++) {
    const start = p * samplesPerPixel;
    const end = Math.min(start + samplesPerPixel, len);
    let max = 0;
    for (let s = start; s < end; s++) {
      for (let c = 0; c < channels.length; c++) {
        const ch = channels[c];
        if (!ch) continue;
        const v = Math.abs(ch[s] ?? 0);
        if (v > max) max = v;
      }
    }
    peaks[p] = max;
  }
  return peaks;
}

/** Time (ms) at the center of peak index `p` given `pixels` peaks over `durationMs`. */
export function peakTimeMs(p: number, pixels: number, durationMs: number): number {
  return ((p + 0.5) / pixels) * durationMs;
}

/** Peak index closest to time `ms` given `pixels` peaks over `durationMs`. */
export function peakIndexForTime(ms: number, pixels: number, durationMs: number): number {
  const idx = Math.floor((ms / durationMs) * pixels);
  return Math.max(0, Math.min(pixels - 1, idx));
}
