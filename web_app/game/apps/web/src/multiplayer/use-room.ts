// W4 T12 — useRoom: a thin useSyncExternalStore hook over a RoomConnection.
//
// Exposes the PROTOCOL's own fields by name (`phase`, `players[]`, `mySlot`,
// `startAt`, `deadlineMs`, `deadlineKind`, `selectionId`, `selectedPoolId`,
// `round`, `revision`) so no consumer has to guess where a value lives.
// `players` is the wire shape verbatim — `PlayerSnapshot` is not a separate
// type. Stable snapshot identity: unchanged store state → same object.

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { MatchFormat, PickSelectionInput, PoolId } from "@airhythm/shared";
import type { RoomSnapshot, UploadIntentResult, DownloadUrlResult, RestoreMsg } from "./connection.js";
import type { UploadOutcome } from "./audio-transfer.js";
import type { BackgroundRule } from "../settings/background-rule.js";

// ---------------------------------------------------------------------------
// Snapshot shape — the protocol's own fields, verbatim.
// ---------------------------------------------------------------------------

export type UseRoom = RoomSnapshot & {
  /** W5 T11 — the seven match-series fields (snapshot.room, verbatim). */
  format: MatchFormat;
  pickerSlot: 1 | 2 | null;
  pickDeadlineMs: number | null;
  player1Wins: number;
  player2Wins: number;
  matchId: string | null;
  clientReadyCount: 0 | 1 | 2;
  /** W5 T14 — the source-aware restore slice (the RESUME path only; a first
   *  join returns `null`). The /play page's re-anchor reads it via the
   *  store's `getRestore()` (the EMPTY stand-in returns `null`). */
  getRestore(): RestoreMsg | null;
  /** W5 T16 (D42) — MY own background rule (the sender's; the /play page
   *  renders the menu field from it). `null` when the caller supplied no
   *  rule. */
  getBackgroundRule(): BackgroundRule | null;
  ready(): void;
  pick(poolId: PoolId): void;
  setReady(): void;
  /** W5 T11 — the host's match-settings write (P1-1 R10: poolId/format split
   * out of `set_settings`; host-only on the DO). */
  setMatchSettings(a: { poolId?: PoolId; format?: MatchFormat }): void;
  /** W5 T13 — `visibility` telemetry (client-reported, UNTRUSTED; the DO is
   *  the only authority on the deadline). The /room store proxies it so the
   *  E2E seam (`__roomStore`) can drive the frame the same way the /play
   *  page's own visibilitychange handler does. */
  visibility(episodeId: string, roundId: string, hidden: boolean): void;
  /** W5 T11 fix round 3 — the PICK-phase deadline readout. `remainingMs()`
   * reads `snapshot.startAt` (= null until the round ACTIVATES), so the pick
   * countdown can never render through it in LOBBY/PICKING. This reads the
   * snapshot's own `pickDeadlineMs` (the DO's server-domain absolute deadline)
   * through the connection's ClockAnchor — the seconds readout does not
   * depend on the activation anchor at all. Null while the clock is
   * unanchored or no pick deadline is set. */
  pickDeadlineRemainingMs(): number | null;
  /** W5 T11 — relay the opponent's progress readout through the shared
   * connection's progress frame (the "Player is choosing…" bar). */
  progress(stage: "upload" | "download" | "decode", pct: number): void;
  /** W5 T9 — the untrusted pick input (P1-4 R28): the DO resolves it into the
   * canonical Selection from its own trusted state. */
  pickSelection(selection: PickSelectionInput): void;
  /** W5 T9 — audio transfer lobby actions. */
  audioAcked(a: UploadOutcome): void;
  clientReady(a: { selectionId: string; songKey: string; beatmapContentHash: string; audioContentHash: string }): void;
  requestUploadIntent(ext: "mp3" | "webm"): Promise<UploadIntentResult>;
  requestDownloadUrl(selectionId: string): Promise<DownloadUrlResult>;
  /** W5 T12 — the G4 arbitration-window trigger (P0-6). */
  forfeitMatch(): void;
  /** W5 T12 — host departure finalizes DIRECTLY; a non-host leaves as a
   *  round-level forfeit (the match continues). */
  leaveRoom(): void;
  /** W5 T12 — from MATCH_RESULT only; mints a FRESH match. */
  requestRematch(): void;
  /** Switch rooms: closes the current socket and reopens against the new code. */
  join(code: string): void;
  /** Remaining time until `startAt`, projected through the connection's
   * ClockAnchor into the client's own perf domain (ms, clamped to 0 when
   * already started); null until the clock is synced and a start time is set.
   * The lobby's ONLY countdown readout — display-only, never a `dt` source. */
  remainingMs(): number | null;
};

