// W4 T6 + W5 T5 — the Room DO's SQLite schema: the W4 STRICT tables, the
// W5 T4 `scheduled_events` scheduler table, the W5 T5 `room`/`players`
// column extension + `audio_readiness` / `visibility_episodes` /
// `round_selections` tables, the W4→W5 detected-state migration, and the
// row types. `ensureSchema` is idempotent (IF NOT EXISTS + the version-
// detected migration), runs identically under workerd and `node:sqlite`.

import {
  type AlarmKind,
  type Phase,
  type TargetKind,
  PLAYING_TAIL_MS,
  RESULT_ADVANCE_MS,
  PICK_DEADLINE_MS,
  PREPARING_DEADLINE_MS,
  PREPARING_EXTENSION_MS,
  findPoolSlotBySongKey,
} from "@airhythm/shared";

export type { AlarmKind } from "@airhythm/shared"; // ONE definition — T3's protocol.ts owns the union
export type { Phase, TargetKind } from "@airhythm/shared";

// The workerd DO's `DurableObjectState.storage.sql` and the node:sqlite harness
// both satisfy this structural interface; the schema binds to it, not to a
// concrete engine.
export interface SqlCursor<T> {
  one(): T;
  toArray(): T[];
}
export interface SqlLike {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursor<T>;
}

// ---------------------------------------------------------------------------
// W5 T5 — the W5 DDL (the fresh-schema path + the room_w5 rebuild source).
// P0-3 (R8): `STRICT` is the TABLE option, AFTER the last column — not a
// column named STRICT.
// ---------------------------------------------------------------------------

const W5_ROOM_DDL = `CREATE TABLE IF NOT EXISTS room (
  code                    TEXT PRIMARY KEY,
  generation              TEXT NOT NULL,
  host_id                 TEXT NULL,
  match_seed              BLOB NOT NULL CHECK (length(match_seed) = 16),
  created_ms              INTEGER NOT NULL CHECK (created_ms >= 0),
  phase                   TEXT NOT NULL
    CHECK (phase IN ('LOBBY','PICKING','PICKING_FINAL','PREPARING','SYNC_START','PLAYING','ROUND_RESULT','MATCH_RESULT','EXPIRED')),
  revision                INTEGER NOT NULL CHECK (revision >= 0),
  selected_pool_id        TEXT NULL,
  selected_content_hash   TEXT NULL,
  round_attempt_id        TEXT NULL,
  next_alarm_ms           INTEGER NULL,
  next_alarm_kind         TEXT NULL
    CHECK (next_alarm_kind IN ('idle','sync_start','chart_end','result_advance','sweep')),
  last_result_json        TEXT NULL,
  result_created_ms       INTEGER NULL,
  -- W5 NEW columns (defaults for legacy rows; identical to the target DDL):
  format                  TEXT NOT NULL DEFAULT 'BO3' CHECK (format IN ('BO3','BO5')),
  match_id                TEXT NULL
    CHECK (match_id IS NULL OR (length(match_id) = 32
        AND match_id NOT GLOB '*[^0-9a-f]*')),
  player1_wins            INTEGER NOT NULL DEFAULT 0 CHECK (player1_wins >= 0),
  player2_wins            INTEGER NOT NULL DEFAULT 0 CHECK (player2_wins >= 0),
  rounds_finalized        INTEGER NOT NULL DEFAULT 0 CHECK (rounds_finalized >= 0),
  pick_attempt_id         TEXT NULL,
  pick_attempt_number     INTEGER NOT NULL DEFAULT 0,
  pick_attempt_started_ms INTEGER NULL,
  pick_attempt_deadline_ms INTEGER NULL,
  picker_slot             INTEGER NULL CHECK (picker_slot IN (1, 2)),
  preparing_started_ms    INTEGER NULL,
  preparing_deadline_ms   INTEGER NULL,
  preparing_extended      INTEGER NOT NULL DEFAULT 0 CHECK (preparing_extended IN (0,1)),
  match_result_json       TEXT NULL,
  -- P0-2 R30: IS-NULL-OR-IN form (a bare IN with a NULL member is UNSAFE
  -- in SQLite; the IS-NULL-OR makes NULL pass and rejects any unknown value)
  match_end_reason        TEXT NULL
    CHECK (match_end_reason IS NULL OR match_end_reason IN ('clinch','no_winner','forfeit','forfeit_double','host_left'))
) STRICT`;

