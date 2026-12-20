// T33 — editor state store: snap grid (1/1..1/16), single BPM + offset editing,
// multi-BPM imports preserved read-only (BPM map display only).
//
// The store owns the editor's timing state and exposes pure snap/timing math
// (snap-time.ts) for the timeline (T32) and note tools (T34). It is a
// SnapshotStore-style external store: subscribe/getSnapshot/set.
//
// Multi-BPM: when the imported chart's timing map has more than one timing
// point (or its first point is not at t:0), BPM is read-only — edits are a
// no-op and only the BPM map is displayed. Offset editing remains available.

import type { TimingPoint } from "../../engine/snap-time.js";
import {
  GRID_DIVISIONS,
  type GridDivision,
  gridSpacingMs,
  isSingleBpm,
  snapToGrid,
  type SnapContext,
} from "../../engine/snap-time.js";

const DEFAULT_DIVISION: GridDivision = 4; // 1/4

export interface EditorTimingState {
  /** Timing map from the chart import (read-only). */
  timing: readonly TimingPoint[];
  /** True when multi-BPM: BPM edits are disabled, display only. */
  multiBpm: boolean;
  /** Single editable BPM (beats per minute). No-op when multiBpm. */
  bpm: number;
  /** Beats per measure (read-only from timing map). */
  meter: number;
  /** Editable offset (ms) shifting the whole grid origin. */
  offsetMs: number;
  /** Grid division N: 1/1..1/16 → N divisions per measure. */
  division: GridDivision;
}

export interface EditorStoreDeps {
  /** Source timing map (imported). First point should be at t:0 for single BPM. */
  timing: readonly TimingPoint[];
}

export class EditorStore {
  private state: EditorTimingState;
  private listeners = new Set<() => void>();

  constructor(deps: EditorStoreDeps) {
    const timing = deps.timing;
    const single = isSingleBpm(timing);
    const first = timing[0]!;
    this.state = {
      timing,
      multiBpm: !single,
      bpm: single ? first.bpm : first.bpm,
      meter: first.meter,
      offsetMs: 0,
      division: DEFAULT_DIVISION,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): EditorTimingState => this.state;

  set(next: Partial<EditorTimingState>): void {
    this.state = { ...this.state, ...next };
    for (const l of this.listeners) l();
  }

  /** Divisions-per-measure options exposed to the UI (1/1..1/16). */
  get divisions(): GridDivision[] {
    return GRID_DIVISIONS;
  }

  /** Current spacing between adjacent grid lines (ms). */
  spacingMs(): number {
    return gridSpacingMs(this.ctx());
  }

  /** Snap a chart time to the nearest grid line (half-grid → later line). */
  snap(t: number): number {
    return snapToGrid(this.ctx(), t);
  }

  /** Distance from t to the nearest grid line (negative = before the line). */
  distanceToGrid(t: number): number {
    return snapToGrid(this.ctx(), t) - t;
  }

  /** Set offset (always editable). */
  setOffsetMs(offsetMs: number): void {
    if (!Number.isFinite(offsetMs)) return;
    this.set({ offsetMs });
  }

  /** Set BPM — no-op for multi-BPM imports (read-only, display only). */
  setBpm(bpm: number): void {
    if (this.state.multiBpm) return; // multi-BPM imports: BPM map display only
    if (!Number.isFinite(bpm) || bpm <= 0) return;
    this.set({ bpm });
  }

  /** Set grid division (1/1..1/16). Clamps to the supported set. */
  setDivision(division: GridDivision): void {
    if (!GRID_DIVISIONS.includes(division)) return;
    this.set({ division });
  }

  private ctx(): SnapContext {
    return {
      bpm: this.state.bpm,
      meter: this.state.meter,
      offsetMs: this.state.offsetMs,
      division: this.state.division,
    };
  }
}
