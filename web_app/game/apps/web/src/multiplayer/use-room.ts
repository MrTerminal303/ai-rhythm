// W4 T12 — useRoom: a thin useSyncExternalStore hook over a RoomConnection.
//
// Exposes the PROTOCOL's own fields by name (`phase`, `players[]`, `mySlot`,
// `startAt`, `deadlineMs`, `deadlineKind`, `selectionId`, `selectedPoolId`,
// `round`, `revision`) so no consumer has to guess where a value lives.
// `players` is the wire shape verbatim — `PlayerSnapshot` is not a separate
// type. Stable snapshot identity: unchanged store state → same object.

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PoolId } from "@airhythm/shared";
import type { RoomSnapshot } from "./connection.js";

// ---------------------------------------------------------------------------
// Snapshot shape — the protocol's own fields, verbatim.
// ---------------------------------------------------------------------------

export type UseRoom = RoomSnapshot & {
  ready(): void;
  pick(poolId: PoolId): void;
  setReady(): void;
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
  subscribe(fn: () => void): () => void;
  getSnapshot(): RoomSnapshot | null;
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
  ready() {},
  pick() {},
  setReady() {},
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

  return useMemo(
    () => ({ ...snap, ready, pick, setReady }),
    [snap, ready, pick, setReady],
  );
}
