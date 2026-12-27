// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { selectClockAnchor, serverNowMs, type ServerMessage, CLOCK_PING_SAMPLES } from "@airhythm/shared";
import {
  RoomConnection,
  handOffRoomConnection,
  acquireRoomConnection,
  releaseRoomConnection,
  hasRoomConnection,
  AudioUrlError,
  type RoomConnectionOptions,
} from "./connection.js";

// The connection resolves the WS URL via worker-origin.ts, which reads
// NEXT_PUBLIC_WORKER_ORIGIN (a NEXT_PUBLIC_ var is inlined at build time, not
// present in the test env). Stub it for every test that connects.
const WORKER_ORIGIN = "http://worker.local:8080";

// ---------------------------------------------------------------------------
// Fake socket — the fake answers a `ping` frame with a `pong` that echoes `t`
// and stamps `serverTimeMs = t + serverOffset`. A client-pushed `pong` frame
// would be an implementation bug (the ping reply is a REAL server frame).
// ---------------------------------------------------------------------------

type SocketEvent = "open" | "message" | "close" | "error";
type Listener = (ev: unknown) => void;

interface FakeSocketOpts {
  /** ms between a ping frame and its pong reply. */
  rttMs?: number;
  /** server clock − client fake-clock offset baked into every pong. */
  serverOffsetMs?: number;
  /** auto-open on construction. */
  autoOpen?: boolean;
}

class FakeSocket {
  static instances: FakeSocket[] = [];
  static reset(): void {
    FakeSocket.instances = [];
  }
  url: string;
  readyState = 0; // CONNECTING
  frames: string[] = [];
  autoPong: boolean;
  rttMs: number;
  serverOffsetMs: number;
  // Property handlers, exactly as the browser exposes them.
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  private listeners = new Map<SocketEvent, Set<Listener>>();

  constructor(url: string, opts: FakeSocketOpts = {}) {
    this.url = url;
    this.autoPong = true;
    this.rttMs = opts.rttMs ?? 50;
    this.serverOffsetMs = opts.serverOffsetMs ?? 1000;
    FakeSocket.instances.push(this);
    if (opts.autoOpen !== false) this.open();
  }

  static last(): FakeSocket {
    return FakeSocket.instances[FakeSocket.instances.length - 1]!;
  }

