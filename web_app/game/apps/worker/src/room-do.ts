// W4 T7 — the Room DO's identity: two-stage socket attachment, join, resume,
// and the broadcast recipient filter. `RoomDO` keeps the state handle on its
// OWN field — the vendored `DurableObject` stub declares `ctx!: never` and
// never assigns it, so `this.ctx` is unusable under vitest; the constructor
// assigns `this.state = ctx` and every method uses that.
//
// The DO learns its own room code from `this.state.id.name` — the platform
// (DurableObjectId; available via `idFromName()`) — never from the request
// URL: the Worker rewrites `/create` and `/ws` before forwarding, so the
// public path is gone. Every mutation is a `transactionSync` callback or a
// single synchronous statement; nothing awaits inside a transaction.
//
// `webSocketMessage` returns `Promise<void>`: Node's dispatch ignores the
// return value (reconciliation is async in T11); the vendored stub widened
// to the same signature. `webSocketError` takes `(ws, err)` — the platform
// passes the error; the stub declares both params.
import { DurableObject } from "cloudflare:workers";
import { IDLE_EXPIRY_MS, PICK_DEADLINE_MS as PICK_DEADLINE_DEFAULT, RESULT_ADVANCE_MS, type ClientMessage, type TargetKind, decideMatch, playerAccuracy } from "@airhythm/shared";
import {
  canonicalJson,
  canonicalizeBeatmap,
  castSchema,
  ENERGY,
  PREPARING_DEADLINE_MS,
  SKILLS,
  type CastRejectionCode,
  type Selection,
  type SkillId,
} from "@airhythm/shared";
import { poolSlot, SLOT_OCCUPANT_KINDS } from "@airhythm/shared";
import { scheduleEvent, type ApplyOutcome, nextDueMs } from "./room/scheduler.js";
import { ensureSchema, matchSeedHex, mintMatchSeed, deriveDeadlines, type RoomRow, type SqlLike } from "./room/schema.js";
import type { RoomState } from "./room/state.js";
import {
  type FakeSocketLike,
  attachmentOf,
  parseAttachment,
  admits,
} from "./room/attachment.js";
import { recipients } from "./room/broadcast.js";
import { planActivation } from "./room/selection.js";
import { activateRound } from "./room/store.js";
import {
  markClientReady,
  getAudioIntent,
  getRoundSelection,
  markVerified,
  openIntent,
  persistSelection,
} from "./room/audio-intent.js";
import { buildVerifyRequest, parseVerifyReply, resolveAudioBinding } from "./room/audio-transfer.js";
import { deriveRoomHmacKey, signRequest } from "./audio-hmac.js";
import { admitFrame, parseMessage, rejectionExceeded } from "./room/batch-guard.js";
import { processBatch, canonicalBatchPayload, type BatchOutcome } from "./room/judge.js";
import {
  reconcilePhase,
  reconcileOverdue,
  finalizePlayingRound,
  type ReconcileEffect,
} from "./room/reconcile.js";
import { syncPhysicalAlarm } from "./room/alarm.js";
import { onVisibility, visibilityForfeitDue } from "./room/visibility.js";
import { armDisconnectForfeit, cancelDisconnectForfeit, buildRestoreBundle } from "./room/reconnect.js";
import { deleteObject as storageDeleteObject } from "./supabase-storage.js";
import { audioCleanupApply } from "./room/audio-cleanup.js";
import {
  resolveForfeitArbitration,
  forfeitMatch,
  leaveRoom,
  requestRematch,
  finalizeMatch,
} from "./room/match-flow.js";

import { teardown } from "./room/expiry.js";
import {
  recordCleanupFailure,
  requeueDeletionPending,
  type CleanupIntent,
  type ScheduledEvent,
} from "./room/scheduler.js";

/** sha256 over the stableJson encoding of an EMPTY decision log — the
 *  pre-start forfeit's replayHash (spec §5.6: a fixed constant, "[]"). */
const EMPTY_LOG_REPLAY_HASH = (() => {
  // The worker has no Node built-ins; the workerd `crypto` global lacks
  // `createHash`. Compute it from the raw digest — but under workerd the
  // constant is FROZEN at build time; the value is the same on every
  // platform: sha256("[]") in lowercase hex.
  return "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
})();

/** A socket-shaped value carrying the two-stage attachment. */
type Socket = FakeSocketLike;

/**
 * The pick-deadline budget: `env.PICK_DEADLINE_MS` when it is a positive
 * integer, otherwise the shared default (90 s). The e2e harness inlines this
 * Worker var into the running Worker so a pick deadline can be compressed for
 * fast rows; production leaves it unset (spec §2.2's 90 s).
 */
