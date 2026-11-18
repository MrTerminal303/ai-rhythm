// @vitest-environment jsdom
// W4 T13 — the /room lobby screen, tested through a FAKE STORE that implements
// the `UseRoomStore` contract (`useRoom`'s declared dependency), so the
// screen's own behaviour — create, join, slots, picker, ready, countdown,
// notice, and the audio-unlock Ready gesture — is asserted without a live
// socket or worker.
//
// Audio is driven by fakes the test installs on globalThis (the page is a
// Next client component whose generated .next/types OmitWithTag constraint
// forbids extra named exports, so the page exposes no seams of its own —
// same discipline as import-page.test.tsx):
//   - FakeAudioContext (globalThis.AudioContext) — counts constructions; the
//     Ready click is the ONLY construction site in the page.
//   - A controllable fetch stub — the page decodes `/songs/<audioName>.webm`
//     through it, so a decode can be held in flight while the selection moves.
//     A decode that resolves for a STALE selection must be discarded: no
//     handoff stored, no `client_ready` for the stale selection.

import { describe, expect, it, vi, beforeAll, afterEach } from "vitest";
import { act } from "react";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { MatchFormat, PoolId } from "@airhythm/shared";

// worker-origin.ts reads NEXT_PUBLIC_WORKER_ORIGIN at module scope — set it
// BEFORE the page import resolves.
process.env.NEXT_PUBLIC_WORKER_ORIGIN = "http://worker.local:8080";

// next/navigation's useRouter() throws in a bare (non-App-Router) render; the
// room page now calls it at top level. Stub it: replace() becomes a no-op so
// the leave-lobby effect routes through the test's `navigate` seam.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: (_href: string) => {} }),
}));

// ---------------------------------------------------------------------------
// Fake AudioContext — installed before the page module is imported so the
// page's `new AudioContext()` (the Ready click, the ONLY construction site)
// is counted.
// ---------------------------------------------------------------------------
class FakeAudioContext {
  state: "running" | "suspended" | "closed" = "running";
  private static created: FakeAudioContext[] = [];
  constructor() {
    FakeAudioContext.created.push(this);
  }
  static reset(): void {
    FakeAudioContext.created = [];
    heldDecodeGate = null;
    releaseHeldDecode = null;
  }
  static createdList(): FakeAudioContext[] {
    return FakeAudioContext.created;
  }
  resume(): Promise<void> {
    if (this.state === "closed") return Promise.reject(new Error("cannot resume a closed context"));
    this.state = "running";
    return Promise.resolve();
  }
  close(): void {
    this.state = "closed";
  }
  decodeAudioData(_data: ArrayBuffer): Promise<AudioBuffer> {
    // Default: settle immediately. A held-decode test parks the NEXT call
    // via `heldDecodeGate` (installed before the Ready click).
    if (heldDecodeGate) {
      const gate = heldDecodeGate;
      heldDecodeGate = null;
      return new Promise<AudioBuffer>((resolve) => {
        gate(() => resolve({} as AudioBuffer));
      });
    }
    return Promise.resolve({} as AudioBuffer);
  }
}

// ---------------------------------------------------------------------------
// Controllable fetch — the decode gate and the create-POST fake live here.
// The page's ONLY network calls are `POST /room` (create) and
// `GET /songs/<audioName>.webm` (the Ready decode). Nothing else touches
// the network, so a single stub covers both.
//
// The "held decode" gate is implemented at the decodeAudioData level, NOT
// the fetch level: the page's Ready handler does
//   `fetch(...) → res.arrayBuffer() → ctx.decodeAudioData(bytes)`.
// The held-decode path holds the decodeAudioData promise, so the test can
// move the selection while the decode is still in flight. The fake
// AudioContext below exposes `holdNextDecode` to control that.
// ---------------------------------------------------------------------------

let fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | null = null;

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit) => fetchImpl!(input, init),
  );
}

/** Create-POST fake: `/room` → 201 {code}. `/songs/` → 200 (the audio bytes
 * are opaque; the decode is faked at the AudioContext level). */
