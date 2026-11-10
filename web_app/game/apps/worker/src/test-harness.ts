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
  oneOrNull(): T | null;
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
export function makeState(opts?: { code?: string }): {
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
      const isDml =
        trimmed.startsWith("INSERT") ||
        trimmed.startsWith("UPDATE") ||
        trimmed.startsWith("DELETE") ||
        trimmed.startsWith("CREATE") ||
        trimmed.startsWith("DROP") ||
        trimmed.startsWith("PRAGMA");
      if (isDml && bindings.length === 0) {
        // Schema/exec DML (no bindings): run directly, no rows returned
        db.exec(query);
        return {
          one: () => {
            throw new Error("no rows returned by exec() on a non-SELECT statement");
          },
          oneOrNull: () => null,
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
          oneOrNull: () => null,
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
        oneOrNull: () => rows[0] ?? null,
        toArray: () => rows,
      };
    },
    close: () => db.close(),
  };

  // `transactionSync(fn)`: run `fn` inside a real SQLite transaction so the
  // harness exercises the same commit/rollback semantics the DO gets.
  const transactionSync = <T>(fn: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };

  return {
    state: {
      id: { name: code },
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