/** Store shape the hook reads from — a RoomConnection (or a mock).
 * `RoomConnection` satisfies this: `getSnapshot()` returns its live
 * `RoomSnapshot` (never null in practice, but the type keeps callers honest). */
export interface UseRoomStore {
  connect(): Promise<void>;
  close(): void;
  ready(): void;
  pick(poolId: PoolId): void;
  setReady(): void;
  setMatchSettings(a: { poolId?: PoolId; format?: MatchFormat }): void;
  visibility(episodeId: string, roundId: string, hidden: boolean): void;
  /** W5 T11 fix round 3 — the PICK-phase deadline readout (see the `UseRoom`
   * type's own note). The EMPTY stand-in returns null. */
  pickDeadlineRemainingMs(): number | null;
  progress(stage: "upload" | "download" | "decode", pct: number): void;
  // W5 T9 — audio transfer lobby actions (the RoomConnection satisfies these;
  // the EMPTY stand-in no-ops / rejects them).
  pickSelection(selection: PickSelectionInput): void;
  audioAcked(a: UploadOutcome): void;
  clientReady(a: { selectionId: string; songKey: string; beatmapContentHash: string; audioContentHash: string }): void;
  requestUploadIntent(ext: "mp3" | "webm"): Promise<UploadIntentResult>;
  requestDownloadUrl(selectionId: string): Promise<DownloadUrlResult>;
  // W5 T12 — the match-terminal / lifecycle senders (the RoomConnection
  // satisfies these; the EMPTY stand-in no-ops them).
  forfeitMatch(): void;
  leaveRoom(): void;
  requestRematch(): void;
  subscribe(fn: () => void): () => void;
  getSnapshot(): RoomSnapshot | null;
  join(code: string): void;
  remainingMs(): number | null;
  // W5 T14 — the source-aware restore slice (the RESUME path only; a first
  // join returns `null`). The /play page's re-anchor reads it via the
  // store's `getRestore()` (the EMPTY stand-in returns `null`).
  getRestore(): RestoreMsg | null;
  // W5 T16 (D42) — the sender's own background rule (the EMPTY stand-in
  // returns `null`).
  getBackgroundRule(): BackgroundRule | null;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

const EMPTY: UseRoom = {
  phase: "LOBBY",
  players: [],
  mySlot: null,
  startAt: null,
  deadlineMs: null,
  deadlineKind: null,
  selectionId: null,
  selectedPoolId: null,
  round: null,
  revision: 0,
  opponentProgress: null,
  // W5 T11 — the match-series defaults (LOBBY, no match row yet).
  format: "BO3",
  pickerSlot: null,
  pickDeadlineMs: null,
  player1Wins: 0,
  player2Wins: 0,
  matchId: null,
  clientReadyCount: 0,
  matchResult: null,
  ready() {},
  pick() {},
  setMatchSettings() {},
  visibility() {},
  forfeitMatch() {},
  leaveRoom() {},
  requestRematch() {},
  pickSelection() {},
  audioAcked() {},
  progress() {},
  clientReady() {},
  getRestore: () => null, // the EMPTY has no socket — the first-join's own shape
  getBackgroundRule: () => null, // the EMPTY has no sender rule
  requestUploadIntent: async () => {
    throw new Error("no room connection");
  },
  requestDownloadUrl: async () => {
    throw new Error("no room connection");
  },
  setReady() {},
  join() {},
  remainingMs(): number | null {
    return null;
  },
  pickDeadlineRemainingMs(): number | null {
    return null;
  },
};

/**
 * A thin `useSyncExternalStore`-style hook. Stable snapshot identity:
 * unchanged store state → the SAME object (no React infinite-render loop);
 * a published change → a new object.
 *
 * `factory` builds the store (typically `new RoomConnection(...)`). The hook
 * connects on mount, closes on unmount, and reads the store's snapshot via
 * `useSyncExternalStore`. `ready`/`pick`/`setReady` delegate to the store.
 */
export function useRoom(factory: () => UseRoomStore): UseRoom {
  // Create the store ONCE per mount. `useRef` initial value is not called
  // on every render, but `useState(() => factory())` is guaranteed once.
  const storeRef = useRef<UseRoomStore | null>(null);
  if (storeRef.current === null) storeRef.current = factory();
  const store = storeRef.current;

  useEffect(() => {
    void store.connect().catch(() => {});
    return () => store.close();
  }, [store]);

  const subscribe = useCallback((fn: () => void) => store.subscribe(fn), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot() ?? EMPTY, [store]);

  const snap = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);

