// T34 — note-tools unit tests (tap/drag-hold/erase/box-select with lane + overlap rejection).
// RED before implementation; GREEN after.
import { describe, expect, it } from "vitest";
import {
  checkLaneCollision,
  validateTap,
  validateHoldCreate,
  validateErase,
  validateBoxSelectMove,
  type Note,
} from "./note-tools";
import { EditorStore } from "./editor-store";
import type { TimingPoint, GridDivision } from "../../engine/snap-time.js";

// Single BPM: first timing point at t=0
const singleTiming: TimingPoint[] = [
  { t: 0, bpm: 120, meter: 4 },
];

// Multi BPM: multiple timing points, first not at t=0
const multiTiming: TimingPoint[] = [
  { t: 0, bpm: 120, meter: 4 },
  { t: 8000, bpm: 180, meter: 4 },
];

const DIVISION: GridDivision = 4;

function makeNote(partial: {
  id: string;
  lane: number;
  startMs: number;
  endMs?: number;
}): Note {
  return {
    isOverlapping: false,
    ...partial,
  };
}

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

describe("note-tools: checkLaneCollision", () => {
  it("detects two tap notes at the same lane+time as a collision", () => {
    // Existing tap at T; new tap at same T in same lane must collide.
    const existing = [makeNote({ id: "t1", lane: 1, startMs: 500 })];
    const res = checkLaneCollision(existing, 1, 500, 0, singleTiming, DIVISION);
    expect(res.collides).toBe(true);
  });

  it("detects a new hold starting at the same time as an existing tap", () => {
    const existing = [makeNote({ id: "t1", lane: 2, startMs: 700 })];
    const res = checkLaneCollision(existing, 2, 700, 300, singleTiming, DIVISION);
    expect(res.collides).toBe(true);
  });

  it("detects a new tap inside an existing hold's body", () => {
    const existing = [makeNote({ id: "h1", lane: 3, startMs: 1000, endMs: 1500 })];
    const res = checkLaneCollision(existing, 3, 1200, 0, singleTiming, DIVISION);
    expect(res.collides).toBe(true);
  });

  it("reports no collision for a free lane", () => {
    const existing = [makeNote({ id: "t1", lane: 1, startMs: 500 })];
    const res = checkLaneCollision(existing, 4, 500, 0, singleTiming, DIVISION);
    expect(res.collides).toBe(false);
    expect(res.overlappingNote).toBeUndefined();
  });

  it("reports no collision for adjacent (touching) holds", () => {
    // Existing hold [0, 500); new hold [500, 800) — touching, not overlapping.
    const existing = [makeNote({ id: "h1", lane: 1, startMs: 0, endMs: 500 })];
    const res = checkLaneCollision(existing, 1, 500, 300, singleTiming, DIVISION);
    expect(res.collides).toBe(false);
  });
});

describe("note-tools: validateTap", () => {
  it("creates a note on a free lane", () => {
    const res = validateTap([], 1, 500, singleTiming, DIVISION);
    expect(res.success).toBe(true);
    expect(res.rejected).toBe(false);
    expect(res.note?.lane).toBe(1);
    expect(res.note?.startMs).toBe(500);
    expect(res.note?.isOverlapping).toBe(false);
  });

  it("rejects a tap on top of an existing tap at the same time", () => {
    const existing = [makeNote({ id: "a", lane: 1, startMs: 500 })];
    const res = validateTap(existing, 1, 500, singleTiming, DIVISION);
    expect(res.success).toBe(false);
    expect(res.rejected).toBe(true);
    expect(res.error).toBeDefined();
  });

  it("rejects a tap inside an existing hold", () => {
    const existing = [makeNote({ id: "a", lane: 2, startMs: 1000, endMs: 1500 })];
    const res = validateTap(existing, 2, 1200, singleTiming, DIVISION);
    expect(res.rejected).toBe(true);
  });

  it("allows a tap on the same time in a different lane", () => {
    const existing = [makeNote({ id: "a", lane: 1, startMs: 500 })];
    const res = validateTap(existing, 2, 500, singleTiming, DIVISION);
    expect(res.success).toBe(true);
  });
});

