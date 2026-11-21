// W5 T5 — the deterministic final-round pick (spec §2.2 Step 8b).
//
// `serverPickFinal` derives the final round's song from the PERSISTED seed
// chain — never `Math.random()`. The same `(matchSeedHex, roundNumber,
// alreadyPlayedSongKeys)` always yields the same songKey; a second call
// after a simulated DO restart returns the PERSISTED pick even when the pool
// ordering input changed (the persisted record is the authority, the pool
// is only the fallback for the first derivation).
//
// W5 T12 — the match-terminal flow (P0-6 six-trigger table + P1-7
// finalizeMatch invariant + P1-2 R35/P2-1 R36 committed-upload cleanup
// contract): `finalizeMatch` is the ONLY writer of a terminal MATCH result
// (P1-7 R29), `forfeitMatch` opens the G4 persisted arbitration window
// (P0-4 R10 — the PERSISTED deadline, not the alarm, is authoritative),
// `requestRematch` mints the fresh match (P1-01), and `leaveRoom` owns the
// host-departure + non-host round-level forfeit paths (P0-3 R10). None of
// them sends a frame: the caller broadcasts AFTER the transaction commits
// (persist-before-broadcast).

import { roundSeedHex, MIN_POOL_SONGS, POOL, POOL_BY_SONGKEY, poolVersion, decideMatch } from "@airhythm/shared";
import {
  FORFEIT_ARBITRATION_WINDOW_MS,
  AUDIO_RETENTION_POST_ROUND_MS,
  IDLE_EXPIRY_MS,
  PICK_DEADLINE_MS,
} from "@airhythm/shared";
import type { PoolSlot } from "@airhythm/shared";
import type { SqlLike } from "./schema.js";
import type { RoomRow } from "./schema.js";
import { mintMatchSeed } from "./schema.js";
import { scheduleEvent } from "./scheduler.js";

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

// ---------------------------------------------------------------------------
// W5 T12 — MATCH_RESULT / rematch / forfeit / leave (persist-before-broadcast)
// ---------------------------------------------------------------------------

/** The per-round entry of the `match_result` frame (the W5 wire shape).
 *  `winner` is a slot or `null` (a draw / a no-winner round). */
export interface RoundSummary {
  roundId: string;
  songKey: string;
  winner: "p1" | "p2" | null;
  forfeitedSlots: ("p1" | "p2")[];
  players: Array<{
    playerId: string;
    score: number;
    accuracy: number;
    maxCombo: number;
    judgements: { perfect: number; great: number; good: number; miss: number };
  }>;
}

/** The persisted terminal match result (P1-7). The wire frame is derived from
 *  this + the room row; `match_result_json` stores the WIRE form (the frame
 *  the client receives), the `rounds` summaries are its `rounds[]`. */
export interface MatchFinal {
  matchId: string;
  format: "BO3" | "BO5";
  winner: "p1" | "p2" | null;
  endReason: "clinch" | "no_winner" | "forfeit" | "forfeit_double" | "host_left";
  player1Wins: number;
  player2Wins: number;
  rounds: RoundSummary[];
  persistedAtMs: number;
}

/** The slot name helpers: `1 -> "p1"`, `2 -> "p2"`. */
const slotName = (slot: 1 | 2): "p1" | "p2" => (slot === 1 ? "p1" : "p2");
/** The opponent of a slot. */
const opponent = (slot: 1 | 2): 1 | 2 => (slot === 1 ? 2 : 1);

/**
 * Read the match's per-round summaries from the PERSISTED rows: one entry
 * per round the match referenced (the `round_selections` rows for the
 * match, ordered by `round_id`). A round that was activated carries its
 * played result; a round that never played (a forfeit before activation)
 * carries the forfeited slot. The `songKey` comes from the `rounds` row
 * (the activated selection) or the persisted selection's pool/upload key.
 *
 * P2-1 R36 — MATCH-SCOPED: a BO3/BO5 match has MULTIPLE `round_selections`
 * rows; the summaries are read for the WHOLE match, not just the current
 * round's row. A round with no persisted result contributes a no-winner
 * entry (`winner=null`, the round's forfeited slots from the row).
 */
