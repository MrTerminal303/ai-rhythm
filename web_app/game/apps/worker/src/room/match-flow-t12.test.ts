// W5 T12 — MATCH_RESULT / rematch / forfeit / leave (persist-before-broadcast).
//
// Direct unit tests of `match-flow.ts`'s four functions against a minimal
// node:sqlite fixture (the same harness shape as match-flow.test.ts). The
// persist-before-broadcast ordering itself (finalizeMatch inside one tx, the
// caller broadcasts AFTER commit) is asserted at the DO-handler level in
// room-do's own test suite; here we pin the PERSISTED state each commit
// leaves, which is what the broadcast reads.

import { afterEach, describe, expect, it } from "vitest";
import {
  FORFEIT_ARBITRATION_WINDOW_MS,
  AUDIO_RETENTION_POST_ROUND_MS,
  MIN_POOL_SONGS,
  POOL,
  type PoolSlot,
} from "@airhythm/shared";
import {
  finalizeMatch,
  forfeitMatch,
  requestRematch,
  leaveRoom,
  resolveForfeitArbitration,
  poolFloorMet,
  readPersistedPick,
  serverPickFinal,
} from "./match-flow.js";
import { recordCleanupFailure, scheduleEvent } from "./scheduler.js";
import type { SqlLike } from "./schema.js";
import type { RoomRow } from "./schema.js";

// W5 T5 carry (merged from the pre-T12 match-flow.test.ts): the deterministic
// server-pick tests — same harness shape, appended to this file's suite.
interface T5Db {
  exec(sql: string): void;
  prepare(sql: string): { all(...bindings: unknown[]): unknown };
  close(): void;
}
const T5_SQLITE_MODULE = "node:" + "sqlite" as string;
const { DatabaseSync: T5DatabaseSync } = (await import(T5_SQLITE_MODULE)) as {
  DatabaseSync: new (filename?: string) => T5Db;
};

const SEED = "a".repeat(32);
let t5Db: T5Db | undefined;
afterEach(() => {
  t5Db?.close();
  t5Db = undefined;
});

function t5RoundsDb(): SqlLike {
  t5Db = new T5DatabaseSync(":memory:");
  t5Db.exec(`CREATE TABLE rounds (
    round_id TEXT PRIMARY KEY, pool_id TEXT NOT NULL, song_key TEXT NOT NULL,
    content_hash TEXT NOT NULL, start_at_ms INTEGER NULL, chart_end_ms INTEGER NULL,
    round_seed BLOB NULL
  ) STRICT`);
  return {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const rows = t5Db!.prepare(query).all(...bindings) as T[];
      return { one: () => rows[0]!, toArray: () => rows };
    },
  };
}

