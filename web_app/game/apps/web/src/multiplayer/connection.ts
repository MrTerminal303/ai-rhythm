// W4 T12 — RoomConnection: the socket client for a W4 room.
//
// What this owns:
//   - join (with optional resumeToken, which lives in sessionStorage and is
//     NEVER read from a `state` snapshot),
//   - an 8-sample ping/pong ClockAnchor that re-runs every 10 s while in the
//     room,
//   - a single-in-flight `judge_batch` sender (spec §5.6b rule 4): ONE
//     unacknowledged batch at a time, `seq` starts at 1 per round and is
//     consumed ON SEND.
//
// What it must NOT own:
//   - the general `send()` path is a transport-only escape hatch for
//     NON-SCORING messages. It REJECTS a `judge_batch` payload: scoring may
//     only travel through `enqueueEvents`/`resendAs`, which own the sequence,
//     the one-in-flight rule, and the ack cache. Otherwise a caller could
//     bypass the invariant entirely.
//
// Reconnect with an unacknowledged batch — the normative rule table (decided
// by comparing `state_self.expectedSeq` against the pending batch's `seq`):
//   - `expectedSeq === seq`  → the server never consumed it: RESEND the same
//     payload with that same seq.
//   - `expectedSeq  >  seq`  → the server committed it (the ack was lost):
//     DROP it as committed. Do NOT resubmit as a new batch — that would add
//     a duplicate decision-log entry and burn a seq for nothing.
//   - `expectedSeq  <  seq`  → impossible for an honest client (bug or stale
//     token): HALT the sender and surface a protocol error. Never renumber
//     and replace the pending payload — that would silently swap committed
//     intents.
//
// The ping message is a REAL frame (`{type:"ping", t: nowMs()}`) whose reply
// is a REAL server frame (`{type:"pong", t, serverTimeMs}`). It is NOT
// auto-answered by the client — a client that answered its own ping would be
// measuring its own loopback, not the wire RTT.

import {
  FATAL_ERROR_CODES,
  poolSlot,
  selectClockAnchor,
  serverNowMs,
  serverMessageSchema,
  CLOCK_PING_SAMPLES,
  type ClockAnchor,
  type ClientMessage,
  type DeadlineKind,
  type ErrorCode,
  type PoolId,
  type ServerMessage,
  type TargetKind,
} from "@airhythm/shared";
import { workerWsUrl } from "./worker-origin.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The room-scoped snapshot the hook observes — the protocol's own fields,
 * verbatim. `startAt` is a RAW server-domain timestamp (serverTimeMs); the
 * shared projection into the client's perf domain is `RoomConnection.remainingMs()` / `serverSongMs`. */
export interface RoomSnapshot {
  phase: Extract<ServerMessage, { type: "state" }>["snapshot"]["room"]["phase"];
  players: {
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
  }[];
  mySlot: 1 | 2 | null;
  /** `startAt` is a RAW server-domain timestamp (serverTimeMs) — NOT anchored.
   * The client-domain readout is `RoomConnection.remainingMs()`. */
  startAt: number | null;
  deadlineMs: number | null;
  deadlineKind: DeadlineKind | null;
  /** `room.selectionId` (spec §5.3). Null in LOBBY with none. */
  selectionId: string | null;
  selectedPoolId: PoolId | null;
  /** The ACTIVE round, or null. */
  round: { roundId: string; poolId: PoolId; contentHash: string; roundSeed: string } | null;
  revision: number;
}

export interface RoomConnectionOptions {
  code: string;
  displayName: string;
  resumeToken?: string;
  onMessage: (m: ServerMessage) => void;
  onStatus: (s: "connecting" | "open" | "closed" | "error") => void;
  /** Test seam: defaults to the browser `WebSocket`. */
  /** W5 T2: fires exactly once per fatal code per connection (a Set guards
   *  duplicate frames). The DO has already closed the socket; the caller
   *  renders the terminal notice and stops. Non-fatal codes never reach it. */
  onFatalError?: (code: ErrorCode) => void;
  webSocketFactory?: (url: string) => WebSocket;
  /** Test seam: defaults to `performance.now`. */
  nowMs?: () => number;
}