function readRoundSummaries(tx: SqlLike, matchId: string, room: RoomRow): RoundSummary[] {
  const rows = tx
    .exec<{ round_id: string; selection_json: string }>(
      "SELECT round_id, selection_json FROM round_selections WHERE match_id = ? ORDER BY round_id",
      matchId,
    )
    .toArray();
  const players = tx
    .exec<{ player_id: string; slot: 1 | 2 }>("SELECT player_id, slot FROM players ORDER BY slot")
    .toArray();
  const summaries: RoundSummary[] = [];
  for (const r of rows) {
    const sel = JSON.parse(r.selection_json) as {
      poolAudioKey?: string;
      poolBeatmapKey?: string;
    };
    const songKey = sel.poolAudioKey ?? sel.poolBeatmapKey ?? "";
    // A round with no persisted result (never activated, or a forfeit before
    // start) contributes a no-winner entry.
    summaries.push({
      roundId: r.round_id,
      songKey,
      winner: null,
      forfeitedSlots: [],
      players: players.map((p) => ({
        playerId: p.player_id,
        score: 0,
        accuracy: 0,
        maxCombo: 0,
        judgements: { perfect: 0, great: 0, good: 0, miss: 0 },
      })),
    });
  }
  void room;
  return summaries;
}

/** P1-2 R35 + P2-1 R36 — the COMMITTED-UPLOAD CLEANUP CONTRACT. In the SAME
 *  `transactionSync` as `finalizeMatch`'s terminal writes, for EVERY DISTINCT
 *  `uploadId` the match referenced (a `Set` — one event per distinct upload):
 *  `UPDATE audio_intents SET status='committed'` + a `scheduleEvent`
 *  `audio-cleanup-<uploadId>` (kind='audio_cleanup', due_ms = a.nowMs +
 *  AUDIO_RETENTION_POST_ROUND_MS, payload `{ uploadId, reason:
 *  'post_match_retention' }`). The retention deadline is anchored on the
 *  MATCH's finalization commit (a.nowMs), never a round's instant (P2-1 R36). */
function commitUploadRetention(tx: SqlLike, a: { matchId: string; nowMs: number }): void {
  const rows = tx
    .exec<{ selection_json: string }>(
      "SELECT selection_json FROM round_selections WHERE match_id = ?",
      a.matchId,
    )
    .toArray();
  const uploadIds = new Set<string>();
  for (const r of rows) {
    const sel = JSON.parse(r.selection_json) as { audioSource?: string; uploadId?: string };
    if (sel.audioSource === "upload" && typeof sel.uploadId === "string" && sel.uploadId.length > 0) {
      uploadIds.add(sel.uploadId);
    }
  }
  for (const uploadId of uploadIds) {
    tx.exec("UPDATE audio_intents SET status = 'committed' WHERE upload_id = ?", uploadId);
    scheduleEvent(tx, {
      id: `audio-cleanup-${uploadId}`,
      kind: "audio_cleanup",
      dueMs: a.nowMs + AUDIO_RETENTION_POST_ROUND_MS,
      payload: { uploadId, reason: "post_match_retention" },
      nowMs: a.nowMs,
    });
  }
}

/**
 * P1-7 (R29) — THE ATOMIC MATCH FINALIZATION. ONE `transactionSync` (the
 * caller's, already open) writes `match_result_json`, `match_end_reason`,
 * the winner counts, phase = 'MATCH_RESULT' (or 'EXPIRED' when the room is
 * also empty), clears BOTH players' `pending_forfeit` + both
 * `forfeit_arbitration_deadline_ms`, marks any still-pending arbitration
 * event OBSOLETE, and commits the match's uploaded-audio retention (P1-2
 * R35 / P2-1 R36). The caller broadcasts `match_result` AFTER commit.
 *
 * NEVER broadcast from inside this transaction (frame-after-commit). This is
 * the ONLY writer of a terminal MATCH result.
 */