  const ready = useCallback(() => store.ready(), [store]);
  const pick = useCallback((poolId: PoolId) => store.pick(poolId), [store]);
  const setReady = useCallback(() => store.setReady(), [store]);
  // W5 T11 — the host's match-settings write (poolId/format) + the progress relay.
  const setMatchSettings = useCallback(
    (a: { poolId?: PoolId; format?: MatchFormat }) => store.setMatchSettings(a),
    [store],
  );
  const visibility = useCallback(
    (episodeId: string, roundId: string, hidden: boolean) => store.visibility(episodeId, roundId, hidden),
    [store],
  );
  const join = useCallback((code: string) => store.join(code), [store]);
  const remainingMs = useCallback(() => store.remainingMs(), [store]);
  const pickDeadlineRemainingMs = useCallback(() => store.pickDeadlineRemainingMs(), [store]);
  const getBackgroundRule = useCallback(() => store.getBackgroundRule(), [store]);
  // W5 T9 — audio transfer lobby actions: thin delegations to the connection
  // (the store IS a RoomConnection in production; the mock/EMPTY no-op them).
  const pickSelection = useCallback((sel: PickSelectionInput) => store.pickSelection(sel), [store]);
  const audioAcked = useCallback((a: UploadOutcome) => store.audioAcked(a), [store]);
  const progress = useCallback((stage: "upload" | "download" | "decode", pct: number) => store.progress(stage, pct), [store]);
  const clientReady = useCallback(
    (a: { selectionId: string; songKey: string; beatmapContentHash: string; audioContentHash: string }) =>
      store.clientReady(a),
    [store],
  );
  const requestUploadIntent = useCallback((ext: "mp3" | "webm") => store.requestUploadIntent(ext), [store]);
  const requestDownloadUrl = useCallback((selectionId: string) => store.requestDownloadUrl(selectionId), [store]);
  // W5 T14 — the source-aware restore slice (the /play page's re-anchor reads
  // it; the EMPTY stand-in's `getRestore` returns `null` — the first-join's
  // own shape, no `restore` frame was ever received).
  const getRestore = useCallback(() => store.getRestore(), [store]);
  // W5 T12 — the match-terminal / lifecycle senders.
  const forfeitMatch = useCallback(() => store.forfeitMatch(), [store]);
  const leaveRoom = useCallback(() => store.leaveRoom(), [store]);
  const requestRematch = useCallback(() => store.requestRematch(), [store]);

  return useMemo(
    () => ({
      ...snap,
      ready,
      pick,
      setReady,
      join,
      remainingMs,
      pickDeadlineRemainingMs,
      setMatchSettings,
      visibility,
      pickSelection,
      audioAcked,
      progress,
      clientReady,
      requestUploadIntent,
      requestDownloadUrl,
      getRestore,
      getBackgroundRule,
      // W5 T12 — the match-terminal / lifecycle senders.
      forfeitMatch,
      leaveRoom,
      requestRematch,
    }),
    [snap, ready, pick, setReady, join, remainingMs, pickDeadlineRemainingMs, setMatchSettings, visibility, pickSelection, audioAcked, progress, clientReady, requestUploadIntent, requestDownloadUrl, getRestore, getBackgroundRule, forfeitMatch, leaveRoom, requestRematch],
  );
}
