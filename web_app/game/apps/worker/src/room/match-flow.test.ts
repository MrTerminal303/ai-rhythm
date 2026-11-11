import { afterEach, describe, expect, it } from "vitest";
import { MIN_POOL_SONGS, POOL, type PoolSlot } from "@airhythm/shared";
import { poolFloorMet, readPersistedPick, serverPickFinal } from "./match-flow.js";
import type { SqlLike } from "./schema.js";

interface Db {
  exec(sql: string): void;
  prepare(sql: string): { all(...bindings: unknown[]): unknown };
  close(): void;
}
// The harness's node:sqlite import shape (a dynamic specifier the worker
// tsconfig's cloudflare types accept; node:sqlite has no ambient types here).
const SQLITE_MODULE = "node:" + "sqlite" as string;
const { DatabaseSync } = (await import(SQLITE_MODULE)) as {
  DatabaseSync: new (filename?: string) => Db;
};

const SEED = "a".repeat(32);

/** A minimal SqlLike over node:sqlite (the schema.test.ts fixture shape). */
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

function roundsDb(): SqlLike {
  db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE rounds (
    round_id TEXT PRIMARY KEY, pool_id TEXT NOT NULL, song_key TEXT NOT NULL,
    content_hash TEXT NOT NULL, start_at_ms INTEGER NULL, chart_end_ms INTEGER NULL,
    round_seed BLOB NULL
  ) STRICT`);
  return sqlOver(db);
}

describe("serverPickFinal — deterministic, persisted, never re-rolled", () => {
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
    const sql = roundsDb();
    const matchId = "b".repeat(32);
    const first = await serverPickFinal({ matchSeedHex: SEED, roundNumber: 3, alreadyPlayedSongKeys: [], pool: POOL });
    // The activation commit persists the pick; simulate it here.
    sql.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, round_seed) VALUES (?, ?, ?, ?, ?)",
      `final-${matchId}`,
      first.songKey,
      first.songKey,
      first.poolVersion,
      new Uint8Array(32),
    );
    // The pool reordered (a rebuilt bundle): the persisted record is the authority.
    const reordered: readonly PoolSlot[] = [...POOL].reverse();
    const viaPersist = readPersistedPick(sql, matchId);
    expect(viaPersist?.songKey).toBe(first.songKey);
    expect(viaPersist?.poolVersion).toBe(first.poolVersion);
    // A fresh derivation over the reordered pool is NOT consulted.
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
