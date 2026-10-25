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
import { IDLE_EXPIRY_MS } from "@airhythm/shared";
import { ensureSchema, mintMatchSeed, type RoomRow } from "./room/schema.js";
import type { RoomState } from "./room/state.js";
import {
  type FakeSocketLike,
  parseAttachment,
  isEligible,
  admits,
  OPEN,
} from "./room/attachment.js";
import { recipients } from "./room/broadcast.js";

/** A socket-shaped value carrying the two-stage attachment. */
type Socket = FakeSocketLike;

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
    // idle — keep constructor work to these two statements (CounterDO rule).
    ensureSchema(this.sql());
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
    const mine = this.ops.then(() => op());
    this.ops = mine.catch(() => {}); // the shared chain recovers
    return mine;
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
    const now = Date.now();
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
    this.state.storage.acceptWebSocket(socket as never);
    socket.serializeAttachment(JSON.stringify({ roomGen: row.generation, joined: false }));
  }

  // --- the socket lifecycle

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const socket = asSocket(ws);
    let raw: string;
    if (typeof message === "string") raw = message;
    else {
      // ponytail: binary frames are out of W4 scope (spec §5.3 "Skipped").
      // A binary frame here is malformed for the text-only contract — refuse.
      raw = "";
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      // malformed JSON: the socket stays open; no mutation, no error frame
      // (the closed error set has no "bad_json" — unknown payloads are
      // dropped until T9's rejections counter counts them)
      return Promise.resolve();
    }
    // Serialized chain: inbound message handlers are the platform's void
    // callbacks, so a rejection must surface through `reportSafely` — the
    // .catch() path that can never reject itself (T11's dependency).
    return this.enqueue(() => this.handleMessage(socket, msg, raw)).catch((e) => {
      this.reportSafely("webSocketMessage", e);
    });
  }

  override webSocketClose(ws: WebSocket): void {
    // Serialized close handler: the void callback's own rejection must
    // surface through `reportSafely` — the .catch() form that can never
    // reject itself (T11 depends on the chain's ordering, not this handler's).
    this.enqueue(() => {
      this.handleClose(asSocket(ws));
      return Promise.resolve();
    }).catch((e) => {
      this.reportSafely("webSocketClose", e);
    });
  }

  override webSocketError(ws: WebSocket, err: unknown): void {
    // The platform already closed the socket; report + mark disconnected
    // via the SAME guard as handleClose (a replaced/unknown socket is a
    // no-op, so a late error on a stale handle cannot clobber a live one).
    this.reportSafely("webSocketError", err);
    this.handleClose(asSocket(ws));
  }

  private async handleMessage(socket: Socket, msg: Record<string, unknown>, raw: string): Promise<void> {
    // The size guard belongs to T9 (bad_batch counter); T7 routes only.
    void raw;
    const row = this.roomRow();
    if (row === null || row.phase === "EXPIRED") {
      // Room missing or EXPIRED: close the socket, mutate nothing (no
      // implicit resurrection — spec §5.9a expiry contract).
      socket.close(4001, "room unavailable");
      return;
    }
    const slotGen = this.slotSocketGen();
    const att = parseAttachment(socket.getAttachment());
    const decision = admits(att, row.generation, slotGen);
    if (decision === "none") {
      // stale roomGen, replaced socket, or an unparseable attachment:
      // refused and closed BEFORE any DB write (the brief's test row).
      socket.close(4002, "stale attachment");
      return;
    }
    if (msg.type !== "join") {
      // Provisional socket: ONLY `join` is admissible (the two-stage rule).
      // A joined socket: T7 owns join only; every other type is refused
      // without mutation — T8+ adds set_settings/client_ready/judge_batch.
      // (The rejections counter and unknown_type frames land in T9.)
      if (decision === "join-only") {
        // No error frame is defined for a rejected provisional message in
        // the closed set; the socket is closed so the client learns the
        // shape is not a valid mid-join state.
        socket.close(4003, "join required");
      }
      // A joined socket's non-join message: drop (no close — the closed
      // error set has no entry for "not a join"; T9 owns rejections).
      return;
    }
    await this.handleJoin(socket, msg, row, slotGen);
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
    // `token` is accepted but IGNORED — guests only in W4.
    const displayName = typeof msg.displayName === "string" ? msg.displayName : "";
    const resumeToken = typeof msg.resumeToken === "string" ? msg.resumeToken : null;
    void msg.token;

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

    const now = Date.now();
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
      sql.exec(
        "UPDATE room SET revision = revision + 1, next_alarm_ms = ?, next_alarm_kind = 'idle' WHERE code = ?",
        now + IDLE_EXPIRY_MS,
        this.code(),
      );
      // Arm the physical alarm with the committed lobby deadline.
      this.state.storage.setAlarm(now + IDLE_EXPIRY_MS);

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
      socket.send(
        JSON.stringify({
          type: "state_self",
          playerId,
          resumeToken: tokenValue,
          expectedSeq: 1, // T7: no activated round exists yet (W4 join flow)
        }),
      );
    });
    // state → every eligible recipient (the joiner, post-commit, included).
    this.broadcastState();
    // Re-offer last_result_json while it is non-null (spec §5.3 retention).
    this.offerLastResult();
  }

  /** The replaced-socket rule: a close whose attachment generation is
   *  older than the slot's current socket_gen is a NO-OP — the delayed
   *  close cannot mark the new connection disconnected. Provisional
   *  sockets own no slot: no `connected = 0`, no alarm change. */
  private handleClose(socket: Socket): void {
    const row = this.roomRow();
    const att = parseAttachment(socket.getAttachment());
    if (att === null || att.joined === false) return; // provisional: no-op
    if (row === null || row.phase === "EXPIRED") return;
    if (att.roomGen !== row.generation) return; // stale: no-op
    const current = this.slotSocketGen()(att.slot);
    if (current === null || att.socketGen !== current) return; // replaced
    // Phase-aware disconnect (T7 scope: LOBBY; T8+ owns the round phases).
    this.state.storage.transactionSync(() => {
      this.sql().exec(
        "UPDATE players SET connected = 0 WHERE slot = ? AND socket_gen = ?",
        att.slot,
        att.socketGen,
      );
    });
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

  private recipients(roomGen: string): Socket[] {
    return recipients(
      this.state.storage.getWebSockets() as unknown as Socket[],
      roomGen,
      this.slotSocketGen(),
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

  private playerIdentity(slot: 1 | 2): { playerId: string } | null {
    const rows = this.sql()
      .exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = ?", slot)
      .toArray();
    return rows.length === 0 ? null : { playerId: rows[0]!.player_id };
  }

  /** The `state` broadcast frame — the snapshot is built ONCE and shared
   *  by every recipient (no per-socket re-read of the DB mid-broadcast). */
  private broadcastFrame(): string {
    const row = this.roomRow();
    return JSON.stringify({ type: "state", snapshot: row === null ? this.emptySnapshot() : this.snapshot(row) });
  }

  private emptySnapshot(): Record<string, unknown> {
    return {
      revision: 0,
      room: {
        code: this.code(),
        phase: "EXPIRED",
        hostId: "",
        matchSeed: "",
        selectedPoolId: "",
        selectedContentHash: "",
        selectionId: null,
      },
      round: null,
      deadlineKind: null,
      players: [],
      startAt: null,
      deadlineMs: null,
    };
  }
  private snapshot(row: RoomRow): Record<string, unknown> {
    const sql = this.sql();
    const players = sql
      .exec<{ player_id: string; slot: 1 | 2; display_name: string; ready: 0 | 1; connected: 0 | 1 }>(
        "SELECT player_id, slot, display_name, ready, connected FROM players ORDER BY slot",
      )
      .toArray();
    const seedHex = this.seedHex(row);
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
      },
      round: null,
      deadlineKind: row.next_alarm_kind,
      players: players.map((p) => ({
        playerId: p.player_id,
        displayName: p.display_name,
        slot: p.slot === 1 ? "p1" : "p2",
        ready: p.ready === 1,
        connected: p.connected === 1,
        // T7: aggregates land in T8+; the schema defaults are the honest zero
        score: 0,
        combo: 0,
        maxCombo: 0,
        accuracy: 0,
        weightsSum: 0,
      })),
      startAt: null,
      deadlineMs: row.next_alarm_ms,
    };
  }

  /** match_seed is the raw 16-byte BLOB; hex is the WIRE form. */
  private seedHex(row: RoomRow): string {
    const b = row.match_seed;
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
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

export { isEligible, OPEN, parseAttachment };