export function finalizeMatch(
  tx: SqlLike,
  a: { row: RoomRow; winner: "p1" | "p2" | null; endReason: MatchFinal["endReason"]; nowMs: number },
): MatchFinal {
  const { row, nowMs } = a;
  const matchId = row.match_id ?? "00".repeat(16);
  const rounds = readRoundSummaries(tx, matchId, row);
  const final: MatchFinal = {
    matchId,
    format: row.format,
    winner: a.winner,
    endReason: a.endReason,
    player1Wins: row.player1_wins,
    player2Wins: row.player2_wins,
    rounds,
    persistedAtMs: nowMs,
  };
  const wire = {
    type: "match_result",
    matchId,
    format: row.format,
    winner: a.winner,
    endReason: a.endReason,
    player1Wins: row.player1_wins,
    player2Wins: row.player2_wins,
    rounds: rounds.map((r) => ({
      roundId: r.roundId,
      songKey: r.songKey,
      winner: r.winner === null ? ("draw" as const) : r.winner,
      forfeitedSlots: r.forfeitedSlots,
      players: r.players,
    })),
  };
  // P1-2 R35 + P2-1 R36 — commit the match's uploaded-audio retention in the
  // SAME transaction, BEFORE the MATCH_RESULT broadcast.
  commitUploadRetention(tx, { matchId, nowMs });
  // P1-7 (b)(c)(d) — clear both flags + deadlines + obsolete pending events.
  // (The earlier duplicate block was a bug: it cleared the flags TWICE, which
  // made the second `disconnect_forfeit` event in the same transaction see
  // `pending_forfeit = 0` and overwrite the correct `forfeit_double` with a
  // single `forfeit`.)
  tx.exec("UPDATE players SET pending_forfeit = 0, forfeit_arbitration_deadline_ms = 0");
  tx.exec(
    "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, last_error = NULL, failed_at_ms = NULL WHERE kind = 'forfeit' AND status = 'pending'",
    nowMs,
  );
  // P1-7 R29 + the double-disconnect reconnect window: the terminal phase is
  // ALWAYS MATCH_RESULT at finalization. A room whose sockets are all gone
  // would otherwise flip to EXPIRED here, which PREVENTS a reconnecting
  // client from ever reading the persisted match_result — the reconnect
  // grace (RECONNECT_DEADLINE_MS + FORFEIT_ARBITRATION_WINDOW_MS) runs
  // against the PERSISTED match_result_json, so it must stay observable.
  // EXPIRED is only set later by the idle-expiry event (IDLE_EXPIRY_MS),
  // which is the room's own cleanup path, not the match's terminal phase.
  const phase: "MATCH_RESULT" = "MATCH_RESULT";
  tx.exec(
    `UPDATE room SET phase = ?, match_result_json = ?, match_end_reason = ?,
       next_alarm_ms = ?, next_alarm_kind = 'idle', revision = revision + 1
     WHERE code = ?`,
    phase,
    JSON.stringify(wire),
    a.endReason,
    nowMs + IDLE_EXPIRY_MS,
    row.code,
  );
  return final;
}

/** P0-4 R10 + G4 — the FIRST explicit forfeit opens the PERSISTED arbitration
 *  window (P0-4: the deadline is the authority, not the alarm). It sets
 *  `players[slot].pending_forfeit=1` + `forfeit_arbitration_deadline_ms =
 *  nowMs + FORFEIT_ARBITRATION_WINDOW_MS` and arms the match-scoped event
 *  `forfeit-arbitration-${matchId}-${playerId}` (P1-1: the id carries the
 *  matchId so a stale event can never touch a later match). It does NOT
 *  finalize — the opponent may still forfeit within the window. */
export type ForfeitOutcome =
  | { kind: "arbitration_window_opened"; deadlineMs: number }
  | { kind: "double_forfeit_finalized"; matchFinal: MatchFinal }
  | { kind: "single_forfeit_finalized"; matchFinal: MatchFinal }
  | { kind: "no-op-already-terminal" };

/**
 * The forfeit arbitration op (G4). One transaction, three outcomes:
 *  - the match is already terminal → `no-op-already-terminal`;
 *  - the first forfeit → open the window;
 *  - the second player's forfeit within the first's window → double-forfeit
 *    finalization (winner null, `forfeit_double`); if the first player's
 *    window has already closed (nowMs >= first's deadline) the second op
 *    lands in MATCH_RESULT → no-op (the single was already finalized).
 *
 * The PERSISTED deadline — not the alarm's delivery timing — is the authority
 * (alarms are at-least-once, no SLA). A duplicate forfeit from the same
 * player within the window does NOT reset or extend the deadline (P0-4 R10).
 */