// The shared serverMessageSchema validates the wire; these Extract<> types are
// the exact zod-inferred members, so handlers stay type-safe against the wire.
type StateMsg = Extract<ServerMessage, { type: "state" }>;
type StateSelfMsg = Extract<ServerMessage, { type: "state_self" }>;
type StartAtMsg = Extract<ServerMessage, { type: "start_at" }>;
type JudgeAckMsg = Extract<ServerMessage, { type: "judge_ack" }>;
type RoundResultMsg = Extract<ServerMessage, { type: "round_result" }>;
type PongMsg = Extract<ServerMessage, { type: "pong" }>;
type ErrMsg = Extract<ServerMessage, { type: "error" }>;

interface JudgeBatchFrame {
  type: "judge_batch";
  roundId: string;
  seq: number;
  events: { noteId: number; kind: TargetKind; dt: number }[];
}

// ---------------------------------------------------------------------------
// RoomConnection
// ---------------------------------------------------------------------------

/** W4 T16 Stage 2 — persistent connection across the /room → /play route
 *  transition. The /room page hands its live `RoomConnection` off here
 *  BEFORE navigating; the /play page picks it up and reuses the socket, so
 *  the in-flight 8-pong clock sync is not lost to a resume-join socket
 *  replacement. Per-tab (module scope); reload clears it. */
let handoffConn: RoomConnection | null = null;

/** Hand the live connection off to /play. /room calls this just before the
 *  leave-lobby navigation; /play's `useRoom` factory picks it up. */
export function handOffRoomConnection(conn: RoomConnection): void {
  handoffConn = conn;
}

/** Pick up the /room page's handed-off connection for `code`, or build a
 *  fresh one. The /play page calls this on mount; returns the shared
 *  instance when the code matches, so the socket is not replaced.
 *
 *  The shared instance's `connect()` re-arms itself when /room's
 *  unmount closed it (see `connect()`'s `closed` branch), so /play
 *  resumes the same connection without a fresh resume-join socket. */
export function acquireRoomConnection(
  code: string,
  displayName: string,
  onMessage: (m: ServerMessage) => void,
  onStatus?: RoomConnectionOptions["onStatus"],
  onFatalError?: RoomConnectionOptions["onFatalError"],
): RoomConnection {
  if (handoffConn !== null && handoffConn.code === code) {
    const conn = handoffConn;
    handoffConn = null;
    return conn;
  }
  const conn = new RoomConnection({
    code,
    displayName,
    onMessage,
    onStatus: onStatus ?? (() => {}),
    ...(onFatalError !== undefined ? { onFatalError } : {}),
  });
  return conn;
}

/** Close the active/handed-off connection. /play calls this on unmount. */
export function releaseRoomConnection(): void {
  if (handoffConn !== null) {
    handoffConn.close();
    handoffConn = null;
  }
}

/** True when a connection is currently handed off or active. */
export function hasRoomConnection(): boolean {
  return handoffConn !== null;
}

export class RoomConnection {
  readonly options: RoomConnectionOptions;
  private readonly nowMs: () => number;
  private readonly reSyncMs: number;
  private ws: WebSocket | null = null;
  /** The in-flight `connect()` promise — tests await it before driving frames. */
  public open: Promise<void> | null = null;
  private anchorValue: ClockAnchor | null = null;
  private currentRoundId: string | null = null;
  /** seq of the batch currently in flight, or null when the slot is free. */
  private inFlightSeq: number | null = null;
  /** The in-flight batch's payload, for renumber-and-resend. */
  private inFlightEvents: { noteId: number; kind: TargetKind; dt: number }[] = [];
  /** seq of the batch waiting behind the in-flight one (at most ONE). */
  private queuedEvents: { noteId: number; kind: TargetKind; dt: number }[] | null = null;
  /** Next seq to consume on the next send. */
  private nextSeq = 1;
  /** Halted sender (seq_conflict / stale_seq / expectedSeq < seq). */
  private halted = false;
  /** roundIds we have already delivered a round_result for (dedupe). */
  private deliveredResults = new Set<string>();
  /** The round the in-flight batch belongs to (its `judge_batch.roundId`). */
  private inFlightRoundId: string | null = null;
  private reSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private syncing = false;
  /** W5 T2 — fatal codes already fired through `onFatalError` (duplicate
   *  frames cannot re-fire; one notification per code per connection). */
  private fatalFired = new Set<ErrorCode>();
  /** When the current sync round was armed — `ensureSyncArmed` re-arms a
   * stalled round whose pongs were lost to a socket replacement. */
  private lastSyncArmedMs = 0;
  /** W4 T16 — suppresses the drop-reconnect when `join()`/`close()` already
   *  re-armed the socket deliberately (the close handler would otherwise
   *  open a THIRD socket during a re-join). */
  private rearming = false;

