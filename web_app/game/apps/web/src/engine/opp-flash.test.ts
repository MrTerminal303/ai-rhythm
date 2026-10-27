// W4 T14 — OppFlash: a flash is drawn for 200/400 ms from its `atMs` (the chart-lookup
// target time) and then culled; a flash for an unknown `noteId`/`kind` is ignored, not
// thrown. The `atMs` resolution is pinned against the shared chart (the one target-time
// rule: tap/head → t, tail → t+d), not a new one.

import { describe, expect, it } from "vitest";
import type { Beatmap } from "@airhythm/shared";
import { OppFlash } from "./opp-flash.js";

// The SAME shared chart the pane renders: two taps + one hold (head+tail targets).
const chart: Beatmap = {
  version: 1,
  meta: { title: "t", artist: "a", creator: "c", difficulty: "d", tags: [], previewMs: 0 },
  song: { songKey: "file:test", durationMs: 30_000, audioOffsetMs: 0 },
  timing: [{ t: 0, bpm: 120, meter: 4 }],
  keys: 4,
  notes: [
    { id: 10, t: 1000, lane: 0, type: "tap" },
    { id: 11, t: 2000, lane: 2, type: "tap" },
    { id: 12, t: 3000, lane: 1, type: "hold", d: 1000 },
  ],
  pulses: [{ t: 0, s: 1, durationMs: 80 }],
  gen: { source: "manual", timingSource: "manual" },
};

function fresh(): OppFlash { return new OppFlash(chart); }

describe("OppFlash.atMs — the chart-lookup target time (one rule, not a new one)", () => {
  it("tap target resolves at the note's t", () => {
    const f = fresh();
    f.push({ noteId: 10, kind: "tap", grade: "perfect" });
    expect(f.active(1000)).toEqual([{ noteId: 10, kind: "tap", atMs: 1000, miss: false }]);
  });

  it("hold head target resolves at the note's t", () => {
    const f = fresh();
    f.push({ noteId: 12, kind: "head", grade: "great" });
    expect(f.active(3000)).toEqual([{ noteId: 12, kind: "head", atMs: 3000, miss: false }]);
  });

  it("hold tail target resolves at t + d", () => {
    const f = fresh();
    f.push({ noteId: 12, kind: "tail", grade: "good" });
    expect(f.active(4000)).toEqual([{ noteId: 12, kind: "tail", atMs: 4000, miss: false }]);
  });
});

describe("OppFlash cull windows (drawn for 200/400 ms from atMs, then culled)", () => {
  it("a hit flash is alive inside its 200 ms window and gone at/after it", () => {
    const f = fresh();
    f.push({ noteId: 10, kind: "tap", grade: "perfect" }); // atMs 1000
    expect(f.active(1000).map((e) => e.noteId)).toEqual([10]); // alive at atMs
    expect(f.active(1199).map((e) => e.noteId)).toEqual([10]);  // still alive
    expect(f.active(1200)).toEqual([]);                         // culled at 200 ms
    expect(f.active(2000)).toEqual([]);                          // and stays culled
  });

  it("a miss flash is alive inside its 400 ms window and gone at/after it", () => {
    const f = fresh();
    f.push({ noteId: 10, kind: "tap", grade: "miss" }); // atMs 1000
    expect(f.active(1300)[0]!.miss).toBe(true); // the renderer's 400 ms fade source
    expect(f.active(1399).map((e) => e.noteId)).toEqual([10]); // still alive at 399 ms
    expect(f.active(1400)).toEqual([]);                      // culled at 400 ms
  });

  it("a flash before its atMs is not yet drawn (no early flash)", () => {
    const f = fresh();
    f.push({ noteId: 11, kind: "tap", grade: "perfect" }); // atMs 2000
    expect(f.active(1500)).toEqual([]);
    expect(f.active(2000).map((e) => e.atMs)).toEqual([2000]);
  });

  it("mixed hit/miss entries cull on their OWN windows", () => {
    const f = fresh();
    f.push({ noteId: 10, kind: "tap", grade: "perfect" }); // atMs 1000, cull 1200
    f.push({ noteId: 11, kind: "tap", grade: "miss" });    // atMs 2000, cull 2400
    const at1100 = f.active(1100).map((e) => e.noteId);
    expect(at1100).toEqual([10]); // only the hit flash is alive at 1100
    const at2100 = f.active(2100).map((e) => e.noteId);
    expect(at2100).toEqual([11]); // the miss flash is alive; the hit is long culled
    expect(f.active(2400)).toEqual([]);
  });
});

describe("OppFlash — unknown targets are dropped silently (cosmetic only)", () => {
  it("an unknown noteId is ignored, not thrown", () => {
    const f = fresh();
    expect(() => f.push({ noteId: 999, kind: "tap", grade: "perfect" })).not.toThrow();
    expect(f.active(1000)).toEqual([]);
  });

  it("a kind that cannot exist on that note type is ignored (tail on a tap note, tap on a hold)", () => {
    const f = fresh();
    expect(() => f.push({ noteId: 12, kind: "tap", grade: "perfect" })).not.toThrow(); // tap on a hold
    expect(() => f.push({ noteId: 10, kind: "tail", grade: "miss" })).not.toThrow();   // tail on a tap
    expect(f.active(1000)).toEqual([]);
  });

  it("a dropped flash never lands in active() even when other entries are alive", () => {
    const f = fresh();
    f.push({ noteId: 10, kind: "tap", grade: "perfect" });
    f.push({ noteId: 999, kind: "tap", grade: "perfect" }); // unknown — dropped
    f.push({ noteId: 10, kind: "tail", grade: "miss" });    // tail on a tap — dropped
    expect(f.active(1000)).toEqual([{ noteId: 10, kind: "tap", atMs: 1000, miss: false }]);
  });

  it("reads nothing from the ack path: pushing the same event twice is just two flashes", () => {
    // cosmetic-only contract: OppFlash has no view of the DO's score/ack state; a
    // duplicate wire frame simply adds another flash entry (best-effort animation).
    const f = fresh();
    f.push({ noteId: 10, kind: "tap", grade: "perfect" });
    f.push({ noteId: 10, kind: "tap", grade: "perfect" });
    expect(f.active(1000).filter((e) => e.noteId === 10)).toHaveLength(2);
  });
});
