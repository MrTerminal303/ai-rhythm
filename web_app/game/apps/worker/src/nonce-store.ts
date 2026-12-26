// W5 T10 — the singleton NonceDO: durable nonce replay-detection + the
// durable per-room sliding-window rate limit, both in the DO's SQLite.
//
// P0-6/G3 (R8): `wrangler.toml` gains `[[durable_objects.bindings]]
// name = "NONCE_DO" class_name = "NonceDO"` + `[[migrations]] tag = "v3"
// new_sqlite_classes = ["NonceDO"]`; `index.ts` exports `NonceDO` and the
// `/audio/*` handler obtains the singleton via
// `env.NONCE_DO.getByName("nonce")`.
//
// `consume` runs an atomic prune/check/insert inside transactionSync (the
// production replay gate); `seen`/`remember` are test helpers ONLY. The rate limit lives in
// `rate_limit_hits` (hit_id AUTOINCREMENT PK — same-millisecond calls do
// not collide; a (roomId, hit_ts_ms) INDEX, NOT a composite PK) and is
// pruned to the last 60 s inside the same transactionSync.

import { DurableObject } from "cloudflare:workers";
import {
  AUDIO_RATE_LIMIT_MAX_CALLS,
  AUDIO_RATE_LIMIT_WINDOW_MS,
} from "@airhythm/shared";

// `cloudflare:workers` exports only the `DurableObject` class (the
// namespace/state types are ambient globals in @cloudflare/workers-types).
type DurableObjectState = ConstructorParameters<typeof DurableObject>[0];

/** The NonceStore contract — implemented by `NonceDO` + the in-memory
 *  test store. `consume` is the atomic production path. */
export interface NonceStore {
  seen(nonce: string, expiresAtMs: number): boolean;
  remember(nonce: string, expiresAtMs: number): void;
  /** ATOMIC check-and-set: prune rows expired at nowMs, then claim the nonce
   *  until expiresAtMs. Returns false iff it was already consumed. */
  consume(nonce: string, nowMs: number, expiresAtMs: number): Promise<boolean>;
  /** P1-3 R18 + P1-2 R19 — the durable per-room sliding-window rate
   *  limit (10 calls / 60 s / room). The `roomId` is HMAC-authenticated
   *  by the caller before this is consulted (P2-1 R24). */
  checkAndIncrementRateLimit(
    roomId: string,
    nowMs: number,
  ): Promise<{ allowed: boolean; retryAfterMs: number | null }>;
}

export class NonceDO extends DurableObject<unknown> implements NonceStore {
  private state: DurableObjectState;
  private sql: SqlLike;