  /** The room code this connection is bound to (W4 T16 Stage 2: the
   *  refcounted shared-connection cache is keyed by this). */
  get code(): string {
    return this.options.code;
  }

  // -- store (hook) plumbing: snapshot + listeners -------------------------
  private snapshot: RoomSnapshot;
  private readonly storeListeners = new Set<() => void>();

  constructor(options: RoomConnectionOptions) {
    this.options = options;
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.reSyncMs = 10_000;
    this.snapshot = {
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
    };
  }

  /** Subscribe (useSyncExternalStore). Stable arrow property. */
  subscribe = (listener: () => void): (() => void) => {
    this.storeListeners.add(listener);
    return () => {
      this.storeListeners.delete(listener);
    };
  };

  /** Get the current room snapshot (stable identity while unchanged). */
  getSnapshot = (): RoomSnapshot => this.snapshot;

  private publish(snapshot: RoomSnapshot): void {
    if (snapshot === this.snapshot) return;
    this.snapshot = snapshot;
    for (const l of this.storeListeners) l();
  }

  // -- lifecycle ----------------------------------------------------------

  connect(): Promise<void> {
    // A `close()`d connection can re-open: W4 T16 Stage 2 — when /room
    // unmounts it calls `close()`, and /play's `useRoom` effect then calls
    // `connect()` again on the SAME shared instance. Reset the closed flag
    // and re-arm the socket so the DO's resume-join re-offers start_at.
    if (this.closed) {
      if (this.options.code.trim() !== "") {
        this.closed = false;
        // The stale `open` promise from before `close()` is already settled;
        // clear it and `ws` so we dial a FRESH socket, not the dead one.
        this.open = null;
        this.ws = null;
        this.pongSamples = [];
        this.syncing = false;
        this.pendingResolve = null;
      } else {
        return Promise.reject(new Error("RoomConnection is closed"));
      }
    }
    if (this.open) return this.open;
    // W4 T16 flake-fix r5: an empty code is a mount-time placeholder (the /room
    // store is built before any create/join). Dialling `workerWsUrl("")`
    // 404-loops forever via the drop-reconnect handler, and every reconnect
    // re-fires a clock sync whose pongs belong to the dead socket — the
    // /play page's anchor then never lands and the round sweep-misses.
    // Reject instead of opening a socket.
    const openable = this.options.code.trim() !== "";
    const url = openable ? workerWsUrl(this.options.code) : "";
    this.options.onStatus("connecting");
    const factory = this.options.webSocketFactory ?? ((u: string) => new WebSocket(u));
    this.open = new Promise<void>((resolve, reject) => {
      if (!openable) {
        // Never set this.ws — the drop-reconnect handler has no socket to loop on.
        this.open = null;
        reject(new Error("RoomConnection: room code is empty"));
        return;
      }
      const ws = factory(url);
      this.ws = ws;
      ws.onopen = () => {
        this.options.onStatus("open");
        this.send(this.joinMessage());
        resolve();
        // W4 flake-fix r3: anchor the clock on a FRESH connect too — the
        // /play page's socket (or any reconnect that does not go through
        // `join()`) previously never ran a sync round, so `conn.anchor`
        // stayed null and the room's `begin()` waited forever.
        void this.syncClock().catch(() => {});
      };
      ws.onmessage = (ev: MessageEvent) => this.onRaw(ev);
      ws.onclose = () => {
        if (this.closed) return;
        this.options.onStatus("closed");
        this.clearReSync();
        // Abandon ANY in-flight sync round — whether it still has pending
        // pongs (pendingResolve set) or already timed out (pendingResolve
        // null, `syncing` stuck true). Its pongs came from the DEAD
        // socket; leaving `syncing` true blocks every fresh `syncClock()`
        // on the reconnected socket, so `anchor` stays null and /play's
        // `begin()` polls forever (W4 flake root cause, r3 + r5).
        this.pongSamples = [];
        this.syncing = false;
        this.pendingResolve = null;
        // W4 T16 fix — a socket that DROPPED (was not closed by the caller)
        // must reconnect: the /play adopt path depends on the connection
        // staying live to receive `state` / `start_at` after activation
        // (both sides already committed ready; nothing else re-opens the
        // socket). `join()` / `close()` set `rearming` first, so a
        // deliberate close is never double-armed by this handler.
        if (this.rearming) {
          this.rearming = false;
          return;
        }
        this.ws = null;
        this.open = null;
        void this.connect().catch(() => {});
      };
      ws.onerror = () => {
        this.options.onStatus("error");
      };
    });
    return this.open;
  }

