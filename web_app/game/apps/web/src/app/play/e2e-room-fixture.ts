// W4 T14 — e2e-only room fixture.
//
// The two-pane render gate has to enter `/play?room=<code>` with both panes LIVE. A page cannot
// reach a Durable Object here (the vendored `cf-wrangler` delegate needs a `cloudflare.config.ts`
// and there is no local DO server), so this module supplies the SAME observable surface the real
// socket delivers: a `RoomSnapshot` with a selection, a phase, two players, and a `startAt`.
//
// It is a STORE, not a second code path: `useRoom` drives it exactly like `RoomConnection`, the
// page's clock/engine/input/batch code is untouched, and the values still travel the one shared
// projection (`serverNowMs` → `startCtxTimeSeconds`). Only a `NEXT_PUBLIC_E2E=1` build can reach
// it — the page reads the query params that select it behind that flag.

import type { PoolId } from "@airhythm/shared";
import type { RoomSnapshot } from "../../multiplayer/connection.js";
import type { UseRoomStore } from "../../multiplayer/use-room.js";

/** How far ahead of "now" the fixture schedules the shared start (ms, server domain). */
export const E2E_START_DELAY_MS = 1500;

/** The fixture's own store shape. `remainingMs` returns null — the page never shows a countdown
 * through this store (its clock projection comes from `anchor`/`serverNowMs`), and the page
 * casts the fixture to `RoomConnection` at the connect seam anyway. */
export interface E2ERoomStore extends UseRoomStore {
  /** The clock anchor the fixture publishes — a self-consistent mapping of Date.now() onto the
   *  perf clock, so `serverNowMs` behaves exactly as it does with a real anchor. */
  anchor: { clientPerfAtSyncMs: number; serverEpochAtSyncMs: number } | null;
  /** The batch sink the page writes through (the real connection's own sender API);
   *  the fixture keeps the frames for assertions. */
  enqueueEvents(events: { noteId: number; kind: string; dt: number }[]): void;
  batches: { noteId: number; kind: string; dt: number }[][];
}

export function makeE2ERoomStore(selectionId: string, poolId: string): E2ERoomStore {
  const listeners = new Set<() => void>();
  const now = (): number => Date.now();
  const startAt = now() + E2E_START_DELAY_MS;
  const anchor = { clientPerfAtSyncMs: performance.now(), serverEpochAtSyncMs: now() };
  const snapshot: RoomSnapshot = {
    phase: "SYNC_START",
    players: [
      { playerId: "p1", displayName: "You", slot: 1, ready: true, connected: true, score: 0, combo: 0, maxCombo: 0, accuracy: 0, weightsSum: 0, energy: 0 },
      { playerId: "p2", displayName: "Opponent", slot: 2, ready: true, connected: true, score: 0, combo: 0, maxCombo: 0, accuracy: 0, weightsSum: 0, energy: 0 },
    ],
    mySlot: 1,
    startAt,
    deadlineMs: null,
    deadlineKind: "sync_start",
    selectionId,
    selectedPoolId: poolId as PoolId,
    round: { roundId: selectionId, poolId: poolId as PoolId, contentHash: "e2e", roundSeed: "0".repeat(64) },
    revision: 1,
    opponentProgress: null,
    // W5 T11 — the match-series defaults (the e2e path is a single pool
    // round; the fixture has no series state to carry).
    format: "BO3",
    pickerSlot: null,
    pickDeadlineMs: null,
    player1Wins: 0,
    player2Wins: 0,
    matchId: null,
    clientReadyCount: 0,
    // W5 T12 — no terminal result yet.
    matchResult: null,
  };
  const store: E2ERoomStore = {
    anchor,
    batches: [],
    connect: () => Promise.resolve(),
    close: () => undefined,
    ready: () => undefined,
    pick: () => undefined,
    // W5 T11 — the host's match-settings write: the e2e path is a single
    // pool round; no series settings change.
    setMatchSettings: () => undefined,
    // W5 T13 — the fixture has no live socket; the visibility frame is a
    // no-op here (the e2e /play path's own visibilitychange handler is what a
    // real run exercises).
    visibility: () => undefined,
    // W5 T9 — audio transfer lobby actions: the fixture has no live socket,
    // so these are no-ops / rejections (the e2e /play path is the pool audio
    // source — it never uploads).
    pickSelection: () => undefined,
    audioAcked: () => undefined,
    progress: () => undefined,
    clientReady: () => undefined,
    // W5 T12 — the match-terminal / lifecycle senders: no-op stubs.
    forfeitMatch: () => undefined,
    leaveRoom: () => undefined,
    requestRematch: () => undefined,
    requestUploadIntent: () => Promise.reject(new Error("e2e fixture: no live socket")),
    requestDownloadUrl: () => Promise.reject(new Error("e2e fixture: no live socket")),
    // W5 T14 — the fixture has no live socket, so no `restore` frame was ever
    // received: the EMPTY stand-in's own shape (a first join's own shape).
    getRestore: () => null,
    // W5 T16 — the fixture has no sender rule (the e2e path renders the
    // menu field from the settings envelope instead).
    getBackgroundRule: () => null,
    setReady: () => undefined,
    join: () => undefined,
    // the hook's type requires it; the fixture has no countdown to project (honest null)
    remainingMs: () => null,
    // W5 T11 fix round 3 — the PICK-phase deadline readout: the fixture has no
    // live socket/anchor, so null (the same EMPTY shape as `remainingMs`).
    pickDeadlineRemainingMs: () => null,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => snapshot,
    enqueueEvents: (events) => store.batches.push(events),
  };
  return store;
}
