// T35 — editor undo/redo command stack tests.
// RED before implementation; GREEN after.
import { describe, expect, it } from "vitest";
import { CommandStack, type NoteCommand, type TimingCommand } from "./command-stack.js";
import type { Note } from "./note-tools.js";

function mkNote(partial: { id?: string; lane?: number; startMs?: number; endMs?: number }): Note {
  return {
    id: partial.id ?? "n1",
    lane: partial.lane ?? 1,
    startMs: partial.startMs ?? 500,
    isOverlapping: false,
    ...(partial.endMs !== undefined ? { endMs: partial.endMs } : {}),
  };
}

describe("command-stack: note commands", () => {
  it("apply adds a note; undo removes it; redo re-adds it (byte-identical)", () => {
    const notes: Note[] = [];
    let bpm = 120;
    let offsetMs = 0;

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes.length = 0; n.forEach((x) => notes.push(x)); },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const note = mkNote({ id: "tap1", lane: 1, startMs: 500 });
    const cmd = CommandStack.noteAdd({ success: true, rejected: false, note }, () => notes, (n) => { notes.length = 0; n.forEach((x) => notes.push(x)); });
    stack.apply(cmd);
    expect(notes.length).toBe(1);
    expect(notes[0]!.id).toBe("tap1");

    stack.undo();
    expect(notes.length).toBe(0);

    stack.redo();
    expect(notes.length).toBe(1);
    expect(notes[0]!.id).toBe("tap1");
  });

  it("multiple sequential undo/redo operations restore original state", () => {
    let notes: Note[] = [];
    let bpm = 120;
    let offsetMs = 0;

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const n1 = mkNote({ id: "a", lane: 0, startMs: 100 });
    const n2 = mkNote({ id: "b", lane: 1, startMs: 200 });

    const cmd1: NoteCommand = {
      type: "note/add",
      note: n1,
      undo() { notes = notes.filter((n) => n.id !== "a"); },
      redo() { if (!notes.some((n) => n.id === "a")) notes = [...notes, { ...n1 }]; },
    };
    const cmd2: NoteCommand = {
      type: "note/add",
      note: n2,
      undo() { notes = notes.filter((n) => n.id !== "b"); },
      redo() { if (!notes.some((n) => n.id === "b")) notes = [...notes, { ...n2 }]; },
    };

    stack.apply(cmd1);
    stack.apply(cmd2);
    expect(notes.length).toBe(2);

    stack.undo();
    expect(notes.length).toBe(1);
    stack.undo();
    expect(notes.length).toBe(0);

    stack.redo();
    expect(notes.length).toBe(1);
    expect(notes[0]!.id).toBe("a");
    stack.redo();
    expect(notes.length).toBe(2);
    expect(notes[1]!.id).toBe("b");
  });
});

describe("command-stack: redo invalidation", () => {
  it("a new edit after undo discards the redo stack", () => {
    let notes: Note[] = [];
    let bpm = 120;
    let offsetMs = 0;

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const n1 = mkNote({ id: "x", lane: 0, startMs: 1000 });
    const n2 = mkNote({ id: "y", lane: 2, startMs: 2000 });

    const cmd1: NoteCommand = {
      type: "note/add",
      note: n1,
      undo() { notes = notes.filter((n) => n.id !== "x"); },
      redo() { if (!notes.some((n) => n.id === "x")) notes = [...notes, { ...n1 }]; },
    };
    const cmd2: NoteCommand = {
      type: "note/add",
      note: n2,
      undo() { notes = notes.filter((n) => n.id !== "y"); },
      redo() { if (!notes.some((n) => n.id === "y")) notes = [...notes, { ...n2 }]; },
    };

    stack.apply(cmd1);
    stack.undo();
    expect(stack.canRedo).toBe(true);

    stack.apply(cmd2);
    expect(stack.canRedo).toBe(false);
    expect(notes.find((n) => n.id === "x")).toBeUndefined();
  });
});

describe("command-stack: timing commands", () => {
  it("BPM change is undoable and redoable", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const tCmd = CommandStack.timing({ bpm: 120, offsetMs: 0 }, { bpm: 180, offsetMs: 0 }, (t) => { bpm = t.bpm; offsetMs = t.offsetMs; });
    stack.apply(tCmd);
    expect(bpm).toBe(180);

    stack.undo();
    expect(bpm).toBe(120);
    expect(offsetMs).toBe(0);

    stack.redo();
    expect(bpm).toBe(180);
  });

  it("offsetMs change is undoable and redoable", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const tCmd = CommandStack.timing({ bpm: 120, offsetMs: 0 }, { bpm: 120, offsetMs: 500 }, (t) => { bpm = t.bpm; offsetMs = t.offsetMs; });
    stack.apply(tCmd);
    expect(offsetMs).toBe(500);

    stack.undo();
    expect(offsetMs).toBe(0);

    stack.redo();
    expect(offsetMs).toBe(500);
  });

  it("timing change + note change in sequence undoes in reverse order", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const n = mkNote({ id: "z", lane: 0, startMs: 0 });
    const timingCmd = CommandStack.timing({ bpm: 120, offsetMs: 0 }, { bpm: 150, offsetMs: 0 }, (t) => { bpm = t.bpm; offsetMs = t.offsetMs; });
    const noteCmd: NoteCommand = {
      type: "note/add",
      note: n,
      undo() { notes = notes.filter((n) => n.id !== "z"); },
      redo() { if (!notes.some((n) => n.id === "z")) notes = [...notes, { ...n }]; },
    };

    stack.apply(timingCmd);
    stack.apply(noteCmd);

    stack.undo();
    expect(notes.length).toBe(0);
    expect(bpm).toBe(150);

    stack.undo();
    expect(bpm).toBe(120);
  });
});

