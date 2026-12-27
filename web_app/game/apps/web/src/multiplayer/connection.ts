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
  type MatchFormat,
  type PickSelectionInput,
  type PoolId,
  type ServerMessage,
  type TargetKind,
} from "@airhythm/shared";
import { workerWsUrl } from "./worker-origin.js";
import type { BackgroundRule } from "../settings/background-rule.js";
import type { UploadOutcome } from "./audio-transfer.js";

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
    /** W7 I2.4 — the D64 energy readout (0–100); HUD call-site lands with the W8 skill dock. */
    energy: number;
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
  /** Transient picker progress relayed from the opponent; cleared on selection/phase changes. */
  opponentProgress: { slot: "p1" | "p2"; stage: "upload" | "download" | "decode"; pct: number } | null;
  // W5 T11 — the match-series fields (snapshot.room, verbatim). The room's
  // `room` object carries format / pickerSlot / pickDeadlineMs /
  // player1Wins / player2Wins / matchId / clientReadyCount; the client
  // re-serves them as the top-level snapshot fields so consumers can read
  // them without reaching into the `room` object.
  format: MatchFormat;
  pickerSlot: 1 | 2 | null;
  pickDeadlineMs: number | null;
  player1Wins: number;
  player2Wins: number;
  matchId: string | null;
  clientReadyCount: 0 | 1 | 2;
  /** W5 T12 — the PERSISTED terminal match result (the `match_result` wire
   *  frame), re-offered on a re-join (the DO's snapshot `matchResultJson`).
   *  `null` until the match finalizes. */
  matchResult: {
    matchId: string;
    format: MatchFormat;
    winner: "p1" | "p2" | null;
    endReason: "clinch" | "no_winner" | "forfeit" | "forfeit_double" | "host_left";
    player1Wins: number;
    player2Wins: number;
    rounds: Array<{
      roundId: string;
      songKey: string;
      winner: "p1" | "p2" | "draw";
      forfeitedSlots: ("p1" | "p2")[];
      players: Array<{
        playerId: string;
        score: number;
        accuracy: number;
        maxCombo: number;
        judgements: { perfect: number; great: number; good: number; miss: number };
      }>;
    }>;
  } | null;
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
  /** W5 T9 (P1-3 R32): fires on an `audio_verify_error` frame — a RECOVERABLE
   * per-upload failure (the DO's verify of the uploaded bytes failed), NOT a
   * fatal connection error. The socket stays open; the picker surfaces a
   * "retry or pick another" notice and the user can re-pick. Separate from
   * `onFatalError` by design. */
  onAudioVerifyError?: (a: { uploadId: string; message: string }) => void;
  /** W5 T14 — fires on a `restore` frame (the RESUME path only; a first
   *  join never sends one). The page's source-aware re-anchor path reads
   *  the `self` slice's audio branch + the compact checkpoint through it
   *  (the input gate is the `ResyncController`'s "aligned" report, not
   *  this frame). */
  onRestore?: (m: RestoreMsg) => void;
  /** W5 T16 (D42) — the SENDER's OWN background rule, pushed once on the
   *  first `state_self` so the DO's match-start snapshot carries it (§3.3).
   *  Each player's own pane uses their own rule; the host never overrides the
   *  opponent's readability. */
  backgroundRule?: BackgroundRule;
  webSocketFactory?: (url: string) => WebSocket;
  /** Test seam: defaults to `performance.now`. */
  nowMs?: () => number;
}

// The shared serverMessageSchema validates the wire; these Extract<> types are
// the exact zod-inferred members, so handlers stay type-safe against the wire.
type StateMsg = Extract<ServerMessage, { type: "state" }>;
type StateSelfMsg = Extract<ServerMessage, { type: "state_self" }>;
/** W5 T14 — the source-aware restore frame (the RESUME path only). */
export type RestoreMsg = Extract<ServerMessage, { type: "restore" }>;
type StartAtMsg = Extract<ServerMessage, { type: "start_at" }>;
type JudgeAckMsg = Extract<ServerMessage, { type: "judge_ack" }>;
type RoundResultMsg = Extract<ServerMessage, { type: "round_result" }>;
type PongMsg = Extract<ServerMessage, { type: "pong" }>;
type ErrMsg = Extract<ServerMessage, { type: "error" }>;