  close(): void {
    this.closed = true;
    this.clearReSync();
    this.ws?.close();
    this.ws = null;
  }

  // -- T13 lobby seams ------------------------------------------------------

  /** Join a different room: close the current socket and reconnect with the
   * new code. Clears the in-flight slot / queued batch so a join mid-round
   * doesn't leak state across rooms. */
  join(code: string): void {
    if (code === this.options.code) return;
    this.options.code = code;
    this.rearming = true; // suppress the drop-reconnect on the old socket's close
    this.ws?.close();
    this.ws = null;
    this.open = null;
    this.closed = false; // join() explicitly re-arms a closed connection
    this.inFlightSeq = null;
    this.inFlightEvents = [];
    this.queuedEvents = null;
    this.nextSeq = 1;
    this.halted = false;
    // Abandon any in-flight sync round against the old room — its pongs came
    // from the socket we just closed; `syncing` would block the fresh
    // socket's first `syncClock()` and `anchor` would stay null.
    this.pongSamples = [];
    this.syncing = false;
    this.pendingResolve = null;
    this.anchorValue = null; // fresh room → re-anchor the clock on reconnect
    void this.connect().catch(() => {});
  }

  /** The lobby's countdown readout: ms remaining until `startAt`, projected
   * through the connection's ClockAnchor into the client's own perf domain
   * (one shared timing path — display-only, never a `dt` source). Null while
   * the clock is unanchored or no start time is set. */
  remainingMs(): number | null {
    if (this.anchorValue === null || this.snapshot.startAt === null) return null;
    return Math.max(0, this.snapshot.startAt - serverNowMs(this.anchorValue, this.nowMs()));
  }

  // -- messages -----------------------------------------------------------

  private joinMessage(): ClientMessage {
    const join: Extract<ClientMessage, { type: "join" }> = {
      type: "join",
      displayName: this.options.displayName,
    };
    const resumeToken = this.options.resumeToken ?? this.readResumeTokenFromStorage();
    if (resumeToken) join.resumeToken = resumeToken;
    return join;
  }

  /** The resumeToken is ours (the session we're resuming). The server's
   * `state_self.resumeToken` is ITs proof of the session — we never copy a
   * token out of a `state` snapshot into our join frame. */
  private readResumeTokenFromStorage(): string | null {
    try {
      return sessionStorage.getItem("airhythm.resumeToken");
    } catch {
      return null;
    }
  }

  /** Persist a server-issued resumeToken for the NEXT reconnect. */
  private persistResumeToken(token: string): void {
    try {
      sessionStorage.setItem("airhythm.resumeToken", token);
    } catch {
      /* storage unavailable — resume is best-effort */
    }
  }

  private onRaw(ev: MessageEvent): void {
    let raw: unknown;
    try {
      raw = JSON.parse(String(ev.data));
    } catch {
      this.options.onStatus("error");
      return;
    }
    // Trust boundary: validate the wire frame before any client logic runs.
    // A frame that fails the schema is dropped and surfaced as a status error.
    const parsed = serverMessageSchema.safeParse(raw);
    if (!parsed.success) {
      this.options.onStatus("error");
      return;
    }
    this.handleServerMessage(parsed.data);
  }

  private handleServerMessage(m: ServerMessage): void {
    switch (m.type) {
      case "pong":
        this.onPong(m);
        return;
      case "state":
        this.onState(m);
        return;
      case "state_self":
        this.onStateSelf(m);
        return;
      case "start_at":
        this.onStartAt(m);
        return;
      case "judge_ack":
        this.onJudgeAck(m);
        return;
      case "round_result":
        this.onRoundResult(m);
        return;
      case "error":
        this.onError(m);
        return;
      // opp_judge / opp_miss: pure observation, no client state.
      case "opp_judge":
      case "opp_miss":
        this.options.onMessage(m);
        return;
      default:
        this.options.onMessage(m);
    }
  }

  private onPong(m: PongMsg): void {
    this.totalPongsReceived++;
    if (this.syncing && this.pongSamples.length < CLOCK_PING_SAMPLES) {
      this.pongSamples.push({ t0: m.t, serverTimeMs: m.serverTimeMs, t3: this.nowMs() });
      if (this.pongSamples.length === CLOCK_PING_SAMPLES) this.finishSync();
    }
    // Stragglers from a replaced/abandoned round are dropped (samples
    // already wiped, `syncing` reset) — they must not finish a stale round.
  }