const W5_PLAYERS_DDL = `CREATE TABLE IF NOT EXISTS players (
  player_id           TEXT PRIMARY KEY,
  slot                INTEGER NOT NULL,
  display_name        TEXT NOT NULL,
  ready               INTEGER NOT NULL CHECK (ready IN (0, 1)),
  connected           INTEGER NOT NULL CHECK (connected IN (0, 1)),
  resume_token_hash   TEXT NULL,
  socket_gen          INTEGER NOT NULL CHECK (socket_gen >= 0),
  score               INTEGER NOT NULL DEFAULT 0,
  combo               INTEGER NOT NULL DEFAULT 0,
  max_combo           INTEGER NOT NULL DEFAULT 0,
  weights_sum         REAL NOT NULL DEFAULT 0,
  last_seq            INTEGER NULL,
  last_ack_seq        INTEGER NULL,
  last_ack_json       TEXT NULL,
  last_ack_payload_hash TEXT NULL,
  settings_snapshot_json TEXT NULL,
  disconnect_generation INTEGER NOT NULL DEFAULT 0 CHECK (disconnect_generation >= 0),
  pending_forfeit     INTEGER NOT NULL DEFAULT 0 CHECK (pending_forfeit IN (0,1)),
  forfeit_arbitration_deadline_ms INTEGER NOT NULL DEFAULT 0 CHECK (forfeit_arbitration_deadline_ms >= 0),
  -- W7 T17/T18 skill economy: handleCast (room-do.ts) reads/writes these and
  -- T15's J4 reconnect preserves them across a disconnect. energy (a cast
  -- costs 20), the 15s cast-cooldown anchor, the 4s immunity end, the
  -- active-shield flag. Range bounds live in the app layer, not the DDL —
  -- consistent with score/combo above.
  energy              REAL NOT NULL DEFAULT 0,
  last_cast_ms        INTEGER NOT NULL DEFAULT 0,
  last_cast_seq       INTEGER NOT NULL DEFAULT 0,
  immunity_end_ms     INTEGER NOT NULL DEFAULT 0,
  has_shield          INTEGER NOT NULL DEFAULT 0 CHECK (has_shield IN (0,1)),
  -- T60 round-payload self-buff intervals (JSON); the DO's judge path + the
  -- compareRound/replay consumer both read this column.
  buff_intervals      TEXT NULL,
  UNIQUE (slot),
  CHECK (slot IN (1, 2))
) STRICT`;

// P0-3 (R8): STRICT is the TABLE option, after the last column + constraint.
const AUDIO_READINESS_DDL = `CREATE TABLE IF NOT EXISTS audio_readiness (
  selection_id         TEXT NOT NULL,
  player_id            TEXT NOT NULL,
  audio_content_hash   TEXT NOT NULL,
  beatmap_content_hash TEXT NOT NULL,
  ready_at_ms          INTEGER NOT NULL,
  PRIMARY KEY (selection_id, player_id)
) STRICT`;

const VISIBILITY_EPISODES_DDL = `CREATE TABLE IF NOT EXISTS visibility_episodes (
  selection_id       TEXT NOT NULL,
  player_id          TEXT NOT NULL,
  episode_id         TEXT NOT NULL,
  hidden             INTEGER NOT NULL CHECK (hidden IN (0,1)),
  server_received_ms INTEGER NOT NULL,
  deadline_ms        INTEGER NULL,
  status             TEXT NOT NULL CHECK (status IN ('open','cleared','fired')),
  PRIMARY KEY (selection_id, player_id, episode_id)
) STRICT`;

// P1-1 R26 — round_selections: the SOLE authoritative Selection store.
// One row per round; the UPSERT replaces selection_id + selection_json +
// re-stamps server_verified_at_ms (P1-5 R29: a re-pick creates a fresh
// selection_id but does NOT create a new row). T6 owns persistSelection /
// getRoundSelection; T5 owns the DDL + index.
const ROUND_SELECTIONS_DDL = `CREATE TABLE IF NOT EXISTS round_selections (
  selection_id          TEXT PRIMARY KEY,
  match_id              TEXT NOT NULL
    CHECK (length(match_id) = 32
        AND match_id NOT GLOB '*[^0-9a-f]*'),
  round_id              TEXT NOT NULL,
  selection_json        TEXT NOT NULL,
  created_at_ms         INTEGER NOT NULL,
  server_verified_at_ms INTEGER NOT NULL
) STRICT`;

const ROUND_SELECTIONS_INDEX = `CREATE UNIQUE INDEX IF NOT EXISTS round_selections_round
  ON round_selections(round_id)`;

// W5 T6 — the audio_intents table (the P1-2 R21 four-state lifecycle:
// 'open' → 'verified' → 'committed' | 'orphaned'). The verified_* columns
// carry P1-4 R24/R25's all-or-nothing CHECK (a verified/committed row MUST
// have all five values; an open row MUST have none; orphaned may have
// either all or none). The `audio_intents_one_open_per_player` partial
// unique index enforces the "at most one open intent per (room, match,
// player)" slot limit while verified/committed/orphaned rows coexist.
const AUDIO_INTENTS_DDL = `CREATE TABLE IF NOT EXISTS audio_intents (
  upload_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, match_id TEXT NOT NULL,
  round_id TEXT NOT NULL, player_id TEXT NOT NULL, object_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','verified','orphaned','committed')),
  created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
  verified_sha256 TEXT NULL
    CHECK (
      verified_sha256 IS NULL OR (
        length(verified_sha256) = 64
        AND verified_sha256 = lower(verified_sha256)
        AND verified_sha256 NOT GLOB '*[^0-9a-f]*'
      )
    ),
  verified_duration_ms INTEGER NULL
    CHECK (verified_duration_ms > 0 AND verified_duration_ms <= 360_000),
  verified_codec TEXT NULL
    CHECK (verified_codec IN ('mp3','ogg','webm-audio')),
  verified_sample_rate INTEGER NULL
    CHECK (verified_sample_rate IN (44100, 48000, 96000)),
  verified_channels INTEGER NULL
    CHECK (verified_channels IN (1, 2, 6)),
  CHECK (
    (status = 'open'    AND verified_sha256 IS NULL AND verified_duration_ms IS NULL AND verified_codec IS NULL AND verified_sample_rate IS NULL AND verified_channels IS NULL)
    OR (status IN ('verified','committed') AND verified_sha256 IS NOT NULL AND verified_duration_ms IS NOT NULL AND verified_codec IS NOT NULL AND verified_sample_rate IS NOT NULL AND verified_channels IS NOT NULL)
    OR (status = 'orphaned' AND (
        (verified_sha256 IS NULL AND verified_duration_ms IS NULL AND verified_codec IS NULL AND verified_sample_rate IS NULL AND verified_channels IS NULL)
        OR (verified_sha256 IS NOT NULL AND verified_duration_ms IS NOT NULL AND verified_codec IS NOT NULL AND verified_sample_rate IS NOT NULL AND verified_channels IS NOT NULL)))
  )
) STRICT`;

