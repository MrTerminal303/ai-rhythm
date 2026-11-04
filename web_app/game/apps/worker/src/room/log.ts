// W4 T10 — the append-only decision log + `replayHash`.
//
// `event_log` is round-scoped and append-only (spec §5.6): one row per accepted
// batch (every event, including rejected ones) and one row per sweep that changed
// something. `log_order` is the single ordering key, assigned inside the
// committing transaction, so it can never gap. `replayHash` is sha256 over the
// stableJson encoding of the whole log in `log_order` — the empty log digests to
// a fixed constant (the same digest over `[]`), never a special case.
//
// `replayDecisions` reproduces the DO's frozen score/accuracy/maxCombo/judgements
// from the log alone (spec §5.6d cross-check): the batch rows replay their
// accepted events through `grade` in chart order and the sweep rows carry their
// Misses. `totalTargets` is the round's target count (both players' — the pool
// is shared), so the per-player aggregates are the same shape the DO stores.
import {
  stableJson,
  grade,
  SCORE_WEIGHTS,
  scoreFromWeights,
  accuracyFraction,
  type Grade,
  type TargetKind,
} from "@airhythm/shared";
import type { SqlLike } from "./schema.js";

/** One log outcome. `grade` is `null` for a rejected event (the batch row
 *  records every event, including the rejected ones); sweep rows carry
 *  `grade = 'miss'` with no rejection state. */
export interface LogOutcome {
  noteId: number;
  kind: TargetKind;
  grade: Grade | null;
}

/** The transaction handle the log append runs through (the open
 *  `transactionSync`'s SQL view — no nested transactions, no awaits). */
export type Tx = SqlLike;

function nextLogOrder(tx: Tx, roundId: string): number {
  const row = tx
    .exec<{ m: number }>("SELECT COALESCE(MAX(log_order), -1) AS m FROM event_log WHERE round_id = ?", roundId)
    .toArray();
  return (row[0]?.m ?? -1) + 1;
}

/**
 * Append one batch row: the accepted `canonical_json`, the `recv_server_song_ms`
 * observation, and `outcomes_json` for EVERY event (including rejected) — that
 * is what makes invalid-event handling reproducible. Returns the assigned
 * `log_order` (the ordering key the next entry builds on).
 */
export function appendBatchEntry(
  tx: Tx,
  e: {
    roundId: string;
    playerId: string;
    seq: number;
    canonicalJson: string;
    recvServerSongMs: number;
    outcomes: LogOutcome[];
  },
): number {
  const order = nextLogOrder(tx, e.roundId);
  tx.exec(
    "INSERT INTO event_log (round_id, log_order, entry_kind, player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json) " +
      "VALUES (?, ?, 'batch', ?, ?, ?, ?, ?)",
    e.roundId,
    order,
    e.playerId,
    e.seq,
    e.canonicalJson,
    e.recvServerSongMs,
    JSON.stringify(e.outcomes),
  );
  return order;
}

/**
 * Append one sweep row: `NULL` `batch_seq` / `canonical_json` (a sweep is not a
 * client event) and its own outcomes (one Miss each). One entry per player
 * whose rows changed. Returns the assigned `log_order`.
 */
export function appendSweepEntry(
  tx: Tx,
  e: {
    roundId: string;
    playerId: string;
    sweptAtServerSongMs: number;
    outcomes: LogOutcome[];
  },
): number {
  const order = nextLogOrder(tx, e.roundId);
  tx.exec(
    "INSERT INTO event_log (round_id, log_order, entry_kind, player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json) " +
      "VALUES (?, ?, 'sweep', ?, NULL, NULL, ?, ?)",
    e.roundId,
    order,
    e.playerId,
    e.sweptAtServerSongMs,
    JSON.stringify(e.outcomes),
  );
  return order;
}

/** The per-row shape the hash runs over, in `log_order`; nulls stay JSON null. */
interface LogRow {
  log_order: number;
  entry_kind: string;
  player_id: string;
  batch_seq: number | null;
  canonical_json: string | null;
  recv_server_song_ms: number | null;
  outcomes_json: string;
}

/**
 * `replayHash` (spec §5.6): sha256 over `stableJson([{log_order, entry_kind,
 * player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json}])`
 * in `log_order`, nulls encoded as JSON null. The empty log is the same digest
 * over `[]` — a fixed constant, never a special case. `outcomes_json` enters
 * the hash as a string (the column value; the log's own encoding is already
 * canonical). `recv_server_song_ms` is in the hash: it is what the plausibility
 * filter's decision depended on.
 */