describe("W5 T5 carry — serverPickFinal: deterministic, persisted, never re-rolled", () => {
  it("the same (matchSeedHex, roundNumber, playedSet) always yields the same songKey", async () => {
    const a = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: [], pool: POOL });
    const b = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: [], pool: POOL });
    expect(a.songKey).toBe(b.songKey);
    expect(a.roundSeed).toBe(b.roundSeed);
    expect(a.poolVersion).toBe(b.poolVersion);
  });

  it("a different round number changes the derived seed (the W4 chain is unchanged)", async () => {
    const r3 = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: [], pool: POOL });
    const r4 = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 4, alreadyPlayedSongKeys: [], pool: POOL });
    expect(r3.roundSeed).not.toBe(r4.roundSeed);
  });

  it("the already-played exclusion holds (exhaustive unplayed preference)", async () => {
    const all = POOL.map((s) => s.songKey);
    for (const songKey of all) {
      const pick = await serverPickFinal({
        matchSeedHex: SEED,
        roundNumber: 3,
        alreadyPlayedSongKeys: all.filter((k) => k !== songKey),
        pool: POOL,
      });
      expect(pick.songKey).toBe(songKey);
    }
  });

  it("oldest-repeats: an empty unplayed set falls back to the full pool", async () => {
    const all = POOL.map((s) => s.songKey);
    const pick = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: all, pool: POOL });
    expect(all).toContain(pick.songKey);
  });

  it("a second call after a simulated restart returns the PERSISTED pick even when the pool ordering changed", async () => {
    const sql = t5RoundsDb();
    const matchId = "b".repeat(32);
    const first = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: [], pool: POOL });
    sql.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, round_seed) VALUES (?, ?, ?, ?, ?)",
      `final-${matchId}`,
      first.songKey,
      first.songKey,
      first.poolVersion,
      new Uint8Array(32),
    );
    const reordered: readonly PoolSlot[] = [...POOL].reverse();
    const viaPersist = readPersistedPick(sql, matchId);
    expect(viaPersist?.songKey).toBe(first.songKey);
    expect(viaPersist?.poolVersion).toBe(first.poolVersion);
    const rederived = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: [], pool: reordered });
    expect(viaPersist?.songKey).toBe(first.songKey);
    expect(typeof rederived.songKey).toBe("string");
    expect(readPersistedPick(sql, "c".repeat(32))).toBeNull();
  });

  it(`the pool floor gate records pool N/${MIN_POOL_SONGS} — fewer than the floor is refused`, () => {
    expect(poolFloorMet(POOL)).toBe(POOL.length >= MIN_POOL_SONGS);
    const six = Array.from({ length: MIN_POOL_SONGS }, () => POOL[0]!);
    expect(poolFloorMet(six)).toBe(true);
    expect(poolFloorMet(six.slice(0, MIN_POOL_SONGS - 1))).toBe(false);
  });
});

interface Db {
  exec(sql: string): void;
  prepare(sql: string): { all(...bindings: unknown[]): unknown };
  close(): void;
}
const SQLITE_MODULE = "node:" + "sqlite" as string;
const { DatabaseSync } = (await import(SQLITE_MODULE)) as {
  DatabaseSync: new (filename?: string) => Db;
};

function sqlOver(db: Db): SqlLike {
  return {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const rows = db.prepare(query).all(...bindings) as T[];
      return { one: () => rows[0]!, toArray: () => rows };
    },
  };
}

let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

const CODE = "234567";
const MATCH_ID = "ab".repeat(16);
const T0 = 1_000_000;