describe("command-stack: rejected edits are no-ops", () => {
  it("applying a rejected command does not push to the undo stack", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const rejected: NoteCommand = {
      type: "note/add",
      note: mkNote({ id: "rejected", lane: 0, startMs: 999 }),
      rejected: true,
      undo() {},
      redo() {},
    };
    stack.apply(rejected);

    expect(stack.canUndo).toBe(false);
    expect(notes.length).toBe(0);
  });
});

describe("command-stack: byte-identical round-trip", () => {
  it("after undoing all edits then redoing all, the serialized state is identical", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const n1 = mkNote({ id: "a", lane: 0, startMs: 100 });
    const n2 = mkNote({ id: "b", lane: 1, startMs: 200, endMs: 400 });

    const c1: NoteCommand = {
      type: "note/add",
      note: n1,
      undo() { notes = notes.filter((n) => n.id !== "a"); },
      redo() { if (!notes.some((n) => n.id === "a")) notes = [...notes, { ...n1 }]; },
    };
    const c2: NoteCommand = {
      type: "note/add",
      note: n2,
      undo() { notes = notes.filter((n) => n.id !== "b"); },
      redo() { if (!notes.some((n) => n.id === "b")) notes = [...notes, { ...n2 }]; },
    };
    const c3 = CommandStack.timing({ bpm: 120, offsetMs: 0 }, { bpm: 140, offsetMs: 0 }, (t) => { bpm = t.bpm; offsetMs = t.offsetMs; });

    stack.apply(c1);
    stack.apply(c2);
    stack.apply(c3);

    const stateAfterEdits = JSON.stringify({ bpm, offsetMs, notes });

    stack.undo();
    stack.undo();
    stack.undo();

    stack.redo();
    stack.redo();
    stack.redo();

    const stateAfterRedo = JSON.stringify({ bpm, offsetMs, notes });
    expect(stateAfterRedo).toBe(stateAfterEdits);
  });

  it("note removal via erase command round-trips correctly", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [
      mkNote({ id: "keep", lane: 0, startMs: 100 }),
      mkNote({ id: "gone", lane: 1, startMs: 200 }),
    ];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    const goneNote = notes.find((n) => n.id === "gone")!;
    const eraseCmd: NoteCommand = {
      type: "note/remove",
      note: goneNote,
      undo() { notes = notes.some((n) => n.id === "gone") ? notes : [...notes, { ...goneNote }]; },
      redo() { notes = notes.filter((n) => n.id !== "gone"); },
    };

    stack.apply(eraseCmd);
    expect(notes.length).toBe(1);
    expect(notes[0]!.id).toBe("keep");

    stack.undo();
    expect(notes.length).toBe(2);

    stack.redo();
    expect(notes.length).toBe(1);
    expect(notes[0]!.id).toBe("keep");
  });
});

describe("command-stack: box-select move command", () => {
  it("box-select move with deltaMs and optional newLane undoes correctly", () => {
    let bpm = 120;
    let offsetMs = 0;
    let notes: Note[] = [
      mkNote({ id: "a", lane: 0, startMs: 0 }),
      mkNote({ id: "b", lane: 1, startMs: 100 }),
    ];

    const stack = new CommandStack({
      getNotes: () => notes,
      setNotes: (n: Note[]) => { notes = n; },
      getTiming: () => ({ bpm, offsetMs }),
      setTiming: (t: { bpm: number; offsetMs: number }) => { bpm = t.bpm; offsetMs = t.offsetMs; },
    });

    // Use CommandStack.noteMove with a fake success result
    const fakeResult = { success: true, rejected: false, note: { id: "a", lane: 0, startMs: 50, isOverlapping: false } };
    const moveCmd = CommandStack.noteMove(fakeResult, ["a", "b"], 50, 0, () => notes, (n) => { notes = n; });

    stack.apply(moveCmd);
    expect(notes[0]!.startMs).toBe(50);
    expect(notes[0]!.lane).toBe(0);
    expect(notes[1]!.startMs).toBe(150);
    expect(notes[1]!.lane).toBe(0);

    stack.undo();
    expect(notes[0]!.startMs).toBe(0);
    expect(notes[0]!.lane).toBe(0);
    expect(notes[1]!.startMs).toBe(100);
    expect(notes[1]!.lane).toBe(1);

    stack.redo();
    expect(notes[0]!.startMs).toBe(50);
    expect(notes[0]!.lane).toBe(0);
  });
});