// ---------------------------------------------------------------------------
// W5 T9 — audio URL request/reply types + the client-side error surface.
// P2-2 R28 + R36 — `AudioUrlServerErrorCode` mirrors the DO's audio_url_error
// schema (including the picker-phase refusal); `AudioUrlLocalErrorCode` adds "timeout" which is a
// CLIENT-LOCAL outcome only (rejected by the per-request timer, never a DO
// frame — the wire schema must NOT contain "timeout").
// ---------------------------------------------------------------------------

export type AudioUrlServerErrorCode =
  | "not_owner"
  | "stale_selection"
  | "expired"
  | "server_error"
  | "pool_audio_no_upload"
  | "wrong_phase";
export type AudioUrlLocalErrorCode = AudioUrlServerErrorCode | "timeout";

export class AudioUrlError extends Error {
  readonly code: AudioUrlLocalErrorCode;
  constructor(code: AudioUrlLocalErrorCode, message: string) {
    super(message);
    this.name = "AudioUrlError";
    this.code = code;
  }
}

/** The client's resolved upload-intent reply (T5's wire `upload_intent` frame
 * mapped through `requestUploadIntent`; a legacy frame without the state flags
 * defaults to a fresh upload, while a current reuse frame has no URL. */
export interface UploadIntentResult {
  uploadId: string;
  objectKey: string;
  signedUrl: string | null;
  expiresAtMs: number;
  exists: boolean;
  uploadUrlKind: "upload" | "reuse";
}

/** The client's resolved download-URL reply (the T5 wire `download_url` frame). */
export interface DownloadUrlResult {
  selectionId: string;
  signedUrl: string;
  expiresAtMs: number;
}