  /** W4 T16 debug seam: how many pong frames this connection has received
   * across every socket lifetime. Lets tests attribute a late anchor to
   * "no pongs ever arrived" versus "pongs arrived but round was dropped". */
  get totalPongsReceivedCount(): number {
    return this.totalPongsReceived;
  }

  private myPlayerId: string | null = null;
  private lastMyPlayerId: string | null = null;

  private onState(m: StateMsg): void {
    const snap = m.snapshot;
    if (snap.round) this.currentRoundId = snap.round.roundId;
    // Rebuild the observable snapshot; stable identity when unchanged.
    const wirePlayers = snap.players;
    const players: RoomSnapshot["players"] = wirePlayers.map((p) => ({
      playerId: p.playerId,
      displayName: p.displayName,
      slot: p.slot === "p1" ? 1 : 2,
      ready: p.ready,
      connected: p.connected,
      score: p.score,
      combo: p.combo,
      maxCombo: p.maxCombo,
      accuracy: p.accuracy,
      weightsSum: p.weightsSum,
    }));
    const mine = this.myPlayerId ? players.find((p) => p.playerId === this.myPlayerId) : undefined;
    const next: RoomSnapshot = {
      phase: snap.room.phase,
      players,
      mySlot: mine ? mine.slot : null,
      startAt: snap.startAt?.serverTimeMs ?? null,
      deadlineMs: snap.deadlineMs,
      deadlineKind: snap.deadlineKind as DeadlineKind,
      selectionId: snap.room.selectionId,
      selectedPoolId: (snap.room.selectedPoolId as PoolId) || null,
      round: snap.round
        ? {
            roundId: snap.round.roundId,
            poolId: snap.round.poolId as PoolId,
            contentHash: snap.round.contentHash,
            roundSeed: snap.round.roundSeed,
          }
        : null,
      revision: snap.revision,
    };
    // Stable identity: a `state` message with the same revision carries the
    // same observable fields (the server bumps revision per mutation).
    if (this.snapshot.revision !== next.revision || this.myPlayerId !== this.lastMyPlayerId) {
      this.lastMyPlayerId = this.myPlayerId;
      this.publish(next);
    }
    this.options.onMessage(m);
  }

  private onStateSelf(m: StateSelfMsg): void {
    this.myPlayerId = m.playerId;
    // Persist the server's session token for the next reconnect.
    this.persistResumeToken(m.resumeToken);
    this.onExpectedSeq(m.expectedSeq);
    this.options.onMessage(m);
  }

  private onStartAt(m: StartAtMsg): void {
    this.currentRoundId = m.roundId;
    this.nextSeq = 1; // seq starts at 1 per round
    // A new round begins: any in-flight batch or queued events from the
    // previous round are STALE — drop them, never carry forward.
    this.inFlightSeq = null;
    this.inFlightRoundId = null;
    this.inFlightEvents = [];
    this.queuedEvents = null;
    // `start_at` carries a raw server-domain timestamp: publish it into the
    // snapshot so the lobby's countdown projection (remainingMs) can see it.
    this.publish({
      ...this.snapshot,
      startAt: m.serverTimeMs,
      deadlineKind: "sync_start",
    });
    this.options.onMessage(m);
  }

  private onJudgeAck(m: JudgeAckMsg): void {
    // Round-scoped: an ack for a different round is discarded (it cannot
    // release OUR in-flight slot).
    if (this.inFlightRoundId !== null && m.roundId !== this.inFlightRoundId) return;
    // seq-scoped: only the in-flight batch's ack releases the slot.
    if (this.inFlightSeq !== null && m.seq !== this.inFlightSeq) return;
    this.inFlightSeq = null;
    this.inFlightRoundId = null;
    this.options.onMessage(m);
    this.flushQueue();
  }

  private onRoundResult(m: RoundResultMsg): void {
    // Dedupe by roundId: a re-delivery must NEVER re-run the result path.
    if (this.deliveredResults.has(m.roundId)) return;
    this.deliveredResults.add(m.roundId);
    this.options.onMessage(m);
  }

