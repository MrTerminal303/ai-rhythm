// T34 — editor note-editing tools (tap/drag-hold/erase/box-select/move).
// Each tool validates lane collision and overlap rejection.
// Imports and uses EditorStore for timing state; produces validated note edits
// for T35's command stack.

import { EditorStore } from "./editor-store";
import type { TimingPoint, GridDivision } from "../../engine/snap-time.js";

// ---------------------------------------------------------------------------
// Note model
// ---------------------------------------------------------------------------

export interface Note {
  id: string;                     // unique per edit session
  lane: number;                   // grid division / column number
  startMs: number;                // start time in ms
  endMs?: number;                 // hold notes only
  /** True when this is a hold note whose tail overlaps another note's head */
  isOverlapping: boolean;
}

export interface NoteEditResult {
  success: boolean;
  note?: Note;
  error?: string;
  /** True when the edit was rejected (chart unchanged) */
  rejected: boolean;
}

// ---------------------------------------------------------------------------
// Lane collision / overlap helpers
// ---------------------------------------------------------------------------

/** Check whether placing a note at `startMs` in `lane` collides with an existing note. */
export function checkLaneCollision(
  existingNotes: Note[],
  lane: number,
  startMs: number,
  noteDurationMs: number = 0, // 0 = tap/short; >0 = hold
  timing: readonly TimingPoint[],
  division: GridDivision,
): { collides: boolean; overlappingNote?: Note } {
  const notesInLane = existingNotes.filter((n) => n.lane === lane);

  for (const existing of notesInLane) {
    // Collision: new note's range overlaps existing note's range
    const newEnd = startMs + noteDurationMs;
    const existingEnd = existing.startMs + (existing.endMs ?? 0);

    // A zero-duration tap at the exact same time as another zero-duration tap in
    // the same lane must collide (the old range-intersection test degenerated to
    // T < T && T > T = false for two taps; same for a hold head landing on a tap).
    const exactStart = startMs === existing.startMs;
    if (exactStart && (existing.endMs === undefined || noteDurationMs > 0)) {
      return { collides: true, overlappingNote: existing };
    }

    // Overlap if ranges intersect (inclusive start, exclusive end semantics for holds)
    const overlap = startMs < existingEnd && newEnd > existing.startMs;

    if (overlap) {
      // Additional: check if new note's head overlaps existing note's tail (hold overlap)
      // Tap notes (duration 0) only clash if startMs lands exactly on existing start
      // Hold tail overlap: new note start falls within existing hold's range
      const newIsHead = noteDurationMs === 0 || startMs < existing.startMs + (existing.endMs ?? 0);
      const headOverlapsTail = newIsHead && startMs >= existing.startMs && startMs < existingEnd;

      if (headOverlapsTail) {
        return { collides: true, overlappingNote: existing };
      }
    }
  }

  return { collides: false };
}

/** Validate that a tap note at `startMs` in `lane` doesn't collide with existing notes. */
export function validateTap(
  existingNotes: Note[],
  lane: number,
  startMs: number,
  timing: readonly TimingPoint[],
  division: GridDivision,
): NoteEditResult {
  const { collides, overlappingNote } = checkLaneCollision(
    existingNotes, lane, startMs, 0, timing, division,
  );

  if (collides) {
    return {
      success: false,
      rejected: true,
      error: "Lane collision: a note already exists at this position",
    };
  }

  return {
    success: true,
    rejected: false,
    note: {
      id: crypto.randomUUID(),
      lane,
      startMs,
      isOverlapping: false,
    },
  };
}

/** Validate a drag-hold create: new hold note from `startMs` to `endMs` in `lane`. */
export function validateHoldCreate(
  existingNotes: Note[],
  lane: number,
  startMs: number,
  endMs: number,
  timing: readonly TimingPoint[],
  division: GridDivision,
): NoteEditResult {
  if (endMs <= startMs) {
    return {
      success: false,
      rejected: true,
      error: "Hold duration must be positive (endMs > startMs)",
    };
  }

  const { collides, overlappingNote } = checkLaneCollision(
    existingNotes, lane, startMs, endMs - startMs, timing, division,
  );

  if (collides) {
    return {
      success: false,
      rejected: true,
      error:
        overlappingNote
          ? `Lane collision: a note already exists overlapping at ${overlappingNote.startMs}ms`
          : "Lane collision: a note already exists at this position",
    };
  }

  // Check: does the new hold's head overlap an existing note's tail in the same lane?
  const newHeadStart = startMs;
  const newHeadEnd = endMs;

  for (const existing of existingNotes) {
    if (existing.lane !== lane) continue;
    if (existing.endMs === undefined) continue; // skip taps

    // New hold head overlaps existing note's body/tail
    const overlap = newHeadStart < existing.endMs && newHeadEnd > existing.startMs;
    if (overlap) {
      return {
        success: false,
        rejected: true,
        error:
          `Overlap: new hold note's head overlaps existing note starting at ${existing.startMs}ms in lane ${lane}`,
      };
    }
  }

  return {
    success: true,
    rejected: false,
    note: {
      id: crypto.randomUUID(),
      lane,
      startMs,
      endMs,
      isOverlapping: false,
    },
  };
}

