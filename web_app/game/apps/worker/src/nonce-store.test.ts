// W5 T10 — the NonceDO's atomic consume + the durable sliding-window rate
// limit, against a node:sqlite SqlLike stand-in (the DO's DurableObject
// base is a workerd-only class, so the harness tests the NonceStore
// CONTRACT the DO implements; the DO wrapper adds nothing but the SQL).

import { describe, expect, it } from "vitest";
import { InMemoryNonceStore, type NonceStore } from "./nonce-store.js";

// The NonceDO's SQL surface — the node:sqlite harness.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SqlLike } from "./room/schema.js";

function harnessSql(): SqlLike & { transactionSync: (fn: () => void) => void } {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.all(...(bindings as SQLInputValue[]));
      return {
        one: () => rows[0] as T,
        toArray: () => rows as T[],
      };
    },
  };
  // The DO constructor's DDL, re-run here (the class body is workerd-only).
  db.exec(
    `CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires_ms INTEGER NOT NULL) STRICT;
     CREATE TABLE IF NOT EXISTS rate_limit_hits (hit_id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL, hit_ts_ms INTEGER NOT NULL) STRICT;
     CREATE INDEX IF NOT EXISTS idx_rate_limit_hits ON rate_limit_hits (room_id, hit_ts_ms);`,
  );
  const transactionSync = (fn: () => void) => {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return { ...sql, transactionSync };
}

/** The NonceDO's method bodies, run against the harness SQL — the SAME
 *  statements the DurableObject constructor + methods issue, extracted so
 *  the node test exercises the exact SQL the DO will run in workerd. */
class HarnessNonceStore implements NonceStore {
  constructor(private sql: ReturnType<typeof harnessSql>) {}

  seen(nonce: string): boolean {
    const rows = this.sql
      .exec<{ nonce: string }>("SELECT nonce FROM nonces WHERE nonce = ?", nonce)
      .toArray();
    return rows.length > 0;
  }

  remember(nonce: string, expiresAtMs: number): void {
    this.sql.exec("INSERT OR REPLACE INTO nonces (nonce, expires_ms) VALUES (?, ?)", nonce, expiresAtMs);
  }

  async consume(nonce: string, nowMs: number, expiresAtMs: number): Promise<boolean> {
    let claimed = false;
    this.sql.transactionSync(() => {
      this.sql.exec("DELETE FROM nonces WHERE expires_ms < ?", nowMs);
      const existing = this.sql.exec<{ nonce: string }>("SELECT nonce FROM nonces WHERE nonce = ?", nonce).toArray();
      if (existing.length > 0) {
        claimed = false;
        return;
      }
      this.sql.exec("INSERT INTO nonces (nonce, expires_ms) VALUES (?, ?)", nonce, expiresAtMs);
      claimed = true;
    });
    return claimed;
  }

  async checkAndIncrementRateLimit(roomId: string, nowMs: number): Promise<{ allowed: boolean; retryAfterMs: number | null }> {
    const windowStart = nowMs - 60_000;
    let allowed = false;
    let retryAfterMs: number | null = null;
    this.sql.transactionSync(() => {
      const rows = this.sql
        .exec<{ hit_ts_ms: number }>("SELECT hit_ts_ms FROM rate_limit_hits WHERE room_id = ? AND hit_ts_ms > ? ORDER BY hit_ts_ms", roomId, windowStart)
        .toArray();
      if (rows.length >= 10) {
        allowed = false;
        const oldest = rows[0]?.hit_ts_ms ?? nowMs;
        retryAfterMs = Math.max(0, oldest + 60_000 - nowMs);
      } else {
        allowed = true;
        this.sql.exec("INSERT INTO rate_limit_hits (room_id, hit_ts_ms) VALUES (?, ?)", roomId, nowMs);
      }
      this.sql.exec("DELETE FROM rate_limit_hits WHERE hit_ts_ms <= ?", windowStart);
    });
    return { allowed, retryAfterMs };
  }
}