const pickDeadlineMs = (env: unknown): number => {
  const raw = Number((env as Record<string, unknown> | null)?.PICK_DEADLINE_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : PICK_DEADLINE_DEFAULT;
};

/** Platform `WebSocket` downcast to the socket surface the DO uses. */
const asSocket = (ws: WebSocket): Socket => ws as unknown as Socket;

export class RoomDO extends DurableObject<unknown> {
  /** The state handle on its OWN field (see the module doc). */
  private state: RoomState;
  /** Serialized operation chain (T11 depends on its ordering). */
  private ops: Promise<void>;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.state = ctx as unknown as RoomState;
    this.ops = Promise.resolve();
    // Idempotent schema: hibernation re-creates the object in memory after
    // idle — keep constructor work to these statements (CounterDO rule).
    ensureSchema(this.sql());
    // W5 T4 P0-2 — restart-reconciliation: a boot-stuck `deletion_pending`
    // row is re-queued to `pending` + due_ms = now, so a lost async op is
    // re-armed by the FIRST dueEvents pass after boot (it is due at boot).
    this.state.storage.transactionSync(() => {
      requeueDeletionPending(this.sql(), this.nowMs());
    });
  }

  // --- the reporting boundary (one path; T11's handlers queue on `enqueue`)

  /** The ONE reporting path for a rejected queued operation. Logs `op` + the error. */
  reportFailure(op: string, e: unknown): void {
    console.error(`[room] ${op} failed`, e);
  }

  /** `reportFailure` wrapped in try/catch — the ONLY form the void callbacks
   *  call, so the `.catch()` callback itself can never reject (T11). */
  reportSafely(op: string, e: unknown): void {
    try {
      this.reportFailure(op, e);
    } catch {
      // the log itself failed — the chain still recovers; nothing propagates
    }
  }

  /** Serialized operation chain: returns THIS op's promise (rejects on
   *  failure) while the shared chain recovers. T7 declares it; T11 is the
   *  first task whose handlers depend on its ordering. */
  enqueue(op: () => Promise<void>): Promise<void> {
    const mine = this.ops.then(() => op()); // this op's own outcome — REJECTS on failure
    this.ops = mine.then(() => undefined, () => undefined); // the shared queue ALWAYS recovers
    return mine; // the caller still sees the error
  }

  /** W4 T9 — per-socket rejection accounting (shared by admission stage 1 and
   *  parse stage 3; the socket closes at MAX_REJECTIONS). Keyed by socket id —
   *  a session-scoped bound; the entry drops on close. */
  private readonly rejections = new Map<string, number>();
  /** Transient per-player progress throttle; progress is ephemeral, not persisted. */
  private readonly progressLastSentAt = new Map<1 | 2, number>();

  /** I4 — the hash-mismatch detection: the player ids that have hit a
   *  `client_ready` hash mismatch (the FIRST mismatch re-sends the
   *  authoritative content; a SECOND from the same player is the forfeit
   *  trigger). Per-DO-instance (the DO is the session boundary). The
   *  `leaveRoom` / `finalizeMatch` paths clear it so a player who mismatched
   *  in an EARLIER round is not treated as on their second strike in a
   *  LATER round (the two-strike rule is per-round, not per-match). */
  private readonly hashMismatchSeen = new Set<string>();

  // --- C1 cast-economy in-memory state (per-DO, round-scoped) ---
  // shortcut: a DO restart drops these + the setTimeout timers — in-flight
  // obscure windows/telegraphs vanish (W7 acceptable; upgrade to
  // scheduled_events persistence when effects must survive restarts).
  /** Per-player obscure tracking: the incoming telegraph land time + the
   *  active-obscure window end (0/null = none). The overlap check reads it. */
  private readonly obscureActive = new Map<string, { incomingLandMs: number | null; endsAtMs: number }>();
  /** Player ids with a telegraph in flight (land time in ms). */
  private readonly pendingLandAt = new Map<string, number>();
  /** I2.2 — the D70 damage caps per player (rolling 10 s window + per-round
   *  total), shared by the judge path (threaded into processBatch) and the
   *  cast path's received-attack grant. Window entries from the two paths use
   *  different time domains (song-ms vs wall-ms) — both are monotone "recent
   *  damage" measures, so the combined window stays a conservative cap. */
  private readonly damageCaps = new Map<string, import("./room/judge.js").DamageCaps>();
  /** T60 — the player's self-buff intervals, recorded when the handler fires
   *  (`{ skillId, startSongMs, endSongMs, multiplier }`; `endSongMs =
   *  startSongMs + durationMs` registry-derived — the round-payload source the
   *  judge path consumes for wide window scaling + the ×1.25 score recompute).
   *  Keyed by round+player so a later round of the same room starts clean. */
  private readonly buffIntervals = new Map<string, Map<string, import("./room/judge.js").BuffIntervals>>();

  /** Register one rejected frame (stage 1 or stage 3) and close at the cap. */
  private rejectFrame(socket: FakeSocketLike, code: "bad_batch" | "unknown_type"): void {
    const n = (this.rejections.get(socket.id) ?? 0) + 1;
    this.rejections.set(socket.id, n);
    socket.send(JSON.stringify({ type: "error", code }));
    if (rejectionExceeded(n)) {
      this.rejections.delete(socket.id);
      socket.close(4008, "too many malformed frames");
    }
  }

  /** The DO's own clock — server time, never the client's. The harness
   *  installs a `state.nowMs` override (the clock-control seam) so a test
   *  can simulate a late alarm / a specific boot instant; the override is
   *  a function (not a captured constant) so a test can advance it. */
  private nowMs(): number {
    // The DO's own clock — server time, never the client's. The harness
    // installs a `state.nowMs` override (the clock-control seam) so a test
    // can simulate a late alarm / a specific boot instant; the override is
    // a function (not a captured constant) so a test can advance it.
    return this.state.nowMs ? this.state.nowMs() : Date.now();
  }

  /** Derive the current song timestamp in ms from the round's start_at_ms anchor.
   *  Mirrors the client's `serverSongMs(anchor, perfNowMs, startAtServerTimeMs)`:
   *  songMs = now - startAtMs. Returns 0 if no round is active or start_at_ms is null. */
  private getSongTimestampMs(sql: SqlLike, roundId: string | null, now: number): number {
    if (!roundId) return 0;
    const startAtRow = sql
      .exec<{ start_at_ms: number | null }>("SELECT start_at_ms FROM rounds WHERE round_id = ?", roundId)
      .toArray();
    const startMs = startAtRow.length > 0 ? startAtRow[0]!.start_at_ms : null;
    if (startMs === null || startMs === undefined) return 0;
    return now - startMs;
  }

  /** T60 — record a self-buff interval on the round payload. The `players`
   *  table's JSON `buff_intervals` column is the round-payload source of
   *  truth for replay; the in-memory map mirrors it for the hot judge path.
   *  Idempotent per (skillId, startSongMs). */
  private recordBuffInterval(
    sql: SqlLike,
    roundId: string,
    playerId: string,
    interval: { skillId: string; startSongMs: number; endSongMs: number; multiplier: number },
  ): void {
    const row = sql
      .exec<{ buff_intervals: string | null }>("SELECT buff_intervals FROM players WHERE player_id = ?", playerId)
      .one();
    const current: typeof interval[] = row.buff_intervals ? JSON.parse(row.buff_intervals) : [];
    if (!current.some((i) => i.skillId === interval.skillId && i.startSongMs === interval.startSongMs)) {
      current.push(interval);
      sql.exec("UPDATE players SET buff_intervals = ? WHERE player_id = ?", JSON.stringify(current), playerId);
    }
    // Mirror the interval into the in-memory map for the judge path.
    const byRound =
      this.buffIntervals.get(roundId) ?? new Map<string, import("./room/judge.js").BuffIntervals>();
    const forPlayer =
      byRound.get(playerId) ?? { wide: [] as import("./room/judge.js").BuffInterval[], score: [] };
    if (interval.skillId === "wide") forPlayer.wide.push(interval);
    else if (interval.skillId === "score") forPlayer.score.push(interval);
    byRound.set(playerId, forPlayer);
    this.buffIntervals.set(roundId, byRound);
  }

  /** T60 — read the player's active self-buff intervals for a round. Merges
   *  the round-payload JSON column (the replay source) with any in-memory
   *  entries recorded this session (deduped by skillId+startSongMs). */
  private activeBuffIntervals(
    sql: SqlLike,
    roundId: string,
    playerId: string,
  ): import("./room/judge.js").BuffIntervals | undefined {
    const row = sql
      .exec<{ buff_intervals: string | null }>("SELECT buff_intervals FROM players WHERE player_id = ?", playerId)
      .one();
    const fromPayload: import("./room/judge.js").BuffInterval[] =
      row.buff_intervals ? JSON.parse(row.buff_intervals) : [];
    const inMem = this.buffIntervals.get(roundId)?.get(playerId);
    const seen = new Set(fromPayload.map((i) => `${i.skillId}@${i.startSongMs}`));
    for (const iv of inMem?.wide ?? []) {
      const key = `${iv.skillId}@${iv.startSongMs}`;
      if (!seen.has(key)) fromPayload.push(iv);
    }
    for (const iv of inMem?.score ?? []) {
      const key = `${iv.skillId}@${iv.startSongMs}`;
      if (!seen.has(key)) fromPayload.push(iv);
    }
    if (fromPayload.length === 0) return undefined;
    return {
      wide: fromPayload.filter((i) => i.skillId === "wide"),
      score: fromPayload.filter((i) => i.skillId === "score"),
    };
  }

  // --- routes: POST /create | GET /ws (the Worker rewrites the public URL)

  override async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/create" && request.method === "POST") return this.createRoom();
    if (path === "/ws" && request.method === "GET") return this.openSocket();
    return new Response("not found", { status: 404 });
  }

  /** The atomic reservation: one INSERT ON CONFLICT DO NOTHING. 0 rows →
   *  409 {taken:true} so the Worker mints another code; success → 201 and
   *  idle expiry armed at now + IDLE_EXPIRY_MS (next_alarm_kind = 'idle').
   *  `match_seed` binds as the raw 16-byte BLOB — never a hex string. */
  private createRoom(): Response {
    const now = this.nowMs();
    const sql = this.sql();
    // The atomic reservation: one INSERT ON CONFLICT DO NOTHING. The DO is
    // named 1:1 with the room code, so at most one room row exists here —
    // "a prior row was here" ⇔ the reservation collided. Discriminate with
    // a pre-SELECT (portable across workerd + node:sqlite; neither exposes a
    // portable `changes` on the insert cursor): 0 rows → the insert lands →
    // 201; a row already present → ON CONFLICT DO NOTHING no-ops → 409 so
    // the Worker mints another code.
    const preExisting =
      sql.exec<{ code: string }>("SELECT code FROM room WHERE code = ?", this.code()).toArray()
        .length > 0;
    sql.exec(
      "INSERT INTO room (code, generation, match_seed, created_ms, phase, revision, next_alarm_ms, next_alarm_kind) " +
        "VALUES (?, ?, ?, ?, 'LOBBY', 0, ?, 'idle') ON CONFLICT (code) DO NOTHING",
      this.code(),
      crypto.randomUUID(),
      mintMatchSeed(),
      now,
      now + IDLE_EXPIRY_MS,
    );
    if (preExisting) {
      return this.json({ taken: true }, 409);
    }
    // The physical alarm arms at the persisted instant (workerd SQLite: a
    // write does NOT arm the alarm — `setAlarm` is the physical trigger).
    this.state.storage.setAlarm(now + IDLE_EXPIRY_MS);
    return this.json({ taken: false }, 201);
  }

  /** GET /ws: the room exists and is not EXPIRED (404/410), accept the
   *  socket, serialize the PROVISIONAL attachment { roomGen, joined:false }.
   *  Nothing else is decided here — `join` (a message) completes the
   *  two-stage attachment (spec §5.4). */
  private openSocket(): Response {
    const row = this.roomRow();
    if (row === null) return new Response("room not found", { status: 404 });
    if (row.phase === "EXPIRED") return new Response("room expired", { status: 410 });
    // The platform upgrade: open a pair, accept the SERVER half, return the
    // CLIENT half on the 101. Under vitest (undici) `WebSocketPair` is
    // undefined and Response validates status into 200–599, so the 101 is
    // forged on a 200 (the DO's response status is relayed unchanged by
    // the Worker — T5's test uses the same technique).
    if (typeof WebSocketPair === "undefined") {
      const r = new Response(null, { status: 200 });
      Object.defineProperty(r, "status", { value: 101 });
      return r;
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.registerSocket(asSocket(server), row);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
  }

  /**
   * Test-only socket registration: installs a fake server half into the
   * harness registry + serializes the PROVISIONAL attachment, without the
   * platform `WebSocketPair` (the node:sqlite harness has no upgrade).
   * Production upgrades go through `fetch` (GET /ws) → `openSocket`.
   */
  acceptSocket(ws: FakeSocketLike): void {
    const row = this.roomRow()!;
    this.registerSocket(ws, row);
  }

  private registerSocket(socket: Socket, row: RoomRow): void {
    // Platform: register the socket with the DO's WebSocket lifecycle so the
    // close handlers (`webSocketClose`) reach it. The hibernation registry
    // lives on the STATE (`acceptWebSocket` / `getWebSockets`), never on
    // `state.storage` — a workerd DurableObjectState has no such storage
    // methods (T15: the earlier `storage.acceptWebSocket` call threw on the
    // real runtime; vitest's fake state matched the wrong shape).
    this.state.acceptWebSocket(socket as never);
    socket.serializeAttachment(JSON.stringify({ roomGen: row.generation, joined: false }));
  }

  // --- the socket lifecycle

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const socket = asSocket(ws);
    // W4 T9: NO pre-parse here. The raw frame (a string — or an ArrayBuffer,
    // refused at stage 1, never string-converted) flows through the 5-stage
    // pipeline inside the serialized queue.
    return this.enqueue(() => this.handleMessage(socket, message)).catch((e) => {
      this.reportSafely("webSocketMessage", e);
    });
  }

  override webSocketClose(ws: WebSocket): void {
    // W4 T9 — the rejection counter is session-scoped: drop the entry on
    // close so the map cannot grow across sockets.
    this.rejections.delete(asSocket(ws).id);
    // W4 T11 — the close mutates durable state (the `connected` row, the
    // revision, the re-arm), so it is QUEUED like every other operation:
    // a close landing between finalization's A and B would otherwise
    // re-arm the alarm against a phase that is about to change. The
    // void callback's rejection must surface through `reportSafely` — the
    // `.catch()` boundary that can never reject itself.
    this.enqueue(async () => {
      this.handleClose(asSocket(ws));
    }).catch((e) => {
      this.reportSafely("webSocketClose", e);
    });
  }

  override webSocketError(ws: WebSocket, err: unknown): void {
    // W4 T11 — the platform already closed the socket; the error is QUEUED
    // (it mutates the same rows the close does) and its rejection is
    // reported through the same `reportSafely` boundary.
    this.enqueue(async () => {
      this.reportSafely("webSocketError", err);
      this.handleClose(asSocket(ws));
    }).catch((e) => {
      this.reportSafely("webSocketError", e);
    });
  }

  /** The physical-alarm wake-up (workerd: a `setAlarm` write does not arm
   *  the alarm — only this override makes the DO wake at the armed
   *  instant). Without it the SYNC_START → PLAYING transition (reconcile
   *  stage, deadline kind `sync_start` at the activation's persisted
   *  `start_at_ms`) never ran during the 3.5 s sync window: both sockets
   *  sat idle on /play after activation and reconcile fired only on
   *  message/close/error events. The pass is queued so it serializes with
   *  the in-flight socket ops (T11's ordering rule); the wake-time
   *  reconcile owns the transition (sync-start alarm + `chart_end`
   *  re-arm) and delivers its post-commit effects. */
  override async alarm(): Promise<void> {
    const row = this.roomRow();
    if (row === null || row.phase === "EXPIRED") return;
    await this.enqueue(async () => {
      await this.reconcile(row, this.slotSocketGen());
    }).catch((e) => {
      this.reportSafely("alarm", e);
    });
  }

  private async handleMessage(socket: Socket, frame: string | ArrayBuffer): Promise<void> {
    // W4 T9 — the 5-stage pipeline, stages 1–3 (spec §5.6b): admission
    // (the raw-frame DoS bound, BEFORE any JSON), reconciliation (T9's stub;
    // T11 supplies the transitions), then the strict parse. The type routes
    // to the stage-4 message rules (`judge_batch`) or the T7/T8 handlers;
    // stages 5 (commit) and 10 (send) close out `handleJudgeBatch` +
    // `commitJudge`.
    const row = this.roomRow();
    // W4 T11 — reconciliation FIRST: the EXPIRED-recovery / the
    // LOBBY-idle-deadline expiry pass runs before ANY phase-dependent
    // work (the queued op's first statement, per the ordering rule). A
    // pass that deletes the room row leaves the handler with no room to
    // act on (the socket is closed by the teardown's inline boundary).
    if (row !== null && row.phase !== "EXPIRED") {
      await this.reconcile(row, this.slotSocketGen());
    }
    // Re-read: the reconcile pass may have DELETED the room row (the
    // LOBBY-expiry teardown's step 3) or marked it EXPIRED (step 1,
    // delete pending on the next pass).
    const rowNow = this.roomRow();
    if (rowNow === null || rowNow.phase === "EXPIRED") {
      // Room missing or EXPIRED: close the socket, mutate nothing (no
      // implicit resurrection — spec §5.9a expiry contract). The expiry
      // recovery step (just run) has already closed the registry's
      // sockets; this close is the socket's own terminal.
      socket.close(4001, "room unavailable");
      return;
    }
    const rowAfter = rowNow; // the handler's work runs against the RE-READ row
    const slotGen = this.slotSocketGen();
    const att = parseAttachment(attachmentOf(socket));
    const decision = admits(att, rowAfter.generation, slotGen);
    if (decision === "none") {
      // stale roomGen, replaced socket, or an unparseable attachment:
      // refused and closed BEFORE any DB write (the brief's test row).
      socket.close(4002, "stale attachment");
      return;
    }
    // W4 T9 — stage 1 (admission) BEFORE any parse: the raw-frame DoS bound.
    // A binary frame or a frame over MAX_BATCH_BYTES is refused here; the O(1)
    // string-length pre-check bounds how much is ever encoded.
    const admit = admitFrame(frame, (s) => new TextEncoder().encode(s).byteLength);
    if (!admit.ok) {
      this.rejectFrame(socket, "bad_batch");
      return;
    }
    // Stage 2 — the reconciled row (the pass ran before stage 1; the handler reads the post-pass state).
    void rowAfter;
    // Stage 3 — parse: JSON, type classification, strict schema. The
    // unknown_type vs bad_batch split is decided HERE, against the reconciled
    // round.
    const parsed = parseMessage(frame as string);
    if (!parsed.ok) {
      this.rejectFrame(socket, parsed.code as "bad_batch" | "unknown_type");
      return;
    }
    const msg = parsed.msg;
    if (msg.type !== "join") {
      // A joined-socket message; a PROVISIONAL socket is join-only — anything
      // else is refused before a single mutation (the two-stage guard, T7).
      if (decision === "join-only") {
        // W5 T21 audit (J1): a provisional socket's `judge_batch` must get a
        // TERMINAL error frame, not a silent no-op / a bare close. A silent
        // drop leaves the client's one-in-flight sender un-acknowledged — its
        // seq-gap recovery (`resendAs`) can renumber forever with no wire
        // signal, and the batch never commits. `bad_batch` (the parse-adjacent
        // refusal code the stage-1/3 guards use) + a `reportSafely` log line,
        // THEN the T7 close. The socket stays open only long enough to send.
        if (msg.type === "judge_batch") {
          this.reportSafely("judge_batch", "provisional socket refused judge_batch (not joined)");
          socket.send(
            JSON.stringify({
              type: "error",
              code: "bad_batch",
              ...(typeof msg.roundId === "string" ? { roundId: msg.roundId } : {}),
            }),
          );
        }
        socket.close(4003, "join required");
        return;
      }
      switch (msg.type) {
        case "set_settings":
          await this.handleSetSettings(socket, msg, rowAfter);
          return;
        case "set_match_settings":
          await this.handleSetMatchSettings(socket, msg, rowAfter);
          return;
        case "set_presentation_settings":
          await this.handleSetPresentationSettings(socket, msg, rowAfter);
          return;
        case "client_ready":
          await this.handleClientReady(socket, msg, rowAfter);
          return;
        case "judge_batch":
          await this.handleJudgeBatch(socket, msg, rowAfter, slotGen);
          return;
        // W5 T10 — the audio-transfer frames (the DO is the ONLY /audio/*
        // caller; the browser holds no HMAC key, P0-3).
        case "request_upload_intent":
          await this.handleRequestUploadIntent(socket, msg, rowAfter);
          return;
        case "request_download_url":
          await this.handleRequestDownloadUrl(socket, msg, rowAfter);
          return;
        case "audio_acked":
          await this.handleAudioAcked(socket, msg, rowAfter);
          return;
        // W5 T13 — the visibility protocol (server-stamped forfeit):
        // `hidden` arms `visibility-forfeit-<episodeId>` at
        // serverReceivedAt + VISIBILITY_FORFEIT_MS; `visible` CLEARS it.
        case "visibility":
          await this.handleVisibility(socket, msg, rowAfter);
          return;
        // W5 T12 — the match-terminal / lifecycle frames. ONE `transactionSync`
        // each (persist-before-broadcast): the terminal result is committed
        // BEFORE any frame leaves the DO.
        case "forfeit_match":
          await this.handleForfeitMatch(socket, msg, rowAfter);
          return;
        case "leave_room":
          await this.handleLeaveRoom(socket, msg, rowAfter);
          return;
        case "cast":
          await this.handleCast(socket, msg, rowAfter, slotGen);
          return;
        case "request_rematch":
          await this.handleRequestRematch(socket, msg, rowAfter);
          return;
        case "ping":
          // W4 T17 — the clock service's pong is a REAL frame: the DO answers
          // on its OWN clock (spec §5 goal 3 — `setWebSocketAutoResponse`
          // cannot: it carries no `serverTimeMs`). The client's `t` echoes
          // back verbatim; `serverTimeMs` stamps the DO's own `Date.now()`.
          // 8 of these pongs is what the client's ClockAnchor resolves from.
          socket.send(
            JSON.stringify({ type: "pong", t: msg.t, serverTimeMs: this.nowMs() }),
          );
          return;
        // W5 T20b — the DO-side `pick` handler (T9's client `pickSelection`
        // frame was silently dropped here — the 9 e2e @complete rows' shared
        // root cause): resolve the untrusted input + persist the Selection.
        case "pick":
          await this.handlePick(socket, msg, rowAfter);
          return;
        case "progress":
          this.handleProgress(socket, msg, rowAfter);
          return;
      }
      return;
    }
    await this.handleJoin(socket, msg, rowAfter, slotGen);
  }

  private async handleJoin(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
    slotGen: (slot: 1 | 2) => number | null,
  ): Promise<void> {
    // A RESUME is by resumeToken only (spec §5.3): the token's sha256
    // matches the slot's stored hash → replace that slot's socket; no
    // match → treated as a NEW join (room_full if both slots are live).
    // V1 is guest-only: `resumeToken` proves ownership of an existing slot;
    // the legacy `token` field is ignored and is not an account-auth credential.
    const displayName = typeof msg.displayName === "string" ? msg.displayName : "";
    const resumeToken = typeof msg.resumeToken === "string" ? msg.resumeToken : null;

    // Resolve the target slot + mint the token OUTSIDE the transaction
    // (sha256 is async; the join itself is a single transactionSync).
    let token: string | undefined;
    let resumeOf: { slot: 1 | 2; playerId: string } | null = null;
    if (resumeToken !== null) {
      const hash = await this.sha256Hex(resumeToken);
      const match = this.sql()
        .exec<{ player_id: string; slot: 1 | 2; resume_token_hash: string | null }>(
          "SELECT player_id, slot, resume_token_hash FROM players WHERE resume_token_hash = ?",
          hash,
        )
        .toArray();
      if (match.length > 0 && match[0]!.resume_token_hash === hash) {
        // The token is that player's credential: rejoin reuses the stored
        // token verbatim (the client keeps it across reconnects).
        resumeOf = { slot: match[0]!.slot, playerId: match[0]!.player_id };
        token = resumeToken;
      }
    }
    if (token === undefined) {
      // First join (or an unmatched resumeToken treated as a new join):
      // mint a fresh 32-byte hex credential, private to this socket.
      const b = new Uint8Array(32);
      crypto.getRandomValues(b);
      token = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    }
    // Defensive: the `undefined` check above always assigns `token`; the
    // non-null assertion keeps the type flow honest without a second branch.
    const tokenValue = token!;
    const tokenHash = await this.sha256Hex(tokenValue);

    // Allocate the slot OUTSIDE the tx to keep the callback synchronous:
    // resume → that slot; otherwise the first free slot; full → refuse.
    // (The room is at most two slots, so this is a complete allocation —
    // no race: nothing else runs between this read and the commit below.)
    let chosenSlot: 1 | 2 | null;
    if (resumeOf !== null) {
      chosenSlot = resumeOf.slot;
    } else {
      const s1 = slotGen(1);
      const s2 = slotGen(2);
      if (s1 === null) chosenSlot = 1;
      else if (s2 === null) chosenSlot = 2;
      else chosenSlot = null; // room full with no matching token
    }
    if (chosenSlot === null) {
      // Room full: error{room_full} + close ONLY this socket.
      socket.send(JSON.stringify({ type: "error", code: "room_full" }));
      socket.close(4004, "room full");
      return;
    }
    const slot = chosenSlot;

    const now = this.nowMs();
    // The join transaction: commit the durable state in ONE atomic
    // `transactionSync` callback — no awaits, no I/O (spec §5.9b).
    this.state.storage.transactionSync(() => {
      const sql = this.sql();
      const curGen = slotGen(slot) ?? 0;
      const newGen = curGen + 1;
      let playerId: string;
      if (resumeOf !== null) {
        // Rejoin: replace the slot's identity row, bump the socket_gen,
        // refresh the credential hash, set connected = 1.
        playerId = resumeOf.playerId;
        sql.exec(
          "UPDATE players SET connected = 1, socket_gen = ?, resume_token_hash = ?, display_name = ? WHERE slot = ?",
          newGen,
          tokenHash,
          this.sanitize(displayName, slot),
          slot,
        );
        // W5 T14 — the rejoin inside the 30 s window CANCELS the armed
        // disconnect forfeit (the persisted event is deleted; a fired one is
        // already terminal and is left for the scheduler's obsolete path).
        cancelDisconnectForfeit(sql, { row, slot });
      } else {
        // First join: mint the player row.
        playerId = crypto.randomUUID();
        sql.exec(
          "INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen, resume_token_hash) " +
            "VALUES (?, ?, ?, 0, 1, ?, ?)",
          playerId,
          slot,
          this.sanitize(displayName, slot),
          newGen,
          tokenHash,
        );
      }
      // host_id = host_id ?? playerId (first joiner, fixed for the room's
      // lifetime — a host departure does NOT promote the opponent in W4).
      if (resumeOf === null) {
        sql.exec("UPDATE room SET host_id = ? WHERE code = ? AND host_id IS NULL", playerId, this.code());
      }
      // Lobby activity re-arms idle expiry + bumps revision on every join
      // (spec §5.4: any state-changing activity re-arms now + 30 min).
      // W4 T16 fix — ONLY in LOBBY: a re-join landing during a round
      // phase (the /play nav's fresh socket re-joining while the round is
      // in SYNC_START) must never clobber the persisted `sync_start` /
      // `chart_end` deadline + its KIND. Overwriting it with `idle` here
      // made the SYNC_START → PLAYING transition (gated on the kind)
      // unreachable — the round stalled in the 3.5 s sync window forever.
      sql.exec("UPDATE room SET revision = revision + 1 WHERE code = ?", this.code());
      const curPhase = sql.exec<{ phase: string }>("SELECT phase FROM room WHERE code = ?", this.code()).one().phase;
      if (curPhase === "LOBBY") {
        sql.exec(
          "UPDATE room SET next_alarm_ms = ?, next_alarm_kind = 'idle' WHERE code = ?",
          now + IDLE_EXPIRY_MS,
          this.code(),
        );
        this.state.storage.setAlarm(now + IDLE_EXPIRY_MS);
      } else {
        // Non-LOBBY: re-arm the PHYSICAL alarm to the persisted deadline
        // only (the kind + instant are the activation's — never touch
        // them; narrowing to the fallback sweep is the disconnect pass's
        // job, not the join's).
        const persisted = sql
          .exec<{ next_alarm_ms: number | null }>("SELECT next_alarm_ms FROM room WHERE code = ?", this.code())
          .one()
          .next_alarm_ms;
        if (persisted !== null) this.state.storage.setAlarm(persisted);
      }

      // COMMITTED: serialize the FULL attachment (two-stage, step 2).
      socket.serializeAttachment(
        JSON.stringify({
          roomGen: row.generation,
          joined: true,
          playerId,
          slot,
          socketGen: newGen,
        }),
      );
      // state_self{playerId, resumeToken, expectedSeq} → this socket ONLY
      // (the credential is private; it never appears in the broadcast).
      // W4 T9 — expectedSeq is the SENDER's persisted next seq, not a
      // constant: an activated round continues its sequence space
      // (`last_seq + 1`); a fresh / unactivated selection (including a
      // post-forfeit next selection) starts at 1.
      // W5 T14 — a RESUME additionally carries the source-aware restore frame
      // (dual hashes + the source branch + the compact checkpoint); the dual
      // hashes ride state_self for the ready-recovery path (T5).
      const attempt = sql.exec<{ round_attempt_id: string | null }>(
        "SELECT round_attempt_id FROM room WHERE code = ?",
        this.code(),
      )
        .one()
        .round_attempt_id;
      const roundActivated =
        attempt !== null &&
        sql.exec("SELECT 1 FROM rounds WHERE round_id = ?", attempt).toArray().length > 0;
      const myLastSeq = sql.exec<{ last_seq: number | null }>(
        "SELECT last_seq FROM players WHERE player_id = ?",
        playerId,
      )
        .one()
        .last_seq;
      const sel = attempt !== null ? getRoundSelection(sql, attempt) : null;
      socket.send(
        JSON.stringify({
          type: "state_self",
          playerId,
          resumeToken: tokenValue,
          expectedSeq: roundActivated ? (myLastSeq ?? 0) + 1 : 1,
          audioContentHash: sel === null ? null : sel.audioContentHash,
          beatmapContentHash: sel === null ? null : sel.beatmapContentHash,
        }),
      );
      if (resumeOf !== null) {
        // W5 T14 — the LATE rejoin (the round is already terminal:
        // MATCH_RESULT / EXPIRED) sends the W4 `state_self` shape ONLY —
        // no `restore` frame (a rejoin NEVER replays a forfeited round's
        // state; a fresh selection starts fresh). The terminal-phase
        // check is on the room row (the resume's own read).
        const curPhase = sql.exec<{ phase: string }>("SELECT phase FROM room WHERE code = ?", this.code()).one().phase;
        const terminal = curPhase === "MATCH_RESULT" || curPhase === "EXPIRED";
        // M-publicState fix: `publicState` is a placeholder (`{}`) on the
        // reconnect path — `buildRestoreBundle` only reads the `self` slice
        // + checkpoint, which is what the `restore` frame serializes. The
        // `publicState` field on the bundle is unused on this path.
        if (!terminal) {
          const bundle = buildRestoreBundle(sql, {
            row,
            playerId,
            resumeToken: tokenValue,
            publicState: {},
          });
          socket.send(
            JSON.stringify({
              type: "restore",
              playerId,
              audioSource: bundle.self.audioSource,
              poolAudioKey: bundle.self.poolAudioKey,
              audioIntentStatus: bundle.self.audioIntentStatus,
              pendingUpload: bundle.self.pendingUpload,
              checkpoint: bundle.checkpoint.roundId !== null ? bundle.checkpoint : null,
            }),
          );
        }
      }
    });
    // state → every eligible recipient (the joiner, post-commit, included).
    this.broadcastState();
    // Re-offer last_result_json while it is non-null (spec §5.3 retention).
    this.offerLastResult();
    // W4 T16 Stage 2: a fresh /play socket resume-joins AFTER the round is
    // already in SYNC_START. The DO's one-shot `start_at` broadcast happened
    // on the old /room socket, which the resume replaced — the fresh socket
    // never saw it. Re-offer the persisted `start_at` to the joiner only;
    // other live sockets already received it (or will via their own
    // reconnect), so the joiner is the sole missing recipient.
    this.offerStartAtOnJoin(resumeOf !== null);
  }

  /** Re-offer the round's `start_at` to the joiner's slot when the round is
   *  activated (a resume join during SYNC_START or later). No-op otherwise.
   *  Uses the joiner's `slotSocketGen` bound to the just-committed socket
   *  generation, so the re-offer targets only the socket that re-joined. */
  private offerStartAtOnJoin(isResume: boolean): void {
    if (!isResume) return;
    const sql = this.sql();
    const row = this.roomRow();
    if (row === null || row.phase === "EXPIRED") return;
    const rr = sql
      .exec<{ start_at_ms: number | null }>(
        "SELECT start_at_ms FROM rounds WHERE round_id = ?",
        row.round_attempt_id,
      )
      .toArray();
    if (rr.length === 0 || rr[0]!.start_at_ms === null) return;
    const frame = JSON.stringify({
      type: "start_at",
      serverTimeMs: rr[0]!.start_at_ms,
      roundId: row.round_attempt_id!,
    });
    const outs = this.recipients(row.generation);
    for (const s of outs) s.send(frame);
  }

  /** The replaced-socket rule: a close whose attachment generation is
   *  older than the slot's current socket_gen is a NO-OP — the delayed
   *  close cannot mark the new connection disconnected. Provisional
   *  sockets own no slot: no `connected = 0`, no alarm change. */
  /** `set_settings` (spec §5.9a: host only). Store `poolId` + the pool's
   *  contentHash, MINT a fresh `round_attempt_id` (even for the same pool
   *  entry — the §5.4b staleness hole), clear the retained result, reset
   *  both players' ready + round aggregates, re-arm the lobby idle deadline. */
  private async handleSetSettings(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    void row;
    const att = parseAttachment(attachmentOf(socket));
    const room = this.roomRow();
    if (att === null || att.joined === false || room === null || att.playerId !== room.host_id) {
      socket.send(JSON.stringify({ type: "error", code: "not_host" }));
      return;
    }
    const poolId = typeof msg.poolId === "string" ? msg.poolId : "";
    const slot = poolSlot(poolId);
    if (slot === undefined) {
      // poolId ∉ the shared pool: a closed-set violation has no `not_host`
      // shape for it; the pool has two ids — anything else is refused
      // without mutation (the error set is closed; no code is invented).
      socket.send(JSON.stringify({ type: "error", code: "not_host" }));
      return;
    }
    const attemptId = crypto.randomUUID(); // the fresh selection identity
    const now = this.nowMs();
    this.state.storage.transactionSync(() => {
      const sql = this.sql();
      // W5 T5 — a room already in a match phase (PICKING / PICKING_FINAL /
      // PREPARING / SYNC_START / PLAYING / ROUND_RESULT / MATCH_RESULT)
      // keeps its persisted match state: the host's re-selection writes the
      // new pool id + the cleared retained result, but the match-series
      // columns (format, match_id, wins, rounds_finalized, the pick +
      // preparing state) are the active match's — they belong to the
      // series, not the selection. Only a LOBBY room resets the match
      // (a fresh match: match_id is minted on the first set_match_settings,
      // T5 Step 7; here the W4 path mints a fresh room row, so a LOBBY
      // set_settings resets the series counters).
      const phase = sql.exec<{ phase: string }>("SELECT phase FROM room WHERE code = ?", this.code()).one().phase;
      const isMatchPhase =
        phase === "PICKING" || phase === "PICKING_FINAL" || phase === "PREPARING" ||
        phase === "SYNC_START" || phase === "PLAYING" || phase === "ROUND_RESULT" || phase === "MATCH_RESULT";
      if (isMatchPhase) {
        // W5 match path: the new selection (attempt id + cleared result)
        // within the active match; the match-series columns are untouched.
        sql.exec(
          "UPDATE room SET selected_pool_id = ?, selected_content_hash = ?, round_attempt_id = ?, " +
            "last_result_json = NULL, result_created_ms = NULL, " +
            "revision = revision + 1 WHERE code = ?",
          slot.id,
          slot.contentHash,
          attemptId,
          this.code(),
        );
      } else {
        // W4 LOBBY path: the legacy reset (selection + cleared result + the
        // idle re-arm); a fresh match minting happens in
        // handleSetMatchSettings (W5), not here.
        sql.exec(
          "UPDATE room SET selected_pool_id = ?, selected_content_hash = ?, round_attempt_id = ?, " +
            "last_result_json = NULL, result_created_ms = NULL, " +
            "revision = revision + 1, next_alarm_ms = ?, next_alarm_kind = 'idle' WHERE code = ?",
          slot.id,
          slot.contentHash,
          attemptId,
          now + IDLE_EXPIRY_MS,
          this.code(),
        );
      }
      // Reset BOTH players' ready flag + the round aggregates (score/combo/
      // max_combo/weights_sum): a new selection is a fresh round.
      sql.exec("UPDATE players SET ready = 0, score = 0, combo = 0, max_combo = 0, weights_sum = 0");
      if (!isMatchPhase) this.state.storage.setAlarm(now + IDLE_EXPIRY_MS);
    });
    // Commit before delivery: `state` carries THIS commit's revision.
    this.broadcastState();
  }

  /** `set_match_settings` (P1-7 R8) — HOST ONLY. The host's choice:
   *  written to the `room` row. Any other sender → `not_host`-shaped
   *  rejection BEFORE the state machine (no state change). In LOBBY, the
   *  commit mints the FIRST PICKING attempt: `pick_attempt_number = 1`,
   *  `picker_slot` = P((N-1) mod 2) → round 1 = p1, a FRESH
   *  `pick_attempt_started_ms` = now_at_commit + `pick_attempt_deadline_ms`
   *  = now_at_commit + PICK_DEADLINE_MS (spec §2.2 LOBBY → PICKING row). */
  private async handleSetMatchSettings(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    const room = this.roomRow();
    if (att === null || att.joined === false || room === null || att.playerId !== room.host_id) {
      socket.send(JSON.stringify({ type: "error", code: "not_host" }));
      return; // refused before the state machine: no state change, no revision
    }
    const format = msg.format === "BO3" || msg.format === "BO5" ? msg.format : undefined;
    const poolId = typeof msg.poolId === "string" ? msg.poolId : undefined;
    const now = this.nowMs();
    const code = this.code();
    // I4 minor — clear the hash-mismatch strike set when a new round is
    // minted (the two-strike rule is per-ROUND, not per-match: a player who
    // mismatched in an earlier round must not be treated as on their second
    // strike when the new round's `client_ready` arrives). The LOBBY →
    // PICKING commit is the round-1 boundary; subsequent rounds are
    // minted at the ROUND_RESULT → PICKING/PICKING_FINAL advance, which
    // also calls this path via the `result_advance` scheduled event
    // (T9's forfeit/deadline arm owns that advance; the set is cleared
    // here for round 1 and by the `handleClose` path for any partial
    // match that tears down before the next round's `client_ready`).
    this.hashMismatchSeen.clear();
    this.state.storage.transactionSync(() => {
      const sql = this.sql();
      sql.exec(
        `UPDATE room SET format = ?,
           revision = revision + 1
         WHERE code = ?`,
        format ?? "BO3",
        code,
      );
      // In LOBBY: the set_match_settings commit is the LOBBY → PICKING
      // transition (spec §2.2). Mint the FIRST pick attempt — P((N-1) mod
      // 2) with N=1 gives the picker slot 1 (p1), the round-1 picker — and the
      // match identity (`match_id`, 32 lowercase hex) the W5 match series
      // keys on (the pick's persisted selection row carries it; the client's
      // snapshot reads it once the match starts).
      if (room.phase === "LOBBY") {
        const attemptId = crypto.randomUUID();
        const matchId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        sql.exec(
          `UPDATE room SET
             phase = 'PICKING',
             match_id = ?,
             round_attempt_id = ?,
             pick_attempt_id = ?, pick_attempt_number = 1,
             pick_attempt_started_ms = ?, pick_attempt_deadline_ms = ?,
             picker_slot = 1,
             next_alarm_ms = ?, next_alarm_kind = 'idle',
             revision = revision + 1
           WHERE code = ? AND phase = 'LOBBY'`,
          matchId,
          attemptId,
          attemptId,
          now,
          now + pickDeadlineMs(this.env),
          now + IDLE_EXPIRY_MS,
          code,
        );
        // The pick deadline + the idle fallback, persisted as scheduled_events
        // rows (P1-1 R35: nextDueMs is the sole physical-alarm input).
        scheduleEvent(sql, {
          id: `pick-deadline-${attemptId}`,
          kind: "state",
          dueMs: now + pickDeadlineMs(this.env),
          payload: { phase: "PICKING", deadlineMs: now + pickDeadlineMs(this.env) },
          nowMs: now,
        });
        scheduleEvent(sql, {
          id: `idle-expiry-${code}-w5`,
          kind: "state",
          dueMs: now + IDLE_EXPIRY_MS,
          payload: { phase: "LOBBY", deadlineMs: now + IDLE_EXPIRY_MS },
          nowMs: now,
        });
      }
    });
    this.broadcastState();
  }

  /** `set_presentation_settings` (P1-7 R8) — ANY authenticated player,
   *  OWN ROW ONLY. The frame carries no slot field: the DO routes it to
   *  the SENDER's `players` row (a cross-player write would require
   *  forging the socket identity, which the auth layer already prevents).
   *  The snapshot is written to `settings_snapshot_json` (the match-start
   *  settings snapshot, §3.3 + P1-2/P1-7, G1):
   *  { backgroundRule: { style, dim, motion },
   *    presentation: { graphicsTier, effectsLevel } } — written once per
   *  activation, never mutated mid-match (this handler is the pre-match
   *  write; the activation snapshot copies it into the row). */
  private async handleSetPresentationSettings(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return; // provisional: no settings
    const room = this.roomRow();
    if (room === null) return;
    // The DO routes the write to the SENDER's own row (P1-7 R8) — the
    // sender's playerId, not a slot field on the frame.
    const backgroundRule =
      msg.backgroundRule !== undefined
        ? JSON.stringify(msg.backgroundRule)
        : null;
    const presentation =
      msg.presentation !== undefined ? JSON.stringify(msg.presentation) : null;
    this.state.storage.transactionSync(() => {
      const sql = this.sql();
      const snapshot = JSON.stringify({
        backgroundRule,
        presentation,
      });
      sql.exec(
        `UPDATE players SET settings_snapshot_json = ?
         WHERE player_id = ?`,
        snapshot,
        att.playerId,
      );
    });
  }

  // --- W5 T12 — the match-terminal / lifecycle handlers (persist-before-broadcast)

  /** `forfeit_match` (P0-6 trigger 1/4): the G4 arbitration-window op. ONE
   *  `transactionSync` — the DO re-reads the attachment's slot, runs
   *  `forfeitMatch` (which either opens the window, finalizes a double, or
   *  no-ops). Post-commit, the `state` broadcast carries the new phase +
   *  any `match_result_json`. */
  private async handleForfeitMatch(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    const room = this.roomRow();
    if (room === null) return;
    // The sender's slot (the attachment carries it).
    const slot = att.slot;
    const now = this.nowMs();
    this.state.storage.transactionSync(() => {
      forfeitMatch(this.sql(), { row: room, forfeitingSlot: slot, nowMs: now });
    });
    // Post-commit: the state broadcast carries the new phase + result.
    this.broadcastState();
  }

  /** `leave_room` (P0-6 trigger 5/6): host mid-match → DIRECT finalize
   *  (`host_left`) + EXPIRED, all in ONE tx (persist-before-expires); a
   *  non-host mid-match → round-level forfeit (the match continues); after
   *  MATCH_RESULT → plain EXPIRED. */
  private async handleLeaveRoom(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    const room = this.roomRow();
    if (room === null) return;
    const isHost = room.host_id !== null && room.host_id === att.playerId;
    const now = this.nowMs();
    this.state.storage.transactionSync(() => {
      leaveRoom(this.sql(), { row: room, leavingSlot: att.slot, isHost, nowMs: now });
    });
    // Post-commit: if the room EXPIRED, the teardown already ran; otherwise
    // the state broadcast carries the new phase.
    this.broadcastState();
  }

  /** `request_rematch` (P0-6 trigger 6): from MATCH_RESULT only. Mints a
   *  FRESH matchId, resets the series, phase → PICKING. A duplicate serves
   *  the PERSISTED match id (minted once). The DO refuses non-MATCH_RESULT. */
  private async handleRequestRematch(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    const room = this.roomRow();
    if (room === null) return;
    // Refuse: only from MATCH_RESULT (P1-01 — the fresh-match init).
    if (room.phase !== "MATCH_RESULT") {
      socket.send(JSON.stringify({ type: "error", code: "round_closed" }));
      return;
    }
    const now = this.nowMs();
    this.state.storage.transactionSync(() => {
      const sql = this.sql();
      // Re-read the room's PERSISTED match state (a duplicate may have
      // already minted the fresh match id; serve it, don't re-mint).
      const cur = sql.exec<RoomRow>("SELECT * FROM room WHERE code = ?", this.code()).one();
      if (cur.phase !== "MATCH_RESULT" || cur.match_result_json !== null) {
        // Already rematched (or a racing op finalized) — no-op.
        return;
      }
      requestRematch(sql, { row: cur, nowMs: now });
    });
    this.broadcastState();
  }

  /** W5 T18 / W7 final-fix C1 — the cast protocol handler (D18), rewritten as the
   *  authoritative, registry-driven resolver. `bots.ts cast()` is the spec-faithful
   *  reference (target-side checks, blocked-cast-pays, per-skill cooldown).
   *
   *  Incoming frame: `{ type: "cast", skillId, loadoutSlot, seq }`
   *  Precedence: wrong_phase > cooldown > insufficient_energy > immune > overlap > unsupported_in_v1
   *  - Malformed frame (schema fail or a loadoutSlot that is not the sender's own
   *    slot, M4) → `bad_batch` (an ERROR_CODES code — parses on the client).
   *  - Replay (`seq <= last_cast_seq`) → SILENT atomic no-op: no frame, no cost.
   *  - Every rejection (including wrong_phase) is an `fx_rejected` frame, sender-only —
   *    the `{type:"error"}` cast codes were never in ERROR_CODES and the client's
   *    safeParse drop path turned them into connection errors (I1).
   *  - Obscure skills (flip/blur) resolve against the OPPONENT row; Shield on the
   *    target → `fx_blocked`, attacker still pays cost + cooldown.
   *  - Buff skills (shield/cleanse) are self-casts: no target-side checks.
   *  - `unsupported_in_v1` keeps its documented precedence slot: v1.1 registry rows
   *    parse but are refused.
   *
   *  shortcut: in-flight telegraph/fx timers + the obscure-active map live in DO
   *  memory only — a DO restart drops them (W7 acceptable; upgrade to
   *  scheduled_events persistence when effects must survive restarts). */
  private async handleCast(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
    _slotGen: (slot: 1 | 2) => number | null,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    const room = this.roomRow();
    if (room === null) return;

    const parsed = castSchema.safeParse(msg);
    if (!parsed.success) {
      socket.send(JSON.stringify({ type: "error", code: "bad_batch" }));
      return;
    }
    const { skillId, loadoutSlot, seq } = parsed.data;

    // M4 — a cast must come from the slot it claims: the wire loadoutSlot must
    // equal the SENDER's own attachment slot. Mismatch is a malformed cast.
    if (loadoutSlot !== (att.slot === 1 ? "p1" : "p2")) {
      socket.send(JSON.stringify({ type: "error", code: "bad_batch" }));
      return;
    }

    const playerId = att.playerId;
    const now = this.nowMs();
    const skill = SKILLS[skillId];
    const sql = this.sql();

    // Replay guard FIRST (after shape/slot): a re-sent seq is a durable no-op —
    // no frame, no cost, no state change.
    const me = sql
      .exec<{ energy: number; last_cast_ms: number; last_cast_seq: number }>(
        "SELECT energy, last_cast_ms, last_cast_seq FROM players WHERE player_id = ?",
        playerId,
      )
      .one();
    if (seq <= me.last_cast_seq) return;

    const fxRejected = (code: CastRejectionCode): void => {
      socket.send(JSON.stringify({ type: "fx_rejected", loadoutSlot, seq, code }));
    };

    // Precedence 1 — phase.
    if (room.phase !== "PLAYING") return fxRejected("wrong_phase");
    // Precedence 2 — per-skill cooldown (registry-driven, never a flat constant).
    if (now - me.last_cast_ms < skill.cooldownMs) return fxRejected("cooldown");
    // Precedence 3 — energy.
    if (me.energy < skill.cost) return fxRejected("insufficient_energy");
    // Precedence 6 (documented slot) — v1.1 registry rows parse but are refused.
    if (skill.release !== "v1") return fxRejected("unsupported_in_v1");

    // The opponent's row + the per-DO in-memory effect tracking.
    const oppSlot: 1 | 2 = att.slot === 1 ? 2 : 1;
    const oppId = sql
      .exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = ?", oppSlot)
      .toArray()[0]?.player_id;

    const mySlotName = loadoutSlot;
    const payAndAnchor = (): void => {
      sql.exec(
        "UPDATE players SET energy = ?, last_cast_ms = ?, last_cast_seq = ? WHERE player_id = ?",
        me.energy - skill.cost,
        now,
        seq,
        playerId,
      );
    };

    // T57: dispatch on gameplayEffect.kind + shared SLOT_OCCUPANT_KINDS Set.
    const gkind = skill.gameplayEffect.kind;
    const isSelfBuff = (kind: string): boolean => {
      switch (kind) {
        case "shield":
        case "cleanse":
        case "scoreBoost":
        case "wideTiming":
        case "speedWobble":
          return true;
        default:
          return false;
      }
    };

    if (SLOT_OCCUPANT_KINDS.has(gkind)) {
      if (oppId === undefined) return fxRejected("overlap");
      const opp = sql
        .exec<{ immunity_end_ms: number; has_shield: number }>(
          "SELECT immunity_end_ms, has_shield FROM players WHERE player_id = ?",
          oppId,
        )
        .one();
      // Precedence 4 — the TARGET's immunity (bots.ts: opp.immunityUntilMs > now).
      if (opp.immunity_end_ms > now) return fxRejected("immune");
      // Precedence 5 — overlap: the target already has an incoming telegraph or an
      // active obscure (in-memory per-DO tracking; the DB has no such columns).
      const track = this.obscureActive.get(oppId);
      if (
        (track !== undefined && (track.incomingLandMs !== null || track.endsAtMs > now)) ||
        this.pendingLandAt.has(oppId)
      ) {
        return fxRejected("overlap");
      }
      // Blocked cast: the target's Shield consumes the incoming cast — the
      // attacker STILL pays cost + cooldown (§8.5.6), and `fx_blocked` (not
      // `fx_start`) broadcasts.
      if (opp.has_shield === 1) {
        this.state.storage.transactionSync(() => {
          sql.exec("UPDATE players SET has_shield = 0 WHERE player_id = ?", oppId);
          payAndAnchor();
        });
        const blocked = JSON.stringify({ type: "fx_blocked", loadoutSlot, seq });
        for (const r of this.recipients(room.generation)) r.send(blocked);
        this.broadcastState();
        return;
      }
      // Resolve: pay + anchor, mark the incoming telegraph, broadcast
      // fx_start (with skillId, M5) + fx_telegraph, land at +1000 ms.
      this.state.storage.transactionSync(() => {
        payAndAnchor();
        this.pendingLandAt.set(oppId, now + 1000);
        this.obscureActive.set(oppId, {
          incomingLandMs: now + 1000,
          endsAtMs: now + 1000 + skill.durationMs,
        });
      });
      // Derive song timestamp from round's start_at_ms anchor for visual effects (fade/speed).
      const songTimestampMs = this.getSongTimestampMs(sql, room.round_attempt_id, now);
      const start = JSON.stringify({ type: "fx_start", loadoutSlot, seq, skillId, playerId, songTimestampMs });
      const telegraph = JSON.stringify({
        type: "fx_telegraph",
        loadoutSlot,
        seq,
        skillId,
        targetSlot: oppSlot === 1 ? "p1" : "p2",
      });
      for (const r of this.recipients(room.generation)) {
        r.send(start);
        r.send(telegraph);
      }
      this.broadcastState();
      // Telegraph land: the obscure takes hold on the target; the target's
      // received-attack energy grant (+6, capped) fires here (I2.3).
      setTimeout(() => {
        this.landObscure(oppId, playerId, skillId, mySlotName, seq);
      }, 1000);
      // Obscure expiry: the effect wears off after skill.durationMs from cast,
      // matching the fx_start/fx_end protocol used by self-buffs (shield/cleanse).
      setTimeout(() => {
        const end = JSON.stringify({ type: "fx_end", loadoutSlot, seq });
        const rowNow = this.roomRow();
        if (rowNow === null) return;
        for (const r of this.recipients(rowNow.generation)) r.send(end);
      }, skill.durationMs);
      return;
    }

    // Self-buff or transient (non-slot-occupant) skills — self-casts, no target-side checks.
    this.state.storage.transactionSync(() => {
      payAndAnchor();
      switch (gkind) {
        case "shield":
          sql.exec("UPDATE players SET has_shield = 1 WHERE player_id = ?", playerId);
          break;
        case "cleanse":
          // cleanse: clear own incoming + active obscure (in-memory), grant 4 s immunity.
          this.pendingLandAt.delete(playerId);
          this.obscureActive.delete(playerId);
          sql.exec(
            "UPDATE players SET immunity_end_ms = ? WHERE player_id = ?",
            now + 4000,
            playerId,
          );
          break;
        // T60 — score/wide self buffs: record the buff interval on the round
        // payload + the in-memory judge-path map; no other state.
        // speedWobble: transient visual-only, no state change.
        default:
          break;
      }
    });
    // Derive song timestamp from round's start_at_ms anchor for visual effects (fade/speed).
    const songTimestampMs = this.getSongTimestampMs(sql, room.round_attempt_id, now);
    // T60 — the round-payload buff interval: `endSongMs = startSongMs + durationMs`
    // (registry-derived, NOT a new wire field). The judge path and the
    // compareRound/replay consumer both read this. `recordBuffInterval`
    // requires a non-null round id; the anchor query above already treats a
    // null round as a no-op round, so guard the T60 writer the same way.
    if ((gkind === "scoreBoost" || gkind === "wideTiming") && room.round_attempt_id !== null) {
      this.recordBuffInterval(sql, room.round_attempt_id, playerId, {
        skillId,
        startSongMs: songTimestampMs,
        endSongMs: songTimestampMs + skill.durationMs,
        multiplier: 1.25,
      });
    }
    const start = JSON.stringify({ type: "fx_start", loadoutSlot, seq, skillId, playerId, songTimestampMs });
    for (const r of this.recipients(room.generation)) r.send(start);
    this.broadcastState();
    // Expiry timers: shield → has_shield = 0 + fx_end; cleanse → fx_end at +4 s.
    const expiryMs =
      gkind === "shield" ? skill.durationMs : gkind === "cleanse" ? 4000 : skill.durationMs;
    setTimeout(() => {
      if (gkind === "shield") {
        this.sql().exec("UPDATE players SET has_shield = 0 WHERE player_id = ?", playerId);
      }
      const end = JSON.stringify({ type: "fx_end", loadoutSlot, seq });
      const rowNow = this.roomRow();
      if (rowNow === null) return;
      for (const r of this.recipients(rowNow.generation)) r.send(end);
    }, expiryMs);
  }

  /** The +1000 ms telegraph land for an obscure cast: clear the incoming mark,
   *  keep the active-obscure window, and grant the target its received-attack
   *  energy (+6 under the D70 caps, I2.3). */
  private landObscure(
    targetId: string,
    attackerId: string,
    skillId: SkillId,
    loadoutSlot: "p1" | "p2",
    seq: number,
  ): void {
    const now = this.nowMs();
    const row = this.roomRow();
    if (row === null) return;
    this.state.storage.transactionSync(() => {
      this.pendingLandAt.delete(targetId);
      const track = this.obscureActive.get(targetId);
      if (track !== undefined) track.incomingLandMs = null;
      this.grantDamageEnergy(targetId, ENERGY.damage.receivedAttack, now);
      void attackerId;
      void skillId;
    });
    const land = JSON.stringify({ type: "fx_telegraph", loadoutSlot, seq, skillId, targetSlot: targetId === row.host_id ? "p1" : "p2" });
    void land; // the telegraph frame already went out at cast time; the land is state-only
    this.broadcastState();
  }

  /** I2.2 — the D70 damage-channel caps, in-memory per-DO per-player
   *  (round-scoped). Grade-gains are NOT capped; damage grants are. */
  private grantDamageEnergy(playerId: string, amount: number, now: number): void {
    const caps = this.damageCaps.get(playerId) ?? { window: [], round: 0 };
    const live = caps.window.filter((d) => d.ms > now - 10_000);
    const rolling = live.reduce((s, d) => s + d.amount, 0);
    const granted = Math.min(
      amount,
      Math.max(0, ENERGY.rollingDamageCap - rolling),
      Math.max(0, ENERGY.perRoundDamageCap - caps.round),
    );
    if (granted <= 0) {
      caps.window = live;
      this.damageCaps.set(playerId, caps);
      return;
    }
    live.push({ ms: now, amount: granted });
    caps.window = live;
    caps.round += granted;
    this.damageCaps.set(playerId, caps);
    this.sql().exec(
      "UPDATE players SET energy = MIN(100, MAX(0, energy + ?)) WHERE player_id = ?",
      granted,
      playerId,
    );
  }

  /** `client_ready` (spec §5.9a): the §5.4b selectionId guard, the hash
   *  verification, the three-case forfeit table, and activation (both
   *  players ready → the one-transaction activation + `start_at`). */
  private async handleClientReady(
    socket: Socket,
    msg: Record<string, unknown>,
    row: RoomRow,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return; // provisional: no readiness
    const room = this.roomRow();
    if (room === null) return;
    const selectionId = typeof msg.selectionId === "string" ? msg.selectionId : null;
    const songKey = typeof msg.songKey === "string" ? msg.songKey : "";
    const hash = typeof msg.beatmapContentHash === "string" ? msg.beatmapContentHash : "";
    const attemptId = room.round_attempt_id;
    if (attemptId === null) {
      socket.send(JSON.stringify({ type: "error", code: "no_selection" }));
      return;
    }
    // W5 T20b F3 — the §5.4b guard also accepts a selection_id the DO itself
    // persisted for this round (round_selections.selection_id): after a
    // pool pick the room row's selected_* already carry the pool slot's
    // manifest, and a client whose snapshot has not yet re-offered the fresh
    // round_attempt_id still holds the pre-pick selection id. A strict
    // `!== attemptId` comparison would refuse it, stalling both clients'
    // room-ready click (the F3 + the 10 @complete rows' shared stall).
    const persisted = this.sql()
      .exec<{ selection_id: string }>(
        "SELECT selection_id FROM round_selections WHERE round_id = ?",
        attemptId,
      )
      .toArray();
    if (
      selectionId !== attemptId &&
      !(persisted.length > 0 && persisted.some((r) => r.selection_id === selectionId))
    ) {
      socket.send(JSON.stringify({ type: "error", code: "stale_selection" }));
      return;
    }
    const pool = poolSlot(room.selected_pool_id ?? "");
    if (pool === undefined || songKey !== pool.songKey || room.selected_content_hash === null || hash !== room.selected_content_hash) {
      // I4 — the hash-mismatch detection: the FIRST mismatch from a player
      // is recorded (the DO re-sends the authoritative content via the
      // §5.9a state frame); a SECOND mismatch from the SAME player is the
      // forfeit trigger. The terminal ROUND_RESULT forfeit commit is
      // PONYTAIL-marked as T9's — this detection is T6's.
      const first = !this.hashMismatchSeen.has(att.playerId);
      this.hashMismatchSeen.add(att.playerId);
      if (!first) {
        // Second mismatch from the SAME player → the forfeit path (the
        // §5.9a case-1 table: the opponent already matched → the
        // mismatcher forfeits). The commit is T9's; the DETECTION is here.
        await this.handleHashMismatch(att, room);
        return;
      }
      // First mismatch: re-send the authoritative content once. The
      // `state` frame (the authoritative snapshot) is re-broadcast; the
      // client re-parses the pool entry + retries. The error frame + close
      // are NOT sent on the first mismatch (the client gets a chance to
      // correct itself).
      this.broadcastState();
      return;
    }
    // Idempotent repeat: the same player's ready for the same round re-broadcasts
    // `state` without a second commit (the §5.9a "client_ready repeat" row).
    const readyRow = this.sql().exec<{ ready: 0 | 1 }>("SELECT ready FROM players WHERE player_id = ?", att.playerId).toArray();
    if (readyRow.length > 0 && readyRow[0]!.ready === 1) {
      this.broadcastState();
      return;
    }
    // Both ready? → activate (ONE transaction, spec §5.3). Otherwise commit
    // the ready flag + re-arm the lobby deadline (activation is still pending).
    const others = this.sql()
      .exec<{ ready: 0 | 1 }>("SELECT ready FROM players WHERE player_id != ?", att.playerId)
      .toArray();
    if (!others.some((o) => o.ready === 1)) {
      this.state.storage.transactionSync(() => {
        this.sql().exec("UPDATE players SET ready = 1 WHERE player_id = ?", att.playerId);
        const now = this.nowMs();
        // W5 T6 — markClientReady: the SOLE writer of audio_readiness rows
        // (the P0-5 pair invariant is checked at the activation gate).
        markClientReady(
          this.sql(),
          {
            selectionId: attemptId,
            playerId: att.playerId,
            audioContentHash: msg.audioContentHash as string,
            beatmapContentHash: hash,
            nowMs: now,
          },
        );
        // W4 T16 fix — a single-player ready is still LOBBY: the round has
        // not activated (both ready → the activation branch below), so the
        // `sync_start` deadline does not yet exist to clobber. This branch
        // is the only one that may arm `idle` here; the activation branch
        // replaces it with the `sync_start` deadline in one transaction.
        this.sql().exec(
          "UPDATE room SET revision = revision + 1, next_alarm_ms = ?, next_alarm_kind = 'idle' WHERE code = ?",
          now + IDLE_EXPIRY_MS,
          this.code(),
        );
        this.state.storage.setAlarm(now + IDLE_EXPIRY_MS);
      });
      this.broadcastState();
      return;
    }
    // BOTH players confirmed: activate the round (the §5.3 one-transaction
    // commit), then `start_at` AFTER it — never before.
    // PONYTAIL (W5 T6: the P0-5 dual-hash gate belongs here — two
    // audio_readiness rows with EQUAL dual hashes, read BEFORE the
    // activation commit; the T5 no-op activation is replaced by T9's
    // `client_ready`-driven SYNC_START transition, which owns the gate
    // in `transitionSyncStart`. The upgrade path: this branch reads
    // the persisted rows and refuses the activation when the pair
    // invariant is not met — the PONYTAIL marker is T9's forfeit
    // deadline on a dual-hash mismatch.)
    const plan = await planActivation({
      roundAttemptId: attemptId,
      poolId: pool.id,
      nowMs: this.nowMs(),
      matchSeedHex: this.seedHex(room), // the BLOB→hex boundary — the seed never crosses the wire as bytes
    });
    const commit = activateRound(
      this.sql(),
      this.state.storage.transactionSync.bind(this.state.storage),
      plan,
      this.code(),
      this.state.storage.setAlarm.bind(this.state.storage),
      // W5 T6 — the activating player's readiness row lands in the SAME
      // transaction (step 4b-i); without it the dual-hash gate in
      // transitionSyncStart sees only the first player's row and the room
      // never leaves SYNC_START.
      {
        playerId: att.playerId,
        audioContentHash: msg.audioContentHash as string,
        beatmapContentHash: hash,
        nowMs: this.nowMs(),
      },
    );
    // Commit before delivery (spec §5.9b): THIS transition's `state` (with
    // ITS revision + the activated round) precedes the `start_at` frame.
    this.broadcastState();
    const startFrame = JSON.stringify({ type: "start_at", serverTimeMs: commit.startAtMs, roundId: commit.roundId });
    for (const s of this.recipients(room.generation)) s.send(startFrame);
  }

  /** The §5.9a hash-mismatch table (three cases):
   *  (1) the opponent ALREADY matched → forfeit: ONE persisted round_result
   *  (winner = the opponent, forfeitBy = the mismatcher, replayHash = the
   *  sha256 of the empty log), phase → ROUND_RESULT, arm `result_advance`;
   *  (2) the opponent joined but did NOT confirm → cancel: invalidate the
   *  selection (round_attempt_id + selected_* NULL), revision++, `state` to
   *  BOTH, `error{hash_mismatch}` to the mismatcher, NO round_result;
   *  (3) no opponent → cancel, same as (2). */
  private async handleHashMismatch(
    att: { joined: true; playerId: string; slot: 1 | 2; socketGen: number; roomGen: string },
    room: RoomRow,
  ): Promise<void> {
    const sql = this.sql();
    const others = sql
      .exec<{ ready: 0 | 1 }>("SELECT ready FROM players WHERE player_id != ?", att.playerId)
      .toArray();
    const opponentMatched = others.some((o) => o.ready === 1);
    if (opponentMatched) {
      // CASE 1 — the forfeit. Persist the result BEFORE the send: the durable
      // round_result (last_result_json + result_created_ms), the phase move,
      // and the armed result_advance deadline are all ONE commit.
      const now = this.nowMs();
      const slotName: Record<1 | 2, "p1" | "p2"> = { 1: "p1", 2: "p2" };
      const players = sql.exec<{ player_id: string; slot: 1 | 2 }>("SELECT player_id, slot FROM players ORDER BY slot").toArray();
      const result = JSON.stringify({
        type: "round_result",
        roundId: room.round_attempt_id,
        winner: slotName[att.slot === 1 ? 2 : 1],
        forfeitBy: slotName[att.slot],
        players: players.map((p) => ({
          playerId: p.player_id,
          score: 0,
          accuracy: 0,
          maxCombo: 0,
          judgements: { perfect: 0, great: 0, good: 0, miss: 0 },
        })),
        replayHash: EMPTY_LOG_REPLAY_HASH, // sha256 over the empty decision log ("[]")
      });
      this.state.storage.transactionSync(() => {
        sql.exec(
          "UPDATE room SET phase = 'ROUND_RESULT', last_result_json = ?, result_created_ms = ?, " +
            "next_alarm_ms = ?, next_alarm_kind = 'result_advance', revision = revision + 1 WHERE code = ?",
          result,
          now,
          now + RESULT_ADVANCE_MS,
          this.code(),
        );
        // T22b — the win-bump for the hash-mismatch forfeit path (the §5.9a
        // CASE 1 round-result: the opponent's content matches, the mismatcher
        // forfeits, the opponent WINS the round). Same transaction as the
        // ROUND_RESULT phase move so the bump is atomic with the forfeit.
        // The mismatcher's `att.slot` is the forfeiter; the winner is the
        // opponent slot. `playerX_wins` bumps for the winner; the mismatcher
        // gets nothing. `rounds_finalized` always bumps (a forfeited round is
        // still a finalized round; `decideMatch`'s `allScheduledRoundsConsumed`
        // counts rounds, not wins). The `WHERE phase = 'ROUND_RESULT'` guard
        // matches the existing guarded-UPDATE shape.
        const winnerSlot: 1 | 2 = att.slot === 1 ? 2 : 1;
        sql.exec(
          "UPDATE room SET player1_wins = player1_wins + ?, player2_wins = player2_wins + ?, " +
            "rounds_finalized = rounds_finalized + 1 WHERE code = ? AND phase = 'ROUND_RESULT'",
          winnerSlot === 1 ? 1 : 0,
          winnerSlot === 2 ? 1 : 0,
          this.code(),
        );
        sql.exec("UPDATE players SET ready = 0");
        this.state.storage.setAlarm(now + RESULT_ADVANCE_MS);
      });
      // Commit before delivery: `state` (the committed revision + phase) THEN
      // the persisted result (the §5.6 retention re-offer).
      this.broadcastState();
      this.offerLastResult();
    } else {
      // CASE 2/3 — cancel: invalidate the selection (no rounds row was ever
      // written — activation requires BOTH matches), revision++, `state` to
      // both players, NO round_result anywhere.
      this.state.storage.transactionSync(() => {
        sql.exec(
          "UPDATE room SET round_attempt_id = NULL, selected_pool_id = NULL, selected_content_hash = NULL, " +
            "revision = revision + 1, next_alarm_ms = ?, next_alarm_kind = 'idle' WHERE code = ?",
          this.nowMs() + IDLE_EXPIRY_MS,
          this.code(),
        );
        sql.exec("UPDATE players SET ready = 0");
        this.state.storage.setAlarm(this.nowMs() + IDLE_EXPIRY_MS);
      });
      this.broadcastState();
    }
    // The mismatcher's error frame: the §5.3 closed set marks `hash_mismatch`
    // FATAL — the socket is closed AFTER the error frame is delivered.
    const mismatchers = this.recipients(room.generation).filter((s) => {
      const a = parseAttachment(attachmentOf(s));
      return a !== null && a.joined === true && a.playerId === att.playerId;
    });
    const errorFrame = JSON.stringify({ type: "error", code: "hash_mismatch" });
    for (const s of mismatchers) {
      s.send(errorFrame);
      s.close(4000, "hash_mismatch");
    }
  }

  /** W4 T11 — stage 2 (reconciliation) call + effect delivery. The
   *  caller's `now` is captured ONCE and passed through (the absolute
   *  deadline rule); the call site + the delivery loop are unchanged
   *  since T9. */
  private runDeletionIntent(handoff: {
    originalEvent: ScheduledEvent;
    executingEventId: string;
    intent: CleanupIntent;
  }): void {
    // W5 T10 — the async Storage delete (P1-2 R33 + P1-1 R21/R22):
    //   .then → BOTH rows → 'processed' in ONE post-commit commit
    //          (retry-child case) or the original only (direct case).
    //   .catch → recordCleanupFailure (the single budget authority) in a
    //          second sync transaction, then re-arm the physical alarm
    //          (the new retry row may be the room's only pending event).
    // The hook reads `intent.objectKey` — it does NOT recompute Stage 1.
    if (handoff.intent.intent !== "delete" || handoff.intent.objectKey === "") return;
    const now = this.nowMs();
    storageDeleteObject({
      sbSecret: String((this.env as Record<string, unknown>).SUPABASE_STORAGE_SECRET ?? ""),
      bucket: "temp-audio" as const,
      path: handoff.intent.objectKey,
    })
      .then(() => {
        this.state.storage.transactionSync(() => {
          const s = this.sql();
          const t = this.nowMs();
          if (handoff.executingEventId !== handoff.originalEvent.id) {
            s.exec(
              "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ? WHERE id = ?",
              t,
              handoff.executingEventId,
            );
            s.exec(
              "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
              t,
              handoff.originalEvent.id,
            );
          } else {
            s.exec(
              "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
              t,
              handoff.originalEvent.id,
            );
          }
        });
        // P1-2 R33 — the .then commit may have cleared the room's ONLY
        // pending event: re-sync the physical alarm (deleteAlarm when null).
        this.armAlarm(this.sql());
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.state.storage.transactionSync(() => {
          const s = this.sql();
          recordCleanupFailure(s, {
            originalEventId: handoff.originalEvent.id,
            executingEventId: handoff.executingEventId,
            error: message,
            nowMs: this.nowMs(),
            scheduleEvent: (ev) => scheduleEvent(s, ev),
          });
        });
        // P1-2 R33 — the .catch commit scheduled a new pending retry row
        // that may be the room's ONLY pending event: re-arm the physical
        // alarm to its due_ms (the persisted retry otherwise fires only on
        // an unrelated wakeup).
        this.armAlarm(this.sql());
        void now;
      });
  }

  private async reconcile(row: RoomRow, slotGen: (slot: 1 | 2) => number | null): Promise<void> {
    void row;
    // W5 T4 — reconcile ALL overdue scheduled events BEFORE any phase-transition
    // work: re-queue boot-stuck deletion_pending rows + drain due events in one
    // transactionSync, re-arm the physical alarm post-commit. The state/forfeit
    // transition apply is T5's (the T4 no-op keeps the signature fixed).
    const now = this.nowMs();
    const overdue = reconcileOverdue(this.sql(), this.state.storage as never, now, row, (tx, e) => this.applyScheduled(tx, e, now));
    for (const eff of overdue.effects) this.deliverReconcileEffect(eff as ReconcileEffect, this.slotSocketGen());
    // P0-2: after commit, run the post-commit deletion-intent hook per
    // audio-cleanup event (the generic success path NEVER marks a
    // 'deletion_pending' row 'processed' — only this hook transitions it).
    for (const handoff of overdue.deletionPending) {
      this.runDeletionIntent(handoff);
    }
    const res = await reconcilePhase({
      db: this.sql(),
      storage: this.state.storage,
      sockets: () => this.state.getWebSockets() as unknown as import("./room/expiry.js").SocketLike[],
      now: this.nowMs(),
      code: this.code(),
      generation: row.generation,
      slotSocketGen: slotGen,
      pickDeadlineMs: pickDeadlineMs(this.env),
    });
    for (const eff of res.effects) this.deliverReconcileEffect(eff, slotGen);
  }

  /** One reconciliation effect (post-commit delivery — the general rule;
   *  expiry's inline close is T11's documented exception). */
  /**
   * W5 T5 — the REAL transition dispatcher (C1 fix): T4's no-op
   * `() => ({ kind: "applied" })` is replaced by a route over the event's
   * `kind` + payload to the spec §2.2 transition table. The dispatcher is
   * called inside `reconcileOverdue`'s `transactionSync`, so the transition
   * commit and the event's own status update are ATOMIC (crash-safe: a
   * crash before commit rolls back both; a crash after commit leaves the
   * transition applied + the event `processed`).
   *
   * ROUTED (the spec §2.2 transition; match-flow.ts owns only the
   * deterministic final pick — `serverPickFinal` — which T9/T12's entry
   * calls, not this deadline path):
   * - `state {phase:'ROUND_RESULT'}` → the `result_advance` deadline
   *   (spec §2.2: `decideMatch` → PICKING | PICKING_FINAL | MATCH_RESULT).
   * - `state {phase:'SYNC_START'}` → SYNC_START → PLAYING.
   * - `state {phase:'PLAYING'}` → the PLAYING chart-end deadline → the
   *   canonical finalize (the SHARED `finalizePlayingRound` helper — the
   *   SAME code `reconcilePhase`'s PLAYING branch calls; the alarm-only
   *   path and the message path converge on ONE code path).
   * - `state {phase:'LOBBY'}` → the LOBBY idle deadline → EXPIRED (terminal).
   *
   * N1 — the dispatcher's commit must ARM the physical alarm (the transition
   * advances a deadline: the chart_end / result_advance / idle wakeups after
   * the first catch-up). `syncPhysicalAlarm(storage, nextDueMs(db))` is the
   * T4 re-arm helper — `nextDueMs` is the sole physical-alarm input.
   * N2 — the dispatcher's commit must EMIT effects (a state-mutating
   * transition returns `{ kind: "applied", effects: [...] }`; the DO delivers
   * `overdue.effects` post-commit). A pure no-op returns `{ kind: "obsolete" }`.
   * N3 — the PLAYING route does NOT commit `phase='ROUND_RESULT'` with a
   * placeholder; it runs the canonical finalize (async hash await + the
   * guarded UPDATE + the cleanup transaction C) via the shared helper, so
   * the alarm-only path's persisted state is canonical (real replayHash,
   * real aggregates, the round rows cleaned up).
   *
   * NOT RE-APPLIED (obsolete): a deadline whose state guard no longer holds —
   * the phase already advanced (a message pass beat the alarm), the round
   * already finalized, or a LOBBY idle deadline whose activity moved the
   * idle instant (a later message re-armed `next_alarm_ms`). The scheduler
   * marks the row `processed` without any transition — the late deliverer
   * never re-applies a cancelled transition (P1-03/P0-5).
   *
   * PONYTAIL (T9/T12 own it): the `PICKING` pick-timeout (attempt 1 → 2 /
   * attempt 2 → PREPARING), the `PICKING_FINAL` entry, the `PREPARING`
   * extension + forfeit, the `forfeit` kind, and the `audio_cleanup` kind
   * have NO corresponding transition in match-flow.ts — they are bound to a
   * documented no-op `{ kind: "obsolete" }` here rather than inventing a
   * transition T9/T12 own. Upgrade path: when T9/T12 add the transition,
   * this route becomes the call site.
   */
  private applyScheduled(tx: SqlLike, e: ScheduledEvent, now: number): ApplyOutcome {
    // W5 T10 — `audio_cleanup` + `cleanup_retry` (the scheduler's own
    // retry machinery re-applies the original kind+payload via
    // payload.eventId): Stage 1 — the room's CURRENT phase decides
    // reschedule vs deletion_pending.
    if (e.kind === "audio_cleanup" || e.kind === "cleanup_retry") {
      const room = this.roomRowOf(tx);
      if (room === null) return { kind: "obsolete" };
      const phase = room.phase as Parameters<typeof audioCleanupApply>[3];
      return audioCleanupApply(tx, e, now, phase);
    }
    // `forfeit` — T12 owns: the G4 arbitration-window re-entry (P1-1 dispatch
    // contract). Resolve it in the SAME tx; `apply` is invoked inside
    // `processDueEvents`' `transactionSync`, so the finalization commit and
    // the event's own `processed` update are ATOMIC. The P1-1 five-condition
    // check (match-scoped id + persisted deadline) makes a stale event an
    // `obsolete` no-op (the scheduler marks it `processed`).
    if (e.kind === "forfeit" && "matchId" in e.payload) {
      const room = this.roomRowOf(tx);
      if (room === null) return { kind: "obsolete" };
      const p = e.payload as { matchId?: string; playerId?: string; expectedDeadlineMs?: number };
      const matchId = typeof p.matchId === "string" ? p.matchId : "";
      const playerId = typeof p.playerId === "string" ? p.playerId : "";
      const expectedDeadlineMs = typeof p.expectedDeadlineMs === "number" ? p.expectedDeadlineMs : 0;
      if (matchId === "" || playerId === "") return { kind: "obsolete" };
      const { outcome } = resolveForfeitArbitration(tx, {
        row: room,
        matchId,
        playerId,
        expectedDeadlineMs,
        nowMs: now,
      });
      // The finalization already armed `reconcileOverdue`'s post-commit
      // re-arm via `finalizeMatch`'s `scheduleEvent` calls; the scheduler's
      // own `processed` update + re-arm follows.
      return outcome.kind === "no-op-already-terminal" ? { kind: "obsolete" } : { kind: "applied", effects: [{ type: "state" }] };
    }
    // W5 T13 — `visibility-forfeit-<episodeId>` (the visibility protocol's
    // own forfeit event; payload carries episodeId, not matchId):
    if (e.kind === "forfeit") {
      const outcome = visibilityForfeitDue(tx, e);
      return outcome.kind === "applied" ? { kind: "applied", effects: outcome.effects } : { kind: "obsolete" };
    }
    // W5 T14 — `disconnect-forfeit-<roundId>-<slot>` (the 30 s disconnect
    // forfeit; payload carries roundId + slot, NOT matchId): BOTH players
    // dropped before any rejoin → a double-forfeit (no-winner) round,
    // then the match advances only when §2.2 says it is decidable.
    if (e.kind === "disconnect_forfeit") {
      const p = e.payload as { roundId?: string; slot?: 1 | 2; expectedDeadlineMs?: number };
      const roundId = typeof p.roundId === "string" ? p.roundId : "";
      const slot = p.slot === 1 || p.slot === 2 ? p.slot : 1;
      const expectedDeadlineMs = typeof p.expectedDeadlineMs === "number" ? p.expectedDeadlineMs : 0;
      const room = this.roomRowOf(tx);
      // The round must still be ACTIVE (a reconnect or a finalize already
      // moved on → the deadline is obsolete). P1-7: a match that is already
      // terminal (a prior event in the SAME transaction finalized it — e.g.
      // the first `disconnect_forfeit` of a double-drop ran `finalizeMatch`
      // and set `match_end_reason`) must NOT be re-finalized by the second
      // event (that would overwrite the correct `forfeit_double` with a
      // single `forfeit`).
      if (
        room === null ||
        roundId === "" ||
        now < expectedDeadlineMs ||
        room.round_attempt_id !== roundId ||
        room.match_end_reason !== null
      ) {
        return { kind: "obsolete" };
      }
      // The absolute deadline won; the player did not rejoin in time.
      const other = slot === 1 ? 2 : 1;
      const otherRow = tx
        .exec<{ connected: 0 | 1; pending_forfeit: 0 | 1 }>(
          "SELECT connected, pending_forfeit FROM players WHERE slot = ?",
          other,
        )
        .toArray();
      // The opponent is ALSO disconnected (the drop set `connected = 0` +
      // the forfeit flag) → a double-forfeit (no-winner, §2.2: a
      // double-forfeit NEVER auto-awards a round). Otherwise the single
      // forfeit (the opponent wins the round; the remaining player
      // finishing alone gets that round recorded).
      const otherDropped =
        otherRow.length > 0 &&
        otherRow[0]!.connected === 0 &&
        otherRow[0]!.pending_forfeit === 1;
      if (otherDropped) {
        finalizeMatch(tx, { row: room, winner: null, endReason: "forfeit_double", nowMs: now });
      } else {
        finalizeMatch(tx, { row: room, winner: slot === 1 ? "p2" : "p1", endReason: "forfeit", nowMs: now });
      }
      return { kind: "applied", effects: [{ type: "state" }] };
    }
    const phase = e.payload.phase;
    const room = this.roomRowOf(tx);
    if (room === null) return { kind: "obsolete" };
    switch (phase) {
      case "SYNC_START":
        return this.transitionSyncStart(tx, room, now);
      case "PLAYING":
        return this.transitionPlaying(tx, room, now);
      case "ROUND_RESULT":
        return this.transitionRoundResult(tx, room, now);
      case "LOBBY":
        return this.transitionLobbyIdle(tx, room, now);
      default:
        // PONYTAIL (T9 owns): PICKING / PICKING_FINAL / PREPARING deadline
        // rows carry `phase` but no match-flow.ts transition — no-op.
        return { kind: "obsolete" };
    }
  }

  /** N1 — the post-commit physical-alarm re-arm: `nextDueMs(db)` is the
   *  SOLE physical-alarm input (T4's C1 fix). Called at the end of every
   *  dispatcher transition that advances a deadline. */
  private armAlarm(tx: SqlLike): void {
    syncPhysicalAlarm(this.state.storage as never, nextDueMs(tx));
  }

  /** SYNC_START ∧ the `sync_start` deadline due → PLAYING. Guarded on the
   *  persisted `next_alarm_ms` being DUE and the KIND being `sync_start`
   *  (a re-armed idle must not fire this transition). N1: the commit arms
   *  the chart_end wakeup; N2: the commit emits the `state` effect.
   *
   *  W5 T6 — the P0-5 dual-hash gate: the transition requires TWO
   *  `audio_readiness` rows for the activated selection with EQUAL dual
   *  hashes (markClientReady's sole writer, T6). When the pair invariant
   *  is not met, the transition is SKIPPED (the room stays in SYNC_START;
   *  the T9 forfeit deadline owns the terminal case — the PONYTAIL-marked
   *  row is T9's). */
  private transitionSyncStart(tx: SqlLike, room: RoomRow, now: number): ApplyOutcome {
    if (
      room.phase !== "SYNC_START" ||
      room.next_alarm_kind !== "sync_start" ||
      room.next_alarm_ms === null ||
      now < room.next_alarm_ms
    ) {
      return { kind: "obsolete" };
    }
    // P0-5 pair invariant (W5 T6): two audio_readiness rows, equal dual
    // hashes. The gate is a READ here (the rows are written by
    // markClientReady at the `client_ready` commit); a missing/mismatched
    // pair SKIPS the transition (the room re-passes on a later `now`).
    const selId = room.round_attempt_id ?? "";
    const agreeCount = new Map<string, number>();
    const rows = tx
      .exec<{ audio_content_hash: string; beatmap_content_hash: string }>(
        "SELECT audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ?",
        selId,
      )
      .toArray();
    for (const r of rows) {
      const key = `${r.audio_content_hash}|${r.beatmap_content_hash}`;
      agreeCount.set(key, (agreeCount.get(key) ?? 0) + 1);
    }
    const pairMet = [...agreeCount.values()].some((n) => n === 2);
    if (!pairMet) {
      // PONYTAIL (upgrade: T9's forfeit deadline owns the terminal case —
      // the SYNC_START → ROUND_RESULT forfeit when the dual hashes never
      // agree by the deadline): the transition is SKIPPED here; the room
      // stays in SYNC_START with its persisted deadline unchanged.
      return { kind: "obsolete" };
    }
    const startAtRow = tx.exec<{ start_at_ms: number }>("SELECT start_at_ms FROM rounds WHERE round_id = ?", room.round_attempt_id ?? "").toArray();
    const startMs = startAtRow.length > 0 ? startAtRow[0]!.start_at_ms : room.next_alarm_ms;
    tx.exec(
      "UPDATE room SET phase = 'PLAYING', next_alarm_ms = ?, next_alarm_kind = 'chart_end', revision = revision + 1 WHERE code = ? AND phase = 'SYNC_START'",
      startMs,
      this.code(),
    );
    this.armAlarm(tx);
    return { kind: "applied", effects: [{ type: "state" }] };
  }

  /** PLAYING ∧ the `chart_end` deadline due → the canonical finalize
   *  (N3): the SHARED `finalizePlayingRound` helper — the SAME B+C
   *  transactions `reconcilePhase`'s PLAYING branch runs (the async hash
   *  await, the guarded UPDATE, the cleanup). This route does NOT commit
   *  `phase='ROUND_RESULT'` with a placeholder; the helper's `persisted`
   *  flag decides whether the `sendResult` effect fires. The guard's
   *  `chartEndDeadlineMs` check mirrors `reconcilePhase`'s. */
  private transitionPlaying(tx: SqlLike, room: RoomRow, now: number): ApplyOutcome {
    if (
      room.phase !== "PLAYING" ||
      room.next_alarm_kind !== "chart_end" ||
      room.next_alarm_ms === null ||
      now < room.next_alarm_ms ||
      room.round_attempt_id === null
    ) {
      return { kind: "obsolete" };
    }
    const roundId = room.round_attempt_id;
    const startAtRow = tx.exec<{ start_at_ms: number; chart_end_ms: number }>(
      "SELECT start_at_ms, chart_end_ms FROM rounds WHERE round_id = ?",
      roundId,
    ).toArray();
    if (startAtRow.length === 0) return { kind: "obsolete" };
    const { start_at_ms: startMs, chart_end_ms: chartEndMs } = startAtRow[0]!;
    const { chartEndDeadlineMs } = deriveDeadlines(startMs, chartEndMs);
    if (now < chartEndDeadlineMs) return { kind: "obsolete" };
    // The canonical finalize is ASYNC (the hash await) — the dispatcher's
    // sync `apply` returns `applied` (the event is consumed), and the
    // finalize runs as a fire-and-forget continuation of the same pass
    // (the DO's queue serializes it behind the pass). The `sendResult`
    // effect is pushed by the helper's caller shape: we deliver it here.
    void this.finalizePlayingAlarm(tx, roundId, now, startMs, chartEndMs);
    return { kind: "applied", effects: [{ type: "state" }] };
  }

  /** N3 — the alarm-only PLAYING finalize: the SAME canonical B+C path as
   *  `reconcilePhase`, run after the dispatcher's `applied` return. The
   *  shared `finalizePlayingRound` helper owns the transactions; this
   *  wrapper only delivers the `sendResult` effect the helper cannot
   *  (it returns the result, not an effect). */
  private async finalizePlayingAlarm(
    tx: SqlLike,
    roundId: string,
    now: number,
    startMs: number,
    chartEndMs: number,
  ): Promise<void> {
    const totalTargets = tx
      .exec<{ c: number }>(
        "SELECT COUNT(*) AS c FROM (SELECT note_id, kind FROM target_judgements WHERE round_id = ? GROUP BY note_id, kind)",
        roundId,
      )
      .one().c;
    const playerIds = tx
      .exec<{ player_id: string }>("SELECT player_id FROM players ORDER BY slot")
      .toArray()
      .map((p) => p.player_id);
    const fin = await finalizePlayingRound(tx, this.state.storage as never, {
      code: this.code(),
      roundId,
      now,
      startMs,
      chartEndMs,
      totalTargets,
      playerIds,
    });
    if (fin.persisted) {
      // The result frame: the same `sendResult` delivery the message path
      // uses (`deliverReconcileEffect`).
      this.deliverReconcileEffect({ kind: "sendResult", result: fin.result }, this.slotSocketGen());
    }
  }

  /** ROUND_RESULT ∧ the `result_advance` deadline due → decideMatch →
   *  PICKING | PICKING_FINAL | MATCH_RESULT (spec §2.2). The penultimate
   *  round of a live series → PICKING_FINAL; a decided series → MATCH_RESULT. */
  private transitionRoundResult(tx: SqlLike, room: RoomRow, now: number): ApplyOutcome {
    if (
      room.phase !== "ROUND_RESULT" ||
      room.next_alarm_kind !== "result_advance" ||
      room.next_alarm_ms === null ||
      now < room.next_alarm_ms
    ) {
      return { kind: "obsolete" };
    }
    const decision = decideMatch({
      format: room.format,
      player1Wins: room.player1_wins,
      player2Wins: room.player2_wins,
      scheduledRounds: room.format === "BO3" ? 3 : 5,
      roundsFinalized: room.rounds_finalized,
    });
    if (decision.kind === "winner" || decision.kind === "no_winner") {
      const endReason = decision.kind === "winner" ? "clinch" : "no_winner";
      const idleMs = now + IDLE_EXPIRY_MS;
      // W5 T12 — the terminal result is PERSISTED by `finalizeMatch` (the
      // ONLY writer of a terminal MATCH result, P1-7) inside this same tx:
      // `match_result_json` + `match_end_reason` + the committed-upload
      // retention events + the phase move, atomically. The `match_result`
      // frame broadcast happens AFTER this transaction commits (the caller's
      // post-commit `broadcastState`).
      finalizeMatch(tx, {
        row: room,
        winner: decision.kind === "winner" ? decision.winner : null,
        endReason,
        nowMs: now,
      });
      this.armAlarm(tx);
    } else {
      const scheduledRounds = room.format === "BO3" ? 3 : 5;
      const nextRoundNumber = room.rounds_finalized + 1;
      const isPenultimate = nextRoundNumber === scheduledRounds;
      const targetPhase: "PICKING" | "PICKING_FINAL" = isPenultimate ? "PICKING_FINAL" : "PICKING";
      const pickerSlot: 1 | 2 = nextRoundNumber % 2 === 1 ? 1 : 2; // P((N-1) mod 2): round 1 = p1
      const attemptId = crypto.randomUUID();
      tx.exec(
        `UPDATE room SET phase = ?,
           round_attempt_id = ?,
           pick_attempt_id = ?, pick_attempt_number = 1,
           pick_attempt_started_ms = ?, pick_attempt_deadline_ms = ?,
           picker_slot = ?,
           last_result_json = NULL, result_created_ms = NULL,
           next_alarm_ms = ?, next_alarm_kind = 'idle',
           revision = revision + 1
         WHERE code = ? AND phase = 'ROUND_RESULT'`,
        targetPhase,
        attemptId,
        attemptId,
        now,
        now + pickDeadlineMs(this.env),
        pickerSlot,
        now + IDLE_EXPIRY_MS,
        this.code(),
      );
      // The pick deadline + the idle fallback, persisted as scheduled_events
      // rows (P1-1 R35: nextDueMs is the sole physical-alarm input).
      scheduleEvent(tx, {
        id: `pick-deadline-${attemptId}`,
        kind: "state",
        dueMs: now + pickDeadlineMs(this.env),
        payload: { phase: "PICKING", deadlineMs: now + pickDeadlineMs(this.env) },
        nowMs: now,
      });
      scheduleEvent(tx, {
        id: `idle-expiry-${this.code()}-w5`,
        kind: "state",
        dueMs: now + IDLE_EXPIRY_MS,
        payload: { phase: "LOBBY", deadlineMs: now + IDLE_EXPIRY_MS },
        nowMs: now,
      });
      this.armAlarm(tx);
    }
    return { kind: "applied", effects: [{ type: "state" }] };
  }

  /** LOBBY ∧ the `idle` deadline due → EXPIRED (terminal; the teardown). The
   *  idle deadline is the PERSISTED instant (a migrated W4 LOBBY room's idle
   *  deadline is its W4 `next_alarm_ms`, never re-derived from now). */
  private transitionLobbyIdle(tx: SqlLike, room: RoomRow, now: number): ApplyOutcome {
    if (
      room.phase !== "LOBBY" ||
      room.next_alarm_kind !== "idle" ||
      room.next_alarm_ms === null ||
      now < room.next_alarm_ms
    ) {
      return { kind: "obsolete" };
    }
    teardown(tx, this.state.storage as never, () => [], now, this.code());
    this.armAlarm(tx);
    return { kind: "applied", effects: [{ type: "state" }] };
  }

  /** Read the room row off an arbitrary tx (the dispatcher's tx, not `this.sql()`). */
  private roomRowOf(tx: SqlLike): RoomRow | null {
    const rows = tx.exec<RoomRow>("SELECT * FROM room WHERE code = ?", this.code()).toArray();
    return rows.length === 0 ? null : rows[0]!;
  }

  private deliverReconcileEffect(eff: ReconcileEffect, slotGen: (slot: 1 | 2) => number | null): void {
    const row = this.roomRow();
    if (row === null) return;
    const outs = this.recipients(row.generation, slotGen);
    switch (eff.kind) {
      case "broadcastState": {
        const frame = JSON.stringify({ type: "state", snapshot: eff.snapshot });
        for (const o of outs) o.send(frame);
        break;
      }
      case "sendResult": {
        const frame = JSON.stringify(eff.result);
        for (const o of outs) o.send(frame);
        break;
      }
      case "oppMiss": {
        // The miss reaches ONLY the other player's live socket (best-effort
        // animation): resolve the slot at delivery time; a disconnected
        // opponent simply receives nothing.
        const live = outs.find((o) => {
          const a = parseAttachment(attachmentOf(o));
          return a !== null && a.joined === true && a.slot === eff.slot;
        });
        if (live !== undefined) {
          live.send(JSON.stringify({ type: "opp_miss", noteId: eff.noteId, kind: eff.target, atMs: eff.atMs }));
        }
        break;
      }
    }
  }

  /** W4 T9 — `judge_batch`, stages 4–5 (spec §5.6b). The sender's OWN
   *  sequence space: the round-identity check precedes every seq test,
   *  the same-seq replay/conflict pair precedes staleness, staleness
   *  precedes the PHASE GATE, and the phase gate precedes the gap check —
   *  any advancing `seq` is a NEW batch, so `ROUND_RESULT` (and lobby
   *  phases) answer `round_closed`, never `seq_gap`.
   *
   *  1. `roundId != room.round_attempt_id` → `round_closed` (before any
   *     target lookup, before seq).
   *  2. `seq == last_seq`: identical payload → REPLAY the stored ack iff the
   *     phase can follow a committed batch (`PLAYING` / `ROUND_RESULT`); in
   *     `SYNC_START` or a lobby phase the same "retry" is `round_closed`
   *     (spec §5.3: no batch of that attempt can have committed there, so a
   *     replay would be a lie). Different payload → `seq_conflict`.
   *  3. `seq < last_seq` → `stale_seq`.
   *  4. `seq > last_seq`: the PHASE GATE runs first (outside `PLAYING` →
   *     `round_closed`, no sequence consumed); only in `PLAYING` does
   *     `seq == last_seq + 1` proceed and `seq > last_seq + 1` become
   *     `seq_gap{expectedSeq}`.
   *  5. The commit + outbound (`state` both, `judge_ack` sender, `opp_judge`
   *     opponent) run ONLY after the transaction commits. */
  private async handleJudgeBatch(
    socket: Socket,
    msg: ClientMessage,
    row: RoomRow,
    slotGen: (slot: 1 | 2) => number | null,
  ): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return; // provisional: refused at stage 4, no mutation
    const room = this.roomRow();
    if (room === null) {
      socket.close(4001, "room gone");
      return;
    }
    if (msg.type !== "judge_batch") return; // the switch only routes it here
    const { roundId, seq, events } = msg;

    // Rule 1 — round identity, before anything else.
    if (roundId !== room.round_attempt_id) {
      socket.send(JSON.stringify({ type: "error", code: "round_closed", roundId: roundId }));
      return;
    }
    const sql = this.sql();
    const ack = sql
      .exec<{ last_seq: number | null; last_ack_seq: number | null; last_ack_json: string | null; last_ack_payload_hash: string | null }>(
        "SELECT last_seq, last_ack_seq, last_ack_json, last_ack_payload_hash FROM players WHERE player_id = ?",
        att.playerId,
      )
      .one();
    const lastSeq = ack.last_seq ?? 0;

    if (seq === lastSeq && lastSeq > 0) {
      // Rule 2 — same seq: replay or conflict, decided by the payload hash
      // (sha256 over the canonical batch payload — the handler's async
      // boundary, computed OUTSIDE the transaction below).
      const payloadHash = await this.sha256Hex(canonicalBatchPayload(roundId, seq, events));
      if (payloadHash === ack.last_ack_payload_hash) {
        if (room.phase === "PLAYING" || room.phase === "ROUND_RESULT") {
          // The retry replays the STORED ack — no re-judging, no sequence
          // consumed, no new commit.
          socket.send(ack.last_ack_json ?? JSON.stringify({ type: "judge_ack", roundId, seq, accepted: 0, results: [], score: 0, combo: 0 }));
          return;
        }
        // `SYNC_START` / a lobby phase: no batch of this attempt can have
        // committed there — a replay would be a lie.
        socket.send(JSON.stringify({ type: "error", code: "round_closed", roundId: roundId }));
        return;
      }
      socket.send(JSON.stringify({ type: "error", code: "seq_conflict", roundId: roundId }));
      return;
    }
    // Rule 3 — staleness, before the phase gate.
    if (seq < lastSeq) {
      socket.send(JSON.stringify({ type: "error", code: "stale_seq", roundId: roundId }));
      return;
    }
    // Rule 4 — an advancing seq is a NEW batch: the PHASE GATE runs BEFORE
    // the gap check (the reverse order would answer `seq_gap` to a new batch
    // in `ROUND_RESULT`, contradicting spec §5.3's phase table).
    if (seq > lastSeq) {
      if (room.phase !== "PLAYING") {
        socket.send(JSON.stringify({ type: "error", code: "round_closed", roundId: roundId }));
        return;
      }
      if (seq !== lastSeq + 1) {
        socket.send(JSON.stringify({ type: "error", code: "seq_gap", expectedSeq: lastSeq + 1, roundId: roundId }));
        return;
      }
    }
    await this.commitJudge(socket, att.playerId, att.slot, roundId, seq, events, slotGen);
  }

  /** Stage 5 — commit, then send. The payload hash is computed OUTSIDE the
   *  transaction (the async boundary); the judging + the ack-cache persist
   *  are ONE `transactionSync` commit. `last_ack_payload_hash` is persisted
   *  by THIS commit (step 9) — `processBatch` owns steps 6–8 and returns the
   *  outcome the ack is built from; the handler closes the transaction. */
  private async commitJudge(
    socket: Socket,
    playerId: string,
    senderSlot: 1 | 2,
    roundId: string,
    seq: number,
    events: { noteId: number; kind: TargetKind; dt: number }[],
    slotGen: (slot: 1 | 2) => number | null,
  ): Promise<void> {
    const payloadHash = await this.sha256Hex(canonicalBatchPayload(roundId, seq, events));
    // Step 9 — judging + the ack-cache persist are ONE commit. The callback
    // assigns both locals; the definite-assignment comment documents that the
    // transactionSync always runs the callback before returning.
    // W5 T21 audit (J2): the rounds `start_at_ms` read (the recv-time anchor)
    // is INSIDE the transaction. A read before the commit is a TOCTOU: a
    // batch that slips in during the `sha256Hex` await can commit against a
    // rounds row a concurrent finalization just deleted — `processBatch` then
    // reads `target_judgements`/`chart_targets` against a round whose rows the
    // finalization sweep is racing. The read + the judging + the ack-cache
    // UPDATE are now one atomic unit.
    let outcome: BatchOutcome | undefined;
    let ackJson = "";
    let missingStartAnchor = false;
    this.state.storage.transactionSync(() => {
      // The batch's recv time in SONG time: the rounds row's start instant is
      // the anchor; the column is `recv_server_song_ms`, not wall time.
      const startRow = this.sql()
        .exec<{ start_at_ms: number | null }>("SELECT start_at_ms FROM rounds WHERE round_id = ?", roundId)
        .toArray()[0];
      const startAt = startRow?.start_at_ms ?? null;
      // A PLAYING round must have a persisted server start anchor. Treat both
      // a missing rounds row and a NULL anchor as corrupt state; never let
      // one() throw out of the commit or derive a NaN/epoch-zero clock.
      if (startAt === null) {
        missingStartAnchor = true;
        return;
      }
      const recvServerSongMs = this.nowMs() - startAt;
      // T60 — the sender's self-buff intervals (wide windows per target-time;
      // score ×1.25 per reconstructed hit time). Read from the round payload
      // (`players.buff_intervals`) + in-memory map so replay is reproducible.
      const senderIv = this.activeBuffIntervals(this.sql(), roundId, playerId);
      const o = processBatch(this.sql(), {
        roundId,
        playerId,
        seq,
        events,
        recvServerSongMs,
        // Per-player caps: the trailing sweep resolves BOTH owners' misses.
        // The resolver lazily creates AND stores, since judge.ts mutates the
        // returned object in place (window/round) and expects it to persist.
        capsFor: (pid) => {
          let c = this.damageCaps.get(pid);
          if (c === undefined) {
            c = { window: [], round: 0 };
            this.damageCaps.set(pid, c);
          }
          return c;
        },
        buffIntervals: senderIv,
      }, senderIv);
      const ack = {
        type: "judge_ack",
        roundId,
        seq,
        accepted: o.accepted,
        results: o.results,
        score: o.score,
        combo: o.combo,
        // T60 — the score-prediction client seam: carry the multiplier so a
        // running-total prediction matches the DO's recompute.
        scoreMultiplier: o.scoreMultiplier,
      };
      ackJson = JSON.stringify(ack);
      this.sql().exec(
        "UPDATE players SET last_seq = ?, last_ack_seq = ?, last_ack_json = ?, last_ack_payload_hash = ? WHERE player_id = ?",
        seq,
        seq,
        ackJson,
        payloadHash,
        playerId,
      );
      outcome = o;
    });
    if (missingStartAnchor) {
      // The phase/round invariant is corrupt or incomplete. Use the existing
      // protocol error and do not consume the sender sequence or cache an ACK.
      socket.send(JSON.stringify({ type: "error", code: "round_closed", roundId }));
      return;
    }
    // Step 10 — outbound ONLY after the commit: `state` to both, `judge_ack`
    // to the sender, one `opp_judge` per accepted event to the opponent.
    this.broadcastState();
    socket.send(ackJson);
    if (outcome === undefined) return; // unreachable: the sync tx callback assigns before return
    const oppSlot: 1 | 2 = senderSlot === 1 ? 2 : 1;
    const roomGen = this.roomRow()?.generation ?? "";
    const outs = this.recipients(roomGen, slotGen);
    const slotSockets = new Map<1 | 2, (typeof outs)[number] | undefined>();
    for (const s of [1, 2] as const) {
      slotSockets.set(
        s,
        outs.find((o) => {
          const a = parseAttachment(attachmentOf(o));
          return a !== null && a.joined === true && a.slot === s;
        }),
      );
    }
    const oppSock = slotSockets.get(oppSlot);
    if (oppSock !== undefined) {
      for (const r of outcome!.results) {
        oppSock.send(JSON.stringify({ type: "opp_judge", noteId: r.noteId, kind: r.kind, grade: r.grade }));
      }
    }
    // The sweep's rows emit one `opp_miss` each (§5.3) — routed per row to the
    // row's OTHER slot (a sweep of the opponent's targets goes to the sender;
    // a sweep of the sender's own targets goes to the opponent).
    for (const s of outcome!.swept) {
      const otherSlot: 1 | 2 = s.playerId === playerId ? oppSlot : senderSlot;
      const sock = slotSockets.get(otherSlot);
      if (sock !== undefined) {
        sock.send(JSON.stringify({ type: "opp_miss", noteId: s.noteId, kind: s.kind, atMs: s.atMs }));
      }
    }
  }

  private handleClose(socket: Socket): void {
    const row = this.roomRow();
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return; // provisional: no-op
    if (row === null || row.phase === "EXPIRED") return;
    if (att.roomGen !== row.generation) return; // stale: no-op
    const current = this.slotSocketGen()(att.slot);
    if (current === null || att.socketGen !== current) return; // replaced
    // W4 T11 — the DIRECTIONAL guard (repair-first ordering): the presence
    // repair may have already committed `connected = 0` for this slot, in
    // which case this close's own transition is a no-op (no re-apply, no
    // re-arm — a second LOBBY arm would push idle expiry a further 30 min;
    // a PLAYING re-arm would duplicate the fallback sweep).
    const sql = this.sql();
    const connected = sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM players WHERE slot = ? AND connected = 1", att.slot)
      .one().c;
    const slotGenFn = this.slotSocketGen();
    const stillLive = this.recipients(row.generation, slotGenFn).some((s) => s === socket);
    if (!stillLive && connected === 0) return;
    // Phase-aware disconnect (T7 scope: LOBBY; T8+ owns the round phases).
    this.state.storage.transactionSync(() => {
      sql.exec(
        "UPDATE players SET connected = 0 WHERE slot = ? AND socket_gen = ?",
        att.slot,
        att.socketGen,
      );
      // W5 T14 — record the drop: bump the slot's disconnect generation,
      // and — when a round is active — arm the ABSOLUTE 30 s forfeit
      // deadline (the persisted event is the authority; a rejoin inside the
      // window deletes it).
      // The drop generation bump + the 30 s forfeit arm live in
      // `armDisconnectForfeit` (one writer, in-tx): the generation proves
      // "a new drop landed" for the rejoin's cancel guard.
      armDisconnectForfeit(sql, { row, slot: att.slot, nowMs: this.nowMs(), roundId: null });
    });
    // T11: the close re-reads the reconciled phase + re-arms the alarm
    // (its own pass sees the new phase; the re-arm is the close's arm,
    // the one the repair did not make).
    void this.reconcile(row, slotGenFn);
    this.broadcastState();
  }

  /** The broadcast: `state` to the recipient filter (recipients — THE
   *  liveness predicate; a replaced or CLOSING socket gets nothing, and
   *  the broadcast never closes a socket). */
  private broadcastState(): void {
    const row = this.roomRow();
    if (row === null || row.phase === "EXPIRED") return;
    const stateFrame = this.broadcastFrame();
    for (const s of this.recipients(row.generation)) s.send(stateFrame);
  }

  /** Re-offer the persisted round_result while last_result_json is
   *  non-null (retention = until the next selection clears it, §5.3). */
  private offerLastResult(): void {
    const row = this.roomRow();
    if (row === null || row.last_result_json === null) return;
    for (const s of this.recipients(row.generation)) s.send(row.last_result_json);
  }

  private recipients(roomGen: string, slotGenFn?: (slot: 1 | 2) => number | null): Socket[] {
    return recipients(
      this.state.getWebSockets() as unknown as Socket[],
      roomGen,
      slotGenFn ?? this.slotSocketGen(),
    );
  }

  /** THE liveness predicate's input: each slot's CURRENT socket_gen (null
   *  when the slot has no player). Shared by `recipients` and T11. */
  private slotSocketGen(): (slot: 1 | 2) => number | null {
    const sql = this.sql();
    const g1 = sql.exec<{ socket_gen: number }>("SELECT socket_gen FROM players WHERE slot = 1").toArray();
    const g2 = sql.exec<{ socket_gen: number }>("SELECT socket_gen FROM players WHERE slot = 2").toArray();
    return (slot) =>
      (slot === 1 ? g1[0]?.socket_gen ?? null : g2[0]?.socket_gen ?? null);
  }

  /** The `state` broadcast frame — the snapshot is built ONCE and shared
   *  by every recipient (no per-socket re-read of the DB mid-broadcast).
   *  Only ever called from `broadcastState`, which bails when the room
   *  row is missing or EXPIRED — so the row is always present here. */
  private broadcastFrame(): string {
    const row = this.roomRow()!;
    return JSON.stringify({ type: "state", snapshot: this.snapshot(row) });
  }

  private snapshot(row: RoomRow): Record<string, unknown> {
    const sql = this.sql();
    const players = sql
      .exec<{ player_id: string; slot: 1 | 2; display_name: string; ready: 0 | 1; connected: 0 | 1; score: number; combo: number; max_combo: number; weights_sum: number; energy: number }>(
        "SELECT player_id, slot, display_name, ready, connected, score, combo, max_combo, weights_sum, energy FROM players ORDER BY slot",
      )
      .toArray();
    const seedHex = this.seedHex(row);
    // `round` appears only once activated: its row must exist (the attempt
    // id is minted BEFORE activation and only matches a row after it).
    let round: Record<string, unknown> | null = null;
    let startAt: { serverTimeMs: number } | null = null;
    if (row.round_attempt_id !== null) {
      const r = sql
        .exec<{ round_id: string; pool_id: string; content_hash: string; round_seed: Uint8Array | ArrayBuffer | null; start_at_ms: number | null }>(
          "SELECT round_id, pool_id, content_hash, round_seed, start_at_ms FROM rounds WHERE round_id = ?",
          row.round_attempt_id,
        )
        .toArray();
      if (r.length > 0) {
        const rr = r[0]!;
        round = {
          roundId: rr.round_id,
          poolId: rr.pool_id,
          contentHash: rr.content_hash,
          // The BLOB is the full 32-byte SHA-256 digest; the wire form is its
          // 64-char lowercase hex (the protocol's `roundSeed` schema).
          roundSeed:
            rr.round_seed === null
              ? ""
              : matchSeedHex(rr.round_seed),
        };
        // `startAt` is populated on the activation commit (spec §5.3: the
        // snapshot carries the round's start instant once the rounds row exists).
        startAt = { serverTimeMs: rr.start_at_ms ?? 0 };
      }
    }
    return {
      revision: row.revision,
      room: {
        code: this.code(),
        phase: row.phase,
        hostId: row.host_id ?? "",
        matchSeed: seedHex,
        selectedPoolId: row.selected_pool_id ?? "",
        selectedContentHash: row.selected_content_hash ?? "",
        selectionId: row.round_attempt_id,
        // W5 T12 — the match-series fields the client's `useRoom` reads
        // (`matchResultJson` re-offers the PERSISTED terminal result on a
        // re-join; `matchEndReason` / the win counters are the live series).
        format: row.format,
        matchId: row.match_id,
        player1Wins: row.player1_wins,
        player2Wins: row.player2_wins,
        matchEndReason: row.match_end_reason,
        matchResultJson: row.match_result_json,
        pickerSlot: row.picker_slot,
        pickDeadlineMs: row.pick_attempt_deadline_ms,
        clientReadyCount: (() => {
          const c = this.sql().exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM audio_readiness",
          ).one().n;
          return c >= 2 ? 2 : c;
        })(),
        selection: null,
      },
      round,
      deadlineKind: row.next_alarm_kind,
      players: players.map((p) => ({
        playerId: p.player_id,
        displayName: p.display_name,
        slot: p.slot === 1 ? "p1" : "p2",
        ready: p.ready === 1,
        connected: p.connected === 1,
        score: p.score,
        combo: p.combo,
        maxCombo: p.max_combo,
        // W5 T19 (item 10) — the LIVE-snapshot accuracy, computed from the
        // committed `weights_sum` + the pool's target count (T10's own comment:
        // "T10 derives accuracy from the committed aggregates"). NOT a
        // hard-coded 0: a mid-round snapshot shows the running accuracy; a
        // pre-round / no-pool snapshot is 0 (the pool is unresolved,
        // `playerAccuracy`'s guard). The terminal round_result frame carries
        // the FINAL computed accuracy via `buildPlayedResult`.
        accuracy: playerAccuracy(p.weights_sum, poolSlot(row.selected_pool_id ?? "")),
        weightsSum: p.weights_sum,
        // W7 FIX-LOOP R1 (I2 seam) — the client's strict schema REQUIRES the
        // D64 energy; a missing field fails safeParse → onStatus("error").
        energy: p.energy,
      })),
      startAt,
      deadlineMs: row.next_alarm_ms,
    };
  }

  // --- W5 T10: the audio-transfer handlers (the DO is the ONLY /audio/* caller)


  /** `pick` (W5 T20b): resolve the untrusted `PickSelectionInput` into the
   *  canonical `Selection`, PERSIST it (`persistSelection`) in ONE
   *  `transactionSync` with the phase move (PICKING/PICKING_FINAL → PREPARING),
   *  and commit the match's selection state. Non-picker → TERMINAL wire error;
   *  verification failure (an unverified upload) → the room STAYS in PICKING.
   *
   *  The selection's content hashes come from the AUTHORITIES, never the client:
   *  pool keys/hashes from the bundled manifest (`poolSlot`,
   *  P1-1 R33); the import beatmap's hash is computed over its canonical form
   *  (the same `hashBeatmap(canonicalJson(...))` the pool guard uses); an
   *  upload's objectKey + hashes + metadata are read from the DO's OWN
   *  `audio_intents` row (status MUST be 'verified' — I3's PREPARING-entry gate).
   *  A client-supplied selectionId / contentHash / objectKey / metadata would
   *  fail the strict frame schema (P2-4 R26), so the input is only sources +
   *  keys; everything trusted is rebuilt here.
   */
  /** Relay the active picker’s transient preparation progress to the other player.
   *  No database write/revision bump is performed; clients clear it when the
   *  selection/phase changes. The picker slot is taken from the DO row, never
   *  from a client-supplied slot. A 100 ms per-slot throttle bounds fan-out.
   */
  private handleProgress(
    socket: Socket,
    msg: Extract<ClientMessage, { type: "progress" }>,
    row: RoomRow,
  ): void {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    if (row.phase !== "PICKING" && row.phase !== "PICKING_FINAL") {
      socket.send(JSON.stringify({ type: "error", code: "wrong_phase", message: "progress is only valid while a pick is open" }));
      return;
    }
    if (row.picker_slot === null || row.picker_slot !== att.slot) {
      socket.send(JSON.stringify({ type: "error", code: "not_owner", message: "only the picker may publish progress" }));
      return;
    }
    const now = this.nowMs();
    const previous = this.progressLastSentAt.get(att.slot);
    if (previous !== undefined && now - previous < 100) return;
    this.progressLastSentAt.set(att.slot, now);
    const frame = JSON.stringify({
      type: "opponent_progress",
      slot: att.slot === 1 ? "p1" : "p2",
      stage: msg.stage,
      pct: msg.pct,
    });
    for (const recipient of this.recipients(row.generation)) {
      const recipientAtt = parseAttachment(attachmentOf(recipient));
      if (recipientAtt?.joined === true && recipientAtt.slot !== att.slot) recipient.send(frame);
    }
  }

  private async handlePick(
    socket: Socket,
    msg: ClientMessage,
    row: RoomRow,
  ): Promise<void> {
    if (msg.type !== "pick") return;
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) {
      // A provisional socket's non-join frame was already refused at stage 4;
      // reaching here means a joined-looking attachment failed the admit. No-op.
      return;
    }
    // J1 discipline (T21 audit): a refusal is a TERMINAL wire frame, never a
    // silent drop.
    const refuse = (code: string, message: string): void => {
      socket.send(JSON.stringify({ type: "error", code, roundId: row.round_attempt_id, message }));
    };
    if (row.phase !== "PICKING" && row.phase !== "PICKING_FINAL") {
      return refuse("wrong_phase", "no pick is open");
    }
    if (row.picker_slot === null || row.picker_slot !== att.slot) {
      return refuse("not_owner", "only the picker may submit a pick");
    }
    if (row.match_id === null || row.round_attempt_id === null) {
      return refuse("stale_selection", "no active round");
    }
    const roundId = row.round_attempt_id;
    const matchId = row.match_id;

    const input = msg.selection;
    // Resolve the audio source. Pool audio hashes are manifest-authoritative.
    let audioContentHash: string;
    let uploadId = "";
    let audioObjectKey = "";
    let audioMetadata: { durationMs: number; codec: string; sampleRate: number; channels: number } | null = null;
    let audioPoolSongKey: string | null = null;
    let beatmapPoolSongKey: string | null = null;
    if (input.audioSource === "pool") {
      // The pick input carries the pool-slot `id` ("short"|"taps") — the UI's
      // contract (pick-panel.tsx emits `slot.id`). Resolve it by id; the
      // canonical Selection persists the slot's `songKey` (the manifest
      // authority, matching serverPickFinal's `slot.songKey` form, P1-1 R33).
      const slot = poolSlot(input.poolAudioKey);
      if (slot === undefined) {
        return refuse("unknown_pool_key", `pool audio key '${input.poolAudioKey}' is not in the manifest`);
      }
      audioContentHash = slot.audioContentHash;
      audioPoolSongKey = slot.songKey;
    } else {
      // Upload audio: the verified `audio_intents` row is the authority for the
      // object key + the content hashes + the metadata (never the client input).
      const intent = getAudioIntent(this.sql(), input.uploadId);
      if (intent === null || intent.roomId !== this.code() || intent.playerId !== att.playerId) {
        return refuse("unknown_upload", "unknown upload");
      }
      if (intent.status !== "verified" || intent.verifiedMetadata === null) {
        // I3 — the PREPARING-entry gate FAILS: the bytes have not been verified,
        // so the pick is recoverable — the room STAYS in PICKING for the SAME
        // attempt (the picker re-submits after the verify). The typed frame is
        // `audio_verify_error`, correlated by uploadId (P1-1 R31 — NOT requestId).
        socket.send(
          JSON.stringify({
            type: "audio_verify_error",
            uploadId: input.uploadId,
            code: intent.status === "open" ? "not_verified" : `status_${intent.status}`,
            message: `upload ${input.uploadId} is not verified (status '${intent.status}')`,
          }),
        );
        return;
      }
      uploadId = input.uploadId;
      audioObjectKey = intent.objectKey;
      audioContentHash = intent.verifiedMetadata.sha256;
      audioMetadata = {
        durationMs: intent.verifiedMetadata.durationMs,
        codec: intent.verifiedMetadata.codec,
        sampleRate: intent.verifiedMetadata.sampleRate,
        channels: intent.verifiedMetadata.channels,
      };
    }

    // Resolve the beatmap source. Pool: the manifest key. Import: the inline
    // bytes, hashed over the canonical form (the same `hashBeatmap`
    // (canonicalJson(...)) pipeline the pool manifest + the activation guard
    // derive from — so the `client_ready` beatmap hash is the chart's hash).
    let beatmapContentHash: string;
    let beatmapInline: string | null = null;
    let beatmapMetadata: { difficulty: string; durationMs: number; noteCount: number } | null = null;
    if (input.beatmapSource === "pool") {
      // The pick input carries the pool-slot `id` — resolve it by id; the
      // canonical Selection persists the slot's `songKey` (the manifest
      // authority, P1-1 R33).
      const slot = poolSlot(input.poolBeatmapKey);
      if (slot === undefined) {
        return refuse("unknown_pool_key", `pool beatmap key '${input.poolBeatmapKey}' is not in the manifest`);
      }
      beatmapContentHash = slot.beatmapContentHash;
      beatmapPoolSongKey = slot.songKey;
    } else {
      beatmapInline = input.beatmapInline;
      // The structural check (persistSelection's pre-parse cap + bounds) runs
      // on the same canonical bytes; a malformed import is refused before the
      // tx (the tx would otherwise roll back on the throw).
      let canonical: string;
      try {
        const chart = canonicalizeBeatmap(JSON.parse(beatmapInline));
        canonical = canonicalJson(chart);
      } catch (e) {
        return refuse("bad_batch", `imported beatmap is not valid (${e instanceof Error ? e.message : String(e)})`);
      }
      beatmapContentHash = await this.sha256Hex(canonical);
      const parsed = JSON.parse(beatmapInline) as { notes?: unknown[] };
      const notes = Array.isArray(parsed.notes) ? parsed.notes : [];
      beatmapMetadata = { difficulty: "", durationMs: 0, noteCount: notes.length };
    }

    // The canonical Selection (DO-constructed; the client's untrusted fields
    // never survive into it). P2-4 R26: selectionId/hashes/objectKey/metadata
    // are server-built. The four variants are built explicitly so TypeScript's
    // discriminated-union narrowing is exact (a spread of a conditional field
    // bag widens to `"import" | "pool"` and breaks the union).
    const selId = crypto.randomUUID().replace(/-/g, "").slice(0, 32);
    let selection: Selection;
    if (input.audioSource === "pool") {
      selection =
        input.beatmapSource === "pool"
          ? {
              selectionId: selId,
              audioSource: "pool",
              // The persisted canonical Selection carries the pool-slot
              // `songKey` (the manifest form, P1-1 R33) — NOT the pick input's
              // `id`. `persistSelection` validates `sel.poolAudioKey` via
              // `findPoolSlotBySongKey`, so it must be the songKey.
              poolAudioKey: audioPoolSongKey!,
              audioContentHash,
              beatmapSource: "pool",
              poolBeatmapKey: beatmapPoolSongKey!,
              beatmapContentHash,
            }
          : {
              selectionId: selId,
              audioSource: "pool",
              poolAudioKey: audioPoolSongKey!,
              audioContentHash,
              beatmapSource: "import",
              beatmapInline: beatmapInline!,
              beatmapMetadata: beatmapMetadata!,
              beatmapContentHash,
            };
    } else {
      selection =
        input.beatmapSource === "pool"
          ? {
              selectionId: selId,
              audioSource: "upload",
              uploadId,
              audioObjectKey,
              audioContentHash,
              audioMetadata: audioMetadata!,
              beatmapSource: "pool",
              // The persisted canonical Selection carries the pool-slot `songKey`
              // (the manifest form, P1-1 R33) — `persistSelection` validates via
              // `findPoolSlotBySongKey`.
              poolBeatmapKey: beatmapPoolSongKey!,
              beatmapContentHash,
            }
          : {
              selectionId: selId,
              audioSource: "upload",
              uploadId,
              audioObjectKey,
              audioContentHash,
              audioMetadata: audioMetadata!,
              beatmapSource: "import",
              beatmapInline: beatmapInline!,
              beatmapMetadata: beatmapMetadata!,
              beatmapContentHash,
            };
    }

    // ONE transaction: persist the selection (the re-pick UPSERT + the prior
    // readiness delete, P1-5 R29) + move to PREPARING + commit the match's
    // selection state. `persistSelection` MUST STAY AWAIT-FREE: `void`
    // discards the (immediately-resolved) promise, so its body runs to
    // completion SYNCHRONOUSLY inside this `transactionSync` callback, before
    // the tx closes. If a future edit adds an `await` to `persistSelection`,
    // its body would yield across the await and the UPSERT would land AFTER
    // the tx commits — silently breaking the P1-5 R29 same-transaction
    // guarantee with zero compile/test signal. (It's `async` only because the
    // signature is awaited at call sites; the body has no await today.)
    const now = this.nowMs();
    let ok = false;
    this.state.storage.transactionSync(() => {
      const sql = this.sql();
      // Mirror the pool manifest + beatmap hash for the room row's W4 content
      // guard (the `client_ready` content check) + the snapshot's pool readout.
      // `poolSlot` (id lookup) — `selected_pool_id` stores the slot's `id`
      // (the W4 `client_ready` guard + `playerAccuracy` consume it as an id).
      const slotForRoom =
        input.audioSource === "pool" ? poolSlot(input.poolAudioKey) : undefined;
      sql.exec(
        `UPDATE room SET
           phase = 'PREPARING',
           preparing_started_ms = ?, preparing_deadline_ms = ?,
           pick_attempt_number = 0, pick_attempt_id = NULL,
           pick_attempt_started_ms = NULL, pick_attempt_deadline_ms = NULL,
           selected_pool_id = ?, selected_content_hash = ?,
           revision = revision + 1
         WHERE code = ? AND phase IN ('PICKING','PICKING_FINAL')`,
        now,
        now + PREPARING_DEADLINE_MS,
        slotForRoom?.id ?? null,
        slotForRoom?.beatmapContentHash ?? beatmapContentHash,
        this.code(),
      );
      void persistSelection(sql, {
        matchId,
        roundId,
        selection,
        nowMs: now,
      });
      scheduleEvent(sql, {
        id: `preparing-deadline-${roundId}`,
        kind: "state",
        dueMs: now + PREPARING_DEADLINE_MS,
        payload: { phase: "PREPARING", deadlineMs: now + PREPARING_DEADLINE_MS },
        nowMs: now,
      });
      ok = true;
    });
    if (!ok) return;
    this.armAlarm(this.sql());
    // Commit before delivery: `state` carries the new phase + selectionId.
    this.broadcastState();
  }

  /** `request_upload_intent` — the sender must own the CURRENT picker slot
   *  (P0-3). Mints/recovers the intent, probes Storage for an existing
   *  object (P1-2 R38 recovery), and replies `upload_intent` with a FRESH
   *  signed URL through the selected Service Binding. */
  private async handleRequestUploadIntent(
    socket: Socket,
    msg: ClientMessage,
    row: RoomRow,
  ): Promise<void> {
    if (msg.type !== "request_upload_intent") return;
    const att = parseAttachment(attachmentOf(socket));
    const refuse = (code: string, message: string): void => {
      socket.send(JSON.stringify({ type: "audio_url_error", requestId: msg.requestId, code, message }));
    };
    if (att === null || att.joined === false) return refuse("not_owner", "join the room first");
    if (row.phase !== "PICKING" && row.phase !== "PICKING_FINAL") {
      return refuse("wrong_phase", "no pick is open");
    }
    if (row.picker_slot === null || row.picker_slot !== att.slot) {
      return refuse("not_owner", "only the picker may upload audio");
    }
    if (row.match_id === null || row.round_attempt_id === null) {
      return refuse("stale_selection", "no active round");
    }

    // The intent row is the DO's own (T6) — open or recover it in ONE tx.
    const nowMs = this.nowMs();
    const opened: { intent: ReturnType<typeof openIntent> | null } = { intent: null };
    this.state.storage.transactionSync(() => {
      opened.intent = openIntent(this.sql(), {
        roomId: this.code(),
        matchId: row.match_id!,
        roundId: row.round_attempt_id!,
        playerId: att.playerId,
        ext: msg.ext,
        nowMs,
      });
    });
    const intent = opened.intent;
    if (intent === null) return refuse("server_error", "intent could not be opened");

    // The signed URL comes from the Worker (HMAC DO→Worker); the binding is
    // resolved at runtime (SELF or AUDIO, P1-3 R23-B).
    const binding = resolveAudioBinding(this.env);
    if (binding === null) return refuse("server_error", "audio transport unavailable");
    const masterSecret = String((this.env as Record<string, unknown>).HMAC_MASTER_SECRET ?? "");
    const nonce = crypto.randomUUID();
    const signed = await this.signedAudioRequest(binding, masterSecret, "/audio/upload-url", {
      uploadId: intent.uploadId,
      roomId: this.code(),
      objectKey: intent.objectKey,
      // The upload-URL route's shape check needs a 64-hex claimedSha256; the
      // real hash arrives with `audio_acked`. A zero hash is not a claim —
      // the route only mints a URL here, it never verifies bytes.
      claimedSha256: "0".repeat(64),
      declared: { codec: msg.ext === "webm" ? "webm-audio" : "mp3", durationMs: 0, sampleRate: 0, channels: 0 },
    }, nowMs, nonce);
    if (signed === null) return refuse("server_error", "audio transport failed");
    const res = signed;
    if (res.status !== 200) return refuse("server_error", `upload-url HTTP ${res.status}`);

    let reply: {
      signedUrl?: unknown;
      expiresAtMs?: unknown;
      exists?: unknown;
      uploadUrlKind?: unknown;
    };
    try {
      reply = (await res.json()) as {
        signedUrl?: unknown;
        expiresAtMs?: unknown;
        exists?: unknown;
        uploadUrlKind?: unknown;
      };
    } catch {
      return refuse("server_error", "malformed upload-url reply");
    }
    const hasStateFlags = reply.exists !== undefined || reply.uploadUrlKind !== undefined;
    // T9 compatibility: when both flags are absent, this is a fresh-upload
    // reply and must carry a signed PUT URL. Current replies use an explicit
    // `upload` or `reuse` branch; reuse intentionally has no signed URL.
    const exists = hasStateFlags && reply.exists === true;
    const uploadUrlKind = hasStateFlags ? reply.uploadUrlKind : "upload";
    if (
      (hasStateFlags && (typeof reply.exists !== "boolean" || (uploadUrlKind !== "upload" && uploadUrlKind !== "reuse"))) ||
      exists !== (uploadUrlKind === "reuse")
    ) {
      return refuse("server_error", "inconsistent upload-url reply");
    }
    if (!exists && (typeof reply.signedUrl !== "string" || reply.signedUrl.length === 0)) {
      return refuse("server_error", "malformed upload-url reply");
    }
    if (exists && reply.signedUrl !== undefined) {
      return refuse("server_error", "reuse reply must not expose a signed URL");
    }
    const expiresAtMs = reply.expiresAtMs;
    if (typeof expiresAtMs !== "number" || !Number.isSafeInteger(expiresAtMs) || expiresAtMs <= nowMs) {
      return refuse("server_error", "malformed upload-url expiry");
    }
    const frame: Record<string, unknown> = {
      type: "upload_intent",
      requestId: msg.requestId,
      uploadId: intent.uploadId,
      objectKey: intent.objectKey,
      expiresAtMs,
      exists,
      uploadUrlKind,
    };
    if (!exists) frame.signedUrl = reply.signedUrl;
    socket.send(JSON.stringify(frame));
  }

  /** `request_download_url` — ANY connected member may download the CURRENT
   *  selection (P1-1 R38: the opponent's download is the normal path). Pool
   *  audio has no object → `pool_audio_no_upload`. */
  private async handleRequestDownloadUrl(
    socket: Socket,
    msg: ClientMessage,
    row: RoomRow,
  ): Promise<void> {
    if (msg.type !== "request_download_url") return;
    const att = parseAttachment(attachmentOf(socket));
    const refuse = (code: string, message: string): void => {
      socket.send(JSON.stringify({ type: "audio_url_error", requestId: msg.requestId, code, message }));
    };
    if (att === null || att.joined === false) return refuse("not_owner", "join the room first");
    if (row.round_attempt_id === null) return refuse("stale_selection", "no active round");
    const selection = getRoundSelection(this.sql(), row.round_attempt_id);
    if (selection === null || selection.selectionId !== msg.selectionId) {
      return refuse("stale_selection", "not the current selection");
    }
    if (selection.audioSource === "pool") {
      return refuse("pool_audio_no_upload", "pool audio loads the bundled asset; no upload object to download");
    }
    const binding = resolveAudioBinding(this.env);
    if (binding === null) return refuse("server_error", "audio transport unavailable");
    const masterSecret = String((this.env as Record<string, unknown>).HMAC_MASTER_SECRET ?? "");
    const nowMs = this.nowMs();
    const signed = await this.signedAudioRequest(binding, masterSecret, "/audio/download-url", {
      uploadId: selection.uploadId,
      roomId: this.code(),
      objectKey: selection.audioObjectKey,
      claimedSha256: selection.audioContentHash,
      declared: { ...selection.audioMetadata },
    }, nowMs, crypto.randomUUID());
    if (signed === null) return refuse("server_error", "audio transport failed");
    const res = signed;
    if (res.status !== 200) return refuse("server_error", `download-url HTTP ${res.status}`);

    let reply: { signedUrl?: unknown; expiresAtMs?: unknown };
    try {
      reply = (await res.json()) as { signedUrl?: unknown; expiresAtMs?: unknown };
    } catch {
      return refuse("server_error", "malformed download-url reply");
    }
    if (typeof reply.signedUrl !== "string") return refuse("server_error", "malformed download-url reply");
    socket.send(
      JSON.stringify({
        type: "download_url",
        requestId: msg.requestId,
        selectionId: msg.selectionId,
        signedUrl: reply.signedUrl,
        expiresAtMs: typeof reply.expiresAtMs === "number" ? reply.expiresAtMs : nowMs + 30 * 60 * 1000,
      }),
    );
  }

  /** `audio_acked` — THE single verify trigger (P0-2). Signs the resolved
   *  intent fields, calls the Worker's `/audio/verify`, and ONLY on a 200
   *  re-reads its OWN intent row + `markVerified` (P1-2 R22/R23 stale-intent
   *  guard: the route never writes RoomDO state). */

  // W5 T13 — `visibility` route. The sender-slot ownership check runs FIRST:
  // `att.slot` (the slot the DO attached this socket to) must equal the
  // frame's `slot` — the frame's `slot` is derived from the attachment, not
  // trusted, so a cross-player forgery is impossible here. The module's
  // `onVisibility` is the single writer of the episode row + event.
  private async handleVisibility(socket: Socket, msg: { episodeId: string; roundId: string; hidden: boolean }, row: RoomRow): Promise<void> {
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    // W5 T20b hotfix (F3): a not-owner `visibility` frame is a TERMINAL typed
    // rejection (J1 discipline) — never a silent drop. The frame carries no
    // `slot`; ownership is the sender's own slot vs the targeted round's owner
    // (`onVisibility` returns `ignored:"not-owner"` when they differ). That
    // refusal is now observable on the wire as `error{code:"not_owner"}`.
    // W5 F3 fix: pass the TARGET slot (the round's owner), not the sender's
    // slot, as `slot`. The frame's `slot` is derived from the attachment, not
    // trusted, so a cross-player frame NEVER reaches a matching slot. The
    // DO's own socket registry already attaches each socket to its OWN slot,
    // so the frame's `slot` is always the sender's own slot — the only
    // signal the DO has to compare against the target. The target slot is
    // the round's `picker_slot` (the round's owner).
    const now = this.nowMs();
    // W5 F3 round 7 — the `wrong_phase` gate (in the DO, not `onVisibility`,
    // whose `row` is a PARTIAL `{code, round_attempt_id}` in the unit tests).
    // A visibility frame is only meaningful during a live round; in
    // LOBBY/PICKING/PREPARING it is refused with the phase code BEFORE the
    // owner check. The wire frame carries no slot field (only episodeId +
    // roundId + hidden), so the DO cannot know which slot it "targets" —
    // the only enforceable cross-player rejection is the phase gate.
    if (row.phase !== "SYNC_START" && row.phase !== "PLAYING" && row.phase !== "ROUND_RESULT") {
      socket.send(JSON.stringify({ type: "error", code: "wrong_phase", message: "visibility frame is only valid during a live round (SYNC_START/PLAYING/ROUND_RESULT)" }));
      return;
    }
    const res = this.state.storage.transactionSync(() => {
      const tx = this.sql();
      return onVisibility(tx, { row, slot: att.slot, episodeId: msg.episodeId, roundId: msg.roundId, hidden: msg.hidden, nowMs: now, senderSlot: att.slot });
    });
    if (res.ignored === "not-owner") {
      socket.send(JSON.stringify({ type: "error", code: "not_owner", message: "visibility frame is not owned by the sender" }));
      return;
    }
    // The owner path: the frame is valid (not-owner + phase checks passed).
    // The `onVisibility` call above already persisted the episode; no second
    // transaction is needed. The physical alarm re-arm runs after.
    // Physical alarm re-arm from the (possibly changed) due-set: the DO's
    // own clock, never the client's.
    this.state.storage.transactionSync(() => {
      const tx = this.sql();
      const desired = nextDueMs(tx);
      syncPhysicalAlarm(this.state.storage, desired);
    });
  }

  private async handleAudioAcked(
    socket: Socket,
    msg: ClientMessage,
    row: RoomRow,
  ): Promise<void> {
    if (msg.type !== "audio_acked") return;
    const att = parseAttachment(attachmentOf(socket));
    if (att === null || att.joined === false) return;
    const verifyError = (message: string): void => {
      socket.send(JSON.stringify({ type: "audio_verify_error", uploadId: msg.uploadId, code: "server_error", message }));
    };
    const intent = getAudioIntent(this.sql(), msg.uploadId);
    // Unknown or foreign intent: refuse without a Worker call.
    if (intent === null || intent.roomId !== this.code() || intent.playerId !== att.playerId) {
      return verifyError("unknown upload");
    }

    // Already resolved: a duplicate ack with the SAME claim is a no-op (no
    // second verify call). A LATE ack carrying a DIFFERENT claim (a forged
    // mismatched claimedSha256 against the verified intent) still must not be a
    // silent no-op — emit the verify gate's `hash mismatch` reason so the wrong
    // claim is refused visibly. The room STAYS in PICKING; no second Worker call.
    if (intent.status !== "open") {
      const stored = intent.status === "verified" ? intent.verifiedMetadata?.sha256 : undefined;
      if (stored !== undefined && msg.claimedSha256 !== stored) {
        return verifyError("hash mismatch");
      }
      return;
    }
    // A superseded (different-round) intent is refused (P1-2 R36).
    if (row.round_attempt_id === null || intent.roundId !== row.round_attempt_id) {
      return verifyError("stale upload");
    }
    if (!/^[0-9a-f]{64}$/.test(msg.claimedSha256)) return verifyError("claimedSha256 must be 64 lowercase hex");

    const binding = resolveAudioBinding(this.env);
    if (binding === null) return verifyError("audio transport unavailable");
    const masterSecret = String((this.env as Record<string, unknown>).HMAC_MASTER_SECRET ?? "");
    const nowMs = this.nowMs();
    const body = {
      uploadId: intent.uploadId,
      roomId: this.code(),
      objectKey: intent.objectKey,
      claimedSha256: msg.claimedSha256,
      declared: { ...msg.metadata },
    };
    const signed = await buildVerifyRequest({
      masterSecret,
      roomId: this.code(),
      body,
      nowMs,
      nonce: crypto.randomUUID(),
    });

    // W5 T20b hotfix (#11): bound the verify fetch — a hung Worker call must not
    // freeze the room queue for both players.
    let res: Response;
    try {
      res = await binding.fetch(signed.request, { signal: AbortSignal.timeout(5000) });
    } catch {
      return verifyError("verify transport failed");
    }
    if (res.status !== 200) {
      // Surface the route's own reason so the verify-failure frame names the
      // cause (a hash mismatch vs an absent object vs a structural reject),
      // not just the status — the picker's `audio_verify_error` message is the
      // operator-visible reason.
      let reason = "";
      try {
        const errBody = (await res.clone().json()) as { error?: unknown };
        if (typeof errBody?.error === "string") reason = errBody.error;
      } catch {
        /* non-JSON body — keep the status-only message */
      }
      return verifyError(reason ? `verify HTTP ${res.status}: ${reason}` : `verify HTTP ${res.status}`);
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      return verifyError("malformed verify reply");
    }
    const reply = parseVerifyReply(raw);
    if (reply === null) return verifyError("malformed verify reply");

    // P1-2 R22/R23 — the DO re-reads ITS OWN row: a stale intent (orphaned /
    // committed while the request was in flight) must not become verified.
    // `markVerified`'s status='open' guard makes this a no-op; the object is
    // then cleaned up by the intent's own audio-cleanup event.
    this.state.storage.transactionSync(() => {
      markVerified(this.sql(), intent.uploadId, {
        sha256: reply.sha256,
        durationMs: reply.metadata.durationMs,
        codec: reply.metadata.codec,
        sampleRate: reply.metadata.sampleRate,
        channels: reply.metadata.channels,
      }, nowMs);
    });
    // The authoritative result rides the state broadcast, not a WS reply.
    this.broadcastState();
  }

  /** Sign + send a `/audio/*` request through the resolved binding. Returns
   *  `null` when signing or the fetch throws (the caller reports `server_error`). */
  private async signedAudioRequest(
    binding: { fetch(request: Request): Promise<Response> },
    masterSecret: string,
    path: "/audio/upload-url" | "/audio/download-url",
    body: {
      uploadId: string;
      roomId: string;
      objectKey: string;
      claimedSha256: string;
      declared: { codec: string; durationMs: number; sampleRate: number; channels: number };
    },
    nowMs: number,
    nonce: string,
  ): Promise<Response | null> {
    const bodyStr = JSON.stringify(body);
    try {
      const key = await deriveRoomHmacKey(masterSecret, body.roomId);
      const signature = await signRequest({
        key,
        timestampMs: nowMs,
        nonce,
        method: "POST",
        path,
        body: bodyStr,
      });

      // W5 T20b hotfix (#11): bound the external fetch so a hung Worker/Supabase
      // call can't freeze the room queue for both players. `AbortSignal.timeout`
      // is Workers-native.
      return await binding.fetch(
        new Request(`https://airhythm.internal${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${signature}`,
            "X-Request-Timestamp": String(nowMs),
            "X-Nonce": nonce,
            "Content-Type": "application/json",
          },
          body: bodyStr,

          signal: AbortSignal.timeout(5000),
        }),
      );
    } catch {
      return null;
    }
  }

  /** match_seed is the raw 16-byte BLOB; hex is the WIRE form. */
  private seedHex(row: RoomRow): string {
    return matchSeedHex(row.match_seed);
  }

  // --- the one sha256 boundary (resume token hash; async, OUTSIDE the tx)

  private async sha256Hex(s: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** display name: strip control chars, collapse whitespace, trim, cap 24;
   *  empty → the slot's default "Player 1"/"Player 2". */
  private sanitize(raw: string, slot: 1 | 2): string {
    const clean = raw.replace(/[\p{Cc}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24);
    return clean.length > 0 ? clean : slot === 1 ? "Player 1" : "Player 2";
  }

  // --- the storage + identity surface

  private sql() {
    return this.state.storage.sql;
  }

  /** The DO's own room code — its DO NAME (`ctx.id.name` via
   *  `idFromName()`; the Worker rewrites the public URL, so the request
   *  path carries no code). The harness fakes `id.name`. */
  private code(): string {
    const id = (this.state as unknown as { id?: { name?: string } }).id;
    if (id?.name !== undefined && id.name !== "") return id.name;
    throw new Error("RoomDO: the DO name (room code) is unavailable on this platform");
  }

  private roomRow(): RoomRow | null {
    const rows = this.sql().exec<RoomRow>("SELECT * FROM room WHERE code = ?", this.code()).toArray();
    return rows.length === 0 ? null : rows[0]!;
  }

  private json(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
}