/** Validate erase: remove note with given id. Always succeeds (returns the removed note). */
export function validateErase(
  existingNotes: Note[],
  noteId: string,
): NoteEditResult {
  const idx = existingNotes.findIndex((n) => n.id === noteId);
  if (idx === -1) {
    return {
      success: false,
      rejected: true,
      error: "No note with that ID exists",
    };
  }

  const removed = { ...existingNotes[idx]! };
  return {
    success: true,
    rejected: false,
    note: removed,
  };
}

/** Validate box-select + multi-note move as a single atomic operation.
 *  All selected notes must move together; lane collisions checked for target positions.
 */
export function validateBoxSelectMove(
  existingNotes: Note[],
  selectedIds: string[],
  deltaMs: number, // time delta to shift all selected notes
  timing: readonly TimingPoint[],
  division: GridDivision,
  newLane?: number, // optional lane change for all selected
): NoteEditResult {
  // Collect selected notes
  const selected = existingNotes.filter((n) => selectedIds.includes(n.id));

  if (selected.length === 0) {
    return {
      success: false,
      rejected: true,
      error: "No notes selected",
    };
  }

  // Compute target positions for all selected notes
  const targetNotes: Note[] = selected.map((n) => {
    const newStart = n.startMs + deltaMs;
    const targetLane = newLane ?? n.lane;
    return {
      ...n,
      lane: targetLane,
      startMs: newStart,
    };
  });

  // Check lane collisions for ALL target positions simultaneously (atomic)
  const allLanes = new Set(targetNotes.map((n) => n.lane));
  for (const lane of allLanes) {
    const notesInLane = targetNotes.filter((n) => n.lane === lane);

    for (let i = 0; i < notesInLane.length; i++) {
      for (let j = i + 1; j < notesInLane.length; j++) {
        // Same lane, same start time = collision
        if (notesInLane[i]!.startMs === notesInLane[j]!.startMs) {
          return {
            success: false,
            rejected: true,
            error: `Lane collision: two notes would occupy same lane at same time`,
          };
        }
      }
    }
  }

  // Also check against existing notes in target lanes (excluding the notes
  // being moved, so a note does not collide with its own original position)
  const movingIds = new Set(selectedIds);
  const staticNotes = existingNotes.filter((n) => !movingIds.has(n.id));
  for (const target of targetNotes) {
    const { collides } = checkLaneCollision(
      staticNotes, target.lane, target.startMs,
      target.endMs ?? 0, timing, division,
    );
    if (collides) {
      return {
        success: false,
        rejected: true,
        error: `Lane collision: target position occupied in lane ${target.lane}`,
      };
    }
  }

  return {
    success: true,
    rejected: false,
    note: { ...selected[0]!, lane: targetNotes[0]!.lane, startMs: targetNotes[0]!.startMs },
  };
}

// ---------------------------------------------------------------------------
// Editor-internal: take existing editor notes (from chart) and produce edit results
// ---------------------------------------------------------------------------

/** Apply a tap note edit to the editor's note list. */
export function applyTapNote(
  existingNotes: Note[],
  lane: number,
  startMs: number,
  timing: readonly TimingPoint[],
  division: GridDivision,
): NoteEditResult {
  return validateTap(existingNotes, lane, startMs, timing, division);
}

/** Apply a hold-note create. */
export function applyHoldCreate(
  existingNotes: Note[],
  lane: number,
  startMs: number,
  endMs: number,
  timing: readonly TimingPoint[],
  division: GridDivision,
): NoteEditResult {
  return validateHoldCreate(existingNotes, lane, startMs, endMs, timing, division);
}

/** Apply an erase operation. */
export function applyEraseNote(
  existingNotes: Note[],
  noteId: string,
): NoteEditResult {
  return validateErase(existingNotes, noteId);
}

/** Apply a box-select + multi-note move. */
export function applyBoxSelectMove(
  existingNotes: Note[],
  selectedIds: string[],
  deltaMs: number,
  timing: readonly TimingPoint[],
  division: GridDivision,
  newLane?: number,
): NoteEditResult {
  return validateBoxSelectMove(
    existingNotes, selectedIds, deltaMs, timing, division, newLane,
  );
}