function immediateFetch(): void {
  fetchImpl = async (input) => {
    const text = typeof input === "string" ? input : input.toString();
    if (text.startsWith("/songs/")) {
      return new Response(new Uint8Array([0, 1, 2, 3]), {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      });
    }
    return new Response(JSON.stringify({ code: "2M4JK9", displayName: "Tester" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  };
}

type Gate = (release: () => void) => void;
let releaseHeldDecode: (() => void) | null = null;
let heldDecodeGate: ((release: () => void) => void) | null = null;

function holdNextDecode(): void {
  heldDecodeGate = (release) => {
    releaseHeldDecode = release;
  };
}

// ---------------------------------------------------------------------------
// Fake store — the UseRoomStore contract with a mutable snapshot. The
// fake's `pick()` mirrors the REAL connection's observable side-effect: a
// set_settings to a NEW selection mints a fresh selectionId (the §5.4b
// staleness guard is what T13's discard test drives).
// ---------------------------------------------------------------------------
import type { UseRoomStore } from "../../multiplayer/use-room.js";
import type { DeadlineKind, Phase } from "@airhythm/shared";

type Snapshot = {
  phase: Phase;
  players: Array<{
    playerId: string;
    displayName: string;
    slot: 1 | 2;
    ready: boolean;
    connected: boolean;
    score: number;
    combo: number;
    maxCombo: number;
    accuracy: number;
    weightsSum: number;
  }>;
  mySlot: 1 | 2 | null;
  startAt: number | null;
  deadlineMs: number | null;
  deadlineKind: DeadlineKind | null;
  selectionId: string | null;
  selectedPoolId: PoolId | null;
  round: { roundId: string; poolId: PoolId; contentHash: string; roundSeed: string } | null;
  revision: number;
  // W5 T11 — the seven match-series fields the page reads (snapshot.room,
  // verbatim). The fake store's snapshot carries them like the real one.
  format: MatchFormat;
  pickerSlot: 1 | 2 | null;
  pickDeadlineMs: number | null;
  player1Wins: number;
  player2Wins: number;
  matchId: string | null;
  clientReadyCount: 0 | 1 | 2;
};

function player(slot: 1 | 2, over: Partial<{ displayName: string; ready: boolean }> = {}) {
  return {
    playerId: slot === 1 ? "p1-id" : "p2-id",
    displayName: slot === 1 ? "Host" : "Guest",
    slot,
    ready: false,
    connected: true,
    score: 0,
    combo: 0,
    maxCombo: 0,
    accuracy: 0,
    weightsSum: 0,
    ...over,
  };
}

function makeSnapshot(over: Partial<Snapshot> = {}): Snapshot {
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
    // W5 T11 — the match-series defaults (LOBBY, no match row yet).
    format: "BO3",
    pickerSlot: null,
    pickDeadlineMs: null,
    player1Wins: 0,
    player2Wins: 0,
    matchId: null,
    clientReadyCount: 0,
    ...over,
  };
}

function buildFakeStore(initial: Snapshot) {
  let snap: Snapshot = initial;
  const listeners = new Set<() => void>();
  let selectionCounter = 0;
  const calls = {
    ready: 0,
    pick: [] as PoolId[],
    setReady: 0,
    /** `ready()` payloads: the selectionId the store READ at call time — the
     * stale-selection guard is observed here, not in the transport. */
    readySelections: [] as Array<string | null>,
    /** The join-seam code — asserted, not just the URL string. */
    joined: [] as string[],
  };
  const store = {
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    join: (code: string) => {
      // The real RoomConnection closes the old socket and reopens against the
      // new code; the fake records the join and reflects it in the snapshot
      // (the code element is the lobby's source of the room identity).
      calls.joined.push(code);
    },
    remainingMs: vi.fn().mockReturnValue(null as number | null),
    ready: () => {
      calls.ready += 1;
      calls.readySelections.push(snap.selectionId);
    },
    pick: (poolId: PoolId) => {
      calls.pick.push(poolId);
      selectionCounter += 1;
      snap = { ...snap, selectedPoolId: poolId, selectionId: `sel-${selectionCounter}` };
      listeners.forEach((l) => l());
    },
    // W5 T11 — the match-series fields the UseRoom type requires. The fake
    // store's snapshot already carries them (the Snapshot type includes the
    // seven fields); `pickSelection` forwards the poolPool variant to `pick`
    // (the W4 pool path the page's PickPanel emits); the rest are no-ops.
    pickSelection: (sel: unknown) => {
      // Only the poolPool variant has poolAudioKey + no uploadId.
      const s = sel as Record<string, unknown>;
      if (s.poolAudioKey !== undefined && s.uploadId === undefined) {
        (store as typeof store).pick(s.poolAudioKey as PoolId);
      }
    },
    setMatchSettings: () => {},
    pickDeadlineRemainingMs: () => null,
    progress: () => {},
    audioAcked: () => {},
    clientReady: () => {},
    requestUploadIntent: async () => {
      throw new Error("not implemented in fake store");
    },
    requestDownloadUrl: async () => {
      throw new Error("not implemented in fake store");
    },
    setReady: () => {
      calls.setReady += 1;
    },
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => snap,
  };
  const setSnap = (over: Partial<Snapshot>) => {
    snap = { ...snap, ...over };
    listeners.forEach((l) => l());
  };
  return { store, setSnap, calls };
}

// ---------------------------------------------------------------------------
// Render the REAL page with the fake store (via the module-scope test hook
// the page reads on mount).
// ---------------------------------------------------------------------------
import RoomPage from "./page.js";
import { clearAudioHandoff, takeAudioHandoff } from "../../multiplayer/audio-handoff.js";

function mountRoom(over: Partial<Snapshot> = {}, opts: { navigate?: (href: string) => void } = {}) {
  const { store, setSnap, calls } = buildFakeStore(makeSnapshot(over));
  // W4 T14 fix: Next 16's generated page types reject any prop outside `PageProps`, so the
  // page takes NO props. The seam is the window registry the page reads on mount.
  const typedStore = store as unknown as UseRoomStore;
  (window as unknown as { __roomTestHooks?: unknown }).__roomTestHooks = {
    storeFactory: () => typedStore,
    displayName: "Tester",
    ...(opts.navigate ? { navigate: opts.navigate } : {}),
  };
  render(<RoomPage />);
  return { store, setSnap, calls };
}

beforeAll(() => {
  Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext, configurable: true });
});

