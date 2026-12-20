// T33 — editor state store tests.
// RED before implementation; GREEN after.
import { describe, expect, it } from "vitest";
import { EditorStore } from "./editor-store.js";
import type { TimingPoint } from "../../engine/snap-time.js";

const singleBpm = (bpm = 120, meter = 4): TimingPoint[] => [{ t: 0, bpm, meter }];
const multiBpm = (): TimingPoint[] => [
  { t: 0, bpm: 120, meter: 4 },
  { t: 2000, bpm: 140, meter: 4 },
];

describe("editor store — initial state from timing map", () => {
  it("single BPM: editable bpm from first timing point, meter from timing map", () => {
    const s = new EditorStore({ timing: singleBpm(140, 3) });
    const snap = s.getSnapshot();
    expect(snap.multiBpm).toBe(false);
    expect(snap.bpm).toBe(140);
    expect(snap.meter).toBe(3);
    expect(snap.offsetMs).toBe(0);
    expect(snap.division).toBe(4);
  });
  it("default division is 1/4", () => {
    expect(new EditorStore({ timing: singleBpm() }).getSnapshot().division).toBe(4);
  });
});

describe("editor store — offset editing", () => {
  it("setOffsetMs shifts the grid origin", () => {
    const s = new EditorStore({ timing: singleBpm() });
    s.setOffsetMs(300);
    expect(s.getSnapshot().offsetMs).toBe(300);
    // 120 bpm, 1/4 → spacing 500; lines at ..., 300, 800
    expect(s.snap(500)).toBe(300);
  });
  it("offset persists across edits", () => {
    const s = new EditorStore({ timing: singleBpm() });
    s.setOffsetMs(100);
    s.setOffsetMs(250);
    expect(s.getSnapshot().offsetMs).toBe(250);
  });
});

describe("editor store — single BPM editing", () => {
  it("setBpm changes bpm and re-derives grid spacing", () => {
    const s = new EditorStore({ timing: singleBpm(120) });
    expect(s.spacingMs()).toBe(500); // 1/4 at 120
    s.setBpm(60);
    expect(s.getSnapshot().bpm).toBe(60);
    expect(s.spacingMs()).toBe(1000); // 1/4 at 60
  });
  it("setBpm rejects non-positive bpm", () => {
    const s = new EditorStore({ timing: singleBpm() });
    s.setBpm(0);
    expect(s.getSnapshot().bpm).toBe(120);
    s.setBpm(-10);
    expect(s.getSnapshot().bpm).toBe(120);
  });
});

describe("editor store — multi-BPM read-only (BPM map display only)", () => {
  it("multiBpm flag set when timing map has more than one point", () => {
    const s = new EditorStore({ timing: multiBpm() });
    expect(s.getSnapshot().multiBpm).toBe(true);
    expect(s.getSnapshot().timing).toHaveLength(2);
  });
  it("setBpm is a no-op for multi-BPM imports", () => {
    const s = new EditorStore({ timing: multiBpm() });
    s.setBpm(999);
    expect(s.getSnapshot().bpm).toBe(120); // unchanged — first point's bpm
    expect(s.getSnapshot().multiBpm).toBe(true);
  });
  it("offset remains editable for multi-BPM imports", () => {
    const s = new EditorStore({ timing: multiBpm() });
    s.setOffsetMs(400);
    expect(s.getSnapshot().offsetMs).toBe(400);
    expect(s.getSnapshot().multiBpm).toBe(true);
  });
  it("timing map is preserved read-only (not mutated by edits)", () => {
    const timing = multiBpm();
    const s = new EditorStore({ timing });
    s.setBpm(999);
    s.setOffsetMs(400);
    expect(s.getSnapshot().timing).toBe(timing); // same reference, unmutated
    expect(timing[1]!.bpm).toBe(140);
  });
});

describe("editor store — grid division (1/1..1/16)", () => {
  it("setDivision changes spacing", () => {
    const s = new EditorStore({ timing: singleBpm() });
    s.setDivision(16);
    expect(s.getSnapshot().division).toBe(16);
    expect(s.spacingMs()).toBe(125); // 120 bpm → measure 2000 / 16
  });
  it("setDivision rejects unsupported values", () => {
    const s = new EditorStore({ timing: singleBpm() });
    // @ts-expect-error — unsupported division value
    s.setDivision(32 as never);
    expect(s.getSnapshot().division).toBe(4);
  });
});

describe("editor store — snap integration", () => {
  it("snap after bpm change uses new spacing", () => {
    const s = new EditorStore({ timing: singleBpm(120) });
    s.setDivision(4); // spacing 500
    expect(s.snap(250)).toBe(500); // half-grid tie → later line
    s.setBpm(60); // spacing 1000
    expect(s.snap(250)).toBe(0); // lines at 0, 1000 → nearest 0
  });
  it("snap after offset change uses new origin", () => {
    const s = new EditorStore({ timing: singleBpm() }); // spacing 500
    s.setOffsetMs(250);
    expect(s.snap(0)).toBe(250); // lines at ..., -250, 250 → nearest 250
  });
});
