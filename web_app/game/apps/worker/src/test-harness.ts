// W4 T6 — node-only test harness for the Room DO. Implements ONLY what the DO
// calls: `exec().one()/toArray()`, `transactionSync(fn)`,
// `getAlarm/setAlarm/deleteAlarm`, `acceptWebSocket`, `getWebSockets`.
// Backed by real `node:sqlite` (`DatabaseSync` — verified on this Node build)
// so the harness runs the same SQL the Durable Object runs. Never imported by
// production code.
//
// If this Node build requires `NODE_OPTIONS=--experimental-sqlite`, that flag
// lives in `apps/worker`'s `test` script — a skipped harness is a failed gate.
//
// `node:sqlite` has no ambient type declaration in this package's tsconfig
// (`types: ["@cloudflare/workers-types"]` only, no `@types/node`), so the
// module specifier is built indirectly to keep `tsc` off it, and the shape
// is typed structurally. This file is node-only — never bundled for workerd.
//
// Known engine gap (documented in schema.test.ts): `node:sqlite` does not
// enforce the `STRICT` table option — a float in an INTEGER column is
// silently coerced to REAL. workerd's SQLite DOES enforce it; the schema test
// asserts the DDL declares `STRICT` as the observable proof available here.

// `DatabaseSync` structural shape — only the methods the harness uses.
// Note: `node:sqlite` does not enforce the `STRICT` table option at the
// binding layer; a float in an INTEGER column is silently coerced to REAL
// even on a `STRICT` table. The workerd runtime DOES enforce it.
interface Db {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...bindings: unknown[]): { changes: number; lastInsertRowId: number | bigint };
    all(...bindings: unknown[]): unknown;
  };
  close(): void;
}

import { DDL } from "./room/schema.js";

// eslint-disable-next-line @typescript-eslint/no-implied-dynamic-variable
const SQLITE_MODULE = "node:" + "sqlite" as string;
const { DatabaseSync } = (await import(SQLITE_MODULE)) as {
  DatabaseSync: new (filename?: string) => Db;
};

export interface SqlCursor<T> {
  one(): T;
  toArray(): T[];
}

export interface SqlLike {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursor<T>;
}

export interface FakeSocket {
  id: string;
  close(code?: number, reason?: string): void;
}

// Mirrors `DurableObjectStateLike` from the cloudflare:workers stub (the
// node-only counterpart of the DO storage surface the harness implements).
// `id.name` is the DO's OWN name (the room code, via `idFromName()`) — the
// 2026-03-15 platform API; `makeState({ code })` fills it so `RoomDO.code()`
// resolves without reading the (rewritten) request URL.
export interface DurableObjectStateLike {
  id: { name: string };
  /** Optional deterministic clock seam used by timing-sensitive tests. */
  nowMs?: () => number;
  storage: {
    sql: SqlLike;
    transactionSync<T>(fn: () => T): T;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
  };
  // The hibernation WebSocket registry — on the STATE, matching the real
  // DurableObjectState API (not `storage`).
  acceptWebSocket(socket: FakeSocket): void;
  getWebSockets(): FakeSocket[];
}

export interface HarnessSql extends SqlLike {
  close(): void;
}

/**
 * Open a fresh in-memory SQLite database, run the room DDL, and return the
 * storage-shaped state the DO would see. `sql` is the `DatabaseSync`-backed
 * `SqlLike` (with `close()` so tests can release the handle); `sockets()` and
 * `alarm()` surface the fake-socket + alarm registries.
 *
 * The `exec(query, ...bindings)` wrapper routes through `prepare/run` for
 * statements with bindings, and `prepare/all` for SELECTs. Note: `node:sqlite`
 * does not enforce the `STRICT` table option at the binding layer — a float in
 * an INTEGER column is silently coerced to REAL even on a `STRICT` table.
 * The workerd runtime DOES enforce it; the schema test asserts the DDL
 * declares `STRICT` as the observable proof available under `node:sqlite`.
 */
