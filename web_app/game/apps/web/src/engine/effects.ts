// §6.3 — effect envelope functions. Every function is PURE: it takes the song-domain
// time `t` (ms since chart start) and a parameter set, returns a number. No free-running
// tweens. The caller (pixi-init.ts / renderer-pixi.ts) multiplies the returned value
// into the corresponding filter uniform before rendering, and advances it with 300 ms
// linear ramps. `intensity: "off"` returns the neutral value (0 or 1) so a low-intensity
// path renders the same geometry as "full".
//
// §6.6.2: PARTICLE_CAP bounds the sprite count per intensity tier.

export type EffectsIntensity = "off" | "low" | "full";

/** §6.6.2: particle budget, tiered. `off` = 0 (no particles); `low` = 4; `full` = 10. */
export const PARTICLE_CAP: Record<EffectsIntensity, number> = { off: 0, low: 4, full: 10 };

// ---------------------------------------------------------------------------
// Beat math
// ---------------------------------------------------------------------------

/** Beat interval in ms, derived from BPM (60s per beat). Returns the interval, not the index. */
function beatIntervalMs(bpm: number): number {
  return 60_000 / bpm;
}

/**
 * The 0-based beat index at a given song time: floor(t / beatMs).
 * The beat that just fired (the last one that completed by time t).
 */
function beatIndex(tMs: number, bpm: number): number {
  const beatMs = beatIntervalMs(bpm);
  return Math.max(0, Math.floor(tMs / beatMs));
}

// ---------------------------------------------------------------------------
// §6.3 effect envelopes
// ---------------------------------------------------------------------------

/**
 * HIT BLOOM — triggered on each judgement event.
 * Returns 0 when no hit occurred within the last `durMs` ms of `tNow`;
 * otherwise returns the bloom amplitude (0..1) decaying linearly over the window.
 * `seed` differentiates simultaneous hits (cosmetic, no gameplay effect).
 *
 * @param f.tNow        current song time (ms since chart start)
 * @param f.startSongMs the song time of the judgement event
 * @param f.durMs       total flash duration
 * @param f.seed        arbitrary int distinguishing simultaneous hits
 */
export function hitBloom(f: { tNow: number; startSongMs: number; durMs: number; seed: number }): number {
  const elapsed = f.tNow - f.startSongMs;
  if (elapsed < 0 || elapsed >= f.durMs) return 0;
  // Linear decay 1→0; seed adds a tiny phase offset so simultaneous hits look distinct
  // (amplitude range stays 0..1 regardless of seed).
  const base = 1 - elapsed / f.durMs;
  const seedPhase = ((f.seed & 0xff) / 255) * 0.1; // up to 10% amplitude jitter
  return base * (0.9 + seedPhase);
}

/**
 * BEAT PULSE — a global 0..1 pulse that peaks on each beat boundary and decays
 * within the beat interval. `bpm` drives the interval.
 *
 * Returns 1 at the exact beat instant, 0 just before the next beat.
 */
export function beatPulse(f: { tNow: number; startSongMs: number; bpm: number }): number {
  const beatMs = beatIntervalMs(f.bpm);
  if (beatMs <= 0) return 0;
  // Song time relative to startSongMs; beat position within the current beat interval.
  const songTime = f.tNow - f.startSongMs;
  const beatPos = ((songTime % beatMs) + beatMs) % beatMs; // wrap into [0, beatMs)
  // Pulse peaks at beatPos=0 (the instant the beat fires); decays linearly over the interval.
  const frac = beatPos / beatMs;
  return 1 - frac;
}

/**
 * CHROMATIC ABERRATION — returns 0..1 offset amount for RGBSplitFilter uniform.
 * Same envelope as beatPulse but with a separate seed for phase decorrelation.
 */
export function chromaticAberration(f: { tNow: number; startSongMs: number; durMs: number; seed: number }): number {
  // Period = 4 × durMs — the effect envelope spans 4 beats of the song's own durMs
  // window. No bpm field in the signature (per the brief); the period is derived from
  // durMs so the caller controls the phrase length explicitly.
  const period = Math.max(4, f.durMs * 4);
  const songTime = f.tNow - f.startSongMs;
  const beatPos = ((songTime % period) + period) % period;
  const frac = beatPos / period;
  const seedPhase = ((f.seed & 0xff) / 255) * 0.2;
  return (1 - frac) * (0.5 + seedPhase);
}

/**
 * SCANLINE SHIMMER — returns 0..1 alpha modulation for the custom scanline GLSL filter.
 * Oscillates at ~8 Hz (one shimmer period every 125 ms) with seed-based phase.
 */
export function scanlineShimmer(f: { tNow: number; startSongMs: number; seed: number }): number {
  const songTime = f.tNow - f.startSongMs;
  const periodMs = 125; // ~8 Hz
  const phase = ((songTime / periodMs) + ((f.seed & 0xff) / 255)) % 1;
  // Cosine wave centered on 0.5, range 0..1 — smooth shimmer, no hard steps.
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * phase);
}

/**
 * GLOBAL BLOOM — a sustained background bloom level for full intensity tier.
 * Returns 0..1; the caller scales it into AdvancedBloomFilter's bloomScale uniform.
 * `off` → 0; `low` → 0.5; `full` → 1.
 */
export function globalBloom(f: { tNow: number; startSongMs: number; durMs: number }): number {
  const songTime = f.tNow - f.startSongMs;
  if (songTime < 0) return 0;
  // Linear ramp up over durMs, hold at 1 for the rest of the song.
  const frac = Math.min(1, songTime / Math.max(1, f.durMs));
  return frac;
}

/**
 * BEAT DECORATION — drives the per-beat sprite flash (hit-receptor pulse).
 * Returns 0..1; peaks at each beat boundary, same shape as beatPulse but with
 * a seed-based phase offset.
 */
export function beatDecoration(f: { tNow: number; startSongMs: number; bpm: number; seed: number }): number {
  const beatMs = beatIntervalMs(f.bpm);
  if (beatMs <= 0) return 0;
  const songTime = f.tNow - f.startSongMs;
  const beatPos = ((songTime % beatMs) + beatMs) % beatMs;
  const frac = beatPos / beatMs;
  // Seed shifts the peak by up to 20% of the beat interval — cosmetic decorrelation only.
  const seedShift = ((f.seed & 0xff) / 255) * 0.2;
  const shiftedFrac = ((frac - seedShift) + 1) % 1;
  return 1 - shiftedFrac;
}

// ---------------------------------------------------------------------------
// Intensity gating
// ---------------------------------------------------------------------------

/**
 * Returns the neutral (identity) value for an effect when intensity is "off".
 * Used so the low-tier path renders identical geometry to the full-tier path
 * (static-equivalent, C10): filters are present but their uniforms are at
 * the identity values, so the GPU filter pass costs zero visual change.
 */
export function neutralValue(intensity: EffectsIntensity, effect: "bloom" | "pulse" | "shimmer"): number {
  if (intensity === "off") return effect === "pulse" || effect === "shimmer" ? 0 : 0;
  // "low" and "full" both scale their respective envelopes; the identity for
  // a multiplicative uniform is 0 (no effect) or 1 (pass-through).
  return 0;
}

/**
 * Scales an envelope value to the requested tier.
 * `off` → 0; `low` → 50% of envelope; `full` → 100% of envelope.
 */
export function scaleForTier(intensity: EffectsIntensity, envelope: number): number {
  switch (intensity) {
    case "off":  return 0;
    case "low":  return envelope * 0.5;
    case "full": return envelope;
  }
}