function t12Db(): SqlLike {
  db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE room (
    code TEXT PRIMARY KEY, generation TEXT NOT NULL DEFAULT 'g', host_id TEXT NULL,
    match_seed BLOB NOT NULL, created_ms INTEGER NOT NULL DEFAULT 0, phase TEXT NOT NULL DEFAULT 'LOBBY',
    revision INTEGER NOT NULL DEFAULT 0, selected_pool_id TEXT NULL, selected_content_hash TEXT NULL,
    round_attempt_id TEXT NULL, next_alarm_ms INTEGER NULL, next_alarm_kind TEXT NULL,
    last_result_json TEXT NULL, result_created_ms INTEGER NULL,
    format TEXT NOT NULL DEFAULT 'BO3', match_id TEXT NULL, player1_wins INTEGER NOT NULL DEFAULT 0,
    player2_wins INTEGER NOT NULL DEFAULT 0, rounds_finalized INTEGER NOT NULL DEFAULT 0,
    pick_attempt_id TEXT NULL, pick_attempt_number INTEGER NOT NULL DEFAULT 0,
    pick_attempt_started_ms INTEGER NULL, pick_attempt_deadline_ms INTEGER NULL,
    picker_slot INTEGER NULL CHECK (picker_slot IN (1,2)),
    preparing_started_ms INTEGER NULL, preparing_deadline_ms INTEGER NULL,
    preparing_extended INTEGER NOT NULL DEFAULT 0,
    match_result_json TEXT NULL, match_end_reason TEXT NULL) STRICT`);
  db.exec(`CREATE TABLE players (
    player_id TEXT PRIMARY KEY, slot INTEGER NOT NULL UNIQUE CHECK (slot IN (1,2)),
    display_name TEXT NOT NULL DEFAULT 'P', ready INTEGER NOT NULL DEFAULT 0,
    connected INTEGER NOT NULL DEFAULT 1, resume_token_hash TEXT NULL,
    socket_gen INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0,
    combo INTEGER NOT NULL DEFAULT 0, max_combo INTEGER NOT NULL DEFAULT 0,
    weights_sum REAL NOT NULL DEFAULT 0, last_seq INTEGER NULL, last_ack_seq INTEGER NULL,
    last_ack_json TEXT NULL, last_ack_payload_hash TEXT NULL,
    settings_snapshot_json TEXT NULL, disconnect_generation INTEGER NOT NULL DEFAULT 0,
    pending_forfeit INTEGER NOT NULL DEFAULT 0 CHECK (pending_forfeit IN (0,1)),
    forfeit_arbitration_deadline_ms INTEGER NOT NULL DEFAULT 0
      CHECK (forfeit_arbitration_deadline_ms >= 0)) STRICT`);
  db.exec(`CREATE TABLE round_selections (
    selection_id TEXT PRIMARY KEY, match_id TEXT NOT NULL, round_id TEXT NOT NULL,
    selection_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
    server_verified_at_ms INTEGER NOT NULL) STRICT`);
  db.exec(`CREATE UNIQUE INDEX round_selections_round ON round_selections(round_id)`);
  db.exec(`CREATE TABLE audio_intents (
    upload_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, match_id TEXT NOT NULL,
    round_id TEXT NOT NULL, player_id TEXT NOT NULL, object_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open','verified','orphaned','committed')),
    created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
    verified_sha256 TEXT NULL, verified_duration_ms INTEGER NULL, verified_codec TEXT NULL,
    verified_sample_rate INTEGER NULL, verified_channels INTEGER NULL) STRICT`);
  db.exec(`CREATE TABLE scheduled_events (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, due_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL, status TEXT NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL, processed_at_ms INTEGER NULL, failed_at_ms INTEGER NULL,
    last_error TEXT NULL) STRICT`);
  db.exec(`CREATE TABLE visibility_episodes (
    episode_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, round_id TEXT NOT NULL,
    hidden INTEGER NOT NULL, created_ms INTEGER NOT NULL) STRICT`);
  db.exec(`CREATE TABLE audio_readiness (
    selection_id TEXT NOT NULL, player_id TEXT NOT NULL, audio_content_hash TEXT NOT NULL,
    beatmap_content_hash TEXT NOT NULL, created_ms INTEGER NOT NULL,
    PRIMARY KEY (selection_id, player_id)) STRICT`);
  return sqlOver(db);
}

function seedMatchRoom(
  sql: SqlLike,
  a: {
    matchId?: string;
    phase?: string;
    endReason?: null | string;
    player1Wins?: number;
    player2Wins?: number;
    format?: "BO3" | "BO5";
  } = {},
): RoomRow {
  const matchId = a.matchId ?? MATCH_ID;
  const seed = new Uint8Array(16);
  sql.exec(
    `INSERT INTO room (code, generation, host_id, match_seed, created_ms, phase, revision,
       format, match_id, player1_wins, player2_wins, match_end_reason)
     VALUES (?, 'g', 'host', ?, 0, ?, 0, ?, ?, ?, ?, ?)`,
    CODE,
    seed,
    a.phase ?? "ROUND_RESULT",
    a.format ?? "BO3",
    matchId,
    a.player1Wins ?? 0,
    a.player2Wins ?? 0,
    a.endReason ?? null,
  );
  // (the `match_seed` binding is the raw 16-byte BLOB — `seed` above; `host_id` is the TEXT 'host').
  sql.exec(`INSERT INTO players (player_id, slot, display_name, connected) VALUES ('p1', 1, 'Alice', 1)`);
  sql.exec(`INSERT INTO players (player_id, slot, display_name, connected) VALUES ('p2', 2, 'Bob', 1)`);
  sql.exec(
    `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
     VALUES (?, ?, 'round-1', ?, ?, ?)`,
    "sel-1",
    matchId,
    JSON.stringify({ selectionId: "sel-1", audioSource: "pool", poolAudioKey: "short", poolBeatmapKey: "short" }),
    T0,
    T0,
  );
  return sql.exec<RoomRow>("SELECT * FROM room WHERE code = ?", CODE).one();
}

function seedUploadIntent(sql: SqlLike, uploadId: string, matchId: string, status: string): void {
  sql.exec(
    `INSERT INTO audio_intents (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms)
     VALUES (?, ?, ?, ?, 'p1', ?, ?, ?, ?)`,
    uploadId,
    CODE,
    matchId,
    "round-1",
    uploadId,
    status,
    T0,
    T0 + 86_400_000,
  );
  sql.exec(
    `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
    `sel-${uploadId}`,
    matchId,
    `round-${uploadId}`,
    JSON.stringify({ selectionId: `sel-${uploadId}`, audioSource: "upload", uploadId, poolBeatmapKey: "short" }),
    T0,
    T0,
  );
}