  private onError(m: ErrMsg): void {
    // W5 T2 — fatal codes (hash_mismatch, room_full) are terminal: the DO has
    // already closed the socket, so fire onFatalError ONCE per code per
    // connection and stop — the resend/halt machinery below must never see
    // them. Non-fatal codes keep the existing seq_gap/halt paths unchanged.
    if ((FATAL_ERROR_CODES as readonly string[]).includes(m.code)) {
      if (this.fatalFired.has(m.code)) return;
      this.fatalFired.add(m.code);
      this.options.onFatalError?.(m.code);
      return;
    }
    switch (m.code) {
      case "seq_gap":
        // The server told us where to resume. Renumber-and-resend the SAME
        // events at the expected seq — never drop them. The resubmission stays
        // in flight until its ack.
        if (typeof m.expectedSeq === "number") {
          this.resendAs(m.expectedSeq);
        }
        this.options.onStatus("error");
        return;
      case "seq_conflict":
      case "stale_seq":
        // No expectedSeq ⇒ no evidence the events were unaccepted. A
        // committed batch must never be silently replaced by a different
        // payload. Halt the sender and surface the protocol error.
        this.halted = true;
        this.inFlightSeq = null;
        this.options.onStatus("error");
        return;
      default:
        this.options.onMessage(m);
    }
  }

  private onExpectedSeq(expectedSeq: number): void {
    // The normative reconnect table, read against the pending batch.
    if (this.halted) return;
    if (this.inFlightSeq === null) {
      // Nothing pending: just resume the next-send counter.
      this.nextSeq = expectedSeq;
      return;
    }
    const pendingSeq = this.inFlightSeq;
    if (expectedSeq === pendingSeq) {
      // The server never consumed it: RESEND the same payload with that seq.
      this.inFlightSeq = expectedSeq;
      this.nextSeq = expectedSeq + 1;
      this.writeJudgeBatch(this.currentRoundId ?? "unknown", expectedSeq, this.inFlightEvents);
      return;
    }
    if (expectedSeq > pendingSeq) {
      // The server committed it (ack lost): DROP as committed. No new batch.
      this.inFlightSeq = null;
      this.nextSeq = expectedSeq;
      this.flushQueue();
      return;
    }
    // expectedSeq < pendingSeq: bug or stale token. Halt and surface.
    this.halted = true;
    this.inFlightSeq = null;
    this.options.onStatus("error");
  }

  // -- clock ---------------------------------------------------------------

  private pongSamples: { t0: number; serverTimeMs: number; t3: number }[] = [];
  /** r5 stall-killer diagnostic: stamp the last time a sync round was
   * armed inside `syncClock()`, so the diag seam can attribute a stall to
   * a round that genuinely never re-armed. */
  lastSyncAttemptMs = 0;
  /** W4 T16 debug: total pongs received on any socket. */
  private totalPongsReceived = 0;

  /** 8-sample ping/pong → ClockAnchor; re-runs every `reSyncMs` while in the room.
   *
   * W4 T16 flake-fix r4: when the guard fires (8 pongs never landed — e.g. the
   * socket was replaced mid-round and its pings were lost), schedule a retry
   * immediately so the next `syncClock` round actually lands on a live socket.
   * Previously the guard only rejected; `onPong` requires `syncing === true`
   * to collect samples, so late pongs on the reconnecting socket were dropped
   * and `anchor` stayed null forever, stalling /play's `begin()`. */
  syncClock(): Promise<ClockAnchor> {
    if (this.closed) return Promise.reject(new Error("RoomConnection is closed"));
    // W4 T16 flake-fix r5: a round in flight whose pongs were lost (socket
    // replaced mid-round) never converges — `onPong` drops every pong until
    // the 100 s guard fires, so a blocked caller would stall /play's
    // `begin()` far past the song's 3.5 s SYNC_START window and the DO
    // sweep-misses the round. Wipe the stalled round and start a FRESH one
    // on the live socket; the stale caller's promise was already rejected
    // by the caller's own retry, so no pendingResolve is lost.
    if (this.syncing && this.anchorValue === null && Date.now() - this.lastSyncArmedMs >= 1500) {
      this.syncing = false;
      this.pongSamples = [];
      this.pendingResolve = null;
    }
    if (this.syncing) return Promise.reject(new Error("syncClock is already in flight"));
    this.syncing = true;
    this.lastSyncArmedMs = Date.now();
    this.lastSyncAttemptMs = Date.now();
    this.pongSamples = [];
    this.pendingResolve = null;
    const promise = new Promise<ClockAnchor>((resolve, reject) => {
      // Resolve ONCE, from finishSync, when the 8th sample lands.
      this.pendingResolve = (a) => {
        this.syncing = false;
        this.scheduleReSync();
        resolve(a);
      };
      // A stuck transport (no pongs at all) must not leave the caller hanging.
      const guard = setTimeout(() => {
        if (this.pendingResolve !== null) {
          this.pendingResolve = null;
          this.syncing = false;
          // W4 T16 flake-fix r4: if the socket is open but we still have no
          // anchor (the first sync round's pongs were lost to a socket
          // replacement, or the DO replaced our socket mid-round), retry
          // IMMEDIATELY rather than waiting the full reSyncMs cadence.
          // The caller (`connect()`'s onopen handler, or a manual
          // `syncClock()` invocation) is already waiting on the result — a
          // 10 s gap is long enough for /play's 100 ms `begin()` poll loop
          // to give up.
          if (this.open && this.anchorValue === null) {
            this.clearReSync();
            void this.syncClock().catch(() => {});
          } else {
            // Normal re-sync cadence: the socket is closed, or we already
            // have an anchor and this was just a background tick.
            this.scheduleReSync();
          }
          reject(new Error(`syncClock timed out: ${CLOCK_PING_SAMPLES} pongs did not arrive`));
        }
      }, this.reSyncMs * 10);
      // The pings are REAL frames: t = nowMs(), answered only by the server's
      // REAL pong frames. The client never answers its own ping.
      for (let i = 0; i < CLOCK_PING_SAMPLES; i++) {
        this.send({ type: "ping", t: this.nowMs() });
      }
    });
    return promise;
  }