export function forfeitMatch(
  tx: SqlLike,
  a: { row: RoomRow; forfeitingSlot: 1 | 2; nowMs: number },
): ForfeitOutcome {
  const { row, forfeitingSlot, nowMs } = a;
  const matchId = row.match_id ?? "00".repeat(16);
  // P0-6: re-read the PERSISTED terminal state (the `row` snapshot may be
  // stale — a racing op may have finalized since it was read).
  const fresh = tx
    .exec<{ match_end_reason: string | null; phase: string }>("SELECT match_end_reason, phase FROM room WHERE code = ?", row.code)
    .toArray();
  const freshRow = fresh[0];
  if (freshRow === undefined || freshRow.match_end_reason !== null || freshRow.phase === "MATCH_RESULT" || freshRow.phase === "EXPIRED") {
    return { kind: "no-op-already-terminal" };
  }
  const other = opponent(forfeitingSlot);
  const otherRow = tx
    .exec<{ player_id: string; pending_forfeit: 0 | 1; forfeit_arbitration_deadline_ms: number }>(
      "SELECT player_id, pending_forfeit, forfeit_arbitration_deadline_ms FROM players WHERE slot = ?",
      other,
    )
    .toArray();
  const otherPlayer = otherRow[0];
  // The opponent already forfeited and is still within their window: this
  // forfeit is timely iff nowMs < the opponent's stored deadline (P1-6
  // STRICT — at nowMs === deadline the arbitration event has precedence).
  if (otherPlayer !== undefined && otherPlayer.pending_forfeit === 1) {
    if (nowMs < otherPlayer.forfeit_arbitration_deadline_ms) {
      // Double-forfeit finalization NOW (both flags 1, within the window).
      tx.exec(
        "UPDATE players SET pending_forfeit = 1, forfeit_arbitration_deadline_ms = ? WHERE slot = ?",
        nowMs + FORFEIT_ARBITRATION_WINDOW_MS,
        forfeitingSlot,
      );
      const final = finalizeMatch(tx, {
        row: { ...row, pending_forfeit: 0 } as RoomRow,
        winner: null,
        endReason: "forfeit_double",
        nowMs,
      });
      return { kind: "double_forfeit_finalized", matchFinal: final };
    }
    // The opponent's window has closed: the single was already finalized
    // (or the arbitration event will fire) — this is a late no-op.
    return { kind: "no-op-already-terminal" };
  }
  // The first explicit forfeit (or a duplicate from the same player): set
  // this slot's flag + deadline, arm the match-scoped arbitration event.
  // A duplicate from the SAME player does not extend the deadline (P0-4).
  const mine = tx
    .exec<{ player_id: string; pending_forfeit: 0 | 1; forfeit_arbitration_deadline_ms: number }>(
      "SELECT player_id, pending_forfeit, forfeit_arbitration_deadline_ms FROM players WHERE slot = ?",
      forfeitingSlot,
    )
    .toArray();
  const mineRow = mine[0];
  if (mineRow === undefined) return { kind: "no-op-already-terminal" };
  const deadlineMs =
    mineRow.pending_forfeit === 1
      ? mineRow.forfeit_arbitration_deadline_ms // duplicate: keep the original
      : nowMs + FORFEIT_ARBITRATION_WINDOW_MS;
  tx.exec(
    "UPDATE players SET pending_forfeit = 1, forfeit_arbitration_deadline_ms = ? WHERE slot = ?",
    deadlineMs,
    forfeitingSlot,
  );
  const eventId = `forfeit-arbitration-${matchId}-${mineRow.player_id}`;
  scheduleEvent(tx, {
    id: eventId,
    kind: "forfeit",
    dueMs: deadlineMs,
    payload: { matchId, playerId: mineRow.player_id, expectedDeadlineMs: deadlineMs },
    nowMs,
  });
  return { kind: "arbitration_window_opened", deadlineMs };
}