afterEach(() => {
  cleanup();
  FakeAudioContext.reset();
  clearAudioHandoff();
  releaseHeldDecode = null;
  // the page reads this registry on mount — a stale factory would leak into the next test
  delete (window as unknown as { __roomTestHooks?: unknown }).__roomTestHooks;
  (globalThis.sessionStorage as unknown as { clear(): void }).clear();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// create → POST /room is called once and the returned code is displayed
// ---------------------------------------------------------------------------
describe("/room create", () => {
  it("POST /room is called once and the returned code is displayed", async () => {
    immediateFetch();
    installFetch();
    const fetchSpy = vi.fn();
    vi.stubGlobal(
      "fetch",
      (input: RequestInfo | URL, init?: RequestInit) => {
        fetchSpy(input, init);
        return fetchImpl!(input, init);
      },
    );
    mountRoom({});
    fireEvent.click(screen.getByTestId("room-create"));
    // The code persists AND is displayed (the room-code element renders in
    // both the form and the lobby views).
    await waitFor(() => expect((screen.getByTestId("room-code") as HTMLElement).textContent).toBe("2M4JK9"));
    expect(sessionStorage.getItem("airhythm.roomCode")).toBe("2M4JK9");
    // Exactly one POST /room (the create click); the code is displayed.
    // The page fetches against `workerHttpOrigin() + "/room"` (T12), so the
    // URL carries the full origin, not a relative path.
    const postCalls = fetchSpy.mock.calls.filter(
      ([input]) => {
        const text = typeof input === "string" ? input : input.toString();
        return text.endsWith("/room") && !text.startsWith("/songs/");
      },
    );
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0]![1]?.method).toBe("POST");
  });
});

// ---------------------------------------------------------------------------
// join → the socket opens against workerWsUrl(code)
// ---------------------------------------------------------------------------
describe("/room join", () => {
  it("join submits the code and the store reconnects against it (reconnect seam)", async () => {
    immediateFetch();
    installFetch();
    // Mount the pre-join view: mySlot null → the create/join form renders.
    const { store, calls } = mountRoom({});
    expect(screen.getByTestId("room-join-input")).toBeTruthy();
    fireEvent.change(screen.getByTestId("room-join-input"), { target: { value: "2M4JK9" } });
    fireEvent.click(screen.getByTestId("room-join"));
    // The store's join-seam is called with the typed code — the socket is
    // reopened against it (production defect #1: the socket must reconnect,
    // not just the URL string).
    await waitFor(() => expect(calls.joined).toEqual(["2M4JK9"]));
    // The code element still reflects the room identity (the join path pins
    // sessionStorage persistence + URL construction from the same code).
    const { workerWsUrl } = await import("../../multiplayer/worker-origin.js");
    expect(workerWsUrl("2M4JK9")).toBe("ws://worker.local:8080/room/2M4JK9/ws");
  });
});