  private pendingResolve: ((a: ClockAnchor) => void) | null = null;

  private finishSync(): void {
    const anchor = selectClockAnchor(this.pongSamples);
    this.anchorValue = anchor;
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    this.pongSamples = [];
    resolve?.(anchor);
  }

  /** W4 T16 flake-fix r5: the /play page's `begin()` polls this every 100 ms
   * while `anchor` is null. A socket that just replaced a dead one (the
   * /room → /play leave-lobby nav) may sit in the middle of a sync round
   * whose pongs were lost; the 10 s re-sync cadence and the 100 s guard are
   * both too slow for the song's 3.5 s SYNC_START window, so `begin()`'s
   * poll re-arms a sync round when the current one hasn't finished within
   * `maxWaitMs`. No-op when a round is already converging. */
  ensureSyncArmed(maxWaitMs = 1500): void {
    if (this.anchorValue !== null || this.closed) return;
    // A round is in flight but stalled (its pongs were lost, or it was
    // armed against a socket that no longer exists). Wipe it and re-arm a
    // FRESH round on the current socket — the 10 s re-sync and 100 s guard
    // are both far too slow for the SYNC_START window.
    if (this.syncing && Date.now() - this.lastSyncArmedMs >= maxWaitMs) {
      this.syncing = false;
      this.pongSamples = [];
      this.pendingResolve = null;
    }
    if (!this.syncing) {
      void this.syncClock().catch(() => {});
    }
  }

  private scheduleReSync(): void {
    this.clearReSync();
    this.reSyncTimer = setTimeout(() => {
      this.reSyncTimer = null;
      if (this.closed) return;
      // Fire-and-forget: a failed re-sync just gets retried on the next tick.
      this.syncClock().catch(() => {});
    }, this.reSyncMs);
  }

  private clearReSync(): void {
    if (this.reSyncTimer !== null) {
      clearTimeout(this.reSyncTimer);
      this.reSyncTimer = null;
    }
  }

  get anchor(): ClockAnchor | null {
    return this.anchorValue;
  }

  /** Project the server's current song position via the shared serverNowMs. */
  serverSongMs(startAtServerMs: number): number {
    if (!this.anchorValue) throw new Error("no ClockAnchor yet — call syncClock() first");
    return serverNowMs(this.anchorValue, this.nowMs()) - startAtServerMs;
  }

  // -- single-in-flight batch sender -------------------------------------

  /** Enqueue a batch. ONE unacknowledged batch: the next send waits for the
   * ack. The seq is consumed ON SEND (starts at 1 per round). */
  enqueueEvents(events: { noteId: number; kind: TargetKind; dt: number }[]): void {
    if (this.halted) return;
    if (this.inFlightSeq === null) {
      // Slot free: send now, consume a seq.
      this.sendBatch(events);
      return;
    }
    // Slot busy: at most ONE queued batch (drop-oldest is wrong — drop-newest
    // is wrong too; the spec says ONE in flight, so we keep at most one queued
    // and let the caller wait).
    this.queuedEvents = events;
  }