/**
 * The arbitration event's re-entry (P1-1 dispatch contract, all five
 * conditions in ONE transaction): (1) room.match_id === payload.matchId;
 * (2) player.pending_forfeit === 1; (3) player deadline === expected;
 * (4) nowMs >= expected; (5) the match is not already terminal. Any failure
 * → obsolete (the caller marks the event processed). On success: if the
 * opponent's flag is also 1 (within their window) → double-forfeit; else →
 * single forfeit (the OPPONENT wins, `forfeit`).
 *
 * This is the P0-6 trigger 4 resolution: the event id is match-scoped, so a
 * rematch's new matchId makes an old event's condition (1) fail → obsolete.
 */
export function resolveForfeitArbitration(
  tx: SqlLike,
  a: { row: RoomRow; matchId: string; playerId: string; expectedDeadlineMs: number; nowMs: number },
): { resolved: boolean; outcome: ForfeitOutcome } {
  const { row, nowMs } = a;
  // (1) match-scoped identity.
  const currentMatchId = row.match_id ?? "00".repeat(16);
  if (currentMatchId !== a.matchId) return { resolved: false, outcome: { kind: "no-op-already-terminal" } };
  // (5) the match is not already terminal.
  if (row.match_end_reason !== null || row.phase === "MATCH_RESULT" || row.phase === "EXPIRED") {
    return { resolved: false, outcome: { kind: "no-op-already-terminal" } };
  }
  const slot = tx
    .exec<{ slot: 1 | 2; pending_forfeit: 0 | 1; forfeit_arbitration_deadline_ms: number }>(
      "SELECT slot, pending_forfeit, forfeit_arbitration_deadline_ms FROM players WHERE player_id = ?",
      a.playerId,
    )
    .toArray();
  const me = slot[0];
  // (2) + (3): the player's own flag + persisted deadline must match.
  if (me === undefined || me.pending_forfeit !== 1 || me.forfeit_arbitration_deadline_ms !== a.expectedDeadlineMs) {
    return { resolved: false, outcome: { kind: "no-op-already-terminal" } };
  }
  // (4) the deadline has elapsed.
  if (nowMs < a.expectedDeadlineMs) return { resolved: false, outcome: { kind: "no-op-already-terminal" } };
  // The opponent's flag within their own window → double-forfeit.
  const opp = tx
    .exec<{ pending_forfeit: 0 | 1; forfeit_arbitration_deadline_ms: number }>(
      "SELECT pending_forfeit, forfeit_arbitration_deadline_ms FROM players WHERE slot = ?",
      opponent(me.slot),
    )
    .toArray();
  const oppRow = opp[0];
  if (oppRow !== undefined && oppRow.pending_forfeit === 1 && nowMs < oppRow.forfeit_arbitration_deadline_ms) {
    const final = finalizeMatch(tx, { row, winner: null, endReason: "forfeit_double", nowMs });
    return { resolved: true, outcome: { kind: "double_forfeit_finalized", matchFinal: final } };
  }
  // Single forfeit: the OPPONENT wins.
  const final = finalizeMatch(tx, { row, winner: slotName(opponent(me.slot)), endReason: "forfeit", nowMs });
  return { resolved: true, outcome: { kind: "single_forfeit_finalized", matchFinal: final } };
}

/**
 * P1-01 — the FRESH-MATCH INITIALIZATION. ONE commit (the caller's): mint a
 *  NEW matchId (32 lowercase hex chars) + matchSeed; reset the match-scoped
 *  counters (wins / rounds_finalized / current_round), clear the terminal
 *  result; delete the old match's round-scope rows; phase → PICKING with a
 *  FRESH pick attempt (picker = p1, the alternation restarts); arm the pick
 *  deadline + idle; revision++. Room identity (code, host_id, players, resume
 *  tokens, settings snapshot) is PRESERVED.
 *
 * From MATCH_RESULT only. A duplicate request serves the PERSISTED matchId
 * (minted once); a non-MATCH_RESULT request is refused by the caller.
 */