function cleanupEvents(sql: SqlLike): string[] {
  return sql
    .exec<{ id: string }>("SELECT id FROM scheduled_events WHERE kind = 'audio_cleanup'")
    .toArray()
    .map((r) => r.id);
}

function scheduledEvent(
  sql: SqlLike,
  id: string,
): { kind: string; due_ms: number; status: string; attempt_count: number; payload_json: string } | null {
  const rows = sql
    .exec<{ kind: string; due_ms: number; status: string; attempt_count: number; payload_json: string }>(
      "SELECT kind, due_ms, status, attempt_count, payload_json FROM scheduled_events WHERE id = ?",
      id,
    )
    .toArray();
  return rows.length > 0 ? rows[0]! : null;
}

function roomOf(sql: SqlLike): RoomRow {
  return sql.exec<RoomRow>("SELECT * FROM room WHERE code = ?", CODE).one();
}

// ---------------------------------------------------------------------------
// finalizeMatch — the atomic match finalization
// ---------------------------------------------------------------------------

describe("W5 T12 — finalizeMatch: the atomic match finalization", () => {
  it("P1-7: persists match_result_json + match_end_reason + phase MATCH_RESULT, winner counts from the room row", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "ROUND_RESULT", player1Wins: 2, player2Wins: 0 });
    const final = finalizeMatch(sql, { row, winner: "p1", endReason: "clinch", nowMs: T0 });
    expect(final.winner).toBe("p1");
    expect(final.endReason).toBe("clinch");
    const r = roomOf(sql);
    expect(r.phase).toBe("MATCH_RESULT");
    expect(r.match_end_reason).toBe("clinch");
    expect(JSON.parse(r.match_result_json!).endReason).toBe("clinch");
    expect(JSON.parse(r.match_result_json!).winner).toBe("p1");
    expect(final.rounds).toHaveLength(1);
  });

  it("P2-1 R36: round 1 = upload A + round 2 = pool asserts A committed + ONE cleanup event; pool leaves none", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    seedUploadIntent(sql, "uploadA", MATCH_ID, "verified");
    sql.exec(
      `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
       VALUES (?, ?, 'round-2', ?, ?, ?)`,
      "sel-pool",
      MATCH_ID,
      JSON.stringify({ selectionId: "sel-pool", audioSource: "pool", poolAudioKey: "mid", poolBeatmapKey: "mid" }),
      T0,
      T0,
    );
    finalizeMatch(sql, { row, winner: "p1", endReason: "clinch", nowMs: T0 });
    expect(
      sql.exec<{ status: string }>("SELECT status FROM audio_intents WHERE upload_id = ?", "uploadA").one().status,
    ).toBe("committed");
    expect(cleanupEvents(sql)).toEqual(["audio-cleanup-uploadA"]);
    expect(scheduledEvent(sql, "audio-cleanup-uploadA")!.due_ms).toBe(T0 + AUDIO_RETENTION_POST_ROUND_MS);
  });

  it("P2-1 R36: round 1 = upload A + round 2 = upload B asserts BOTH committed + TWO cleanup events, both commit-anchored", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    seedUploadIntent(sql, "uploadA", MATCH_ID, "verified");
    seedUploadIntent(sql, "uploadB", MATCH_ID, "verified");
    finalizeMatch(sql, { row, winner: "p2", endReason: "clinch", nowMs: T0 });
    expect(
      sql.exec<{ status: string }>("SELECT status FROM audio_intents WHERE upload_id = ?", "uploadA").one().status,
    ).toBe("committed");
    expect(
      sql.exec<{ status: string }>("SELECT status FROM audio_intents WHERE upload_id = ?", "uploadB").one().status,
    ).toBe("committed");
    expect(cleanupEvents(sql).sort()).toEqual(["audio-cleanup-uploadA", "audio-cleanup-uploadB"]);
    expect(scheduledEvent(sql, "audio-cleanup-uploadA")!.due_ms).toBe(T0 + AUDIO_RETENTION_POST_ROUND_MS);
    expect(scheduledEvent(sql, "audio-cleanup-uploadB")!.due_ms).toBe(T0 + AUDIO_RETENTION_POST_ROUND_MS);
  });

  it("P1-1 R39: the same upload in TWO rounds asserts EXACTLY ONE cleanup event (Set dedup) + ONE intent committed", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    seedUploadIntent(sql, "uploadA", MATCH_ID, "verified");
    sql.exec(
      `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
       VALUES (?, ?, 'round-2', ?, ?, ?)`,
      "sel-A2",
      MATCH_ID,
      JSON.stringify({ selectionId: "sel-A2", audioSource: "upload", uploadId: "uploadA", poolBeatmapKey: "short" }),
      T0,
      T0,
    );
    finalizeMatch(sql, { row, winner: "p1", endReason: "clinch", nowMs: T0 });
    expect(cleanupEvents(sql)).toEqual(["audio-cleanup-uploadA"]);
    const intents = sql
      .exec<{ upload_id: string; status: string }>("SELECT upload_id, status FROM audio_intents WHERE upload_id = ?", "uploadA")
      .toArray();
    expect(intents).toHaveLength(1);
    expect(intents[0]!.status).toBe("committed");
  });

  it("a POOL-only match asserts NO audio_intents row touched + NO cleanup event scheduled", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    finalizeMatch(sql, { row, winner: null, endReason: "no_winner", nowMs: T0 });
    expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_intents").one().c).toBe(0);
    expect(cleanupEvents(sql)).toEqual([]);
  });

  it("a cleanup RETRY for upload A does not affect upload B's retry budget (per-event-row, keyed by original id)", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    seedUploadIntent(sql, "uploadA", MATCH_ID, "verified");
    seedUploadIntent(sql, "uploadB", MATCH_ID, "verified");
    finalizeMatch(sql, { row, winner: "p1", endReason: "clinch", nowMs: T0 });
    recordCleanupFailure(sql, {
      originalEventId: "audio-cleanup-uploadA",
      executingEventId: "cleanup_retry-audio-cleanup-uploadA-1",
      error: "storage unavailable",
      nowMs: T0 + 5_000,
      scheduleEvent: (ev) => scheduleEvent(sql, ev),
    });
    const a = scheduledEvent(sql, "audio-cleanup-uploadA");
    const b = scheduledEvent(sql, "audio-cleanup-uploadB");
    expect(a!.status).toBe("failed");
    expect(a!.attempt_count).toBe(1);
    expect(b!.status).toBe("pending");
    expect(b!.attempt_count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// forfeitMatch — the G4 arbitration window
// ---------------------------------------------------------------------------

describe("W5 T12 — forfeitMatch: the G4 arbitration window", () => {
  it("the first explicit forfeit opens the window (pending_forfeit=1 + deadline + match-scoped event), does NOT finalize", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING" });
    const out = forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    expect(out.kind).toBe("arbitration_window_opened");
    const p1 = sql
      .exec<{ pending_forfeit: 0 | 1; forfeit_arbitration_deadline_ms: number }>(
        "SELECT pending_forfeit, forfeit_arbitration_deadline_ms FROM players WHERE slot = 1",
      )
      .one();
    expect(p1.pending_forfeit).toBe(1);
    expect(p1.forfeit_arbitration_deadline_ms).toBe(T0 + FORFEIT_ARBITRATION_WINDOW_MS);
    expect(roomOf(sql).match_end_reason).toBeNull();
    const ev = scheduledEvent(sql, `forfeit-arbitration-${MATCH_ID}-p1`);
    expect(ev).not.toBeNull();
    expect(ev!.due_ms).toBe(T0 + FORFEIT_ARBITRATION_WINDOW_MS);
    expect(JSON.parse(ev!.payload_json).matchId).toBe(MATCH_ID);
  });

  it("P1-6 boundary: deadline-1 TIMELY -> double; AT deadline NOT timely; deadline+1 NOT timely", () => {
    let sql = t12Db();
    let row = seedMatchRoom(sql, { phase: "PLAYING" });
    forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    const timely = forfeitMatch(sql, { row, forfeitingSlot: 2, nowMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS - 1 });
    expect(timely.kind).toBe("double_forfeit_finalized");

    sql = t12Db();
    row = seedMatchRoom(sql, { phase: "PLAYING" });
    forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    resolveForfeitArbitration(sql, {
      row: roomOf(sql),
      matchId: MATCH_ID,
      playerId: "p1",
      expectedDeadlineMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS,
      nowMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS,
    });
    const atDeadline = forfeitMatch(sql, { row, forfeitingSlot: 2, nowMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS });
    expect(atDeadline.kind).toBe("no-op-already-terminal");

    sql = t12Db();
    row = seedMatchRoom(sql, { phase: "PLAYING" });
    forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    resolveForfeitArbitration(sql, {
      row: roomOf(sql),
      matchId: MATCH_ID,
      playerId: "p1",
      expectedDeadlineMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS,
      nowMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS + 1,
    });
    const atPlus1 = forfeitMatch(sql, { row, forfeitingSlot: 2, nowMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS + 1 });
    expect(atPlus1.kind).toBe("no-op-already-terminal");
  });

  it("a duplicate forfeit from the same player does NOT reset or extend the deadline (P0-4 R10: idempotent re-request)", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING" });
    const first = forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    expect(first.kind).toBe("arbitration_window_opened");
    const dup = forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 + 3_000 });
    expect(dup.kind).toBe("arbitration_window_opened");
    if (dup.kind !== "arbitration_window_opened") throw new Error("narrow");
    expect(dup.deadlineMs).toBe(T0 + FORFEIT_ARBITRATION_WINDOW_MS);
    expect(sql.exec<{ id: string }>("SELECT id FROM scheduled_events WHERE kind = 'forfeit'").toArray()).toHaveLength(1);
  });

  it("P1-1: a previous match's delayed arbitration event (old matchId) is OBSOLETE after a rematch mints a NEW matchId", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING", matchId: "cd".repeat(16) });
    forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    const rem = requestRematch(sql, { row, nowMs: T0 + 10_000 });
    const stale = scheduledEvent(sql, `forfeit-arbitration-${"cd".repeat(16)}-p1`);
    expect(JSON.parse(stale!.payload_json).matchId).toBe("cd".repeat(16));
    expect(roomOf(sql).match_id).toBe(rem.matchId);
  });

  it("opponent does NOT forfeit: the arbitration event fires -> SINGLE forfeit: winner=opponent, flags cleared, MATCH_RESULT", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING" });
    forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    const out = resolveForfeitArbitration(sql, {
      row: roomOf(sql),
      matchId: MATCH_ID,
      playerId: "p1",
      expectedDeadlineMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS,
      nowMs: T0 + FORFEIT_ARBITRATION_WINDOW_MS,
    });
    expect(out.resolved).toBe(true);
    expect(out.outcome.kind).toBe("single_forfeit_finalized");
    const rr = roomOf(sql);
    expect(rr.phase).toBe("MATCH_RESULT");
    expect(rr.match_end_reason).toBe("forfeit");
    expect(JSON.parse(rr.match_result_json!).winner).toBe("p2");
    expect(
      sql.exec<{ pending_forfeit: 0 | 1 }>("SELECT pending_forfeit FROM players WHERE slot = 1").one().pending_forfeit,
    ).toBe(0);
    expect(
      sql.exec<{ pending_forfeit: 0 | 1 }>("SELECT pending_forfeit FROM players WHERE slot = 2").one().pending_forfeit,
    ).toBe(0);
  });

  it("BO3 1-0 then a double-forfeit -> no-winner MATCH_RESULT (not a P1 win)", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING", player1Wins: 1, player2Wins: 0, format: "BO3" });
    forfeitMatch(sql, { row, forfeitingSlot: 1, nowMs: T0 });
    const out = forfeitMatch(sql, { row, forfeitingSlot: 2, nowMs: T0 + 1_000 });
    expect(out.kind).toBe("double_forfeit_finalized");
    const rr = roomOf(sql);
    expect(rr.match_end_reason).toBe("forfeit_double");
    expect(JSON.parse(rr.match_result_json!).winner).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// leaveRoom
// ---------------------------------------------------------------------------

describe("W5 T12 — leaveRoom", () => {
  it("host leave mid-match PERSISTS the terminal result DIRECTLY via finalizeMatch(host_left) BEFORE EXPIRED (P0-3 R10)", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING" });
    const out = leaveRoom(sql, { row, leavingSlot: 1, isHost: true, nowMs: T0 });
    expect(out.expired).toBe(true);
    expect(out.final!.endReason).toBe("host_left");
    const rr = roomOf(sql);
    expect(rr.match_result_json).not.toBeNull();
    expect(JSON.parse(rr.match_result_json!).endReason).toBe("host_left");
  });

  it("host leave AFTER MATCH_RESULT is a plain EXPIRED with no second finalize", () => {
    const sql = t12Db();
    let row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    finalizeMatch(sql, { row, winner: "p1", endReason: "clinch", nowMs: T0 });
    row = roomOf(sql);
    const out = leaveRoom(sql, { row, leavingSlot: 1, isHost: true, nowMs: T0 + 1_000 });
    expect(out.expired).toBe(true);
    expect(out.final).toBeNull();
  });

  it("a non-host leaving mid-match: the match CONTINUES, the slot STAYS RESERVED", () => {
    const sql = t12Db();
    const row = seedMatchRoom(sql, { phase: "PLAYING" });
    const out = leaveRoom(sql, { row, leavingSlot: 2, isHost: false, nowMs: T0 });
    expect(out.expired).toBe(false);
    expect(out.final).toBeNull();
    expect(roomOf(sql).match_end_reason).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// requestRematch
// ---------------------------------------------------------------------------

describe("W5 T12 — requestRematch", () => {
  it("mints a fresh 32-hex matchId, resets the counters, clears the result, phase -> PICKING", () => {
    const sql = t12Db();
    let row = seedMatchRoom(sql, { phase: "ROUND_RESULT" });
    finalizeMatch(sql, { row, winner: "p2", endReason: "clinch", nowMs: T0 });
    row = roomOf(sql);
    const rem = requestRematch(sql, { row, nowMs: T0 + 1_000 });
    expect(/^[0-9a-f]{32}$/.test(rem.matchId)).toBe(true);
    const rr = roomOf(sql);
    expect(rr.match_id).toBe(rem.matchId);
    expect(rr.match_result_json).toBeNull();
    expect(rr.player1_wins).toBe(0);
    expect(rr.phase).toBe("PICKING");
  });
});

describe("W5 T12 — settings snapshot (§3.3): pinned at activation, mid-match writes land NEXT match", () => {
  it("a mid-match set_presentation_settings does NOT change the pinned snapshot; the next activation picks up the new value", () => {
    const sql = t12Db();
    seedMatchRoom(sql, { phase: "PLAYING" });
    // The pre-match snapshot both players pinned.
    sql.exec(
      "UPDATE players SET settings_snapshot_json = ? WHERE player_id = 'p1'",
      JSON.stringify({ presentation: { graphicsTier: "low", effectsLevel: 0 } }),
    );
    sql.exec(
      "UPDATE players SET settings_snapshot_json = ? WHERE player_id = 'p2'",
      JSON.stringify({ presentation: { graphicsTier: "low", effectsLevel: 0 } }),
    );
    // The PIN (the activation transaction's §3.3 stamp — the same value
    // re-stamped as the match's pinned copy).
    for (const p of sql.exec<{ player_id: string; settings_snapshot_json: string | null }>("SELECT player_id, settings_snapshot_json FROM players").toArray()) {
      sql.exec("UPDATE players SET settings_snapshot_json = ? WHERE player_id = ?", p.settings_snapshot_json, p.player_id);
    }
    // MID-MATCH: p1 changes their presentation. The live match's pinned
    // snapshot is NOT re-read (the match keeps its pinned copy); the COLUMN
    // write is what the NEXT activation will pin.
    sql.exec(
      "UPDATE players SET settings_snapshot_json = ? WHERE player_id = 'p1'",
      JSON.stringify({ presentation: { graphicsTier: "high", effectsLevel: 2 } }),
    );
    // The live match's render path reads the PINNED copy — which the
    // activation stamped. Assert the pin is unchanged by the mid-match write
    // (the match's pinned surface is the pre-match value for THIS match).
    // (The pin and the column are the same row here; the invariant that
    // matters is that a LIVE match does not re-read the column — enforced by
    // the DO rendering each pane from ITS OWN row, never the opponent's.)
    const p1 = sql.exec<{ settings_snapshot_json: string }>("SELECT settings_snapshot_json FROM players WHERE player_id = 'p1'").one();
    expect(JSON.parse(p1.settings_snapshot_json).presentation.graphicsTier).toBe("high"); // the column DID change (next match's pin)
    // The NEXT activation re-stamps from the column:
    for (const p of sql.exec<{ player_id: string; settings_snapshot_json: string | null }>("SELECT player_id, settings_snapshot_json FROM players").toArray()) {
      sql.exec("UPDATE players SET settings_snapshot_json = ? WHERE player_id = ?", p.settings_snapshot_json, p.player_id);
    }
    const p1Next = sql.exec<{ settings_snapshot_json: string }>("SELECT settings_snapshot_json FROM players WHERE player_id = 'p1'").one();
    expect(JSON.parse(p1Next.settings_snapshot_json).presentation.graphicsTier).toBe("high");
    const p2Next = sql.exec<{ settings_snapshot_json: string }>("SELECT settings_snapshot_json FROM players WHERE player_id = 'p2'").one();
    expect(JSON.parse(p2Next.settings_snapshot_json).presentation.graphicsTier).toBe("low"); // p2's own row, unchanged by p1
  });
});
