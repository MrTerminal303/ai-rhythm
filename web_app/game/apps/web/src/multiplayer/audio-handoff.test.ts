// W4 T13 — AudioHandoff test: store/take/clear semantics, and the shape /play
// (T14) consumes. A module-scoped store: same page session, no remount of
// /room means the context lives on; /play reads it once and closes it on exit.

import { describe, expect, it, beforeEach } from "vitest";
import { storeAudioHandoff, takeAudioHandoff, clearAudioHandoff, type AudioHandoff } from "./audio-handoff.js";

function fakeHandoff(over: Partial<AudioHandoff> = {}): AudioHandoff {
  return {
    ctx: {} as AudioContext,
    buffer: {} as AudioBuffer,
    audioName: "short",
    poolId: "short",
    selectionId: "sel-1",
    ...over,
  };
}

describe("AudioHandoff", () => {
  beforeEach(() => {
    clearAudioHandoff();
  });

  it("starts empty (no handoff until a Ready click stores one)", () => {
    expect(takeAudioHandoff()).toBeNull();
  });

  it("stores and returns the SAME object the Ready click put in", () => {
    const h = fakeHandoff();
    storeAudioHandoff(h);
    expect(takeAudioHandoff()).toBe(h);
  });

  it("clearAudioHandoff removes the stored handoff", () => {
    storeAudioHandoff(fakeHandoff());
    clearAudioHandoff();
    expect(takeAudioHandoff()).toBeNull();
  });

  it("carries the bound selection (the T14 adopt/reject key)", () => {
    storeAudioHandoff(fakeHandoff({ selectionId: "sel-2", poolId: "taps", audioName: "medium" }));
    const h = takeAudioHandoff()!;
    expect(h.selectionId).toBe("sel-2");
    // /play adopts ONLY when h.selectionId === state.room.selectionId.
    const roomSelectionId = "sel-2";
    expect(h.selectionId === roomSelectionId).toBe(true);
  });

  it("a stale selection is distinguishable from the current one (reject case)", () => {
    storeAudioHandoff(fakeHandoff({ selectionId: "sel-1" }));
    const h = takeAudioHandoff()!;
    const roomSelectionId = "sel-2"; // moved on via set_settings
    expect(h.selectionId === roomSelectionId).toBe(false);
  });
});