export function makeState(opts?: { code?: string; nowMs?: () => number }): {
  state: DurableObjectStateLike;
  sql: HarnessSql;
  sockets(): FakeSocket[];
  alarm(): number | null;
} {
  const code = opts?.code ?? "234567";
  const db = new DatabaseSync(":memory:");
  for (const stmt of DDL) db.exec(stmt);

  const sockets: FakeSocket[] = [];
  let alarm: number | null = null;

  const sql: HarnessSql = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursor<T> {
      const trimmed = query.trimStart().toUpperCase();
      const isPragRead =
        trimmed === "PRAGMA USER_VERSION"; // node:sqlite's SELECT form
      const isDml =
        !isPragRead &&
        (trimmed.startsWith("INSERT") ||
          trimmed.startsWith("UPDATE") ||
          trimmed.startsWith("DELETE") ||
          trimmed.startsWith("CREATE") ||
          trimmed.startsWith("DROP") ||
          trimmed.startsWith("PRAGMA"));
      if (isDml && bindings.length === 0) {
        db.exec(query);
        return {
          one: () => {
            throw new Error("no rows returned by exec() on a non-SELECT statement");
          },
          toArray: () => [] as T[],
        };
      }
      const stmt = db.prepare(query);
      if (isDml) {
        // Bound DML: execute; the cursor has no rows (the workerd `changes`
        // field is NOT surfaced by this engine — T7's reservation discriminator
        // is a pre-SELECT, not the insert's row count)
        stmt.run(...(bindings as [unknown, ...unknown[]]));
        return {
          one: () => {
            throw new Error("no rows returned by exec() on a non-SELECT statement");
          },
          toArray: () => [] as T[],
        };
      }
      // SELECT — fetch the rows. Probe-verified on node:sqlite (24.x): a
      // bare `all()` silently ignores any `?` binding (returns the whole
      // table or []) — the binding must ride the `all()` call INLINE as
      // variadic args (`stmt.all(...bindings)`), not a prior `run()` (which
      // binds but does not fetch on a SELECT).
      const rows = stmt.all(...(bindings as [unknown, ...unknown[]])) as T[];
      return {
        one: () => {
          const r = rows[0];
          if (r === undefined) throw new Error("no row returned by one()");
          return r;
        },
        toArray: () => rows,
      };
    },
    close: () => db.close(),
  };

  // `transactionSync(fn)`: run `fn` inside a real SQLite transaction so the
  // harness exercises the same commit/rollback semantics the DO gets.
  // Re-entrancy guard: the migration's `ensureSchema` runs its upgrade
  // inside `run(() => { … })` (the storage.transactionSync callback); a
  // test that wraps the whole call in ANOTHER transactionSync nests and
  // node:sqlite rejects it. The workerd DO's `transactionSync` is
  // re-entrant-safe by design, but the harness's `BEGIN IMMEDIATE` is not
  // — so guard it: if a transaction is already open on this connection,
  // run `fn` directly (the outer transaction owns the commit/rollback).
  let txDepth = 0;
  const transactionSync = <T>(fn: () => T): T => {
    if (txDepth > 0) return fn(); // re-entrant: the outer tx owns the commit
    txDepth++;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      txDepth--;
    }
  };

  return {
    state: {
      id: { name: code },
      nowMs: opts?.nowMs,
      storage: {
        sql,
        transactionSync,
        getAlarm: () => alarm,
        setAlarm: (t: number) => {
          alarm = t;
        },
        deleteAlarm: () => {
          alarm = null;
        },
      },
      // The hibernation socket registry lives on the STATE, mirroring the real
      // DurableObjectState (`acceptWebSocket`/`getWebSockets`), NOT on storage.
      acceptWebSocket: (s: FakeSocket) => {
        sockets.push(s);
      },
      getWebSockets: () => sockets.slice(),
    },
    sql,
    sockets: () => sockets.slice(),
    alarm: () => alarm,
  };
}

/** Register an accepted socket with the fake state. */
export function accept(state: DurableObjectStateLike, server: FakeSocket): void {
  state.acceptWebSocket(server);
}

/** W5 T5 — the W4-fixture database builder for the migration test.
 *  Builds a real `node:sqlite` database in the EXACT W4 schema (the W4 T6
 *  DDL — the 5-value phase CHECK, no W5 columns, no scheduled_events, no
 *  audio_readiness/visibility_episodes/round_selections) with `user_version`
 *  left at its DEFAULT of 0 (P0-1 R11: the W4 code stamps NO user_version;
 *  the fixture reproduces the production marker the W4 code actually
 *  leaves, not a marker the fixture invents).
 *
 *  The returned object mirrors `makeState`'s shape (a `state` storage view
 *  + the raw `sql` + `close()`) but runs the W4 DDL set instead of the W5
 *  set, so `ensureSchema`'s DETECTED-STATE migration branch (the W4→W5
 *  upgrade) is exercised over a genuine legacy database.
 */