// ---------------------------------------------------------------------------
// two players render two slots; slot 1 uses --you, slot 2 uses --opp
// ---------------------------------------------------------------------------
describe("/room slots", () => {
  it("two players render two slots; slot 1 uses --you, slot 2 uses --opp", () => {
    immediateFetch();
    installFetch();
    mountRoom({ mySlot: 1, players: [player(1, { displayName: "Alice" }), player(2, { displayName: "Bob" })] });
    const slots = screen.getAllByTestId("room-slot");
    expect(slots).toHaveLength(2);
    expect(slots[0]!.style.color).toBe("var(--you)");
    expect(slots[1]!.style.color).toBe("var(--opp)");
    expect(screen.getAllByText("Alice")).toHaveLength(2);
    expect(screen.getAllByText("Bob")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// a non-host sees NO pool picker
// ---------------------------------------------------------------------------
describe("/room pool picker (host only)", () => {
  it("a non-host sees NO pool picker", () => {
    immediateFetch();
    installFetch();
    mountRoom({ mySlot: 2, players: [player(1), player(2)] });
    expect(screen.queryByTestId("pick-panel")).toBeNull();
  });

  it("the host sees a picker listing ['short', 'taps']", () => {
    immediateFetch();
    installFetch();
    mountRoom({ mySlot: 1, pickerSlot: 1, players: [player(1), player(2)] });
    expect(screen.getByTestId("pick-panel")).toBeTruthy();
    expect(screen.getByTestId("pick-pool-short")).toBeTruthy();
    expect(screen.getByTestId("pick-pool-taps")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// the honest notice renders verbatim (spec §5.7 — exact string, no
// paraphrase)
// ---------------------------------------------------------------------------
describe("/room honest notice (spec §5.7)", () => {
  it("renders the verbatim string", () => {
    immediateFetch();
    installFetch();
    mountRoom({ mySlot: 1, players: [player(1), player(2)] });
    expect((screen.getByTestId("room-notice") as HTMLElement).textContent).toBe(
      "Timing is reported by each player's browser; scores here are not anti-cheat verified.",
    );
  });
});

// ---------------------------------------------------------------------------
// ready is disabled until a pool is selected
// ---------------------------------------------------------------------------
describe("/room ready button", () => {
  it("ready is disabled with no pool, enabled once picked", async () => {
    immediateFetch();
    installFetch();
    mountRoom({ mySlot: 1, pickerSlot: 1, selectedPoolId: null, players: [player(1), player(2)] });
    expect((screen.getByTestId("room-ready") as HTMLButtonElement).disabled).toBe(true);
    // Pick a pool via the host picker — the fake store's pick() mints a
    // fresh selectionId (the real set_settings behaviour).
    fireEvent.click(screen.getByTestId("pick-pool-short"));
    await waitFor(() => expect((screen.getByTestId("room-ready") as HTMLButtonElement).disabled).toBe(false));
  });
});

// ---------------------------------------------------------------------------
// the Ready click creates exactly one context and decodes the picked audio
// ---------------------------------------------------------------------------
describe("/room Ready click = audio-unlock gesture", () => {
  it("creates exactly ONE AudioContext and decodes the picked pool's audio", async () => {
    immediateFetch();
    installFetch();
    const { calls, setSnap } = mountRoom({ mySlot: 1, pickerSlot: 1, players: [player(1, { ready: true }), player(2, { ready: true })] });
    // Start from a pool-less lobby: pick first (mints a selection), then Ready.
    fireEvent.click(screen.getByTestId("pick-pool-short"));
    await waitFor(() => expect((screen.getByTestId("room-ready") as HTMLButtonElement).disabled).toBe(false));
    // The decode settles immediately here (the held-decode gate is reserved
    // for the stale-selection test): the assertion that matters is that the
    // handoff lands AND exactly one context was constructed for it.
    fireEvent.click(screen.getByTestId("room-ready"));
    // The handoff is populated (the same buffer /play reads).
    await waitFor(() => expect(takeAudioHandoff()).not.toBeNull());
    const h = takeAudioHandoff()!;
    // Exactly one context was constructed — the Ready click is the ONLY
    // construction site in the page.
    expect(FakeAudioContext.createdList()).toHaveLength(1);
    expect(h.poolId).toBe("short");
    expect(h.audioName).toBe("short");
    expect(h.selectionId).not.toBeNull();
    // ready() was forwarded to the store exactly once, for the CURRENT
    // selection (the pick's minted id).
    await waitFor(() => expect(calls.ready).toBe(1));
    expect(calls.readySelections[0]).toBe(h.selectionId);
  });
});

// the accept/reject pair against room.selectionId (brief-pinned gate tests)
// ---------------------------------------------------------------------------
describe("/room handoff adoption (the accept/reject pair, against room.selectionId)", () => {
  it("(a) handoff.selectionId === room.selectionId -> the handoff is adopted (buffer + context)", async () => {
    immediateFetch();
    installFetch();
    const { calls } = mountRoom({
      mySlot: 1,
      selectedPoolId: "short",
      selectionId: "sel-live",
      round: { roundId: "sel-live", poolId: "short", contentHash: "h", roundSeed: "s" },
      players: [player(1, { ready: true }), player(2, { ready: true })],
    });
    // Ready: the decode settles for sel-live (the CURRENT selection).
    fireEvent.click(screen.getByTestId("room-ready"));
    await waitFor(() => expect(takeAudioHandoff()).not.toBeNull());
    const h = takeAudioHandoff()!;
    // The accept rule /play implements: adopt ONLY when the ids match.
    // (T14 will read takeAudioHandoff() and compare against state.room.selectionId; the
    //  page-side half of the pair is the match itself.)
    expect(h.selectionId).toBe("sel-live");
    expect(calls.ready).toBe(1);
    expect(calls.readySelections[0]).toBe("sel-live");
  });
});

// ---------------------------------------------------------------------------
// a decode that resolves AFTER set_settings changed the selection is
// discarded (the stale-selection guard) — reject case (b)
// ---------------------------------------------------------------------------
describe("/room stale-selection discard", () => {
  it("a decode that resolves after the selection moved is discarded — no handoff, no stale client_ready", async () => {
    immediateFetch();
    installFetch();
    const { calls, setSnap } = mountRoom({
      mySlot: 1,
      selectedPoolId: "short",
      selectionId: "sel-1",
      round: { roundId: "sel-1", poolId: "short", contentHash: "h", roundSeed: "s" },
      players: [player(1, { ready: true }), player(2, { ready: true })],
    });
    // Hold the NEXT decodeAudioData so it does NOT settle until the test
    // releases it (after the selection has moved on).
    holdNextDecode();
    fireEvent.click(screen.getByTestId("room-ready"));
    // While the decode is in flight, the selection moves on (a set_settings
    // → a NEW selectionId mints). Drive it through the store's setSnap seam
    // (the same transition the real server would broadcast).
    setSnap({ selectedPoolId: "taps", selectionId: "sel-2" });
    // Release the held decode — it resolves for the OLD selection "sel-1".
    releaseHeldDecode?.();
    // Settle the microtask chain (the page's post-decode re-read + discard).
    await new Promise((r) => setTimeout(r, 0));
    // NO handoff was stored for the stale selection — the re-read guard
    // discarded the result before it reached storeAudioHandoff.
    expect(takeAudioHandoff()).toBeNull();
    // ready() was NEVER called for the stale "sel-1" — the guard returned
    // before the store saw it. The store may have logged a ready for
    // "sel-2" (the current selection) but NEVER for "sel-1".
    expect(calls.readySelections).not.toContain("sel-1");
  });
});

// ---------------------------------------------------------------------------
// countdown from start_at
// ---------------------------------------------------------------------------
describe("/room countdown", () => {
  it("displays the store's projected remainingMs through the shared timing path (projected, not performance.now())", async () => {
    immediateFetch();
    installFetch();
    vi.useFakeTimers();
    try {
      // startAt is a raw server-domain timestamp; the readout is the store's
      // ClockAnchor projection (`remainingMs`), ceil-ed to seconds. Production
      // defect #2: the OLD code compared `startAt - performance.now()` — a raw
      // cross of two clock domains — instead of the shared projection.
      const { store } = mountRoom({
        mySlot: 1,
        phase: "SYNC_START",
        startAt: 1_700_000_000_000 + 3000, // raw server-domain value
        players: [player(1, { ready: true }), player(2, { ready: true })],
      });
      // The initial tick read the default (null) mock → hidden. Seed the
      // projection, then let the 250 ms tick interval fire it into the DOM.
      vi.mocked(store.remainingMs).mockReturnValue(2980); // 2.98 s → "3"
      // The interval effect installs its first tick at mount and ticks every
      // 250 ms — step TWO full intervals so the assertion can't be flaky on a
      // timing boundary.
      await vi.advanceTimersByTimeAsync(500);
      const el = screen.getByTestId("room-countdown");
      expect(el.textContent).toBe("3");
      // The readout follows the projection, not the raw startAt: change the
      // projection (fixed anchor, later now) and the display changes with it.
      vi.mocked(store.remainingMs).mockReturnValue(500); // 0.5 s → "1"
      await vi.advanceTimersByTimeAsync(500);
      expect(screen.getByTestId("room-countdown").textContent).toBe("1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the countdown while the clock is unanchored (remainingMs null)", () => {
    immediateFetch();
    installFetch();
    // startAt is set but the connection has no ClockAnchor yet — the shared
    // projection is unavailable, so the readout stays hidden rather than
    // falling back to a raw cross-domain comparison.
    mountRoom({
      mySlot: 1,
      phase: "SYNC_START",
      startAt: 1_700_000_000_000 + 3000,
      players: [player(1, { ready: true }), player(2, { ready: true })],
    });
    expect(screen.queryByTestId("room-countdown")).toBeNull();
  });

  it("does NOT show the countdown when startAt is null (LOBBY)", () => {
    immediateFetch();
    installFetch();
    mountRoom({ mySlot: 1, players: [player(1), player(2)] });
    expect(screen.queryByTestId("room-countdown")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// W4 T17 — leave-lobby navigation: /room routes itself to /play?room=<code>
// once the round activates (room.round !== null).
// ---------------------------------------------------------------------------
describe("/room leave-lobby nav (W4 T17)", () => {
  it("navigates to /play?room=<code> when the round activates; stays when LOBBY", async () => {
    immediateFetch();
    installFetch();
    const navCalls: string[] = [];
    sessionStorage.setItem("airhythm.roomCode", "2M4JK9");
    // Start in LOBBY with no round — no navigation yet.
    const { setSnap } = mountRoom(
      { mySlot: 1, players: [player(1), player(2)] },
      { navigate: (href) => navCalls.push(href) },
    );
    expect(navCalls).toHaveLength(0);
    // Round activates: the store publishes a snapshot with `round` set.
    await act(async () => {
      setSnap({
        mySlot: 1,
        phase: "SYNC_START",
        startAt: 1_700_000_000_000 + 3000,
        players: [player(1, { ready: true }), player(2, { ready: true })],
        round: { roundId: "sel-1", poolId: "short", contentHash: "abc", roundSeed: "f".repeat(64) },
      });
    });
    expect(navCalls).toEqual(["/play?room=2M4JK9"]);
  });

  it("does NOT navigate when no room code is stored in sessionStorage", async () => {
    immediateFetch();
    installFetch();
    const navCalls: string[] = [];
    // sessionStorage cleared in afterEach, but explicitly set nothing.
    const { setSnap } = mountRoom(
      { mySlot: 1, players: [player(1), player(2)] },
      { navigate: (href) => navCalls.push(href) },
    );
    await act(async () => {
      setSnap({
        mySlot: 1,
        phase: "SYNC_START",
        startAt: 1_700_000_000_000 + 3000,
        players: [player(1, { ready: true }), player(2, { ready: true })],
        round: { roundId: "sel-1", poolId: "short", contentHash: "abc", roundSeed: "f".repeat(64) },
      });
    });
    expect(navCalls).toHaveLength(0);
  });
});