const AUDIO_INTENTS_ROUND_INDEX = `CREATE INDEX IF NOT EXISTS audio_intents_round ON audio_intents(round_id, status)`;

// P1-1 R39 — PARTIAL unique index: the "at most one open intent per
// (room, match, player)" slot limit; verified/committed/orphaned rows
// coexist freely.
const AUDIO_INTENTS_OPEN_INDEX = `CREATE UNIQUE INDEX IF NOT EXISTS audio_intents_one_open_per_player
  ON audio_intents(room_id, match_id, player_id) WHERE status = 'open'`;

// The W4 DDL (as shipped in the W4 T6 schema — `user_version` is NEVER
// stamped by W4, so a deployed W4 DO database is always at version 0). The
// room table carries the W4 5-value phase CHECK.
const W4_ROOM_DDL = `CREATE TABLE IF NOT EXISTS room (
    code                TEXT PRIMARY KEY,
    generation          TEXT NOT NULL,
    host_id             TEXT NULL,
    match_seed          BLOB NOT NULL CHECK (length(match_seed) = 16),
    created_ms          INTEGER NOT NULL CHECK (created_ms >= 0),
    phase               TEXT NOT NULL CHECK (phase IN ('LOBBY', 'SYNC_START', 'PLAYING', 'ROUND_RESULT', 'EXPIRED')),
    revision            INTEGER NOT NULL CHECK (revision >= 0),
    selected_pool_id    TEXT NULL,
    selected_content_hash TEXT NULL,
    round_attempt_id    TEXT NULL,
    next_alarm_ms       INTEGER NULL,
    next_alarm_kind     TEXT NULL CHECK (next_alarm_kind IN ('idle', 'sync_start', 'chart_end', 'result_advance', 'sweep')),
    last_result_json    TEXT NULL,
    result_created_ms   INTEGER NULL
  ) STRICT`;

