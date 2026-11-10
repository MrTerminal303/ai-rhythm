// W4 T6 — the Room DO's SQLite schema: six STRICT tables + the W5 T4
// `scheduled_events` scheduler table, row types, and the two deadline
// derivations. `ensureSchema` runs the DDL twice-safe (IF NOT EXISTS).
// Runs identically under workerd and `node:sqlite` (test-harness) — no Buffer, no
// Node built-ins: the worker has no `nodejs_compat` flag.
import {
  type AlarmKind,
  type Phase,
  type TargetKind,
  PLAYING_TAIL_MS,
  RESULT_ADVANCE_MS,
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

/**
 * CREATE TABLE IF NOT EXISTS for all six tables. `STRICT` is what actually forbids
 * a float in an INTEGER column — affinity alone would coerce it. `dt_ms` is REAL,
 * not INTEGER: the timing contract grades the client-reported fractional offset,
 * and the CHECK range is a storage backstop only (per-event rejection is the gate).
 */
export const DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS room (
    STRICT,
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
  )`,
  `CREATE TABLE IF NOT EXISTS rounds (
    STRICT,
    round_id            TEXT PRIMARY KEY,
    pool_id             TEXT NOT NULL,
    song_key            TEXT NOT NULL,
    content_hash        TEXT NOT NULL,
    start_at_ms         INTEGER NULL,
    chart_end_ms        INTEGER NULL,
    round_seed          BLOB NULL CHECK (length(round_seed) = 32)
  )`,
  `CREATE TABLE IF NOT EXISTS chart_targets (
    STRICT,
    round_id            TEXT NOT NULL,
    note_id             INTEGER NOT NULL CHECK (note_id >= 0),
    kind                TEXT NOT NULL CHECK (kind IN ('tap', 'head', 'tail')),
    t_ms                INTEGER NOT NULL CHECK (t_ms >= 0),
    max_window_ms       INTEGER NOT NULL CHECK (max_window_ms >= 0),
    PRIMARY KEY (round_id, note_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS target_judgements (
    STRICT,
    round_id            TEXT NOT NULL,
    player_id           TEXT NOT NULL,
    note_id             INTEGER NOT NULL CHECK (note_id >= 0),
    kind                TEXT NOT NULL CHECK (kind IN ('tap', 'head', 'tail')),
    state               TEXT NOT NULL CHECK (state IN ('pending', 'judged', 'miss')),
    grade               TEXT NULL CHECK (grade IN ('perfect', 'great', 'good', 'miss')),
    dt_ms               REAL CHECK (dt_ms > -60000 AND dt_ms < 60000),
    PRIMARY KEY (round_id, player_id, note_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS players (
    STRICT,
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
  )`,
  `CREATE TABLE IF NOT EXISTS event_log (
    STRICT,
    round_id            TEXT NOT NULL,
    log_order           INTEGER NOT NULL CHECK (log_order >= 0),
    entry_kind          TEXT NOT NULL CHECK (entry_kind IN ('batch', 'sweep')),
    player_id           TEXT NOT NULL,
    batch_seq           INTEGER NULL,
    canonical_json      TEXT NULL,
    recv_server_song_ms INTEGER NULL,
    outcomes_json       TEXT NOT NULL,
    PRIMARY KEY (round_id, log_order)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_target_judgements ON target_judgements (round_id, player_id, state)`,
  // W5 T4 — the durable scheduler (spec §2.3, with the three DECISIONS-logged
  // corrections): `processed_at_ms` is split from `created_at_ms` (creation
  // never re-stamped), `attempt_count` + `last_error` persist the backoff
  // pick across DO restarts, and P0-2 adds `deletion_pending` to the status
  // CHECK set — the two-stage audio-cleanup state between "decision committed"
  // and "async storage op acknowledged" (only the post-commit hook writes it;
  // the scheduler's success path never does). `) STRICT;` AFTER the last
  // column is the table option (P0-3, R8) — not a column named STRICT. The
  // whole block is idempotent (IF NOT EXISTS on both statements) and
  // `ensureSchema` re-runs it on every DO boot; a repeat boot must not fail.
  `CREATE TABLE IF NOT EXISTS scheduled_events (
    id            TEXT PRIMARY KEY,   -- stable logical id: "pick-<attemptId>",
                                      -- "result-advance-<roundId>", "audio-cleanup-<uploadId>",
                                      -- "forfeit-arbitration-<matchId>-<playerId>" (P1-1 R11 —
                                      -- match-scoped; a rematch mints a new matchId → new id)
    kind          TEXT NOT NULL CHECK (kind IN ('state','forfeit','audio_cleanup','cleanup_retry')),
    due_ms        INTEGER NOT NULL,   -- ABSOLUTE epoch ms (persisted; never handler time)
    payload_json  TEXT NOT NULL,      -- deterministic inputs (roundId, uploadId, …)
    status        TEXT NOT NULL CHECK (status IN ('pending','deletion_pending','processed','failed')),
                                      -- P0-2: 'deletion_pending' = Stage-1 cleanup decision committed
                                      -- (intent 'delete'); the async storage op is NOT yet acknowledged.
                                      -- The generic scheduler's success path NEVER marks a
                                      -- deletion_pending event 'processed' — only the post-commit
                                      -- hook in room-do.ts transitions it to 'processed'|'failed'.
    failed_at_ms  INTEGER,            -- set on a failed processing (observability)
    last_error    TEXT,              -- the failed apply's message (observability)
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),  -- persists across restarts; picks the backoff
    created_at_ms INTEGER NOT NULL,   -- when the row was FIRST scheduled (never re-stamped)
    processed_at_ms INTEGER          -- set ONLY when status → 'processed'
  ) STRICT`,
  `CREATE INDEX IF NOT EXISTS scheduled_events_due ON scheduled_events(status, due_ms)`,
];

/** Apply every DDL statement. Idempotent (IF NOT EXISTS). */
export function ensureSchema(sql: SqlLike): void {
  for (const stmt of DDL) sql.exec(stmt);
}

export interface RoomRow {
  code: string;
  generation: string;
  host_id: string | null;
  match_seed: Uint8Array | ArrayBuffer; // the BLOB, raw — db-facing; workerd reads blobs back as ArrayBuffer, node:sqlite as Uint8Array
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
}

// chart_end = start_at + chart length + the 5 s playing tail. `chartEndMs` is the
// chart's own end instant, so the deadline is what arrives after it.
export function deriveDeadlines(startAtMs: number, chartEndMs: number): { chartEndDeadlineMs: number } {
  return { chartEndDeadlineMs: startAtMs + chartEndMs + PLAYING_TAIL_MS };
}

// result_advance = the persisted result instant + 4 s, never handler time.
export function resultAdvanceDeadline(resultCreatedMs: number): number {
  return resultCreatedMs + RESULT_ADVANCE_MS;
}

// `match_seed` is BLOB raw bytes on disk; hex is the WIRE form. ONE boundary
// helper, called at the protocol edge only. Plain Uint8Array encoder — no
// Buffer (the worker has no nodejs_compat), identical under workerd and
// node:sqlite.
//
// The READ-BACK shape differs by runtime: `node:sqlite` returns a
// `Uint8Array`, workerd's SQLite returns an `ArrayBuffer`. `Array.from()`
// over an ArrayBuffer yields `[]` (it is not iterable), which silently
// produced an EMPTY `matchSeed` on the wire and made the client's zod schema
// reject every `state` frame (T15: the lobby never rendered under
// `wrangler dev`). Accept both shapes.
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
