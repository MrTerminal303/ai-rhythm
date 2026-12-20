// T33 — editor snap grid + timing math. Pure, stateless, fully tested.
//
// Grid model (measure-based):
//   Grid divisions 1/1..1/16 → N ∈ {1,2,4,8,16} divisions per measure.
//   measureMs  = meter × 60 000 / bpm
//   gridSpacingMs = measureMs / N
//   grid lines (chart time): offsetMs + k × gridSpacingMs, k ∈ ℤ
//
// Snap: nearest grid line to time t.
//
// Tie-break (documented): when t sits exactly half a grid spacing between two
// grid lines, snap to the LATER grid line (round half up, toward +∞). This is
// deterministic and independent of call order, so a note exactly on a half-grid
// position always resolves the same way.
//
// Single BPM editing: bpm is the single editable beat source. Multi-BPM imports
// are preserved read-only — their timing map is BPM-map display only (bpm edits
// are a no-op when multiBpm is set, enforced by the store, not here).
//
// Offset: offsetMs shifts the whole grid origin by the same amount for every
// grid line. Changing bpm re-derives gridSpacingMs; changing offsetMs shifts
// every grid line. Both are pure recomputations — no state lives here.

export type GridDivision = 1 | 2 | 4 | 8 | 16;

export const GRID_DIVISIONS: GridDivision[] = [1, 2, 4, 8, 16];

export interface TimingPoint {
  /** Chart time (ms) where this timing point takes effect. */
  t: number;
  /** Beats per minute. */
  bpm: number;
  /** Beats per measure (e.g. 4). */
  meter: number;
}

export interface SnapContext {
  /** Single editable BPM (beats per minute). Read-only for multi-BPM imports. */
  bpm: number;
  /** Beats per measure, from the timing map. */
  meter: number;
  /** Editable offset (ms) that shifts the whole grid origin. */
  offsetMs: number;
  /** Grid division: 1/1..1/16 → N divisions per measure. */
  division: GridDivision;
}

/** Milliseconds between adjacent grid lines. */
export function gridSpacingMs(ctx: SnapContext): number {
  const measureMs = (ctx.meter * 60_000) / ctx.bpm;
  return measureMs / ctx.division;
}

/** The k-th grid line (chart time). k may be negative (before song start). */
export function gridLine(ctx: SnapContext, k: number): number {
  return ctx.offsetMs + k * gridSpacingMs(ctx);
}

/**
 * Snap time t to the nearest grid line.
 * Half-grid ties snap to the later grid line (round half up, toward +∞).
 */
export function snapToGrid(ctx: SnapContext, t: number): number {
  const spacing = gridSpacingMs(ctx);
  const k = Math.round((t - ctx.offsetMs) / spacing);
  return ctx.offsetMs + k * spacing;
}

/** Signed distance from t to the nearest grid line (negative = before the line). */
export function distanceToGrid(ctx: SnapContext, t: number): number {
  return snapToGrid(ctx, t) - t;
}

/** True when t lies exactly on a grid line. */
export function isOnGrid(ctx: SnapContext, t: number): boolean {
  return Math.abs(distanceToGrid(ctx, t)) < 1e-6;
}

/** All grid lines within [from, to] (chart time), ascending. */
export function gridLinesInRange(ctx: SnapContext, from: number, to: number): number[] {
  const spacing = gridSpacingMs(ctx);
  const k0 = Math.ceil((from - ctx.offsetMs) / spacing);
  const k1 = Math.floor((to - ctx.offsetMs) / spacing);
  const out: number[] = [];
  for (let k = k0; k <= k1; k++) out.push(ctx.offsetMs + k * spacing);
  return out;
}

/** True when the timing map is a single (t:0) timing point — editable single BPM. */
export function isSingleBpm(timing: readonly TimingPoint[]): boolean {
  return timing.length === 1 && timing[0]!.t === 0;
}