const W4_OTHER_TABLES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS rounds (
    round_id            TEXT PRIMARY KEY,
    pool_id             TEXT NOT NULL,
    song_key            TEXT NOT NULL,
    content_hash        TEXT NOT NULL,
    start_at_ms         INTEGER NULL,
    chart_end_ms        INTEGER NULL,
    round_seed          BLOB NULL CHECK (length(round_seed) = 32)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS chart_targets (
    round_id            TEXT NOT NULL,
    note_id             INTEGER NOT NULL CHECK (note_id >= 0),
    kind                TEXT NOT NULL CHECK (kind IN ('tap', 'head', 'tail')),
    t_ms                INTEGER NOT NULL CHECK (t_ms >= 0),
    max_window_ms       INTEGER NOT NULL CHECK (max_window_ms >= 0),
    PRIMARY KEY (round_id, note_id, kind)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS target_judgements (
    round_id            TEXT NOT NULL,
    player_id           TEXT NOT NULL,
    note_id             INTEGER NOT NULL CHECK (note_id >= 0),
    kind                TEXT NOT NULL CHECK (kind IN ('tap', 'head', 'tail')),
    state               TEXT NOT NULL CHECK (state IN ('pending', 'judged', 'miss')),
    grade               TEXT NULL CHECK (grade IN ('perfect', 'great', 'good', 'miss')),
    dt_ms               REAL CHECK (dt_ms > -60000 AND dt_ms < 60000),
    PRIMARY KEY (round_id, player_id, note_id, kind)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS event_log (
    round_id            TEXT NOT NULL,
    log_order           INTEGER NOT NULL CHECK (log_order >= 0),
    entry_kind          TEXT NOT NULL CHECK (entry_kind IN ('batch', 'sweep')),
    player_id           TEXT NOT NULL,
    batch_seq           INTEGER NULL,
    canonical_json      TEXT NULL,
    recv_server_song_ms INTEGER NULL,
    outcomes_json       TEXT NOT NULL,
    PRIMARY KEY (round_id, log_order)
  ) STRICT`,
];

// The W4 players table (the W4 shape — the migration adds the four W5
// columns via ALTER TABLE in the upgrade branch).
const W4_PLAYERS_DDL = `CREATE TABLE IF NOT EXISTS players (
    player_id           TEXT PRIMARY KEY,
    slot                INTEGER NOT NULL,
    display_name        TEXT NOT NULL,
    ready               INTEGER NOT NULL CHECK (ready IN (0, 1)),
    connected           INTEGER NOT NULL CHECK (connected IN (0, 1)),
    resume_token_hash   TEXT NULL,
    socket_gen          INTEGER NOT NULL CHECK (socket_gen >= 0),
    score               INTEGER NOT NULL DEFAULT 0,
    combo               INTEGER NOT NULL DEFAULT 0,
    max_combo           INTEGER NOT NULL DEFAULT 0,
    weights_sum         REAL NOT NULL DEFAULT 0,
    last_seq            INTEGER NULL,
    last_ack_seq        INTEGER NULL,
    last_ack_json       TEXT NULL,
    last_ack_payload_hash TEXT NULL,
    UNIQUE (slot),
    CHECK (slot IN (1, 2))
  ) STRICT`;

// W5 T4 — the durable scheduler.
const SCHEDULED_EVENTS_DDL = `CREATE TABLE IF NOT EXISTS scheduled_events (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('state','forfeit','audio_cleanup','cleanup_retry','disconnect_forfeit')),
  due_ms        INTEGER NOT NULL,
  payload_json  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending','deletion_pending','processed','failed')),
  failed_at_ms  INTEGER,
  last_error    TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at_ms INTEGER NOT NULL,
  processed_at_ms INTEGER
) STRICT`;

const SCHEDULED_EVENTS_INDEX = `CREATE INDEX IF NOT EXISTS scheduled_events_due ON scheduled_events(status, due_ms)`;

/** The W5 fresh-schema DDL set (every table the fresh path creates). */
export const DDL: readonly string[] = [
  W5_ROOM_DDL,
  W4_OTHER_TABLES_DDL[0]!, // rounds
  W4_OTHER_TABLES_DDL[1]!, // chart_targets
  W4_OTHER_TABLES_DDL[2]!, // target_judgements
  W5_PLAYERS_DDL,
  W4_OTHER_TABLES_DDL[3]!, // event_log
  `CREATE INDEX IF NOT EXISTS idx_target_judgements ON target_judgements (round_id, player_id, state)`,
  SCHEDULED_EVENTS_DDL,
  SCHEDULED_EVENTS_INDEX,
  AUDIO_READINESS_DDL,
  VISIBILITY_EPISODES_DDL,
  ROUND_SELECTIONS_DDL,
  ROUND_SELECTIONS_INDEX,
  AUDIO_INTENTS_DDL,
  AUDIO_INTENTS_ROUND_INDEX,
  AUDIO_INTENTS_OPEN_INDEX,
];

/** The W4 room DDL (the rebuild source for the migration — the W4 5-value
 *  phase CHECK table). Kept as a named export for the migration test
 *  harness, which builds a W4 fixture DB from it. */
export const W4_ROOM_DDL_EXPORT = W4_ROOM_DDL;
export const W4_PLAYERS_DDL_EXPORT = W4_PLAYERS_DDL;
export const W4_OTHER_TABLES_DDL_EXPORT = W4_OTHER_TABLES_DDL;
export const W5_ROOM_DDL_EXPORT = W5_ROOM_DDL;
export const W5_PLAYERS_DDL_EXPORT = W5_PLAYERS_DDL;
/** The W5-only DDL additions the FRESH path runs on top of the W4 DDL set
 *  (the harness's  is the W4 table definitions + the T4 scheduler;
 *  the W5 room column extension + the W5 players columns + the W5 T5
 *  selection/readiness/visibility tables are these). */
export const W5_FRESH_ADDITIONS: readonly string[] = [
  AUDIO_READINESS_DDL,
  VISIBILITY_EPISODES_DDL,
  ROUND_SELECTIONS_DDL,
  ROUND_SELECTIONS_INDEX,
  AUDIO_INTENTS_DDL,
  AUDIO_INTENTS_ROUND_INDEX,
  AUDIO_INTENTS_OPEN_INDEX,
];

export const SCHEDULED_EVENTS_DDL_EXPORT = SCHEDULED_EVENTS_DDL;
export const SCHEDULED_EVENTS_INDEX_EXPORT = SCHEDULED_EVENTS_INDEX;
export const AUDIO_READINESS_DDL_EXPORT = AUDIO_READINESS_DDL;
export const VISIBILITY_EPISODES_DDL_EXPORT = VISIBILITY_EPISODES_DDL;
export const ROUND_SELECTIONS_DDL_EXPORT = ROUND_SELECTIONS_DDL;
export const ROUND_SELECTIONS_INDEX_EXPORT = ROUND_SELECTIONS_INDEX;
export const AUDIO_INTENTS_DDL_EXPORT = AUDIO_INTENTS_DDL;
export const AUDIO_INTENTS_ROUND_INDEX_EXPORT = AUDIO_INTENTS_ROUND_INDEX;
export const AUDIO_INTENTS_OPEN_INDEX_EXPORT = AUDIO_INTENTS_OPEN_INDEX;

// ---------------------------------------------------------------------------
// The W4→W5 migration (P0-1 — driven by DETECTED SCHEMA STATE, never an
// assumed version).
//
// | Detected state at W5 boot            | Action                                     |
// | user_version = 0 AND no app tables   | fresh: create full W5 schema, version = 2  |
// | legacy W4 (5-value phase CHECK)      | upgrade: rebuild room + players, version 2 |
// | user_version = 2                     | no-op                                      |
// | user_version > 2                     | fail loudly (do NOT downgrade)             |
// | any other state                      | W5_MIGRATION_STATE_UNRECOGNIZED (fail-
// |                                       | closed: no table modified, version = 0)    |
// ---------------------------------------------------------------------------

/** The 14 W4 source columns (P0-1 R31 — the migration's SELECT reads ALL
 *  of them; the pre-R31 read-only-`code` SELECT would have silently lost
 *  the other 13). */
const W4_SOURCE_COLUMNS = [
  "code",
  "generation",
  "host_id",
  "match_seed",
  "created_ms",
  "phase",
  "revision",
  "selected_pool_id",
  "selected_content_hash",
  "round_attempt_id",
  "next_alarm_ms",
  "next_alarm_kind",
  "last_result_json",
  "result_created_ms",
] as const;

/** The 29 W5 room_w5 target columns (P1-1 R32: the 15 bound `?` params +
 *  14 SQL literals = 29; a mismatch between the two is an implementer
 *  error — the test asserts them SEPARATELY). */
const ROOM_W5_TARGET_COLUMNS = [
  "code",
  "generation",
  "host_id",
  "match_seed",
  "created_ms",
  "phase",
  "revision",
  "selected_pool_id",
  "selected_content_hash",
  "round_attempt_id",
  "next_alarm_ms",
  "next_alarm_kind",
  "last_result_json",
  "result_created_ms",
  "format",
  "match_id",
  "player1_wins",
  "player2_wins",
  "rounds_finalized",
  "pick_attempt_id",
  "pick_attempt_number",
  "pick_attempt_started_ms",
  "pick_attempt_deadline_ms",
  "picker_slot",
  "preparing_started_ms",
  "preparing_deadline_ms",
  "preparing_extended",
  "match_result_json",
  "match_end_reason",
] as const;

/** The 15 bound parameters (14 W4 source columns + the match_id mint). */
export const INSERT_BOUND_PARAMS = 15;
/** The 29 target columns. */
export const ROOM_W5_COLUMN_COUNT = 29;

interface W4RoomRow {
  code: string;
  generation: string;
  host_id: string | null;
  match_seed: Uint8Array | ArrayBuffer;
  created_ms: number;
  phase: string;
  revision: number;
  selected_pool_id: string | null;
  selected_content_hash: string | null;
  round_attempt_id: string | null;
  next_alarm_ms: number | null;
  next_alarm_kind: string | null;
  last_result_json: string | null;
  result_created_ms: number | null;
}

/** Mint one distinct 32-hex match_id per legacy room row (P2-2 R33: 16
 *  random bytes hex-encoded to 32 lowercase chars — the match-series
 *  identity, NOT the 16-byte match_seed BLOB W4 already stored). */
function mintMatchId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The W4→W5 upgrade, all inside ONE transaction. P0-2 R29: the row-count
 *  check (before the DROP) + P0-1 R31: all 14 source columns preserved.
 *  P1-3 R33/R34: the W4 alarm → scheduled_events migration (idle included).
 *  P1-1 R33: the active-phase pool/pool Selection reconstruction. */
export function migrateW4ToW5(
  sql: SqlLike,
  storage?: { transactionSync<T>(fn: () => T): T },
): void {
  const run = (fn: () => void): void => {
    if (storage !== undefined) storage.transactionSync(fn);
    else fn();
  };
  run(() => {
    // Step 0: the W5-only tables MUST exist before the migration writes
    // to them (round_selections, scheduled_events): the W4 database has
    // no W5 tables.
    for (const stmt of W5_FRESH_ADDITIONS) sql.exec(stmt);
    // The W4 fixture's harness DDL already created scheduled_events (the T4
    // set) when built via `makeState`; `makeW4FixtureState` does NOT —
    // create it here so the migration's scheduled_events INSERT has a target.
    sql.exec(SCHEDULED_EVENTS_DDL);
    sql.exec(SCHEDULED_EVENTS_INDEX);
    // Step 1: create the new table with the FULL W5 schema (as room_w5).
    // P0-2 R30: room_w5 IS the target schema (column-for-column identical to
    // the W5 `room` DDL). The `CREATE TABLE IF NOT EXISTS room` → `room_w5`
    // rewrite drops the IF NOT EXISTS (the new table name must not collide
    // with the existing `room`); `STRICT` stays the TABLE option.
    sql.exec(W5_ROOM_DDL.replace("CREATE TABLE IF NOT EXISTS room", "CREATE TABLE room_w5"));
    // P1-1 R33: for each ACTIVE W4 phase (SYNC_START/PLAYING/ROUND_RESULT),
    // populate the round_selections row from the bundled pool manifest.
    const legacyRows = sql
      .exec<W4RoomRow>(
        `SELECT ${W4_SOURCE_COLUMNS.join(", ")} FROM room`,
      )
      .toArray();
    for (const row of legacyRows) {
      const matchId = mintMatchId();
      // P0-1 R31 + P1-1 R32: the 29-column INSERT (15 bound params + 14
      // SQL literals).
      sql.exec(
        `INSERT INTO room_w5 (
          code, generation, host_id, match_seed, created_ms, phase,
          revision, selected_pool_id, selected_content_hash,
          round_attempt_id, next_alarm_ms, next_alarm_kind,
          last_result_json, result_created_ms,
          format, match_id, player1_wins, player2_wins,
          rounds_finalized, pick_attempt_id, pick_attempt_number,
          pick_attempt_started_ms, pick_attempt_deadline_ms,
          picker_slot, preparing_started_ms, preparing_deadline_ms,
          preparing_extended, match_result_json, match_end_reason
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          'BO3', ?, 0, 0, 0,
          NULL, 0, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL
        )`,
        row.code, row.generation, row.host_id, row.match_seed,
        row.created_ms, row.phase, row.revision,
        row.selected_pool_id, row.selected_content_hash,
        row.round_attempt_id, row.next_alarm_ms, row.next_alarm_kind,
        row.last_result_json, row.result_created_ms,
        matchId,
      );

      // P1-1 R33 — the active W4 phase pool/pool Selection reconstruction.
      const ACTIVE_PHASES = ["SYNC_START", "PLAYING", "ROUND_RESULT"];
      if (ACTIVE_PHASES.includes(row.phase) && row.selected_pool_id !== null) {
        // P2-4 R34: the pool.ts O(1) songKey→entry helper (POOL is a
        // readonly array, NOT a record; a bare POOL[key] lookup was
        // removed in R34).
        const entry = findPoolSlotBySongKey(row.selected_pool_id);
        if (entry === undefined) {
          throw new Error(
            `W5_MIGRATION_POOL_KEY_NOT_IN_MANIFEST: ${row.selected_pool_id}`,
          );
        }
        if (row.selected_content_hash !== entry.beatmapContentHash) {
          throw new Error(
            `W5_MIGRATION_LEGACY_HASH_MISMATCH: ${row.selected_pool_id}`,
          );
        }
        const selectionId = mintMatchId();
        const selectionJson = JSON.stringify({
          selectionId,
          audioSource: "pool",
          poolAudioKey: row.selected_pool_id,
          audioContentHash: entry.audioContentHash,
          beatmapSource: "pool",
          poolBeatmapKey: row.selected_pool_id,
          beatmapContentHash: entry.beatmapContentHash,
        });
        sql.exec(
          `INSERT OR REPLACE INTO round_selections (
            selection_id, match_id, round_id, selection_json,
            created_at_ms, server_verified_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          selectionId,
          matchId,
          row.round_attempt_id ?? row.code,
          selectionJson,
          row.created_ms,
          row.created_ms,
        );
      }

      // P1-3 R33/R34 — the W4 alarm → scheduled_events migration (the
      // idle mapping DOES insert a persisted 'state' row; a migrated
      // LOBBY room's idle expiry fires at the persisted next_alarm_ms,
      // NOT at the next incoming message + IDLE_EXPIRY_MS).
      if (row.next_alarm_ms !== null) {
        const payload = {
          phase: row.phase,
          deadlineMs: row.next_alarm_ms,
        };
        sql.exec(
          `INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, created_at_ms)
           VALUES (?, 'state', ?, ?, 'pending', ?)`,
          `w4-migrated-${row.code}-${row.next_alarm_kind ?? "deadline"}`,
          row.next_alarm_ms,
          JSON.stringify(payload),
          row.created_ms,
        );
      }
    }

    // Step 3: verify BEFORE commit (still in the transaction): the row
    // count of room_w5 must equal the row count of room.
    const legacyCount = sql.exec<{ c: number }>("SELECT count(*) AS c FROM room").one().c;
    const migratedCount = sql.exec<{ c: number }>("SELECT count(*) AS c FROM room_w5").one().c;
    if (legacyCount !== migratedCount) {
      throw new Error(
        `W5_MIGRATION_ROW_COUNT_MISMATCH: room has ${legacyCount} rows, room_w5 has ${migratedCount}`,
      );
    }

    // Step 4: drop + rename.
    sql.exec("DROP TABLE room");
    sql.exec("ALTER TABLE room_w5 RENAME TO room");

    // Step 5: players ALTERs (P0-2 R10 + R30 — each ALTER carries the
    // same CHECK constraint the W5 target players DDL specifies).
    const playerCols = sql
      .exec<{ name: string }>(`SELECT name FROM pragma_table_info('players')`)
      .toArray()
      .map((c) => c.name);
    const addCol = (col: string, ddl: string): void => {
      if (!playerCols.includes(col)) {
        sql.exec(`ALTER TABLE players ADD COLUMN ${ddl}`);
      }
    };
    addCol(
      "disconnect_generation",
      "disconnect_generation INTEGER NOT NULL DEFAULT 0 CHECK (disconnect_generation >= 0)",
    );
    addCol(
      "pending_forfeit",
      "pending_forfeit INTEGER NOT NULL DEFAULT 0 CHECK (pending_forfeit IN (0,1))",
    );
    addCol(
      "forfeit_arbitration_deadline_ms",
      "forfeit_arbitration_deadline_ms INTEGER NOT NULL DEFAULT 0 CHECK (forfeit_arbitration_deadline_ms >= 0)",
    );
    addCol("settings_snapshot_json", "settings_snapshot_json TEXT NULL");
    // W7 T17/T18 skill economy columns — same set the fresh W5_PLAYERS_DDL
    // creates, so a migrated room's first cast can't hit "no such column".
    addCol("energy", "energy REAL NOT NULL DEFAULT 0");
    addCol("last_cast_ms", "last_cast_ms INTEGER NOT NULL DEFAULT 0");
    addCol("last_cast_seq", "last_cast_seq INTEGER NOT NULL DEFAULT 0");
    addCol("immunity_end_ms", "immunity_end_ms INTEGER NOT NULL DEFAULT 0");
    addCol(
      "has_shield",
      "has_shield INTEGER NOT NULL DEFAULT 0 CHECK (has_shield IN (0,1))",
    );
    // T60 — the round-payload self-buff intervals (JSON column); the judge
    // path + the compareRound/replay consumer both read it.
    addCol("buff_intervals", "buff_intervals TEXT NULL");

    // Step 6: create the W5-only tables + stamp the version.
    for (const stmt of W5_FRESH_ADDITIONS) sql.exec(stmt);
    sql.exec("CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER NOT NULL)");
    sql.exec("INSERT INTO schema_meta (version) VALUES (2)");
  });
}

