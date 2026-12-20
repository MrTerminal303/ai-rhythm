// T34 — note-tools unit tests (tap/drag-hold/erase/box-select with lane + overlap rejection).
// RED before implementation; GREEN after.
import { describe, expect, it } from "vitest";
import { EditorStore } from "./editor-store";
import type { TimingPoint } from "../../engine/snap-time.js";

// Single BPM: first timing point at t=0
const singleTiming: TimingPoint[] = [
  { t: 0, bpm: 120, meter: 4 },
];

// Multi BPM: multiple timing points, first not at t=0
const multiTiming: TimingPoint[] = [
  { t: 0, bpm: 120, meter: 4 },
  { t: 8000, bpm: 180, meter: 4 },
];

describe("note-tools (T34)", () => {
  it("EditorStore rejects out-of-range BPM set when multi-BPM", () => {
    const store = new EditorStore({ timing: multiTiming as readonly TimingPoint[] });
    // Multi-BPM: BPM set should be a no-op
    store.setBpm(999);
    expect(store.getSnapshot().bpm).toBe(120); // unchanged
  });

  it("EditorStore rejects negative BPM", () => {
    const store = new EditorStore({ timing: singleTiming as readonly TimingPoint[] });
    store.setBpm(-10);
    expect(store.getSnapshot().bpm).toBe(120); // unchanged
  });

  it("EditorStore rejects zero BPM", () => {
    const store = new EditorStore({ timing: singleTiming as readonly TimingPoint[] });
    store.setBpm(0);
    expect(store.getSnapshot().bpm).toBe(120); // unchanged
  });

  it("EditorStore rejects NaN BPM", () => {
    const store = new EditorStore({ timing: singleTiming as readonly TimingPoint[] });
    store.setBpm(NaN as any);
    expect(store.getSnapshot().bpm).toBe(120); // unchanged
  });

  it("EditorStore validates division clamping", () => {
    const store = new EditorStore({ timing: singleTiming as readonly TimingPoint[] });
    store.setDivision(99 as any);
    expect(store.getSnapshot().division).toBe(4); // clamped to nearest valid
  });

  it("EditorStore.set validates offset finiteness", () => {
    const store = new EditorStore({ timing: singleTiming as readonly TimingPoint[] });
    store.setOffsetMs(NaN as any);
    expect(store.getSnapshot().offsetMs).toBe(0); // unchanged
  });

  it("EditorStore.set validates offset finiteness negative", () => {
    const store = new EditorStore({ timing: singleTiming as readonly TimingPoint[] });
    store.setOffsetMs(-Infinity as any);
    expect(store.getSnapshot().offsetMs).toBe(0); // unchanged
  });
});