export function makeW4FixtureState(opts?: { code?: string }): {
  state: DurableObjectStateLike;
  sql: HarnessSql;
  sockets(): FakeSocket[];
  alarm(): number | null;
} {
  const code = opts?.code ?? "234567";
  const db = new DatabaseSync(":memory:");
  // The W4 DDL set (re-declared here, NOT imported from schema.ts — the
  // fixture must be built in the W4 shape, not the W5 shape):
  const W4_DDL: string[] = [
    `CREATE TABLE IF NOT EXISTS room (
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
    ) STRICT`,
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
    `CREATE TABLE IF NOT EXISTS players (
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
    `CREATE INDEX IF NOT EXISTS idx_target_judgements ON target_judgements (round_id, player_id, state)`,
  ];
  for (const stmt of W4_DDL) db.exec(stmt);

  const sockets: FakeSocket[] = [];
  let alarm: number | null = null;

  const sql: HarnessSql = makeHarnessSql(db);

  return {
    state: {
      id: { name: code },
      nowMs: undefined,
      storage: {
        sql,
        transactionSync: makeTransactionSync(db),
        getAlarm: () => alarm,
        setAlarm: (t: number) => { alarm = t; },
        deleteAlarm: () => { alarm = null; },
      },
      acceptWebSocket: (s: FakeSocket) => { sockets.push(s); },
      getWebSockets: () => sockets.slice(),
    },
    sql,
    sockets: () => sockets.slice(),
    alarm: () => alarm,
  };
}

/**
 * The harness's `SqlLike` + `transactionSync` factory, shared by `makeState`
 * (W5 DDL) and `makeW4FixtureState` (W4 DDL). Extracted so the two builders
 * run the EXACT same `exec`/`transactionSync` semantics — the migration
 * test's `node:sqlite` engine is the one the production `SqlStorage`
 * mirrors.
 */
function makeHarnessSql(db: Db): HarnessSql {
  return {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlCursor<T> {
      const trimmed = query.trimStart().toUpperCase();
      const isPragRead = trimmed === "PRAGMA USER_VERSION"; // node:sqlite's SELECT form
      const isDml =
        !isPragRead &&
        (trimmed.startsWith("INSERT") ||
          trimmed.startsWith("UPDATE") ||
          trimmed.startsWith("DELETE") ||
          trimmed.startsWith("CREATE") ||
          trimmed.startsWith("DROP") ||
          trimmed.startsWith("PRAGMA"));
      if (isDml && bindings.length === 0) {
        db.exec(query);
        return {
          one: () => { throw new Error("no rows returned by exec() on a non-SELECT statement"); },
          toArray: () => [] as T[],
        };
      }
      const stmt = db.prepare(query);
      if (isDml) {
        stmt.run(...(bindings as [unknown, ...unknown[]]));
        return {
          one: () => { throw new Error("no rows returned by exec() on a non-SELECT statement"); },
          toArray: () => [] as T[],
        };
      }
      const rows = stmt.all(...(bindings as [unknown, ...unknown[]])) as T[];
      return {
        one: () => {
          const r = rows[0];
          if (r === undefined) throw new Error("no row returned by one()");
          return r;
        },
        toArray: () => rows,
      };
    },
    close: () => db.close(),
  };
}

function makeTransactionSync(db: Db) {
  // Re-entrancy guard: the migration's `ensureSchema` runs its upgrade
  // inside a `run(() => { … })` (the storage.transactionSync callback).
  // A test that wraps the whole call in ANOTHER transactionSync nests
  // `BEGIN IMMEDIATE` inside `BEGIN IMMEDIATE`, which node:sqlite
  // rejects ("cannot start a transaction within a transaction").
  // The workerd DO's `transactionSync` is re-entrant-safe by design;
  // the harness mirrors that with a depth counter: the outermost call
  // owns the commit/rollback, inner calls run `fn` directly.
  let txDepth = 0;
  return <T>(fn: () => T): T => {
    if (txDepth > 0) return fn(); // re-entrant: the outer tx owns the commit
    txDepth++;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      txDepth--;
    }
  };
}