/** P2-9 R13 + P0-2 R29 — the fail-closed detection. Returns the action:
 *  'fresh' (create the full W5 schema + version 2), 'upgrade' (the W4→W5
 *  migration), 'noop' (version already 2), or throws
 *  `W5_MIGRATION_STATE_UNRECOGNIZED` for any state the detector cannot
 *  positively identify (user_version = 1, a version-0 DB with non-system
 *  tables that match neither the fresh-DB nor the known W4 5-phase room
 *  layout, user_version > 2, …).
 */
export function detectSchemaState(
  sql: SqlLike,
): "fresh" | "upgrade" | "noop" {
  // The version marker lives in an app-owned `schema_meta` table (workerd DO
  // sqlite refuses to write `PRAGMA user_version`; see ensureSchema). Read
  // the version from that table; a fresh DB has no `schema_meta` row → 0.
  // Probe table existence first (a missing table would ERROR on SELECT).
  const metaTables = sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'",
    )
    .toArray();
  const versionRows =
    metaTables.length === 0
      ? []
      : sql.exec<{ version: number }>("SELECT version FROM schema_meta LIMIT 1").toArray();
  const userVersion = versionRows.length > 0 ? versionRows[0]!.version : 0;

  if (userVersion === 2) return "noop";
  if (userVersion > 2) {
    throw new Error(
      `W5_MIGRATION_STATE_UNRECOGNIZED: schema_meta.version = ${userVersion} (> 2 — a future schema; do NOT downgrade)`,
    );
  }
  if (userVersion === 1) {
    // P2-9 R13: the marker the W4 code NEVER writes — a corrupted or
    // hand-stamped DB → fail-closed, no table modified.
    throw new Error(
      `W5_MIGRATION_STATE_UNRECOGNIZED: schema_meta.version = 1 (the W4 code stamps NO version; a hand-stamped or corrupted DB)`,
    );
  }

  // userVersion === 0: inspect the application tables.
  const appTables = sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'scheduled_events'",
    )
    .toArray()
    .map((t) => t.name);

  if (appTables.length === 0) return "fresh";

  // A version-0 DB with non-system tables: identify the room table's
  // phase CHECK set.
  const roomRow = appTables.includes("room")
    ? sql.exec<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'room'").toArray()
    : [];
  if (roomRow.length === 0) {
    // P0-2 R29: a version-0 DB with a non-system table present but NO
    // room table (partially-initialized or damaged DB) → fail-closed.
    throw new Error(
      `W5_MIGRATION_STATE_UNRECOGNIZED: schema_meta.version = 0 with ${appTables.length} application table(s) but no 'room' table (a partially-initialized or damaged DB)`,
    );
  }
  const roomSql = roomRow[0]!.sql ?? "";
  const phaseCheck = roomSql.match(/phase\s+TEXT[^)]*CHECK\s*\(([^)]*phase[^)]*)\)/i);
  const phaseSet = phaseCheck
    ? (phaseCheck[1] ?? "")
        .replace(/phase\s+IN\s*\(/i, "")
        .replace(/[()\s]/g, "")
        .replace(/'/g, "")
        .split(",")
        .filter((s) => s.length > 0)
    : [];

  const W4_PHASES = ["LOBBY", "SYNC_START", "PLAYING", "ROUND_RESULT", "EXPIRED"];
  const W5_PHASES = [
    "LOBBY", "PICKING", "PICKING_FINAL", "PREPARING",
    "SYNC_START", "PLAYING", "ROUND_RESULT", "MATCH_RESULT", "EXPIRED",
  ];
  const isW4 =
    phaseSet.length === W4_PHASES.length && W4_PHASES.every((p) => phaseSet.includes(p));
  const isW5 =
    phaseSet.length === W5_PHASES.length && W5_PHASES.every((p) => phaseSet.includes(p));
  if (isW4) return "upgrade";
  if (isW5) return "noop";
  // P0-2 R29: an unrecognized phase set (e.g. 7 values, neither W4's 5
  // nor W5's 9) → fail-closed, no table modified.
  throw new Error(
    `W5_MIGRATION_STATE_UNRECOGNIZED: user_version = 0 with a 'room' table whose phase CHECK is ${JSON.stringify(phaseSet)} (neither W4's 5-value nor W5's 9-value set)`,
  );
}

/** Apply the DDL + the version-detected migration. Idempotent across DO
 *  boots: a fresh DB lands at version 2 via the fresh-schema branch; a
 *  legacy W4 DB lands at version 2 via the upgrade branch; a second boot
 *  over the upgraded DB is a no-op. */
export function ensureSchema(sql: SqlLike, storage?: { transactionSync<T>(fn: () => T): T }): void {
  // The version marker is NOT assumed — it is detected (P0-1).
  let state: "fresh" | "upgrade" | "noop";
  try {
    state = detectSchemaState(sql);
  } catch (e) {
    // A W5_MIGRATION_STATE_UNRECOGNIZED throw: fail-closed, no table
    // modified. Re-throw so the DO constructor propagates it.
    if (e instanceof Error && e.message.startsWith("W5_MIGRATION_STATE_UNRECOGNIZED")) {
      throw e;
    }
    // A state-detection read failure on a partially-built database: the
    // detector's own DDL read is what failed. Fail-closed — do NOT
    // silently create a fresh schema over unknown state.
    if (e instanceof Error && e.message.includes("W5_MIGRATION_STATE_UNRECOGNIZED")) {
      throw e;
    }
    // A sqlite_master read failure on a truly-empty fresh DB: the
    // schema_meta read still returned 0 (no tables yet). Treat as fresh.
    state = "fresh";
  }

  if (state === "upgrade") {
    migrateW4ToW5(sql, storage);
    return;
  }

  if (state === "noop") {
    // Version already 2: the tables exist. Run the IF NOT EXISTS DDL
    // (idempotent) so any missing later-added tables (audio_readiness,
    // round_selections, …) are created on the second boot.
    for (const stmt of DDL) sql.exec(stmt);
    return;
  }

  // fresh: create the full W5 schema + stamp version 2. The harness's
  // DDL is the W4 table set (the T4 form the boot path ran); the W5-only
  // tables (room columns, audio_readiness, visibility_episodes,
  // round_selections, the W5 players columns) are the W5 DDL set.
  for (const stmt of DDL) sql.exec(stmt);
  for (const stmt of W5_FRESH_ADDITIONS) sql.exec(stmt);
  sql.exec("CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER NOT NULL)");
  sql.exec("INSERT INTO schema_meta (version) VALUES (2)");
}

// ---------------------------------------------------------------------------
// Row types + the deadline derivations (W4, unchanged).
// ---------------------------------------------------------------------------

export interface RoomRow {
  code: string;
  generation: string;
  host_id: string | null;
  match_seed: Uint8Array | ArrayBuffer;
  created_ms: number;
  phase: Phase;
  revision: number;
  selected_pool_id: string | null;
  selected_content_hash: string | null;
  round_attempt_id: string | null;
  next_alarm_ms: number | null;
  next_alarm_kind: AlarmKind | null;
  last_result_json: string | null;
  result_created_ms: number | null;
  // W5 T5 — the match-series + pick + preparing columns:
  format: "BO3" | "BO5";
  match_id: string | null;
  player1_wins: number;
  player2_wins: number;
  rounds_finalized: number;
  pick_attempt_id: string | null;
  pick_attempt_number: number;
  pick_attempt_started_ms: number | null;
  pick_attempt_deadline_ms: number | null;
  picker_slot: 1 | 2 | null;
  preparing_started_ms: number | null;
  preparing_deadline_ms: number | null;
  preparing_extended: 0 | 1;
  match_result_json: string | null;
  match_end_reason: "clinch" | "no_winner" | "forfeit" | "forfeit_double" | "host_left" | null;
}

/** W5 T5 — the player-identity surface (the four new W5 columns + the
 *  PlayerIdentity type, P0-4 disconnect identity + G4 forfeit arbitration). */
export interface PlayerIdentity {
  playerId: string;
  slot: 1 | 2;
  displayName: string;
  ready: 0 | 1;
  connected: 0 | 1;
  socketGen: number;
  disconnect_generation: number;
  pending_forfeit: 0 | 1;
  forfeit_arbitration_deadline_ms: number;
  settings_snapshot_json: string | null;
}

// W5 T5 — the W5 room columns, as defaults for a fresh/legacy row. The
// `SELECT *` read-back (roomRow) is typed against the FULL RoomRow; this
// helper supplies the W5-only fields so the read-back value satisfies the
// type on a row written by W4-era code paths that only set the W4 columns.
export const W5_ROOM_DEFAULTS: Pick<
  RoomRow,
  | "format"
  | "match_id"
  | "player1_wins"
  | "player2_wins"
  | "rounds_finalized"
  | "pick_attempt_id"
  | "pick_attempt_number"
  | "pick_attempt_started_ms"
  | "pick_attempt_deadline_ms"
  | "picker_slot"
  | "preparing_started_ms"
  | "preparing_deadline_ms"
  | "preparing_extended"
  | "match_result_json"
  | "match_end_reason"
> = {
  format: "BO3",
  match_id: null,
  player1_wins: 0,
  player2_wins: 0,
  rounds_finalized: 0,
  pick_attempt_id: null,
  pick_attempt_number: 0,
  pick_attempt_started_ms: null,
  pick_attempt_deadline_ms: null,
  picker_slot: null,
  preparing_started_ms: null,
  preparing_deadline_ms: null,
  preparing_extended: 0,
  match_result_json: null,
  match_end_reason: null,
};

// chart_end = start_at + chart length + the 5 s playing tail.
export function deriveDeadlines(startAtMs: number, chartEndMs: number): { chartEndDeadlineMs: number } {
  return { chartEndDeadlineMs: startAtMs + chartEndMs + PLAYING_TAIL_MS };
}

// result_advance = the persisted result instant + 4 s, never handler time.
export function resultAdvanceDeadline(resultCreatedMs: number): number {
  return resultCreatedMs + RESULT_ADVANCE_MS;
}

// W5 T5 — the pick deadline derivation (spec §2.2: each pick attempt gets
// 90 s from its commit instant; the attempt-2 deadline is FRESH, not a
// continuation of attempt 1's).
export function pickDeadline(startedMs: number): number {
  return startedMs + PICK_DEADLINE_MS;
}

// W5 T5 — the preparing deadline derivation (entering PREPARING: 90 s;
// the single extension adds 30 s and sets preparing_extended = 1).
export function preparingDeadline(startedMs: number): number {
  return startedMs + PREPARING_DEADLINE_MS;
}
export function preparingExtensionDeadline(currentMs: number): number {
  return currentMs + PREPARING_EXTENSION_MS;
}

// `match_seed` is BLOB raw bytes on disk; hex is the WIRE form. ONE
// boundary helper, called at the protocol edge only.
export function matchSeedHex(seed: Uint8Array | ArrayBuffer): string {
  const bytes = seed instanceof Uint8Array ? seed : new Uint8Array(seed);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// 16 raw bytes. `random` fills a fresh array (injected for tests; default
// `crypto.getRandomValues`).
export function mintMatchSeed(random?: (b: Uint8Array) => Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  if (random) return random(out);
  crypto.getRandomValues(out);
  return out;
}