  constructor(state: DurableObjectState, env: unknown) {
    super(state, env);
    this.state = state;
    this.sql = state.storage.sql as unknown as SqlLike;
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS nonces (
         nonce TEXT PRIMARY KEY,
         expires_ms INTEGER NOT NULL
       ) STRICT`,
    );
    // P1-2 R19 — UNIQUE hit_id AUTOINCREMENT PK (same-millisecond calls
    // never collide) + the (roomId, hit_ts_ms) INDEX for the window scan.
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS rate_limit_hits (
         hit_id INTEGER PRIMARY KEY AUTOINCREMENT,
         room_id TEXT NOT NULL,
         hit_ts_ms INTEGER NOT NULL
       ) STRICT`,
    );
    this.sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_rate_limit_hits ON rate_limit_hits (room_id, hit_ts_ms)`,
    );
  }

  /** The DO's own transaction wrapper — `state.storage.transactionSync`
   *  (the workerd-safe API). `this.sql` is the SQLite handle, which has no
   *  `transactionSync`; the DO's `state.storage` does. */
  private tx<T>(fn: () => T): T {
    return (this.state.storage as unknown as { transactionSync<T>(fn: () => T): T }).transactionSync(fn);
  }

  seen(nonce: string, _expiresAtMs: number): boolean {
    const rows = this.sql
      .exec<{ nonce: string }>("SELECT nonce FROM nonces WHERE nonce = ?", nonce)
      .toArray();
    return rows.length > 0;
  }

  remember(nonce: string, expiresAtMs: number): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO nonces (nonce, expires_ms) VALUES (?, ?)`,
      nonce,
      expiresAtMs,
    );
  }

  /** ATOMIC check-and-set: prune rows whose expiry is earlier than the
   *  CURRENT time, then insert the new nonce in the same transactionSync.
   *  Never prune against this request's future expiry: doing so lets later
   *  requests remove still-valid nonce claims and re-open a replay window. */
  async consume(nonce: string, nowMs: number, expiresAtMs: number): Promise<boolean> {
    let claimed = false;
    this.tx(() => {
      this.sql.exec("DELETE FROM nonces WHERE expires_ms < ?", nowMs);
      const existing = this.sql
        .exec<{ nonce: string }>("SELECT nonce FROM nonces WHERE nonce = ?", nonce)
        .toArray();
      if (existing.length > 0) {
        claimed = false;
        return;
      }
      this.sql.exec("INSERT INTO nonces (nonce, expires_ms) VALUES (?, ?)", nonce, expiresAtMs);
      claimed = true;
    });
    return claimed;
  }

  /** Sliding-window check-and-increment in ONE transactionSync: SELECT the
   *  last 60 s of hits for the room, COUNT, INSERT iff under the cap,
   *  PRUNE expired rows — so the table never grows past the window. The
   *  10th call sees 9 → allowed + inserts; the 11th sees 10 →
   *  { allowed: false, retryAfterMs = oldest + 60 s - now }. */
  async checkAndIncrementRateLimit(
    roomId: string,
    nowMs: number,
  ): Promise<{ allowed: boolean; retryAfterMs: number | null }> {
    const windowStart = nowMs - AUDIO_RATE_LIMIT_WINDOW_MS;
    let allowed = false;
    let retryAfterMs: number | null = null;
    this.tx(() => {
      const rows = this.sql
        .exec<{ hit_ts_ms: number }>(
          "SELECT hit_ts_ms FROM rate_limit_hits WHERE room_id = ? AND hit_ts_ms > ? ORDER BY hit_ts_ms",
          roomId,
          windowStart,
        )
        .toArray();
      const count = rows.length;
      if (count >= AUDIO_RATE_LIMIT_MAX_CALLS) {
        allowed = false;
        // The oldest in-window hit releases the slot first.
        const oldest = rows[0]?.hit_ts_ms ?? nowMs;
        retryAfterMs = Math.max(0, oldest + AUDIO_RATE_LIMIT_WINDOW_MS - nowMs);
      } else {
        allowed = true;
        this.sql.exec(
          "INSERT INTO rate_limit_hits (room_id, hit_ts_ms) VALUES (?, ?)",
          roomId,
          nowMs,
        );
      }
      this.sql.exec("DELETE FROM rate_limit_hits WHERE hit_ts_ms <= ?", windowStart);
    });
    return { allowed, retryAfterMs };
  }
}

/** The SqlLike the DO talks to — mirrors room/schema.ts's minimal cursor
 *  surface (the DO's `state.storage` is the real implementation; the
 *  node:sqlite harness provides a matching shape in tests). */
export interface SqlLike {
  exec<T = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): {
    one(): T;
    toArray(): T[];
  };
  transactionSync(fn: () => void): void;
}

export function getNonceHandle(namespace: DurableObjectNamespace, name = "nonce") {
  return namespace.getByName(name);
}

// ---------------------------------------------------------------------------
// The in-memory test store (audio-hmac.test.ts / audio-routes.test.ts).
// The node:sqlite harness CANNOT exercise a Durable Object, so the NonceStore
// contract is satisfied by this map for the unit tests; the workerd
// audio-lifecycle test exercises the REAL NonceDO through the generated
// workerd harness.
// ---------------------------------------------------------------------------

export class InMemoryNonceStore implements NonceStore {
  private nonces = new Map<string, number>();
  private hits = new Map<string, number[]>(); // roomId → hit ts list

  seen(nonce: string, _expiresAtMs: number): boolean {
    return this.nonces.has(nonce);
  }

  remember(nonce: string, expiresAtMs: number): void {
    this.nonces.set(nonce, expiresAtMs);
  }

  async consume(nonce: string, nowMs: number, expiresAtMs: number): Promise<boolean> {
    for (const [storedNonce, expiry] of this.nonces) {
      if (expiry < nowMs) this.nonces.delete(storedNonce);
    }
    if (this.nonces.has(nonce)) return false;
    this.nonces.set(nonce, expiresAtMs);
    return true;
  }

  async checkAndIncrementRateLimit(
    roomId: string,
    nowMs: number,
  ): Promise<{ allowed: boolean; retryAfterMs: number | null }> {
    const windowStart = nowMs - AUDIO_RATE_LIMIT_WINDOW_MS;
    const hits = (this.hits.get(roomId) ?? []).filter((t) => t > windowStart);
    if (hits.length >= AUDIO_RATE_LIMIT_MAX_CALLS) {
      const oldest = hits[0] ?? nowMs;
      return { allowed: false, retryAfterMs: Math.max(0, oldest + AUDIO_RATE_LIMIT_WINDOW_MS - nowMs) };
    }
    hits.push(nowMs);
    this.hits.set(roomId, hits);
    return { allowed: true, retryAfterMs: null };
  }
}
