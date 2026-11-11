// W5 T5 — the deterministic final-round pick (spec §2.2 Step 8b).
//
// `serverPickFinal` derives the final round's song from the PERSISTED seed
// chain — never `Math.random()`. The same `(matchSeedHex, roundNumber,
// alreadyPlayedSongKeys)` always yields the same songKey; a second call
// after a simulated DO restart returns the PERSISTED pick even when the pool
// ordering input changed (the persisted record is the authority, the pool
// is only the fallback for the first derivation).

import { roundSeedHex, MIN_POOL_SONGS, POOL, POOL_BY_SONGKEY, poolVersion } from "@airhythm/shared";
import type { PoolSlot } from "@airhythm/shared";
import type { SqlLike } from "./schema.js";

export interface FinalPick {
  songKey: string;
  poolVersion: string;
  roundSeed: string;
}

/** P2-4 R34 — the pool lookup is O(1) songKey→entry via the bundled map; a
 *  bare `POOL[key]` array-index on a string key is WRONG and removed. */
export function findPoolSlot(songKey: string): PoolSlot | undefined {
  return POOL_BY_SONGKEY.get(songKey);
}

/** P1-2 — the MIN_POOL_SONGS floor gate: a pool with fewer than 6 songs
 *  cannot support the oldest-repeats rule, so the feature row records
 *  `pool N/6` and the pick is not derived. */
export function poolFloorMet(pool: readonly PoolSlot[]): boolean {
  return pool.length >= MIN_POOL_SONGS;
}

/**
 * The final round's song is derived from the persisted seed chain, never
 * Math.random().
 *
 * `roundSeed` = `roundSeedHex(matchSeedHex, roundIdOfRound(roundNumber))`
 * — the W4 chain, unchanged. Selection: pool entries whose songKey is NOT in
 * `alreadyPlayedSongKeys`, ordered by the roundSeed-derived index (the
 * oldest-repeats rule: if the unplayed set is empty, use the full pool
 * ordered by roundSeed).
 *
 * PERSIST {songKey, poolVersion, roundSeed} to SQLite BEFORE emitting state:
 * the caller's activation/persist transaction writes the `rounds` row; this
 * function is pure (returns the pick) and the persistence is the caller's
 * step in the same commit.
 */
export async function serverPickFinal(a: {
  matchSeedHex: string;
  roundNumber: number;
  alreadyPlayedSongKeys: readonly string[];
  pool: readonly PoolSlot[];
}): Promise<FinalPick> {
  // The W4 round-id chain: round N of the match is roundIdOfRound(N) — the
  // DO's round id is the match-scoped ordinal (round 1, 2, …). The seed
  // chain is unchanged from W4: roundSeedHex(matchSeed, roundId).
  const roundId = String(a.roundNumber);
  const roundSeed = await roundSeedHex(a.matchSeedHex, roundId);
  // Deterministic index into the pool: the roundSeed hex → a number mod the
  // pool length. The same seed + same pool length → the same index.
  const seedNum = parseInt(roundSeed.slice(0, 12), 16);
  const poolLen = a.pool.length;
  // The unplayed set (oldest-repeats rule): exclude alreadyPlayedSongKeys;
  // if the unplayed set is empty, use the full pool ordered by roundSeed.
  const unplayed = a.pool.filter((s) => !a.alreadyPlayedSongKeys.includes(s.songKey));
  const candidates = unplayed.length > 0 ? unplayed : a.pool;
  const idx = poolLen === 0 ? 0 : seedNum % candidates.length;
  const pick = candidates[idx % candidates.length]!;
  return { songKey: pick.songKey, poolVersion, roundSeed };
}

/**
 * The PERSISTED-pick restore: read the final pick back from SQLite so a
 * simulated DO restart returns the SAME pick even when the pool ordering
 * input changed. The caller writes this in the activation commit; this
 * helper reads it back.
 *
 * The persist shape: a `rounds` row with `round_id = 'final-<matchId>'`
 * carrying `pool_id = songKey` + `round_seed` (the 32-byte SHA-256 digest
 * of the roundSeed hex) + `content_hash = poolVersion`. The restore returns
 * the persisted record; a missing row re-derives via `serverPickFinal`
 * (the first-derivation path) and the caller persists it in the same tx.
 */
export function readPersistedPick(tx: SqlLike, matchId: string): FinalPick | null {
  const rows = tx
    .exec<{ pool_id: string; content_hash: string; round_seed: Uint8Array | null }>(
      "SELECT pool_id, content_hash, round_seed FROM rounds WHERE round_id = ?",
      `final-${matchId}`,
    )
    .toArray();
  if (rows.length === 0) return null;
  const r = rows[0]!;
  // round_seed is the 32-byte digest; the hex is the wire form. The
  // roundSeed here is the digest's hex (64 chars) — the seed chain's output.
  const seedHex =
    r.round_seed === null
      ? ""
      : Array.from(
          r.round_seed instanceof Uint8Array ? r.round_seed : new Uint8Array(r.round_seed),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("");
  return { songKey: r.pool_id, poolVersion: r.content_hash, roundSeed: seedHex };
}
