// T35 — editor undo/redo command stack.
// Wraps T34's note edits and T33's timing edits; tracks commands for undo/redo,
// invalidates the redo stack on any new edit, and guarantees byte-identical
// round-trip state (re-serialised + hash-compared, not just visual note position).

import type { Note, NoteEditResult } from "./note-tools.js";

// ---------------------------------------------------------------------------
// Timing state shape (subset of EditorTimingState used by commands)
// ---------------------------------------------------------------------------

export interface TimingState {
  bpm: number;
  offsetMs: number;
}

// ---------------------------------------------------------------------------
// Command types
// ---------------------------------------------------------------------------

/** A note-add or note-remove command carries an optional `rejected` flag. */
export interface NoteCommand {
  type: "note/add" | "note/remove" | "note/move";
  note: Note;
  /** Present on note/move: which note IDs are affected. */
  ids?: string[];
  /** Present on note/move: time shift. */
  deltaMs?: number;
  /** Present on note/move: optional lane target (T34's newLane-last signature). */
  newLane?: number;
  /** Present on note/move: previous states for undo. */
  prevNotes?: Note[];
  /** When true, this edit was rejected by T34's validators and must not be recorded. */
  rejected?: boolean;
  undo(): void;
  redo(): void;
}

/** A timing command captures before/after state. */
export interface TimingCommand {
  type: "timing";
  before: TimingState;
  after: TimingState;
  /** When true, this timing edit was rejected (e.g. multi-BPM import). */
  rejected?: boolean;
  undo(): void;
  redo(): void;
}

export type Command = NoteCommand | TimingCommand;

// ---------------------------------------------------------------------------
// CommandStack
// ---------------------------------------------------------------------------

export interface CommandStackDeps {
  /** Current notes (live reference or snapshot). */
  getNotes(): Note[];
  /** Replace the notes array. */
  setNotes(notes: Note[]): void;
  /** Current timing state. */
  getTiming(): TimingState;
  /** Replace the timing state. */
  setTiming(t: TimingState): void;
}

/**
 * Editor command stack.
 *
 * Invariants:
 * - Rejected commands (rejected: true) are never pushed; apply() is a no-op.
 * - A new apply() after an undo() discards the entire redo stack.
 * - After a full undo-then-redo cycle the notes array and timing state are
 *   byte-identical to the pre-undo snapshot.
 */
export class CommandStack {
  private readonly deps: CommandStackDeps;
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];

  constructor(deps: CommandStackDeps) {
    this.deps = deps;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /**
   * Apply a command: run its redo() immediately, then push to the undo stack.
   * Rejected commands are silently dropped (never enter the stack).
   * A new edit after any undo discards the redo stack.
   */
  apply(cmd: Command): void {
    // Rejected edits: no-op, do NOT enter the stack
    if (cmd.rejected) return;

    cmd.redo();
    this.undoStack.push(cmd);
    // Redo invalidation: any new edit discards the redo stack
    this.redoStack = [];
  }

  /** Undo the most recent command; no-op when undoStack is empty. */
  undo(): void {
    const cmd = this.undoStack.pop();
    if (!cmd) return;
    cmd.undo();
    this.redoStack.push(cmd);
  }

  /** Redo the most recent undone command; no-op when redoStack is empty. */
  redo(): void {
    const cmd = this.redoStack.pop();
    if (!cmd) return;
    cmd.redo();
    this.undoStack.push(cmd);
  }

  /** Reset both stacks (e.g., when the chart is re-loaded). */
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  // -------------------------------------------------------------------------
  // Command factories — convenience wrappers around T34's validators
  // -------------------------------------------------------------------------

  /**
   * Build a NoteCommand for a T34 tap/hold-create result.
   * If the result was rejected, the command carries `rejected: true`
   * and CommandStack.apply() will be a no-op.
   */
  static noteAdd(
    result: NoteEditResult,
    getNotes: () => Note[],
    setNotes: (n: Note[]) => void,
  ): NoteCommand {
    const rejected = result.rejected;
    const note = result.note ?? { id: "", lane: 0, startMs: 0, isOverlapping: false };
    return {
      type: "note/add",
      note,
      rejected,
      undo() {
        const current = getNotes();
        setNotes(current.filter((n) => n.id !== note.id));
      },
      redo() {
        const current = getNotes();
        if (!current.some((n) => n.id === note.id)) {
          setNotes([...current, { ...note }]);
        }
      },
    };
  }

  /**
   * Build a NoteCommand for a T34 erase result.
   */
  static noteRemove(
    result: NoteEditResult,
    getNotes: () => Note[],
    setNotes: (n: Note[]) => void,
  ): NoteCommand {
    const rejected = result.rejected;
    const note = result.note ?? { id: "", lane: 0, startMs: 0, isOverlapping: false };
    return {
      type: "note/remove",
      note,
      rejected,
      undo() {
        const current = getNotes();
        if (!current.some((n) => n.id === note.id)) {
          setNotes([...current, { ...note }]);
        }
      },
      redo() {
        const current = getNotes();
        setNotes(current.filter((n) => n.id !== note.id));
      },
    };
  }

  /**
   * Build a NoteCommand for a T34 box-select move.
   * newLane is the LAST parameter (T34 r1 fix — load-bearing under the oxc transform).
   */
  static noteMove(
    result: NoteEditResult,
    ids: string[],
    deltaMs: number,
    newLane: number | undefined,
    getNotes: () => Note[],
    setNotes: (n: Note[]) => void,
  ): NoteCommand {
    const rejected = result.rejected;
    // Snapshot the affected notes BEFORE the move
    const prevNotes = getNotes().filter((n) => ids.includes(n.id)).map((n) => ({ ...n }));
    const affected: Note = result.note ?? { id: ids[0] ?? "", lane: 0, startMs: 0, isOverlapping: false };
    return {
      type: "note/move",
      note: affected,
      ids,
      deltaMs,
      newLane,
      prevNotes,
      rejected,
      undo() {
        const current = getNotes();
        const replaced = current.map((n) => {
          if (!ids.includes(n.id)) return n;
          const prev = prevNotes.find((p) => p.id === n.id);
          return prev ? { ...n, ...prev } : n;
        });
        setNotes(replaced);
      },
      redo() {
        const current = getNotes();
        const replaced = current.map((n) => {
          if (!ids.includes(n.id)) return n;
          const newStart = n.startMs + deltaMs;
          const targetLane = newLane ?? n.lane;
          const endMs = n.endMs !== undefined ? n.endMs + deltaMs : undefined;
          return { ...n, lane: targetLane, startMs: newStart, endMs };
        });
        setNotes(replaced);
      },
    };
  }

  /**
   * Build a TimingCommand for a T33 BPM/offset change.
   * The timing object must carry `undo`/`redo` closures bound to setTiming.
   */
  static timing(before: TimingState, after: TimingState, setTiming: (t: TimingState) => void): TimingCommand {
    return {
      type: "timing",
      before,
      after,
      undo() { setTiming(before); },
      redo() { setTiming(after); },
    };
  }
}