export async function replayHash(db: SqlLike, roundId: string): Promise<string> {
  const rows = db
    .exec<LogRow>(
      "SELECT log_order, entry_kind, player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json " +
        "FROM event_log WHERE round_id = ? ORDER BY log_order",
      roundId,
    )
    .toArray();
  // `stableJson` over an empty array is exactly `"[]"` — the empty log digests
  // to the same constant the forfeit uses. Nulls: the columns can be null on
  // sweep rows; `JSON.stringify` drops undefined keys, so map null → null
  // explicitly to keep them in the encoding (never omitted, never "").
  const encoded = rows.map((r) => ({
    log_order: r.log_order,
    entry_kind: r.entry_kind,
    player_id: r.player_id,
    batch_seq: r.batch_seq ?? null,
    canonical_json: r.canonical_json ?? null,
    recv_server_song_ms: r.recv_server_song_ms ?? null,
    outcomes_json: r.outcomes_json,
  }));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stableJson(encoded)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The DO's frozen aggregate shape (spec §5.6d), per player. */
export interface ReplayStats {
  score: number;
  accuracy: number;
  maxCombo: number;
  judgements: Record<Grade, number>;
}

/**
 * `replayDecisions` (spec §5.6d cross-check): replay the persisted log through
 * the shared `grade`/scoring functions and reproduce the DO's frozen
 * `score`/`accuracy`/`maxCombo`/`judgements` from the log alone. The log alone
 * is sufficient: batch rows carry their accepted events (and their `dt`, via
 * the per-row `outcomes` — see below), sweep rows carry their Misses.
 *
 * `totalTargets` is the round's target count for ONE player (both players share
 * the pool, so the same number). The returned record is keyed by `player_id`;
 * a player with no log rows replays to an all-Miss result (every target swept).
 */
export function replayDecisions(db: SqlLike, roundId: string, totalTargets: number): Record<string, ReplayStats> {
  // The log rows, in log_order, with their outcomes decoded. Batch rows carry
  // the accepted events' `grade` (the shared `grade(dt)` result — the log is
  // the decision record, not the raw batch); sweep rows carry their Misses.
  // We need each player's (noteId, kind) → grade decisions, in log order (the
  // commit order = the chart order the aggregates are computed in).
  const rows = db
    .exec<{ player_id: string; entry_kind: string; outcomes_json: string; log_order: number }>(
      "SELECT player_id, entry_kind, outcomes_json, log_order FROM event_log WHERE round_id = ? ORDER BY log_order",
      roundId,
    )
    .toArray();
  // Per-player decision list, in the order they were committed (log_order).
  // The log row carries the committed outcome, not the raw event: accepted
  // batch events carry their grade (the shared `grade(dt)` result), sweep rows
  // carry their Misses. The `dt` is NOT re-read — the log is the decision
  // record (spec §5.6: "Replaying it reproduces the final score decisions"; it
  // does not re-derive from raw batches).
  const byPlayer = new Map<string, { noteId: number; kind: TargetKind; grade: Grade | null }[]>();
  const players = new Set<string>();
  for (const r of rows) {
    players.add(r.player_id);
    const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: TargetKind; grade: Grade | null }[];
    const list = byPlayer.get(r.player_id) ?? [];
    list.push(...outcomes);
    byPlayer.set(r.player_id, list);
  }
  // Both players' rows exist even if a player's log is empty (the activation
  // mints both); read them so the replay covers BOTH players, not just the
  // ones with log rows.
  const allPlayers = db
    .exec<{ player_id: string }>("SELECT player_id FROM players")
    .toArray();
  for (const p of allPlayers) players.add(p.player_id);
  const out: Record<string, ReplayStats> = {};
  for (const pid of players) {
    const decisions = byPlayer.get(pid) ?? [];
    // Per-target grade map: a target is decided at most once (terminal state),
    // so there is no conflict. A missing target = a still-pending one that was
    // never swept (the cross-check runs at FINALIZATION, when every target is
    // terminal — a missing decision then means Miss).
    const targetGrade = new Map<string, Grade>();
    for (const d of decisions) {
      if (d.grade !== null) targetGrade.set(`${d.noteId}:${d.kind}`, d.grade);
    }
    // Walk in CHART order `(t, note_id, kind)` — the combo rule (§5.6d) — not
    // the log's commit order. The round's chart targets give the `t`; the
    // decisions give the grades. A target with no decision counts as a Miss
    // (the still-pending-treat-as-Miss rule; at finalization every target is
    // swept, so this is a belt-and-suspenders fallback).
    const chartTargets = db
      .exec<{ note_id: number; kind: TargetKind; t_ms: number }>(
        "SELECT note_id, kind, t_ms FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind",
        roundId,
      )
      .toArray();
    const judgement: Record<Grade, number> = { perfect: 0, great: 0, good: 0, miss: 0 };
    let weightsSum = 0;
    let combo = 0;
    let maxCombo = 0;
    for (const ct of chartTargets) {
      const g = targetGrade.get(`${ct.note_id}:${ct.kind}`);
      if (g === undefined || g === "miss") {
        combo = 0;
        judgement.miss += 1;
      } else {
        combo += 1;
        if (combo > maxCombo) maxCombo = combo;
        judgement[g] += 1;
        weightsSum += SCORE_WEIGHTS[g];
      }
    }
    out[pid] = {
      score: scoreFromWeights(weightsSum, totalTargets, maxCombo),
      accuracy: accuracyFraction(weightsSum, totalTargets),
      maxCombo,
      judgements: judgement,
    };
  }
  return out;
}