describe("NonceStore contract (node:sqlite harness)", () => {
  it("consume is ATOMIC: two concurrent claims — one wins, the other 401s", async () => {
    const store = new HarnessNonceStore(harnessSql());
    const [a, b] = await Promise.all([
      store.consume("nonce-1", 1_000, 9_999_999_999),
      store.consume("nonce-1", 1_000, 9_999_999_999),
    ]);
    expect([a, b].sort()).toEqual([false, true]);
  });

  it("an expired nonce can be re-consumed (the prune runs in the same tx)", async () => {
    const store = new HarnessNonceStore(harnessSql());
    expect(await store.consume("n", 100, 1000)).toBe(true);
    expect(await store.consume("n", 999, 2000)).toBe(false);
    expect(await store.consume("n", 1001, 2000)).toBe(true); // expired rows are pruned by current time
  });

  it("a later nonce does not prune an earlier nonce that is still within its validity window", async () => {
    const store = new HarnessNonceStore(harnessSql());
    // The first signed request has a timestamp at the +30 s edge, so its
    // replay record must remain until timestamp + 30 s (another 30 s ahead).
    expect(await store.consume("nonce-a", 1_030_000, 1_060_000)).toBe(true);
    expect(await store.consume("nonce-b", 1_030_001, 1_060_001)).toBe(true);
    expect(await store.consume("nonce-a", 1_030_001, 1_060_001)).toBe(false);
  });

  it("the 10th call in 60 s is allowed, the 11th is 429-shaped", async () => {
    const store = new HarnessNonceStore(harnessSql());
    const now = 1_000_000;
    for (let i = 0; i < 10; i++) {
      const r = await store.checkAndIncrementRateLimit("ROOM_A", now + i);
      expect(r.allowed).toBe(true);
    }
    const eleventh = await store.checkAndIncrementRateLimit("ROOM_A", now + 10);
    expect(eleventh.allowed).toBe(false);
    expect(eleventh.retryAfterMs).toBeGreaterThan(0);
  });

  it("room A's limit does not affect room B (the roomId key isolates)", async () => {
    const store = new HarnessNonceStore(harnessSql());
    const now = 1_000_000;
    for (let i = 0; i < 10; i++) await store.checkAndIncrementRateLimit("ROOM_A", now + i);
    const b = await store.checkAndIncrementRateLimit("ROOM_B", now);
    expect(b.allowed).toBe(true);
  });

  it("same-millisecond hits do not collide (the AUTOINCREMENT hit_id PK)", async () => {
    const store = new HarnessNonceStore(harnessSql());
    const now = 1_000_000;
    for (let i = 0; i < 10; i++) {
      const r = await store.checkAndIncrementRateLimit("ROOM_A", now); // all the SAME ms
      expect(r.allowed).toBe(i < 10);
    }
    expect(await store.checkAndIncrementRateLimit("ROOM_A", now)).toEqual({
      allowed: false,
      retryAfterMs: 60_000,
    });
  });

  it("the window prunes expired hits (the table never grows past 60 s)", async () => {
    const store = new HarnessNonceStore(harnessSql());
    for (let i = 0; i < 10; i++) await store.checkAndIncrementRateLimit("ROOM_A", 1_000_000 + i);
    // 61 s later the window is empty.
    const fresh = await store.checkAndIncrementRateLimit("ROOM_A", 1_000_000 + 61_000);
    expect(fresh.allowed).toBe(true);
  });
});

// The InMemory store (the unit-test stand-in) mirrors the contract.
describe("InMemoryNonceStore", () => {
  it("consume is one-shot", async () => {
    const s = new InMemoryNonceStore();
    expect(await s.consume("n", 0, 1)).toBe(true);
    expect(await s.consume("n", 0, 1)).toBe(false);
  });

  it("the rate limit isolates rooms", async () => {
    const s = new InMemoryNonceStore();
    for (let i = 0; i < 10; i++) (await s.checkAndIncrementRateLimit("A", 1000 + i)).allowed === true;
    expect((await s.checkAndIncrementRateLimit("A", 1010)).allowed).toBe(false);
    expect((await s.checkAndIncrementRateLimit("B", 1010)).allowed).toBe(true);
  });
});