describe("note-tools: validateHoldCreate", () => {
  it("creates a valid hold on a free lane", () => {
    const res = validateHoldCreate([], 1, 100, 400, singleTiming, DIVISION);
    expect(res.success).toBe(true);
    expect(res.note?.startMs).toBe(100);
    expect(res.note?.endMs).toBe(400);
  });

  it("rejects a non-positive duration", () => {
    const res = validateHoldCreate([], 1, 100, 100, singleTiming, DIVISION);
    expect(res.rejected).toBe(true);
    expect(res.error).toMatch(/positive/i);
  });

  it("rejects a hold colliding with an existing note", () => {
    const existing = [makeNote({ id: "a", lane: 1, startMs: 200, endMs: 300 })];
    const res = validateHoldCreate(existing, 1, 100, 400, singleTiming, DIVISION);
    expect(res.rejected).toBe(true);
  });

  it("rejects a hold whose head overlaps an existing hold's tail", () => {
    const existing = [makeNote({ id: "a", lane: 1, startMs: 1000, endMs: 1500 })];
    // New hold [1200, 1800) overlaps existing [1000,1500).
    const res = validateHoldCreate(existing, 1, 1200, 1800, singleTiming, DIVISION);
    expect(res.rejected).toBe(true);
    expect(res.error).toMatch(/overlap/i);
  });
});

describe("note-tools: validateErase", () => {
  it("removes a note by id", () => {
    const existing = [makeNote({ id: "gone", lane: 1, startMs: 100 })];
    const res = validateErase(existing, "gone");
    expect(res.success).toBe(true);
    expect(res.rejected).toBe(false);
    expect(res.note?.id).toBe("gone");
  });

  it("rejects erasing a non-existent id", () => {
    const existing = [makeNote({ id: "keep", lane: 1, startMs: 100 })];
    const res = validateErase(existing, "missing");
    expect(res.rejected).toBe(true);
    expect(res.error).toMatch(/no note/i);
  });
});

describe("note-tools: validateBoxSelectMove", () => {
  it("rejects moving an empty selection", () => {
    const res = validateBoxSelectMove([], [], 100, singleTiming, DIVISION);
    expect(res.rejected).toBe(true);
    expect(res.error).toMatch(/no notes selected/i);
  });

  it("moves notes to target lane with correct time (no corruption)", () => {
    const notes = [
      makeNote({ id: "a", lane: 1, startMs: 0 }),
      makeNote({ id: "b", lane: 2, startMs: 100 }),
    ];
    // Move both into lane 1, shift +50ms. No existing note at the target.
    const res = validateBoxSelectMove(notes, ["a", "b"], 50, singleTiming, DIVISION, 1);
    expect(res.success).toBe(true);
    // The success note must carry the target lane and shifted time, not a
    // lane number in startMs or the original lane.
    expect(res.note?.lane).toBe(1);
    expect(res.note?.startMs).toBe(50);
  });

  it("rejects when two moved notes would share a lane and time", () => {
    // Both selected notes start at t=0 in different lanes; moving them
    // together into lane 1 at delta 0 leaves them at the same lane+time.
    const notes = [
      makeNote({ id: "a", lane: 1, startMs: 0 }),
      makeNote({ id: "b", lane: 2, startMs: 0 }),
    ];
    const res = validateBoxSelectMove(notes, ["a", "b"], 0, singleTiming, DIVISION, 1);
    expect(res.rejected).toBe(true);
    expect(res.error).toMatch(/two notes would occupy/i);
  });

  it("rejects a move landing on an existing note", () => {
    const existing = [
      makeNote({ id: "a", lane: 1, startMs: 0 }),
      makeNote({ id: "c", lane: 1, startMs: 100 }),
    ];
    const res = validateBoxSelectMove(existing, ["a"], 100, singleTiming, DIVISION);
    expect(res.rejected).toBe(true);
    expect(res.error).toMatch(/occupied/i);
  });

  it("allows a clean move into a free position", () => {
    const existing = [makeNote({ id: "a", lane: 1, startMs: 0 })];
    const res = validateBoxSelectMove(existing, ["a"], 1000, singleTiming, DIVISION);
    expect(res.success).toBe(true);
    expect(res.rejected).toBe(false);
  });
});