// P1-5 R25 — per-request timeouts. A client-side timer rejects the pending
// promise with AudioUrlError{code:"timeout"} and deletes ONLY its entry; the
// DO never emits a timeout frame (P2-2 R25).
const UPLOAD_INTENT_TIMEOUT_MS = 30_000;
const DOWNLOAD_URL_TIMEOUT_MS = 30_000;
interface PendingAudioRequest {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any — the map stores
  // resolvers for EITHER UploadIntentResult or DownloadUrlResult promises; a
  // single loose type avoids the per-promise variance mismatch at set().
  resolve: (...a: any[]) => void;
  reject: (...a: any[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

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
  onRestore?: RoomConnectionOptions["onRestore"],
  backgroundRule?: BackgroundRule,
): RoomConnection {
  // W5 T19 (item 5): if a second, DIFFERENT room code arrives in the same
  // tab, the stale handoff must be closed before the new connection is
  // built — two live sockets for two rooms would race the 8-pong sync and
  // the DO's per-room state frames. Assumption: one room per tab; a code
  // change is a deliberate re-entry, never a race with the old room.
  if (handoffConn !== null && handoffConn.code !== code) {
    handoffConn.close();
    handoffConn = null;
  }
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
    ...(onRestore !== undefined ? { onRestore } : {}),
    ...(backgroundRule !== undefined ? { backgroundRule } : {}),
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
  /** W5 T20b — frames queued while `ws.readyState === WebSocket.CONNECTING`
   *  (0). Flushed on the socket's `open` event. Previously dropped silently,
   *  which meant the picker's `pick` frame (sent right after `set_match_settings`
   *  while the socket was still connecting) never reached the DO. */
  private pendingOutbound: string[] = [];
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

  /** W5 T9 (P1-5 R25) — pending audio URL request/reply map. Keyed by the
   * client-generated requestId; each entry holds its own resolve/reject +
   * timer so two concurrent requests stay independent. Cleared + all
   * rejected on socket closure. */
  private pendingAudioRequests = new Map<string, PendingAudioRequest>();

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
      opponentProgress: null,
      // W5 T11 — the match-series defaults (LOBBY, no match row yet).
      format: "BO3",
      pickerSlot: null,
      pickDeadlineMs: null,
      player1Wins: 0,
      player2Wins: 0,
      matchId: null,
      clientReadyCount: 0,
      // W5 T12 — the persisted terminal result (null until MATCH_RESULT).
      matchResult: null,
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
        // W5 T20b — flush any frames queued while the socket was still CONNECTING.
        const queued = this.pendingOutbound.splice(0, this.pendingOutbound.length);
        for (const payload of queued) {
          if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(payload);
        }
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
    // W5 T9 (P1-5 R25) — a closed socket abandons every in-flight audio URL
    // request: reject ALL pending promises exactly once + clear ALL timers +
    // the map. Done BEFORE closing the socket so a late reply cannot land.
    this.rejectAllPendingAudio("server_error", "socket closed");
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

  /** W5 T11 fix round 3 — the PICK-phase deadline readout. `remainingMs()`
   * reads `snapshot.startAt`, which is null until the round ACTIVATES, so the
   * pick countdown can never render in LOBBY/PICKING through it. This reads
   * the snapshot's own `pickDeadlineMs` (the DO's server-domain absolute
   * deadline) through the SAME ClockAnchor — so the seconds readout does not
   * depend on the activation anchor at all. Null while the clock is
   * unanchored or no pick deadline is set. */
  pickDeadlineRemainingMs(): number | null {
    if (this.anchorValue === null || this.snapshot.pickDeadlineMs === null) return null;
    return Math.max(0, this.snapshot.pickDeadlineMs - serverNowMs(this.anchorValue, this.nowMs()));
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
      // W5 T9 (P1-5 R25) — the requestId-correlated audio URL replies: route
      // through the pending map (resolve/reject the matching request). These
      // frames also surface to onMessage so a caller that wants the raw frame
      // still sees it.
      case "upload_intent":
      case "download_url":
      case "audio_url_error":
        this.resolveAudioReply(m);
        this.options.onMessage(m);
        return;
      // P1-3 R32 — audio_verify_error is uploadId-correlated (NOT requestId):
      // it is a recoverable per-upload failure, NOT a fatal connection error.
      // Dispatch to onAudioVerifyError (separate from onFatalError); the
      // pending map is untouched.
      case "audio_verify_error":
        this.options.onAudioVerifyError?.({ uploadId: m.uploadId, message: m.message });
        this.options.onMessage(m);
        return;
      case "opponent_progress":
        this.onOpponentProgress(m);
        return;
      // W5 T14 — the source-aware restore frame (the RESUME path only; a
      // first join never receives it). The page's re-anchor path reads it
      // via `getRestore()` + the `onRestore` option (the input gate is the
      // `ResyncController`'s "aligned" report, not this frame).
      case "restore":
        this.onRestore(m);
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
  /** W5 T16 — the one-shot guard for the sender's own presentation push. */
  private presentationSent = false;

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
      energy: p.energy,
    }));
    const mine = this.myPlayerId ? players.find((p) => p.playerId === this.myPlayerId) : undefined;
    // W5 T11 — carry the 7 match-series fields from the wire snapshot. The
    // room.* fields on the wire are the source of truth (format / pickerSlot /
    // pickDeadlineMs / player1Wins / player2Wins / matchId /
    // clientReadyCount); the snapshot re-serves them verbatim.
    const next: RoomSnapshot = {
      phase: snap.room.phase,
      players,
      mySlot: mine ? mine.slot : null,
      startAt: snap.startAt?.serverTimeMs ?? null,
      deadlineMs: snap.deadlineMs,
      deadlineKind: snap.deadlineKind as DeadlineKind,
      selectionId: snap.room.selectionId,
      selectedPoolId: (snap.room.selectedPoolId as PoolId) || null,
      // W5 T11 — the match-series fields (snapshot.room, verbatim).
      format: snap.room.format,
      pickerSlot: snap.room.pickerSlot,
      pickDeadlineMs: snap.room.pickDeadlineMs,
      player1Wins: snap.room.player1Wins,
      player2Wins: snap.room.player2Wins,
      matchId: snap.room.matchId,
      clientReadyCount: snap.room.clientReadyCount,
      // W5 T12 — the persisted terminal match result (the DO's snapshot
      // `matchResultJson`, a JSON-stringified `match_result` frame).
      matchResult:
        snap.room.matchResultJson !== null && snap.room.matchResultJson !== undefined
          ? (JSON.parse(snap.room.matchResultJson) as RoomSnapshot["matchResult"])
          : null,
      round: snap.round
        ? {
            roundId: snap.round.roundId,
            poolId: snap.round.poolId as PoolId,
            contentHash: snap.round.contentHash,
            roundSeed: snap.round.roundSeed,
          }
        : null,
      revision: snap.revision,
      opponentProgress:
        (snap.room.phase === "PICKING" || snap.room.phase === "PICKING_FINAL") &&
        this.snapshot.selectionId === snap.room.selectionId
          ? this.snapshot.opponentProgress
          : null,
    };
    // Stable identity: a `state` message with the same revision carries the
    // same observable fields (the server bumps revision per mutation).
    if (this.snapshot.revision !== next.revision || this.myPlayerId !== this.lastMyPlayerId) {
      this.lastMyPlayerId = this.myPlayerId;
      this.publish(next);
    }
    this.options.onMessage(m);
  }

  private onOpponentProgress(m: Extract<ServerMessage, { type: "opponent_progress" }>): void {
    // The server relays only to the opponent. Still enforce this invariant at
    // the client boundary so a malformed/stale self frame cannot alter HUD state.
    if (this.snapshot.mySlot === null || (m.slot === "p1" ? 1 : 2) === this.snapshot.mySlot) return;
    this.publish({ ...this.snapshot, opponentProgress: { slot: m.slot, stage: m.stage, pct: m.pct } });
    this.options.onMessage(m);
  }

  private onStateSelf(m: StateSelfMsg): void {
    this.myPlayerId = m.playerId;
    // Persist the server's session token for the next reconnect.
    this.persistResumeToken(m.resumeToken);
    this.onExpectedSeq(m.expectedSeq);
    // W5 T16 (D42): a fresh join has no pinned snapshot yet — push the
    // sender's OWN local rule to the DO so the match-start snapshot carries
    // it (§3.3; the host never writes the opponent's row). A resume that
    // already has a row is left alone: re-pushing would overwrite the
    // pinned copy with a local edit.
    if (!this.presentationSent && this.options.backgroundRule !== undefined) {
      this.setPresentationSettings({ backgroundRule: this.options.backgroundRule });
      this.presentationSent = true;
    }
    this.options.onMessage(m);
  }

  // W5 T14 — the source-aware restore frame. The `restore` field is the LAST
  // resume frame the socket received (a re-join after a terminal round sends
  // NONE — the page's re-anchor path re-reads it on each resume join).
  private restore: RestoreMsg | null = null;

  private onRestore(m: RestoreMsg): void {
    this.restore = m;
    this.options.onRestore?.(m);
  }

  /** The last `restore` frame received (the resume's source-aware slice +
   *  compact checkpoint). `null` when the socket has not seen a resume
   *  join yet (a first join sends no `restore`). */
  getRestore(): RestoreMsg | null {
    return this.restore;
  }

  /** W5 T16 (D42) — MY own background rule (the SENDER's, from the options).
   *  It is NOT a snapshot field: the wire `state_self` carries no rule, and
   *  each player's own pane renders from their OWN rule, so the sender's
   *  local rule is the only one this connection owns. */
  getBackgroundRule(): BackgroundRule | null {
    return this.options.backgroundRule ?? null;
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
        // W5 T21 audit (J3): a `seq_gap` WITHOUT an `expectedSeq` (the schema
        // allows the field to be absent on the error union) is NOT a place to
        // resume — there is no evidence where the sequence stands. HALT the
        // sender (the same terminal path as `seq_conflict`/`stale_seq`): a
        // silent no-op here leaves `inFlightSeq` set, so a later
        // `enqueueEvents` just queues behind the stuck slot and the batch is
        // abandoned with no wire signal.
        if (typeof m.expectedSeq === "number") {
          this.resendAs(m.expectedSeq);
          this.options.onStatus("error");
          return;
        }
        this.halted = true;
        this.inFlightSeq = null;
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
    // W4 T16 flake-fix r8 (2026-12-04, w4-round environmental flake): a round
    // stalled on the LIVE socket (a wedged renderer lets pongs land slower
    // than 8 per 1.5 s) is NO LONGER wiped and re-armed — that wipe loop is
    // what kept w4-round's anchor landing seconds past the DO's `start_at`.
    // Every socket-replacement seam (connect-after-close / onclose / join)
    // already wipes `pongSamples` and resets `syncing`, so a round still
    // `syncing` with `anchorValue` null here is the CURRENT socket's own
    // trickle: preserve its partial samples, top up only the pings still
    // missing (`selectClockAnchor` RTT-sorts and keeps the low half, so
    // mixed-elapsed samples are math-safe), and re-stamp so the next top-up
    // waits another 1.5 s. The SAME round keeps running; its `pendingResolve`
    // (or the 100 s guard) settles it. Fire-and-forget callers get a reject
    // and treat it as "nothing new armed".
    if (this.syncing && this.anchorValue === null && Date.now() - this.lastSyncArmedMs >= 1500) {
      this.lastSyncArmedMs = Date.now();
      this.lastSyncAttemptMs = Date.now();
      for (let i = this.pongSamples.length; i < CLOCK_PING_SAMPLES; i++) {
        this.send({ type: "ping", t: this.nowMs() });
      }
      return Promise.reject(new Error("syncClock: live-socket round in flight — pings topped up, no new round"));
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
   * `maxWaitMs`. No-op when a round is already converging.
   * flake-fix r8: a stalled round on the LIVE socket no longer has its
   * partial samples wiped — it hands off to `syncClock()`, which preserves
   * them and tops up only the missing pings. */
  ensureSyncArmed(maxWaitMs = 1500): void {
    if (this.anchorValue !== null || this.closed) return;
    if (!this.syncing) {
      void this.syncClock().catch(() => {});
      return;
    }
    // In flight: if it has been stalled beyond maxWaitMs, nudge `syncClock()`
    // — the stall branch there preserves the live socket's partial samples
    // (instead of the r5 wipe-and-re-arm that could loop forever on a
    // wedged page) and tops up the missing pings.
    if (Date.now() - this.lastSyncArmedMs >= maxWaitMs) {
      this.syncClock().catch(() => {});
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

  /** W4 — `set_settings` to pick a pool (the legacy pool-only pick). */
  pick(poolId: PoolId): void;
  /** W5 T9 (P1-4 R28) — pick via the UNTRUSTED browser input: the DO resolves
   * `PickSelectionInput` into the canonical Selection using its own trusted
   * state. The `pick` frame is the wire shape (the clientMessageSchema
   * `pick` member wraps the input as `{ type: "pick", selection }`). */
  pick(selection: PickSelectionInput): void;
  pick(a: PoolId | PickSelectionInput): void {
    if (typeof a === "string") {
      // W4 pool-only pick.
      this.send({ type: "set_settings", poolId: a });
      return;
    }
    // W5 T9 — the pick frame carries the untrusted selection input.
    this.send({ type: "pick", selection: a });
  }

  /** W5 T9 (P1-4 R28) — the untrusted pick input: the DO resolves it into the
   * canonical Selection from its own trusted state. (The W4 `pick(poolId)`
   * overload above is the legacy pool-only path; this is the explicit-input
   * form the picker screen uses.) */
  pickSelection(selection: PickSelectionInput): void {
    this.send({ type: "pick", selection });
  }

  /** Toggle ready (host). */
  setReady(): void {
    this.send({ type: "set_settings", poolId: this.snapshot.selectedPoolId ?? "short" });
  }

  // -- W5 T9 — audio transfer lobby actions --------------------------------

  /** `audio_acked` — the single verify trigger (P0-2). Sends the outcome the
   * upload produced (claimedSha256 = the hash of the EXACT bytes on the wire,
   * not a hash of a hash). The DO runs markVerified on this frame. */
  audioAcked(a: UploadOutcome): void {
    this.send({
      type: "audio_acked",
      uploadId: a.uploadId,
      claimedSha256: a.claimedSha256,
      metadata: a.metadata,
    });
  }

  /** `progress` — the opponent's "Player is choosing…" bar (T12's view). */
  progress(stage: "upload" | "download" | "decode", pct: number): void {
    this.send({ type: "progress", stage, pct });
  }

  /** W5 T11 — `set_match_settings` (P1-1 R10): the host's poolId/format
   *  write (host-only on the DO; any other sender is refused there). */
  setMatchSettings(a: { poolId?: PoolId; format?: MatchFormat }): void {
    this.send({
      type: "set_match_settings",
      ...(a.poolId !== undefined ? { poolId: a.poolId } : {}),
      ...(a.format !== undefined ? { format: a.format } : {}),
    });
  }

  /** W5 T16 (D42) — `set_presentation_settings` (P1-1 R10 / P1-2): MY own
   *  presentation rule. The DO writes it to the SENDER's
   *  `players.settings_snapshot_json` row ONLY — the frame carries no slot
   *  field, so neither player can change the OTHER's background. Each pane
   *  renders from its own pinned match-start snapshot (§3.3). */
  setPresentationSettings(a: { backgroundRule?: BackgroundRule }): void {
    this.send({
      type: "set_presentation_settings",
      ...(a.backgroundRule !== undefined ? { backgroundRule: a.backgroundRule } : {}),
    });
  }

  // -- W5 T12 — the match-terminal / lifecycle senders --------------------------------

  /** `forfeit_match` — the G4 arbitration-window trigger (P0-6). The DO sets
   *  `pending_forfeit=1` + arms `forfeit-arbitration-<matchId>-<playerId>`
   *  and RETURNS without finalizing; the window expiry (or the opponent's
   *  timely forfeit) finalizes. */
  forfeitMatch(): void {
    this.send({ type: "forfeit_match" });
  }

  /** `leave_room` — host departure finalizes DIRECTLY (`host_left`, no
   *  arbitration window); a non-host leaves mid-match as a round-level
   *  forfeit (the match continues, slot reserved). */
  leaveRoom(): void {
    this.send({ type: "leave_room" });
  }

  /** `request_rematch` — from MATCH_RESULT only; mints a FRESH matchId +
   *  resets the series (phase → PICKING). A duplicate serves the persisted
   *  match id. */
  requestRematch(): void {
    this.send({ type: "request_rematch" });
  }

  /** `client_ready` with EXPLICIT dual hashes (P0-5 pair invariant). The W4
   * `ready()` derives both hashes from a pool slot; this method is the picker
   * path that already knows the resolved hashes (pool OR upload audio) and
   * sends them as-is — never undefined. */
  clientReady(a: {
    selectionId: string;
    songKey: string;
    beatmapContentHash: string;
    audioContentHash: string;
  }): void {
    this.send({
      type: "client_ready",
      selectionId: a.selectionId,
      songKey: a.songKey,
      beatmapContentHash: a.beatmapContentHash,
      audioContentHash: a.audioContentHash,
    });
  }

  /** P1-5 R25 — `request_upload_intent` → `upload_intent`/`audio_url_error`
   * correlation. Generates a client-side requestId, arms a per-request
   * timeout, and resolves on the matching reply. `timeout` is a client-local
   * outcome (never a DO frame). */
  requestUploadIntent(ext: "mp3" | "webm"): Promise<UploadIntentResult> {
    return new Promise<UploadIntentResult>((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        this.pendingAudioRequests.delete(requestId);
        reject(new AudioUrlError("timeout", `request_upload_intent timed out after ${UPLOAD_INTENT_TIMEOUT_MS} ms`));
      }, UPLOAD_INTENT_TIMEOUT_MS);
      this.pendingAudioRequests.set(requestId, { resolve, reject, timer });
      this.send({ type: "request_upload_intent", requestId, ext });
    });
  }

  /** P1-5 R25 — `request_download_url` → `download_url`/`audio_url_error`
   * correlation. A FRESH signed URL per call (never reuses one). */
  requestDownloadUrl(selectionId: string): Promise<DownloadUrlResult> {
    return new Promise<DownloadUrlResult>((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        this.pendingAudioRequests.delete(requestId);
        reject(new AudioUrlError("timeout", `request_download_url timed out after ${DOWNLOAD_URL_TIMEOUT_MS} ms`));
      }, DOWNLOAD_URL_TIMEOUT_MS);
      this.pendingAudioRequests.set(requestId, { resolve, reject, timer });
      this.send({ type: "request_download_url", requestId, selectionId });
    });
  }

  /** P1-5 R25 — resolve/reject the pending audio request for a matching
   * requestId. Unknown requestId → log + drop (does NOT touch another entry).
   * Late/duplicate (entry already deleted by the timeout) → no-op. */
  private resolveAudioReply(m: ServerMessage): void {
    if (m.type !== "upload_intent" && m.type !== "download_url" && m.type !== "audio_url_error") return;
    const pending = this.pendingAudioRequests.get(m.requestId);
    if (!pending) {
      // P2-2 R28 — unknown/late/duplicate: drop, never remove a foreign entry.
      console.warn(`[room-conn] dropped audio URL reply with unknown requestId ${m.requestId}`);
      return;
    }
    this.pendingAudioRequests.delete(m.requestId);
    clearTimeout(pending.timer);
    if (m.type === "audio_url_error") {
      pending.reject(new AudioUrlError(m.code, m.message));
      return;
    }
    if (m.type === "upload_intent") {
      // The shared schema accepts the legacy frame (no state flags) and the
      // two current, internally consistent branches. A reuse frame carries no
      // signed URL, avoiding an unnecessary bearer download capability.
      const exists = "exists" in m && m.exists === true;
      const signedUrl = "signedUrl" in m ? m.signedUrl : null;
      pending.resolve({
        uploadId: m.uploadId,
        objectKey: m.objectKey,
        signedUrl: signedUrl ?? null,
        expiresAtMs: m.expiresAtMs,
        exists,
        uploadUrlKind: exists ? "reuse" : "upload",
      } satisfies UploadIntentResult);
      return;
    }
    // download_url
    pending.resolve({
      selectionId: m.selectionId,
      signedUrl: m.signedUrl,
      expiresAtMs: m.expiresAtMs,
    } satisfies DownloadUrlResult);
  }

  /** P1-5 R25 — reject EVERY pending audio request exactly once (used on
   * socket closure). Clears all timers + the map. */
  private rejectAllPendingAudio(code: AudioUrlLocalErrorCode, message: string): void {
    for (const [requestId, pending] of this.pendingAudioRequests) {
      clearTimeout(pending.timer);
      this.pendingAudioRequests.delete(requestId);
      pending.reject(new AudioUrlError(code, message));
    }
  }

  /** W5 T13 — `visibility` telemetry frame (client-reported, UNTRUSTED).
   *  `episodeId` is client-minted per hidden→visible cycle; the DO stamps
   *  `server_received_ms` + arms the ABSOLUTE deadline. `hidden:true` fires
   *  immediately on `visibilitychange`→hidden; `hidden:false` on return.
   *  Misses still accrue while hidden — the 20 s is a FORFEIT, not a pause. */
  visibility(episodeId: string, roundId: string, hidden: boolean): void {
    this.send({ type: "visibility", episodeId, roundId, hidden });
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
    // Messages written before the socket is open are QUEUED (not dropped):
    // the picker's `pick` frame can arrive while the socket is still
    // CONNECTING (0); the queue is flushed on the `open` event.
    // After close, frames are still dropped (the wire is dead).
    if (this.ws === null || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) return;
    if (this.ws.readyState === WebSocket.CONNECTING) {
      this.pendingOutbound.push(JSON.stringify(m));
      return;
    }
    this.ws.send(JSON.stringify(m));
  }
}