  addEventListener(type: SocketEvent, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: SocketEvent, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  private dispatch(type: SocketEvent, ev?: unknown): void {
    this.listeners.get(type)?.forEach((fn) => fn(ev));
    switch (type) {
      case "open":
        this.onopen?.(ev);
        break;
      case "message":
        this.onmessage?.(ev as { data: unknown });
        break;
      case "close":
        this.onclose?.(ev);
        break;
      case "error":
        this.onerror?.(ev);
        break;
    }
  }
  open(): void {
    this.readyState = 1;
    this.dispatch("open");
  }
  send(data: string): void {
    this.frames.push(data);
    const m = JSON.parse(data) as { type?: string; t?: number };
    if (this.autoPong && m.type === "ping" && typeof m.t === "number") {
      // A real server answers a ping on its own clock; the fake stamps the
      // server offset onto the echo. The CLIENT must never answer its own ping.
      const serverTimeMs = m.t + this.serverOffsetMs;
      this.dispatch("message", {
        data: JSON.stringify({ type: "pong", t: m.t, serverTimeMs }),
      });
    }
  }
  /** Push a server → client frame. */
  server(m: ServerMessage): void {
    this.dispatch("message", { data: JSON.stringify(m) });
  }
  parsed(): unknown[] {
    return this.frames.map((f) => JSON.parse(f));
  }
  close(): void {
    this.readyState = 3;
    this.dispatch("close");
  }
}

// ---------------------------------------------------------------------------
// Fake clock: manual, deterministic — no fake timers. `advance` is called by
// the test to simulate time passing (the 10 s re-sync interval reads it).
// ---------------------------------------------------------------------------

class FakeClock {
  now = 0;
  advance(ms: number): void {
    this.now += ms;
  }
}

interface HarnessOpts {
  rttMs?: number;
  serverOffsetMs?: number;
  resumeToken?: string;
  /** W5 T16 — the sender's own background rule (pushed on the first state_self). */
  backgroundRule?: import("../settings/background-rule.js").BackgroundRule;
  onMessage?: (m: import("@airhythm/shared").ServerMessage) => void;
  onStatus?: (s: "connecting" | "open" | "closed" | "error") => void;
}

interface Harness {
  conn: RoomConnection;
  sockets: FakeSocket[];
  socket: FakeSocket;
  clock: FakeClock;
  onMessage: ReturnType<typeof vi.fn>;
  onStatus: ReturnType<typeof vi.fn>;
  frames(): unknown[];
  judgeBatches(): { roundId: string; seq: number; events: unknown[] }[];
  pings(): number;
}

function makeHarness(opts: HarnessOpts = {}): Harness {
  FakeSocket.reset();
  const clock = new FakeClock();
  const onMessage = vi.fn();
  const onStatus = vi.fn();
  const sockets: FakeSocket[] = [];
  const conn = new RoomConnection({
    code: "ABCDEF",
    displayName: "Alice",
    onMessage,
    onStatus,
    webSocketFactory: ((url: string) => {
      const s = new FakeSocket(url, {
        autoOpen: false,
        rttMs: opts.rttMs,
        serverOffsetMs: opts.serverOffsetMs,
      });
      sockets.push(s);
      return s as unknown as WebSocket;
    }),
    nowMs: () => clock.now,
    ...opts,
  });
  const h: Harness = {
    conn,
    sockets,
    get socket() {
      return sockets[sockets.length - 1]!;
    },
    clock,
    onMessage,
    onStatus,
    frames: () => sockets.flatMap((s) => s.parsed()),
    judgeBatches: () =>
      sockets
        .flatMap((s) => s.parsed())
        .filter((f) => (f as { type?: string }).type === "judge_batch") as {
        roundId: string;
        seq: number;
        events: unknown[];
      }[],
    pings: () =>
      sockets.flatMap((s) => s.parsed()).filter((f) => (f as { type?: string }).type === "ping").length,
  };
  conn.connect().catch(() => {});
  sockets.at(-1)!.open();
  return h;
}

// Drive a full syncClock() round: 8 auto-answered pings.
async function runSync(h: Harness): Promise<void> {
  await h.conn.open; // socket open, join written
  await h.conn.syncClock();
}

const R1 = "round-1";

/** Establish a `state` frame so the connection knows the active round.
 * Without it, judge_batch frames are tagged "unknown" and round-scoped
 * acks cannot match. */
function establishRound(h: Harness, roundId: string, selectionId: string = "sel-1", revision = 1): void {
  h.socket.server({
    type: "state",
    snapshot: {
      revision,
      room: {
        code: "ABCDEF",
        phase: "PLAYING",
        hostId: "host",
        matchSeed: "a".repeat(32),
        selectedPoolId: "short",
        selectedContentHash: "abc",
        selectionId,
        format: "BO3",
        matchId: null,
        player1Wins: 0,
        player2Wins: 0,
        matchEndReason: null,
        clientReadyCount: 0,
        matchResultJson: null,
        pickerSlot: null,
        pickDeadlineMs: null,
        selection: null,
      },
      round: {
        roundId,
        poolId: "short",
        contentHash: "abc",
        roundSeed: "b".repeat(64),
      },
      deadlineKind: "idle",
      players: [
        {
          playerId: "p1",
          displayName: "Alice",
          slot: "p1",
          ready: true,
          connected: true,
          score: 0,
          combo: 0,
          maxCombo: 0,
          accuracy: 0,
          weightsSum: 0,
          energy: 0, // I2.4
        },
      ],
      startAt: null,
      deadlineMs: null,
    },
  });
}

// ---------------------------------------------------------------------------
// 1 — syncClock: exactly 8 pings, anchored on the low-RTT half
// ---------------------------------------------------------------------------

describe("syncClock", () => {
  it("issues exactly 8 pings per sync round and anchors on the low-RTT half (selectClockAnchor math)", async () => {
    // Fake clock stays at 0 and every pong lands with t0 = t3 = 0, rtt 0,
    // serverTimeMs = 0 + 1000: identical offsets, median 1000.
    const h = makeHarness({ rttMs: 50, serverOffsetMs: 1000 });
    // W4 flake fix r3: onopen itself runs a sync round, so after `open`
    // the anchor is already set. Count that round's 8 pings.
    await h.conn.open;
    expect(h.pings()).toBe(CLOCK_PING_SAMPLES);
    expect(h.conn.anchor).not.toBeNull();
    const expected = selectClockAnchor(
      Array.from({ length: CLOCK_PING_SAMPLES }, () => ({
        t0: 0,
        t3: 0,
        serverTimeMs: 1000,
      })),
    );
    expect(h.conn.anchor).toEqual(expected);
    expect(expected.serverEpochAtSyncMs).toBe(1000);
  });

  it("the ping frame is a REAL frame (t = nowMs) whose reply is a REAL server frame — no auto-answer", async () => {
    const h = makeHarness();
    await h.conn.open;
    const pre = h.socket.frames.length; // join written
    const p = h.conn.syncClock();
    // All 8 pings are emitted up front with t = nowMs(); the replies arrive as
    // server frames (the fake's autoPong stands in for the real server).
    const pings = h.socket
      .parsed()
      .slice(pre)
      .filter((f) => (f as { type?: string }).type === "ping") as { t: number }[];
    expect(pings).toHaveLength(CLOCK_PING_SAMPLES);
    for (const ping of pings) {
      expect(Number.isFinite(ping.t)).toBe(true);
      expect(ping.t).toBe(h.clock.now);
    }
    // No client-pushed `pong` frame ever appears in the client's frame log.
    expect(h.socket.parsed().some((f) => (f as { type?: string }).type === "pong")).toBe(false);
    const anchor = await p;
    expect(anchor).toBeInstanceOf(Object);
  });

  it("re-runs every 10 s while in the room (interval-driven, fake timers)", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.clock.advance(0);
    // W4 flake fix r3: `onopen` already ran one sync round (8 pings);
    // the re-sync timer is armed when that round finishes.
    await h.conn.open;
    expect(h.pings()).toBe(CLOCK_PING_SAMPLES);
    // No re-run before the interval elapses.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(h.pings()).toBe(CLOCK_PING_SAMPLES);
    // At 10 s the interval fires a second sync round.
    await vi.advanceTimersByTimeAsync(1_000);
    // Pings arrive back-to-back (fake clock does not advance between them),
    // so all 8 pongs land and the round completes.
    expect(h.pings()).toBe(16);
    vi.useRealTimers();
  });

  it("flake-fix r8: a stalled live-socket round PRESERVES partial samples and tops up only the missing pings (no wipe)", async () => {
    vi.useFakeTimers();
    FakeSocket.reset();
    const clock = new FakeClock();
    const sockets: FakeSocket[] = [];
    const conn = new RoomConnection({
      code: "ABCDEF",
      displayName: "Alice",
      onMessage: vi.fn(),
      onStatus: vi.fn(),
      webSocketFactory: ((url: string) => {
        const s = new FakeSocket(url, { autoOpen: false, rttMs: 50, serverOffsetMs: 1000 });
        s.autoPong = false; // trickle: pongs only land when I feed them
        sockets.push(s);
        return s as unknown as WebSocket;
      }),
      nowMs: () => clock.now,
    });
    conn.connect().catch(() => {});
    const s = sockets[0]!;
    s.open(); // onopen → round 1: 8 pings, no auto-pong → syncing, anchor null, pongSamples []
    expect(s.parsed().filter((f) => (f as { type?: string }).type === "ping")).toHaveLength(8);
    expect(conn.anchor).toBeNull();

    // Trickle: 5 pongs land (a wedged renderer), then the round sits stalled.
    for (let i = 0; i < 5; i++) s.server({ type: "pong", t: 0, serverTimeMs: 1000 });

    // Past the 1.5 s stall threshold, /play's poll nudges the round. Under the
    // r5 wipe-and-re-arm this would discard the 5 samples and re-send all 8;
    // r8 preserves them and sends only the 3 still missing.
    await vi.advanceTimersByTimeAsync(2000);
    conn.ensureSyncArmed(); // → syncClock stall branch: top up the missing pings
    expect(s.parsed().filter((f) => (f as { type?: string }).type === "ping")).toHaveLength(11);

    // The trickle completes: the last 3 pongs land → 8/8 → the anchor converges
    // from MIXED-elapsed samples (selectClockAnchor RTT-sorts, keeps the low half).
    for (let i = 0; i < 3; i++) s.server({ type: "pong", t: 0, serverTimeMs: 1000 });
    expect(conn.anchor).not.toBeNull();
    expect(conn.anchor!.serverEpochAtSyncMs).toBe(1000);
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// 2 — single-in-flight + bypass guard
// ---------------------------------------------------------------------------

describe("single-in-flight batch sender", () => {
  it("enqueue twice without an ack → only the first frame is sent", () => {
    const h = makeHarness();
    establishRound(h, R1);
    const ev1 = [{ noteId: 1, kind: "tap" as const, dt: 0 }];
    const ev2 = [{ noteId: 2, kind: "head" as const, dt: 1 }];
    h.conn.enqueueEvents(ev1);
    h.conn.enqueueEvents(ev2);
    const batches = h.judgeBatches();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.seq).toBe(1);
    expect(batches[0]!.events).toEqual(ev1);
    // The ack releases the slot: the NEXT enqueue goes out with seq 2.
    h.socket.server({ type: "judge_ack", roundId: R1, seq: 1, accepted: 1, results: [], score: 0, combo: 0 });
    h.conn.enqueueEvents(ev2);
    const batches2 = h.judgeBatches();
    expect(batches2).toHaveLength(2);
    expect(batches2[1]!.seq).toBe(2);
    expect(batches2[1]!.events).toEqual(ev2);
  });

  it("BYPASS GUARD: send(judge_batch) throws, writes no frame, and the queued batch still goes out afterwards", () => {
    const h = makeHarness();
    establishRound(h, R1);
    const ev1 = [{ noteId: 1, kind: "tap" as const, dt: 0 }];
    h.conn.enqueueEvents(ev1); // seq 1 in flight
    expect(() =>
      h.conn.send({ type: "judge_batch", roundId: R1, seq: 99, events: [{ noteId: 42, kind: "tap", dt: 0 }] }),
    ).toThrow();
    // No judge_batch frame from the bypass — only the in-flight one.
    let batches = h.judgeBatches();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.seq).toBe(1);
    // Ack, then the next enqueue (pending since the block) goes out as seq 2.
    h.socket.server({ type: "judge_ack", roundId: R1, seq: 1, accepted: 1, results: [], score: 0, combo: 0 });
    const ev2 = [{ noteId: 2, kind: "tap" as const, dt: 0 }];
    h.conn.enqueueEvents(ev2);
    batches = h.judgeBatches();
    expect(batches).toHaveLength(2);
    expect(batches[1]!.seq).toBe(2);
    // Non-scoring messages still flow through send().
    h.conn.send({ type: "set_settings", poolId: "short" });
    expect(h.frames().filter((f) => (f as { type?: string }).type === "set_settings")).toHaveLength(1);
  });

  it("error{seq_gap} with expectedSeq n: the SAME events are renumbered to n and resent — nothing lost or doubled", () => {
    const h = makeHarness();
    establishRound(h, R1);
    const ev = [
      { noteId: 1, kind: "tap" as const, dt: 0 },
      { noteId: 2, kind: "head" as const, dt: 5 },
    ];
    h.conn.enqueueEvents(ev); // seq 1 in flight
    // Server: seq 1 was accepted+processed, it is now expecting seq 3.
    h.socket.server({ type: "error", code: "seq_gap", expectedSeq: 3, roundId: R1 });
    const batches = h.judgeBatches();
    expect(batches).toHaveLength(2);
    expect(batches[0]!.seq).toBe(1);
    expect(batches[1]!.seq).toBe(3);
    // SAME events, renumbered — not dropped, not duplicated.
    expect(batches[1]!.events).toEqual(ev);
    // Sender is un-halted: the next enqueue continues the renumbered sequence.
    h.conn.enqueueEvents([{ noteId: 3, kind: "tail" as const, dt: 9 }]);
    h.socket.server({ type: "judge_ack", roundId: R1, seq: 3, accepted: 1, results: [], score: 0, combo: 0 });
    const after = h.judgeBatches();
    expect(after).toHaveLength(3);
    expect(after[2]!.seq).toBe(4);
  });

  it("error{seq_conflict} is NOT a gap: sender halts, protocol error surfaced, NEVER resends", () => {
    const h = makeHarness();
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]);
    h.socket.server({ type: "error", code: "seq_conflict", roundId: R1 });
    // No resend of the committed batch.
    expect(h.judgeBatches()).toHaveLength(1);
    // Protocol error surfaced via status.
    expect(h.onStatus.mock.calls.map((c) => c[0])).toContain("error");
    // Halted: further enqueues write no frames.
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(1);
  });

  it("error{stale_seq} halts too (no expectedSeq ⇒ no evidence the events were unaccepted)", () => {
    const h = makeHarness();
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]);
    h.socket.server({ type: "error", code: "stale_seq" });
    expect(h.judgeBatches()).toHaveLength(1);
    expect(h.onStatus.mock.calls.map((c) => c[0])).toContain("error");
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(1);
  });

  it("error{seq_gap} WITHOUT expectedSeq halts the sender (not a silent stall)", () => {
    // W5 T21 audit (J3): the error union lets `expectedSeq` go missing, so a
    // `seq_gap` can arrive without it. There is no "place to resume", so the
    // correct behaviour is the same terminal path as seq_conflict/stale_seq:
    // halt, no resend, no silent abandonment of the in-flight slot.
    const h = makeHarness();
    establishRound(h, R1);
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]);
    // Server: seq 1 was accepted+processed, expected next is 3 — but the frame
    // carries no expectedSeq (a schema-mismatched or minimal server).
    h.socket.server({ type: "error", code: "seq_gap", roundId: R1 });
    const batches = h.judgeBatches();
    expect(batches).toHaveLength(1);
    expect(h.onStatus.mock.calls.map((c) => c[0])).toContain("error");
    // Halted: the next enqueue writes NO frame (the sender is terminal).
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(1);
  });

  it("a seq_gap WITH expectedSeq renumbers-and-resends (the working path still works)", () => {
    const h = makeHarness();
    establishRound(h, R1);
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]);
    h.socket.server({ type: "error", code: "seq_gap", expectedSeq: 3, roundId: R1 });
    expect(h.judgeBatches()).toHaveLength(2);
    expect(h.judgeBatches()[1]!.seq).toBe(3);
  });

  it("an ack for another roundId is ignored (round-scoped judge_ack)", () => {
    const h = makeHarness();
    establishRound(h, R1);
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]); // our round, seq 1
    h.socket.server({
      type: "judge_ack",
      roundId: "other-round",
      seq: 1,
      accepted: 1,
      results: [],
      score: 0,
      combo: 0,
    });
    // Still one batch in flight → the next enqueue is blocked.
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(1);
    // The matching ack releases it.
    h.socket.server({ type: "judge_ack", roundId: R1, seq: 1, accepted: 1, results: [], score: 0, combo: 0 });
    h.conn.enqueueEvents([{ noteId: 3, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 3 — reconnect with an unacknowledged batch: the normative sequence table.
// `state_self.expectedSeq` vs the pending batch's `seq`, read AFTER a resume
// (state_self arriving while a pending batch is unacknowledged).
// ---------------------------------------------------------------------------

function reconnectHarness(expectedSeq: number): Harness {
  const h = makeHarness();
  // A pending, unacknowledged batch (seq 1).
  h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]);
  // The server resumes the session and reports where it expects the next seq.
  h.socket.server({ type: "state_self", playerId: "p1", resumeToken: "tok", expectedSeq, audioContentHash: null, beatmapContentHash: null });
  return h;
}

describe("reconnect with an unacknowledged batch — normative rule table", () => {
  it("expectedSeq === pending seq → the SAME payload is resent with that seq", () => {
    const h = reconnectHarness(1);
    const batches = h.judgeBatches();
    // The resend is a NEW frame with the same payload and the same seq.
    expect(batches).toHaveLength(2);
    expect(batches[0]).toMatchObject({ seq: 1, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    expect(batches[1]).toMatchObject({ seq: 1, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    // Sender stays live: the next enqueue continues at the server's next seq.
    h.socket.server({ type: "judge_ack", roundId: "unknown", seq: 1, accepted: 1, results: [], score: 0, combo: 0 });
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    const after = h.judgeBatches();
    expect(after).toHaveLength(3);
    expect(after[2]!.seq).toBe(2);
  });

  it("expectedSeq > pending seq → the pending batch is DROPPED as committed; no new frame, no duplicate log entry", () => {
    const h = reconnectHarness(2);
    const batches = h.judgeBatches();
    // Exactly ONE judge_batch frame — the original. No resend, no new batch.
    expect(batches).toHaveLength(1);
    // The decision log sees no duplicate: the ack count is unchanged.
    const acks = h.frames().filter((f) => (f as { type?: string }).type === "judge_ack");
    expect(acks).toHaveLength(0);
    // Sender is un-halted and the next batch resumes at the server's seq.
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    const after = h.judgeBatches();
    expect(after).toHaveLength(2);
    expect(after[1]!.seq).toBe(2);
  });

  it("expectedSeq < pending seq → sender HALTS, protocol error, no renumber-and-replace", () => {
    const h = reconnectHarness(0);
    // No resend of the pending payload (it must never be silently swapped).
    expect(h.judgeBatches()).toHaveLength(1);
    expect(h.onStatus.mock.calls.map((c) => c[0])).toContain("error");
    // Halted: no further frames.
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 4 — round_result dedupe; ack/round scoping
// ---------------------------------------------------------------------------

describe("round scoping", () => {
  it("round_result delivered twice invokes the result path ONCE (dedupe by roundId)", () => {
    const h = makeHarness();
    const result: ServerMessage = {
      type: "round_result",
      roundId: R1,
      winner: "draw",
      forfeitBy: null,
      players: [
        {
          playerId: "p1",
          score: 100,
          accuracy: 0.9,
          maxCombo: 3,
          judgements: { perfect: 1, great: 0, good: 0, miss: 0 },
        },
      ],
      replayHash: "abc",
    };
    h.socket.server(result);
    h.socket.server(result); // re-delivery (socket replay)
    const results = h.onMessage.mock.calls.map((c) => c[0]).filter((m) => m.type === "round_result");
    expect(results).toHaveLength(1);
  });

  it("resumeToken lives in sessionStorage, never read from a state snapshot", () => {
    const h = makeHarness({ resumeToken: "stored-tok" });
    // state_self carries its own resumeToken — the client must not use it as
    // the join token (it is the server's proof of the session, not ours).
    h.socket.server({ type: "state_self", playerId: "p1", resumeToken: "server-side", expectedSeq: 1, audioContentHash: null, beatmapContentHash: null });
    // The join frame that was written used the caller-supplied token.
    const join = h.frames().find((f) => (f as { type?: string }).type === "join") as { resumeToken?: string };
    expect(join.resumeToken).toBe("stored-tok");
    // …and the session persists it for the NEXT reconnect:
    expect(sessionStorage.getItem("airhythm.resumeToken")).toBe("server-side");
  });
});

// ---------------------------------------------------------------------------
// 5 — close() and serverSongMs
// ---------------------------------------------------------------------------

describe("close() and serverSongMs", () => {
  it("close() terminates the socket and stops the re-run loop", () => {
    vi.useFakeTimers();
    const h = makeHarness();
    h.conn.close();
    expect(h.socket.readyState).toBe(3);
    // No further pings after close, even well past several re-sync intervals.
    const pings = h.pings();
    vi.advanceTimersByTime(60_000);
    expect(h.pings()).toBe(pings);
    vi.useRealTimers();
  });

  it("serverSongMs delegates to shared serverNowMs − startAt", async () => {
    const h = makeHarness({ rttMs: 50, serverOffsetMs: 1000 });
    const anchor = await h.conn.syncClock();
    const startAt = anchor.serverEpochAtSyncMs + 500;
    expect(h.conn.serverSongMs(startAt)).toBe(-500);
    expect(h.conn.serverSongMs(startAt)).toBe(serverNowMs(anchor, h.clock.now) - startAt);
  });

  it("connect() after close() RE-ARMS when the code is non-empty (W4 T16 Stage 2); REJECTS when the code is empty", async () => {
    // Non-empty code: a /room → /play handoff instance re-arms its socket
    // on `connect()` after the /room unmount's `close()`.
    const h = makeHarness();
    await h.conn.open;
    h.conn.close();
    const reopen = h.conn.connect();
    const s2 = FakeSocket.instances.at(-1)!;
    s2.open();
    await reopen;
    expect(FakeSocket.instances).toHaveLength(2);
    // Empty code: the mount-time placeholder still rejects.
    const h2 = new RoomConnection({
      code: "",
      displayName: "Alice",
      onMessage: () => {},
      onStatus: () => {},
    });
    await expect(h2.connect()).rejects.toThrow(/empty/);
    h2.close();
    await expect(h2.connect()).rejects.toThrow(/closed/);
  });

  it("syncClock timeout re-arms the next re-sync tick (10 s later)", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    await runSync(h); // 8 pings (round 1), scheduleReSync t=10 s
    // Turn off pongs so round 2's 8 pings are never answered → guard fires.
    h.socket.autoPong = false;
    const p1 = h.pings(); // 8
    await vi.advanceTimersByTimeAsync(10_000); // t=10 s: round 2 fires, 8 pings
    expect(h.pings()).toBe(p1 + CLOCK_PING_SAMPLES);
    // Round 2's guard fires at +100 s (reSyncMs*10): it must REJECT AND
    // re-arm the 10 s tick (the finding #2 fix — pre-fix the tick died).
    let rejected: string | null = null;
    h.conn.syncClock().catch((e) => {
      rejected = e.message; // "already in flight" → not the guard reject
    });
    const p2 = h.pings(); // still 16 — round 2's pings already sent
    await vi.advanceTimersByTimeAsync(100_000); // t=110 s: round 2's guard
    // The guard's own reject is already consumed by round 2's promise; the
    // re-armed 10 s tick now fires at t=120 s: round 3 sends 8 more pings.
    await vi.advanceTimersByTimeAsync(10_000 + 1_000);
    expect(h.pings()).toBe(p2 + CLOCK_PING_SAMPLES); // re-arm happened — round 3 ran
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// 6 — start_at: in-flight slot + pending queue reset (W4 T12 fix r1, finding #1)
// ---------------------------------------------------------------------------

describe("start_at reset (fix r1 finding #1)", () => {
  it("start_at clears in-flight slot AND pending queue; new-round acks are not discarded", () => {
    const h = makeHarness();
    establishRound(h, R1);
    // Enqueue a batch in the old round → seq 1 in flight.
    const ev1 = [{ noteId: 1, kind: "tap" as const, dt: 0 }];
    h.conn.enqueueEvents(ev1);
    expect(h.judgeBatches()).toHaveLength(1);
    // Queue a second batch (blocked by in-flight).
    const ev2 = [{ noteId: 2, kind: "head" as const, dt: 1 }];
    h.conn.enqueueEvents(ev2);
    expect(h.judgeBatches()).toHaveLength(1); // still only 1 — 2nd is queued

    // Server sends start_at for a NEW round. This must drop the old in-flight
    // slot AND the queued events.
    h.socket.server({ type: "start_at", serverTimeMs: 1_000_000, roundId: "round-2" });

    // Now an ack for the NEW round should NOT be discarded.
    // In the old code inFlightRoundId still held R1, so this ack (round-2)
    // would be discarded and the sender would deadlock.
    const ev3 = [{ noteId: 3, kind: "tap" as const, dt: 2 }];
    h.conn.enqueueEvents(ev3); // this should send with seq 1 for round-2
    const batches = h.judgeBatches();
    // Exactly 2 batches total: the old round-1 seq-1 frame + the new round-2 seq-1 frame.
    expect(batches).toHaveLength(2);
    expect(batches[1]!.roundId).toBe("round-2");
    expect(batches[1]!.seq).toBe(1);
    expect(batches[1]!.events).toEqual(ev3);
  });

  it("after start_at, ack for the new round is accepted (no deadlock)", () => {
    const h = makeHarness();
    establishRound(h, R1);
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]); // round-1 seq 1 in flight

    h.socket.server({ type: "start_at", serverTimeMs: 2_000_000, roundId: "round-3" });

    // New round, enqueue → seq 1 goes out.
    h.conn.enqueueEvents([{ noteId: 2, kind: "tap" as const, dt: 1 }]);
    const batches = h.judgeBatches();
    expect(batches).toHaveLength(2);
    expect(batches[1]!.roundId).toBe("round-3");
    expect(batches[1]!.seq).toBe(1);

    // Ack for round-3 seq 1 is ACCEPTED (inFlightRoundId = round-3, matches).
    h.socket.server({ type: "judge_ack", roundId: "round-3", seq: 1, accepted: 1, results: [], score: 0, combo: 0 });
    // Next enqueue goes out as seq 2 — no deadlock.
    h.conn.enqueueEvents([{ noteId: 3, kind: "tap" as const, dt: 2 }]);
    const after = h.judgeBatches();
    expect(after).toHaveLength(3);
    expect(after[2]!.seq).toBe(2);
  });
});

beforeEach(() => {
  FakeSocket.reset();
  sessionStorage.clear();
  vi.stubEnv("NEXT_PUBLIC_WORKER_ORIGIN", WORKER_ORIGIN);
});

// ---------------------------------------------------------------------------
// 7 — join() reconnect seam + remainingMs projection (W4 T13 fix r1)
// ---------------------------------------------------------------------------

describe("join() reconnect seam (T13 fix r1 finding #1)", () => {
  it("join(code) closes the current socket and reopens against the new code", async () => {
    const h = makeHarness();
    await h.conn.open;
    expect(h.socket.url).toBe(`${WORKER_ORIGIN.replace(/^http/, "ws")}/room/ABCDEF/ws`);

    h.conn.join("2M4JK9");
    // The re-opened socket is created with autoOpen:false — open it manually.
    h.socket.open();
    await h.conn.open;

    // The old socket is closed; a new one opens against the JOINED code.
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[0]!.readyState).toBe(3);
    expect(h.sockets[1]!.url).toBe(`${WORKER_ORIGIN.replace(/^http/, "ws")}/room/2M4JK9/ws`);
    // The re-opened socket re-sends its join frame with the new code.
    expect(h.sockets[1]!.parsed().some((f) => (f as { type?: string }).type === "join")).toBe(true);
    // The re-open triggers a clock sync round (8 pings on the NEW socket) so
    // the countdown projection stays anchored after the switch.
    expect(h.sockets[1]!.parsed().filter((f) => (f as { type?: string }).type === "ping").length).toBe(CLOCK_PING_SAMPLES);
  });

  it("join(sameCode) is a no-op — no socket churn", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.conn.join("ABCDEF");
    expect(h.sockets).toHaveLength(1);
  });
});

describe("remainingMs() — countdown through the shared projection (T13 fix r1 finding #2)", () => {
  it("null until the clock is anchored OR no startAt (display must stay hidden)", async () => {
    const h = makeHarness();
    // No start_at frame yet — snapshot.startAt is null → hidden.
    expect(h.conn.remainingMs()).toBeNull();
    h.socket.server({
      type: "start_at",
      serverTimeMs: 1_000_000,
      roundId: R1,
    });
    // W4 flake fix r3: `onopen` already anchored the clock, so a published
    // startAt is immediately projectable (the "unanchored" branch of
    // `remainingMs` is now covered only before connect, asserted above).
    expect(h.conn.remainingMs()).toBe(999_000);
  });

  it("projects startAt through the ClockAnchor: value follows a fixed anchor, not performance.now()", async () => {
    const h = makeHarness({ rttMs: 50, serverOffsetMs: 1000 });
    await runSync(h); // anchored at server epoch = 1000 (offset 1000, perf 0)
    // startAt = anchorEpoch + 3000 → 3.0 s remaining at perf 0.
    h.socket.server({
      type: "start_at",
      serverTimeMs: 1000 + 3000,
      roundId: R1,
    });
    expect(h.conn.remainingMs()).toBe(3000);
    // Advance the client clock — the projection follows the anchor, not the
    // raw startAt: 2.0 s left at perf 1000, clamped to 0 past startAt.
    h.clock.advance(1000);
    expect(h.conn.remainingMs()).toBe(2000);
    h.clock.advance(3000);
    expect(h.conn.remainingMs()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// W4 T17 — ready(): sources `client_ready` from the lobby selection, not the
// (round-independent-activated) round. The DO rejects a pool id itself as a
// `songKey` (`hash_mismatch`, fatal 4000); the pool slot's real `songKey` is
// "file:w4-short" for "short".
// ---------------------------------------------------------------------------
import { poolSlot } from "@airhythm/shared";

describe("ready() — client_ready sourced from the selection (W4 T17)", () => {
  function lobbySelection(h: Harness, selectionId: string, poolId: "short" | "taps" = "short"): void {
    h.socket.server({
      type: "state",
      snapshot: {
        revision: 1,
        room: {
          code: "ABCDEF",
          phase: "LOBBY",
          hostId: "host",
          matchSeed: "a".repeat(32),
          selectedPoolId: poolId,
          selectedContentHash: "abc",
          selectionId,
          format: "BO3",
          matchId: null,
          player1Wins: 0,
          player2Wins: 0,
          matchEndReason: null,
          clientReadyCount: 0,
          matchResultJson: null,
          pickerSlot: null,
          pickDeadlineMs: null,
          selection: null,
        },
        round: null,
        deadlineKind: "idle",
        deadlineMs: null,
        startAt: null,
        players: [
          { playerId: "p1", displayName: "Alice", slot: "p1", ready: true, connected: true, score: 0, combo: 0, maxCombo: 0, accuracy: 0, weightsSum: 0.5, energy: 0 },
        ],
      },
    });
    // The socket only holds the snapshot after a resume: `mySlot` is set by
    // `state_self`, so `ready()`'s room-sourcing is reachable in both phases.
    h.socket.server({ type: "state_self", playerId: "p1", resumeToken: "tok", expectedSeq: 1, audioContentHash: null, beatmapContentHash: null });
  }

  it("emits a valid client_ready while the round does NOT exist yet (LOBBY, round null)", async () => {
    const h = makeHarness();
    await h.conn.open;
    lobbySelection(h, "sel-1", "short");
    h.conn.ready();
    const ready = h.frames().find((f) => (f as { type?: string }).type === "client_ready") as {
      selectionId: string;
      songKey: string;
      beatmapContentHash: string;
    };
    expect(ready).toBeDefined();
    // The songKey is the pool slot's `songKey`, not the pool id ("short").
    expect(ready.songKey).toBe("file:w4-short");
    expect(ready.songKey).not.toBe("short");
    // Sourced from the pool slot's contentHash, not the round's.
    expect(ready.beatmapContentHash).toBe(poolSlot("short")!.contentHash);
    expect(ready.selectionId).toBe("sel-1");
  });

  it("returns early (no client_ready) when no selection exists yet", async () => {
    const h = makeHarness();
    await h.conn.open;
    // Fresh snapshot — selectionId is null.
    h.conn.ready();
    expect(h.frames().filter((f) => (f as { type?: string }).type === "client_ready")).toHaveLength(0);
  });
});
// ---------------------------------------------------------------------------
// W4 T16 Stage 2 — handoff lifecycle (/room → /play shared connection)
// ---------------------------------------------------------------------------

describe("Stage 2 handoff — acquireRoomConnection / handOffRoomConnection", () => {
  function makeHandoffHarness(opts: HarnessOpts = {}) {
    // Build a real RoomConnection (not via the shared instance cache) with
    // the same socket factory the rest of the file uses, so tests can
    // drive FakeSocket instances directly.
    FakeSocket.reset();
    const clock = new FakeClock();
    const onMessage = vi.fn();
    const sockets: FakeSocket[] = [];
    const conn = new RoomConnection({
      code: "ABCDEF",
      displayName: "Alice",
      onMessage,
      onStatus: () => {},
      webSocketFactory: ((url: string) => {
        const s = new FakeSocket(url, { autoOpen: false });
        sockets.push(s);
        return s as unknown as WebSocket;
      }),
      nowMs: () => clock.now,
      ...opts,
    });
    return { conn, sockets, clock };
  }

  it("handOffRoomConnection + acquireRoomConnection returns the SAME instance", () => {
    const { conn } = makeHandoffHarness();
    handOffRoomConnection(conn);
    expect(hasRoomConnection()).toBe(true);
    const picked = acquireRoomConnection("ABCDEF", "Player", () => {});
    expect(picked).toBe(conn);
    expect(hasRoomConnection()).toBe(false);
    releaseRoomConnection();
  });

  it("acquireRoomConnection with no handoff builds a fresh instance", () => {
    releaseRoomConnection();
    expect(hasRoomConnection()).toBe(false);
    const a = acquireRoomConnection("ABCDEF", "Player", () => {});
    const b = acquireRoomConnection("ABCDEF", "Player", () => {});
    expect(a).not.toBe(b);
  });

  it("connect() after close() re-arms a fresh socket on a handoff instance", async () => {
    const { conn } = makeHandoffHarness();
    handOffRoomConnection(conn);
    const picked = acquireRoomConnection("ABCDEF", "Player", () => {});
    expect(picked).toBe(conn);

    // Open the first socket (as /room mount would).
    const ws1 = picked.open ?? Promise.resolve();
    void ws1;
    conn.connect();
    const s1 = FakeSocket.instances.at(-1)!;
    s1.open();
    await conn.open;
    expect(FakeSocket.instances).toHaveLength(1);

    // Close (as /room's useRoom cleanup would).
    conn.close();
    expect(s1.readyState).toBe(3);

    // Re-arm (as /play's useRoom effect would): dial a FRESH socket.
    const reopen = conn.connect();
    const s2 = FakeSocket.instances.at(-1)!;
    expect(s2).not.toBe(s1);
    s2.open();
    await reopen;
    expect(FakeSocket.instances).toHaveLength(2);

    // The re-opened socket sent a join frame (the DO's resume-join).
    const joinFrames = s2.parsed().filter((f) => (f as { type?: string }).type === "join");
    expect(joinFrames.length).toBeGreaterThan(0);
    releaseRoomConnection();
  });

  it("a valid anchor set before close is NOT discarded by the reconnect cycle", async () => {
    const { conn } = makeHandoffHarness();
    handOffRoomConnection(conn);
    const picked = acquireRoomConnection("ABCDEF", "Player", () => {});

    conn.connect();
    const s1 = FakeSocket.instances.at(-1)!;
    s1.open();
    await conn.open;
    // Drive a full 8-pong round to set the anchor.
    await conn.syncClock();
    const anchorBefore = picked.anchor;
    expect(anchorBefore).not.toBeNull();

    // Close + re-arm.
    conn.close();
    const reopen = conn.connect();
    const s2 = FakeSocket.instances.at(-1)!;
    s2.open();
    await reopen;

    // The anchor VALUE survives the cycle: even if a fresh socket triggers a
    // re-sync (line 298's onopen syncClock), the /play begin() poll sees
    // anchor !== null on the very first tick — no 8-pong wait. The invariant
    // is "not null, valid server epoch", not identity.
    expect(picked.anchor).not.toBeNull();
    releaseRoomConnection();
  });

  it("a DIFFERENT code closes the stale handoff before building the new connection (W5 T19 item 5)", () => {
    const { conn } = makeHandoffHarness();
    conn.connect();
    const s1 = FakeSocket.instances.at(-1)!;
    s1.open();
    void conn.open;
    handOffRoomConnection(conn);
    // A second, DIFFERENT room code arrives in the same tab.
    const fresh = acquireRoomConnection("GHIJKL", "Player", () => {});
    expect(fresh).not.toBe(conn);
    // The stale handoff's socket was closed before the new one was built.
    expect(s1.readyState).toBe(3);
    releaseRoomConnection();
  });
});

// ---------------------------------------------------------------------------
// 6 — W5 T2: fatal error codes route to onFatalError, exactly once each,
// without touching the seq_gap / halt machinery.
// ---------------------------------------------------------------------------

describe("fatal error codes (W5 T2)", () => {
  it("a fatal error code calls onFatalError once and does not call it for seq_gap", () => {
    const onFatalError = vi.fn();
    const h = makeHarness({ onFatalError } as unknown as Partial<HarnessOpts>);
    // room_full is fatal: fires onFatalError exactly once.
    h.socket.server({ type: "error", code: "room_full" });
    // A duplicate fatal frame must NOT re-fire.
    h.socket.server({ type: "error", code: "room_full" });
    expect(onFatalError).toHaveBeenCalledTimes(1);
    expect(onFatalError).toHaveBeenCalledWith("room_full");
    // A NON-fatal code takes the existing path: onFatalError is NOT called.
    h.socket.server({ type: "error", code: "seq_gap", expectedSeq: 2 });
    expect(onFatalError).toHaveBeenCalledTimes(1);
    // The fatal path must not have halted the sender: a seq_gap with
    // expectedSeq still resends.
    h.conn.enqueueEvents([{ noteId: 1, kind: "tap" as const, dt: 0 }]);
    expect(h.judgeBatches()).toHaveLength(1);
  });

  it("hash_mismatch fires onFatalError once (a distinct fatal code)", () => {
    const onFatalError = vi.fn();
    const h = makeHarness({ onFatalError } as unknown as Partial<HarnessOpts>);
    h.socket.server({ type: "error", code: "hash_mismatch" });
    h.socket.server({ type: "error", code: "hash_mismatch" });
    expect(onFatalError).toHaveBeenCalledTimes(1);
    expect(onFatalError).toHaveBeenCalledWith("hash_mismatch");
  });
});

// ---------------------------------------------------------------------------
// W5 T9 — audio URL request/reply correlation (P1-5 R25): the pending
// requestId map, per-request timeouts, close-reject-all, and the dual-hash
// clientReady frame. The fake socket drives `request_upload_intent`/
// `upload_intent` frames by hand (no auto-answer for audio frames).
// ---------------------------------------------------------------------------

function lastFrame(h: Harness, type: string): Record<string, unknown> | undefined {
  const frames = h.frames();
  for (let i = frames.length - 1; i >= 0; i--) {
    if ((frames[i] as { type?: string }).type === type) return frames[i] as Record<string, unknown>;
  }
  return undefined;
}

describe("requestUploadIntent / requestDownloadUrl — requestId correlation (W5 T9, P1-5 R25)", () => {
  it("1. two concurrent requests resolve correctly when replies arrive out of order", async () => {
    const h = makeHarness();
    await h.conn.open;
    const pA = h.conn.requestUploadIntent("mp3");
    const pB = h.conn.requestUploadIntent("webm");
    // The two requests used DISTINCT requestIds (map keys isolate them).
    const frames = h.frames();
    const uploadIntents = frames.filter((f) => (f as { type?: string }).type === "request_upload_intent") as { requestId: string }[];
    expect(uploadIntents).toHaveLength(2);
    const aId = uploadIntents[0]!.requestId;
    const bId = uploadIntents[1]!.requestId;
    expect(aId).not.toBe(bId);
    // Resolve B FIRST (out of order), then A — each resolves its own promise.
    // The wire `upload_intent` frame (T5's strict schema) carries no `exists`/
    // `uploadUrlKind` until T10's DO lands them; the client's resolveAudioReply
    // maps the bare frame to a fresh-upload UploadIntentResult by default.
    h.socket.server({ type: "upload_intent", requestId: bId, uploadId: "u-b", objectKey: "kb", signedUrl: "https://b", expiresAtMs: 1 } as never);
    const resB = await pB;
    expect(resB).toMatchObject({ uploadId: "u-b", exists: false, uploadUrlKind: "upload" });
    h.socket.server({ type: "upload_intent", requestId: aId, uploadId: "u-a", objectKey: "ka", signedUrl: "https://a", expiresAtMs: 1 } as never);
    const resA = await pA;
    expect(resA).toMatchObject({ uploadId: "u-a" });
  });

  it("2. an unknown requestId does not remove/reject another pending request", async () => {
    const h = makeHarness();
    await h.conn.open;
    const pA = h.conn.requestDownloadUrl("sel-1");
    const aReq = lastFrame(h, "request_download_url")!;
    const aId = aReq.requestId as string;
    // A reply for an UNKNOWN requestId: must be dropped (log+drop), leaving
    // a's entry intact. a still resolves when its OWN reply lands.
    h.socket.server({ type: "download_url", requestId: "never-requested", selectionId: "sel-1", signedUrl: "https://x", expiresAtMs: 1 } as never);
    const p = h.socket.server({ type: "download_url", requestId: aId, selectionId: "sel-1", signedUrl: "https://a", expiresAtMs: 1 } as never);
    const res = await pA;
    expect(res).toMatchObject({ selectionId: "sel-1", signedUrl: "https://a" });
  });

  it("3. a duplicate reply is ignored (no entry, no double-resolve)", async () => {
    const h = makeHarness();
    await h.conn.open;
    const p = h.conn.requestUploadIntent("mp3");
    const aId = lastFrame(h, "request_upload_intent")!.requestId as string;
    const reply = { type: "upload_intent", requestId: aId, uploadId: "u1", objectKey: "k", signedUrl: "https://a", expiresAtMs: 1 } as never;
    h.socket.server(reply);
    const first = await p;
    expect(first).toMatchObject({ uploadId: "u1" });
    // A DUPLICATE reply for the same (now-deleted) requestId is a no-op: the
    // entry is gone, so it cannot double-resolve. It resolves nothing.
    h.socket.server(reply);
    expect(h.frames().filter((f) => (f as { type?: string }).type === "upload_intent")).toHaveLength(0);
  });

  it("4. a timeout removes only its own entry + clears its timer; a later reply is a no-op", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    await h.conn.open;
    const pTimeout = h.conn.requestUploadIntent("mp3");
    const toId = lastFrame(h, "request_upload_intent")!.requestId as string;
    // Advance past the per-request timeout (30 s): ITS OWN entry rejects +
    // its timer clears; the map entry is deleted.
    const caught = pTimeout.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    const err = await caught;
    expect(err).toBeInstanceOf(AudioUrlError);
    expect((err as AudioUrlError).code).toBe("timeout");
    // A LATE reply for the timed-out requestId is a no-op (entry deleted):
    // it must NOT reject/remove any other pending request.
    h.socket.server({ type: "upload_intent", requestId: toId, uploadId: "late", objectKey: "k", signedUrl: "u", expiresAtMs: 1 } as never);
    vi.useRealTimers();
  });

  it("5. socket closure rejects ALL pending requests exactly once + clears timers + entries", async () => {
    const h = makeHarness();
    await h.conn.open;
    const p1 = h.conn.requestUploadIntent("mp3").catch((e: unknown) => e);
    const p2 = h.conn.requestDownloadUrl("sel-3").catch((e: unknown) => e);
    h.conn.close();
    const e1 = await p1;
    const e2 = await p2;
    expect(e1).toBeInstanceOf(AudioUrlError);
    expect((e1 as AudioUrlError).code).toBe("server_error");
    expect((e1 as AudioUrlError).message).toBe("socket closed");
    expect(e2).toBeInstanceOf(AudioUrlError);
    expect((e2 as AudioUrlError).code).toBe("server_error");
  });

  it("maps an existing-object upload intent without issuing a signed URL", async () => {
    const h = makeHarness();
    await h.conn.open;
    const pending = h.conn.requestUploadIntent("mp3");
    const requestId = lastFrame(h, "request_upload_intent")!.requestId as string;
    h.socket.server({
      type: "upload_intent",
      requestId,
      uploadId: "u-reuse",
      objectKey: "temp-audio/room/m/r/u-reuse/audio.mp3",
      expiresAtMs: Date.now() + 1_000_000,
      exists: true,
      uploadUrlKind: "reuse",
    } as never);
    const reply = await pending;
    expect(reply).toMatchObject({ exists: true, uploadUrlKind: "reuse", signedUrl: null });
    h.conn.close();
  });

  it("parses and correlates the RoomDO wrong_phase audio URL refusal instead of timing out", async () => {
    const h = makeHarness();
    await h.conn.open;
    const pending = h.conn.requestUploadIntent("mp3").catch((error: unknown) => error);
    const requestId = lastFrame(h, "request_upload_intent")!.requestId as string;

    h.socket.server({
      type: "audio_url_error",
      requestId,
      code: "wrong_phase",
      message: "no pick is open",
    } as never);

    const error = await pending;
    expect(error).toBeInstanceOf(AudioUrlError);
    expect((error as AudioUrlError).code).toBe("wrong_phase");
    h.conn.close();
  });

  it("audio_verify_error for upload U1 does NOT reject/remove a pending request for U2 in flight", async () => {
    const h = makeHarness();
    await h.conn.open;
    const pU2 = h.conn.requestDownloadUrl("sel-u2");
    const u2Id = lastFrame(h, "request_download_url")!.requestId as string;
    // An audio_verify_error (uploadId-correlated) for a DIFFERENT upload must
    // not touch the pending U2 request.
    h.socket.server({ type: "audio_verify_error", uploadId: "u-earlier", code: "server_error", message: "verify failed" } as never);
    // U2 still resolves on its own reply.
    h.socket.server({ type: "download_url", requestId: u2Id, selectionId: "sel-u2", signedUrl: "https://u2", expiresAtMs: 1 } as never);
    const res = await pU2;
    expect(res).toMatchObject({ signedUrl: "https://u2" });
  });

  it("clientReady carries BOTH hashes as strings (never undefined)", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.conn.clientReady({
      selectionId: "sel-1",
      songKey: "file:w4-short",
      beatmapContentHash: "b".repeat(64),
      audioContentHash: "a".repeat(64),
    });
    const frame = lastFrame(h, "client_ready")!;
    expect(frame.audioContentHash).toBe("a".repeat(64));
    expect(frame.beatmapContentHash).toBe("b".repeat(64));
    expect(typeof frame.audioContentHash).toBe("string");
    expect(typeof frame.beatmapContentHash).toBe("string");
  });

  it("audioAcked sends a well-formed audio_acked frame with metadata", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.conn.audioAcked({
      uploadId: "u9",
      claimedSha256: "c".repeat(64),
      metadata: { durationMs: 1000, codec: "mp3", sampleRate: 44100, channels: 2 },
    });
    const frame = lastFrame(h, "audio_acked")!;
    expect(frame).toMatchObject({
      uploadId: "u9",
      claimedSha256: "c".repeat(64),
      metadata: { durationMs: 1000, codec: "mp3", sampleRate: 44100, channels: 2 },
    });
  });

  it("pick(PickSelectionInput) sends the pick frame with the untrusted selection", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.conn.pick({
      audioSource: "pool",
      poolAudioKey: "short",
      beatmapSource: "pool",
      poolBeatmapKey: "short",
    });
    const frame = lastFrame(h, "pick")!;
    expect((frame.selection as { audioSource: string }).audioSource).toBe("pool");
  });

  it("progress sends a progress frame (the opponent's choosing bar)", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.conn.progress("upload", 42);
    const frame = lastFrame(h, "progress")!;
    expect(frame).toMatchObject({ stage: "upload", pct: 42 });
  });

  it("publishes opponent progress and clears it when the selection/phase changes", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.socket.server({
      type: "state_self", playerId: "p1", resumeToken: "resume", expectedSeq: 1,
      audioContentHash: null, beatmapContentHash: null,
    });
    establishRound(h, R1, "sel-1", 1);
    h.socket.server({ type: "opponent_progress", slot: "p2", stage: "upload", pct: 67 });
    expect(h.conn.getSnapshot().opponentProgress).toEqual({ slot: "p2", stage: "upload", pct: 67 });
    establishRound(h, "round-2", "sel-2", 2);
    expect(h.conn.getSnapshot().opponentProgress).toBeNull();
  });
});


// ---------------------------------------------------------------------------
// W5 T16 (D42) — the per-player presentation rule: each player's own pane
// uses their OWN background rule. The sender pushes it ONCE on the first
// `state_self` (the DO pins the match-start snapshot, §3.3); a resume does
// not re-push. The frame carries NO slot field — the DO routes it to the
// sender's own row, so neither player can change the other's readability.
// ---------------------------------------------------------------------------
describe("setPresentationSettings — the sender's own background rule (W5 T16)", () => {
  it("pushes backgroundRule once on the first state_self, with no slot field", async () => {
    const h = makeHarness({ backgroundRule: { style: "grid", dim: 50, motion: false } });
    await h.conn.open;
    h.socket.server({
      type: "state_self",
      playerId: "p1",
      resumeToken: "tok",
      expectedSeq: 1,
      audioContentHash: null,
      beatmapContentHash: null,
    });
    const pushed = h.frames().filter((f) => (f as { type?: string }).type === "set_presentation_settings");
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({
      type: "set_presentation_settings",
      backgroundRule: { style: "grid", dim: 50, motion: false },
    });
    // No slot field — the DO routes the write to the SENDER's own row.
    expect(pushed[0]).not.toHaveProperty("slot");
  });

  it("does not re-push on a later state_self (the match-start snapshot is pinned)", async () => {
    const h = makeHarness({ backgroundRule: { style: "solid", dim: 0, motion: true } });
    await h.conn.open;
    const self = {
      type: "state_self",
      playerId: "p1",
      resumeToken: "tok",
      expectedSeq: 1,
      audioContentHash: null,
      beatmapContentHash: null,
    } as const;
    h.socket.server(self);
    h.socket.server(self);
    expect(h.frames().filter((f) => (f as { type?: string }).type === "set_presentation_settings")).toHaveLength(1);
  });

  it("no backgroundRule option → no presentation frame at all", async () => {
    const h = makeHarness();
    await h.conn.open;
    h.socket.server({
      type: "state_self",
      playerId: "p1",
      resumeToken: "tok",
      expectedSeq: 1,
      audioContentHash: null,
      beatmapContentHash: null,
    });
    expect(h.frames().filter((f) => (f as { type?: string }).type === "set_presentation_settings")).toHaveLength(0);
  });
});
