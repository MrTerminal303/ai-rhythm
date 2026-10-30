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
  poolSlot,
  selectClockAnchor,
  serverNowMs,
  serverMessageSchema,
  type ClockAnchor,
  type ClientMessage,
  type DeadlineKind,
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
    if (this.closed) return Promise.reject(new Error("RoomConnection is closed"));
    if (this.open) return this.open;
    const url = workerWsUrl(this.options.code);
    const factory = this.options.webSocketFactory ?? ((u: string) => new WebSocket(u));
    this.options.onStatus("connecting");
    this.open = new Promise<void>((resolve) => {
      const ws = factory(url);
      this.ws = ws;
      ws.onopen = () => {
        this.options.onStatus("open");
        this.send(this.joinMessage());
        resolve();
      };
      ws.onmessage = (ev: MessageEvent) => this.onRaw(ev);
      ws.onclose = () => {
        if (this.closed) return;
        this.options.onStatus("closed");
        this.clearReSync();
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
    this.ws?.close();
    this.ws = null;
    this.open = null;
    this.closed = false; // join() explicitly re-arms a closed connection
    this.inFlightSeq = null;
    this.inFlightEvents = [];
    this.queuedEvents = null;
    this.nextSeq = 1;
    this.halted = false;
    this.anchorValue = null; // fresh room → re-anchor the clock on reconnect
    void this.connect().then(() => {
      // Anchor the clock against the NEW room (join re-connects on the lobby
      // path, where nothing else drives the first sync round).
      this.syncClock().catch(() => {});
    });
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
    if (this.pongSamples.length >= 8) return; // stragglers from a replaced sync round
    this.pongSamples.push({ t0: m.t, serverTimeMs: m.serverTimeMs, t3: this.nowMs() });
    if (this.pongSamples.length === 8) this.finishSync();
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

  /** 8-sample ping/pong → ClockAnchor; re-runs every `reSyncMs` while in the room. */
  syncClock(): Promise<ClockAnchor> {
    if (this.closed) return Promise.reject(new Error("RoomConnection is closed"));
    if (this.syncing) return Promise.reject(new Error("syncClock is already in flight"));
    this.syncing = true;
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
          // Even a timed-out round reschedules the next re-sync tick so the
          // loop survives a single failed round.
          this.scheduleReSync();
          reject(new Error("syncClock timed out: 8 pongs did not arrive"));
        }
      }, this.reSyncMs * 10);
      // The pings are REAL frames: t = nowMs(), answered only by the server's
      // REAL pong frames. The client never answers its own ping.
      for (let i = 0; i < 8; i++) {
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
