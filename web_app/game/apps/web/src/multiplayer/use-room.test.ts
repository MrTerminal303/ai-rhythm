// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useRoom, type UseRoom, type UseRoomStore } from "./use-room.js";

// ---------------------------------------------------------------------------
// Mock store (the hook's dependency)
// ---------------------------------------------------------------------------

type Snapshot = UseRoom | null;

function makeStoreImpl() {
  let snapshot: Snapshot = null;
  const listeners = new Set<() => void>();
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    ready: vi.fn(),
    pick: vi.fn(),
    setReady: vi.fn(),
    join: vi.fn(),
    remainingMs: vi.fn().mockReturnValue(null as number | null),
    // W5 T11 — the match-series fields the UseRoom type carries (snapshot
    // room.*): format / pickerSlot / pickDeadlineMs / player1Wins /
    // player2Wins / matchId / clientReadyCount. The store impl's snapshot
    // shape already includes them; the mock just needs to typecheck.
    subscribe: vi.fn((fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }),
    getSnapshot: () => snapshot,
    _set(s: Snapshot) {
      snapshot = s;
      listeners.forEach((l) => l());
    },
  };
}

// Minimal snapshot builder
function snap(over: Partial<UseRoom> = {}): UseRoom {
  return {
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
    ...over,
  } as UseRoom;
}

type Store = ReturnType<typeof makeStoreImpl>;

describe("useRoom", () => {
  it("exposes the protocol's own fields by name (no consumer has to guess where a value lives)", () => {
    const store = makeStoreImpl();
    store._set(snap({
      phase: "PLAYING",
      players: [
        {
          playerId: "p1",
          displayName: "Alice",
          slot: 1,
          ready: true,
          connected: true,
          score: 100,
          combo: 2,
          maxCombo: 3,
          accuracy: 0.95,
          weightsSum: 0.5,
          energy: 0, // I2.4
        },
      ],
      mySlot: 1,
      startAt: 1_700_000_000,
      deadlineMs: 1_700_000_100,
      deadlineKind: "sync_start",
      selectionId: "sel-1",
      selectedPoolId: "short",
      round: {
        roundId: "sel-1",
        poolId: "short",
        contentHash: "abc",
        roundSeed: "f".repeat(64),
      },
      revision: 7,
    }));
    const { result } = renderHook(() => useRoom(() => store as unknown as UseRoomStore));
    expect(result.current.phase).toBe("PLAYING");
    expect(result.current.players).toHaveLength(1);
    expect(result.current.players[0]?.playerId).toBe("p1");
    expect(result.current.mySlot).toBe(1);
    expect(result.current.startAt).toBe(1_700_000_000);
    expect(result.current.deadlineMs).toBe(1_700_000_100);
    expect(result.current.deadlineKind).toBe("sync_start");
    expect(result.current.selectionId).toBe("sel-1");
    expect(result.current.selectedPoolId).toBe("short");
    expect(result.current.round?.roundId).toBe("sel-1");
    expect(result.current.revision).toBe(7);
  });

  it("ready()/pick()/setReady()/join()/remainingMs() delegate to the store", () => {
    const store = makeStoreImpl();
    store._set(snap());
    const { result } = renderHook(() => useRoom(() => store as unknown as UseRoomStore));
    act(() => result.current.ready());
    act(() => result.current.pick("taps"));
    act(() => result.current.setReady());
    act(() => result.current.join("4BQZR1"));
    act(() => {
      expect(result.current.remainingMs()).toBe(null);
    });
    expect(store.ready).toHaveBeenCalled();
    expect(store.pick).toHaveBeenCalledWith("taps");
    expect(store.setReady).toHaveBeenCalled();
    expect(store.join).toHaveBeenCalledWith("4BQZR1");
    expect(store.remainingMs).toHaveBeenCalled();
  });

  it("stable snapshot identity — unchanged store state does not tear down / resubscribe", () => {
    const store = makeStoreImpl();
    const subscribeSpy = store.subscribe;
    store._set(snap({ revision: 1 }));
    const { result, rerender } = renderHook(() => useRoom(() => store as unknown as UseRoomStore));
    const first = result.current;
    // Same store state: rerendering must NOT add a second subscription or
    // rebuild one — the snapshot reference is stable.
    rerender();
    expect(result.current).toBe(first);
    expect(subscribeSpy.mock.calls.length).toBe(1);
  });

  it("a published store change drives a new snapshot (and a new render)", () => {
    const store = makeStoreImpl();
    store._set(snap({ revision: 1 }));
    const { result } = renderHook(() => useRoom(() => store as unknown as UseRoomStore));
    expect(result.current.revision).toBe(1);
    const first = result.current;
    act(() => {
      store._set(snap({ revision: 2 }));
    });
    expect(result.current.revision).toBe(2);
    expect(result.current).not.toBe(first);
  });

  it("connects on mount and closes on unmount", () => {
    const store = makeStoreImpl();
    store._set(snap());
    const { unmount } = renderHook(() => useRoom(() => store as unknown as UseRoomStore));
    expect(store.connect).toHaveBeenCalledTimes(1);
    unmount();
    expect(store.close).toHaveBeenCalledTimes(1);
  });
});