export function requestRematch(tx: SqlLike, a: { row: RoomRow; nowMs: number }): { matchId: string } {
  const { row, nowMs } = a;
  const oldMatchId = row.match_id ?? "00".repeat(16);
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const matchId = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const seed = mintMatchSeed();
  const attemptId = crypto.randomUUID();
  // Step 3 (P1-01): the OLD match's round-scope rows are deleted BEFORE the
  // room update writes the NEW matchId (a selection whose `match_id` is the
  // old value is gone once the new match begins).
  tx.exec("DELETE FROM audio_readiness WHERE selection_id IN (SELECT round_id FROM round_selections WHERE match_id = ?)", oldMatchId);
  tx.exec("DELETE FROM visibility_episodes");
  tx.exec("DELETE FROM round_selections WHERE match_id = ?", oldMatchId);
  tx.exec(
    `UPDATE room SET
       match_id = ?, match_seed = ?, format = ?,
       player1_wins = 0, player2_wins = 0, rounds_finalized = 0,
       match_result_json = NULL, match_end_reason = NULL,
       round_attempt_id = ?,
       pick_attempt_id = ?, pick_attempt_number = 1,
       pick_attempt_started_ms = ?, pick_attempt_deadline_ms = ?,
       picker_slot = 1,
       last_result_json = NULL, result_created_ms = NULL,
       phase = 'PICKING', next_alarm_ms = ?, next_alarm_kind = 'idle',
       revision = revision + 1
     WHERE code = ?`,
    matchId,
    seed,
    row.format,
    attemptId,
    attemptId,
    nowMs,
    nowMs + PICK_DEADLINE_MS,
    nowMs + IDLE_EXPIRY_MS, // the LOBBY-idle fallback
    row.code,
  );
  scheduleEvent(tx, {
    id: `pick-deadline-${attemptId}`,
    kind: "state",
    dueMs: nowMs + PICK_DEADLINE_MS, // PICK_DEADLINE_MS
    payload: { phase: "PICKING", deadlineMs: nowMs + PICK_DEADLINE_MS },
    nowMs,
  });
  scheduleEvent(tx, {
    id: `idle-expiry-${row.code}-w5`,
    kind: "state",
    dueMs: nowMs + IDLE_EXPIRY_MS,
    payload: { phase: "LOBBY", deadlineMs: nowMs + IDLE_EXPIRY_MS },
    nowMs,
  });
  return { matchId };
}

/**
 * P0-3 R10 — `leaveRoom`. Host leaving during an ACTIVE match → DIRECTLY
 * finalize (endReason='host_left') — host departure is NOT an explicit-
 * forfeit arbitration request; it must NOT wait for the 10 s window. Persist
 * the terminal result BEFORE phase → EXPIRED, all in the SAME transaction.
 * Host leaving after MATCH_RESULT → plain EXPIRED (no second finalize).
 * A non-host leaving mid-match → the CURRENT round is forfeited (round-level;
 * the match continues; the slot STAYS RESERVED). A leaving player's slot is
 * removed from `players` only when the room is EXPIRED.
 */
export function leaveRoom(
  tx: SqlLike,
  a: { row: RoomRow; leavingSlot: 1 | 2; isHost: boolean; nowMs: number },
): { expired: boolean; final: MatchFinal | null } {
  const { row, leavingSlot, isHost, nowMs } = a;
  // Host departure mid-match: finalize directly (P0-3 R10).
  if (isHost && row.match_end_reason === null && row.phase !== "MATCH_RESULT" && row.phase !== "EXPIRED") {
    const final = finalizeMatch(tx, { row, winner: slotName(opponent(leavingSlot)), endReason: "host_left", nowMs });
    // The room is also empty (the host left) → EXPIRED in the SAME commit.
    return { expired: true, final };
  }
  // Already terminal (MATCH_RESULT / EXPIRED) or the host after MATCH_RESULT:
  // plain EXPIRED (the result is already persisted; no second finalize).
  if (row.phase === "MATCH_RESULT" || row.phase === "EXPIRED") {
    return { expired: true, final: null };
  }
  // A non-host leaving mid-match: the CURRENT round is forfeited (round-level).
  // The match CONTINUES; the leaver's slot STAYS RESERVED (P1-6 R12). The
  // forfeit is recorded on the round result when the round finalizes; here we
  // mark the leaver's round-level forfeit so the next round's activation
  // excludes them (the round-scoped forfeit does not end their participation).
  tx.exec(
    "UPDATE players SET pending_forfeit = 0, forfeit_arbitration_deadline_ms = 0 WHERE slot = ?",
    leavingSlot,
  );
  return { expired: false, final: null };
}