  private sendBatch(events: { noteId: number; kind: TargetKind; dt: number }[]): void {
    if (this.inFlightSeq !== null) return; // slot busy
    const seq = this.nextSeq++;
    this.inFlightSeq = seq;
    this.inFlightRoundId = this.currentRoundId ?? "unknown";
    this.inFlightEvents = events;
    this.writeJudgeBatch(this.inFlightRoundId, seq, events);
  }

  private writeJudgeBatch(roundId: string, seq: number, events: { noteId: number; kind: TargetKind; dt: number }[]): void {
    if (this.ws === null || this.ws.readyState !== 1) return;
    const frame: JudgeBatchFrame = { type: "judge_batch", roundId, seq, events };
    this.ws.send(JSON.stringify(frame));
  }

  private flushQueue(): void {
    if (this.halted || this.inFlightSeq !== null) return;
    const queued = this.queuedEvents;
    this.queuedEvents = null;
    if (queued) this.sendBatch(queued);
  }

  /** Renumber-and-resend the SAME events at `expectedSeq`. Called ONLY for
   * `error{code:"seq_gap"}` carrying a valid expectedSeq — the server told us
   * where to resume. The resubmitted batch is in-flight again: the slot
   * stays blocked until its ack (or the next reconnect rule read). */
  resendAs(expectedSeq: number): void {
    if (this.halted) return;
    const events = this.inFlightEvents;
    const roundId = this.inFlightRoundId ?? this.currentRoundId ?? "unknown";
    this.nextSeq = expectedSeq + 1;
    this.inFlightSeq = expectedSeq;
    this.writeJudgeBatch(roundId, expectedSeq, events);
  }

  // -- hook-delegated lobby actions ----------------------------------------

  /** `client_ready` for the current selection + song. W4 T17: keys off the
   * lobby's selection (present from the first `set_settings`, while `phase`
   * is still LOBBY) — NOT `round`, which exists only AFTER activation and
   * requires both `client_ready`s: gating on it was a circular wait, so the
   * frame could never be sent. `songKey` / `contentHash` come from the pool
   * slot, not `round.poolId` (the DO rejects the pool id itself as a
   * `songKey` — `hash_mismatch`, fatal 4000). */
  ready(): void {
    const snap = this.snapshot;
    if (snap.selectionId === null) return; // no pool picked yet — nothing to ready for
    const slot = poolSlot(snap.selectedPoolId ?? "");
    if (slot === undefined) return;
    this.send({
      type: "client_ready",
      selectionId: snap.selectionId,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      // W5 T5 — the P0-5 per-player readiness extension: the audio hash
      // (the bundled pool asset's content hash; for an uploaded audio the
      // DO-resolved intent's hash, T9) is the new required field. The
      // pool slot's `contentHash` is the build-time guard for the
      // audio + chart pair (the bundled manifest's single content-hash
      // field, pre-W5 P1-1 R33's split into audioContentHash +
      // beatmapContentHash); the W4 `contentHash` → the W5
      // `audioContentHash` field carries it (the pool audio's hash).
      audioContentHash: slot.contentHash,
    });
  }

  /** `set_settings` to pick a pool. */
  pick(poolId: PoolId): void {
    this.send({ type: "set_settings", poolId });
  }

  /** Toggle ready (host). */
  setReady(): void {
    this.send({ type: "set_settings", poolId: this.snapshot.selectedPoolId ?? "short" });
  }

  // -- transport ----------------------------------------------------------

  /** Transport-only escape hatch for NON-SCORING messages. REJECTS a
   * `judge_batch` payload (throws, no frame written): scoring may only travel
   * through `enqueueEvents`/`resendAs`. */
  send(m: ClientMessage): void {
    if (m.type === "judge_batch") {
      // The one-in-flight rule cannot be evaded through the general transport:
      // scoring batches carry a seq the caller does not own. Throwing (not
      // writing a frame) is the only safe outcome.
      throw new Error("judge_batch may only be sent via enqueueEvents/resendAs");
    }
    // Messages written before the socket is open (or after close) are dropped:
    // the wire has not answered `join` yet, so any state they assume is stale.
    if (this.ws === null || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(m));
  }
}
