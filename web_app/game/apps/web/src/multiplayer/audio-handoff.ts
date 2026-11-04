// W4 T13 — AudioHandoff: the module-scoped bridge from the /room Ready click
// to /play (T14).
//
// The Ready click is the primary audio-unlock gesture: a WebSocket `start_at`
// is NOT a user gesture, so the AudioContext must be created/resumed while the
// click is still live. The handoff stores { ctx, buffer, audioName, poolId,
// selectionId } — bound to the selection it was decoded for. `/play` adopts
// it only when handoff.selectionId === state.room.selectionId (spec §5.3:
// selectionId lives on room, not round); a mismatch or missing round → the
// enable gate, never the wrong track.
//
// The page keeps the context alive across same-document navigation (it is
// NOT closed on unmount of /room); /play closes it on exit.

export interface AudioHandoff {
  ctx: AudioContext;
  buffer: AudioBuffer;
  audioName: string;
  poolId: string;
  selectionId: string;
}

let handoff: AudioHandoff | null = null;

export function storeAudioHandoff(h: AudioHandoff): void {
  handoff = h;
}

export function takeAudioHandoff(): AudioHandoff | null {
  return handoff;
}

/** Test/teardown seam: clears the module-scoped handoff. */
export function clearAudioHandoff(): void {
  handoff = null;
}
