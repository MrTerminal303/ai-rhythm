// W4 T10 — the time-driven Miss sweep, for BOTH players' pending targets.
//
// `sweepDueTargets` selects every pending target whose deadline —
// `tMs + maxWindow + PLAUSIBILITY_MARGIN_MS + GRACE_MS` — has strictly passed
// `nowServerSongMs`, transitions exactly those rows to `state='miss'`,
// `grade='miss'` (the sweep's durable spelling, spec §5.6c), updates each
// owner's aggregates, and appends ONE sweep log entry per player whose rows
// changed (ordered `(t, note_id, kind)`). One call resolves EVERY due target —
// streaming/partial sweeps are forbidden.
//
// The deadline math: spec §5.6a requires the sweep edge to coincide with the
// plausibility interval's late edge (`MAX_WINDOW + MARGIN + GRACE` past the
// target time), strictly greater. A batch inside the interval grades normally;
// the sweep cannot have fired, because its condition is strictly past the same
// edge. The two paths agree regardless of which handler ran first.
import {
  PLAUSIBILITY_MARGIN_MS,
  GRACE_MS,
  SCORE_WEIGHTS,
  scoreFromWeights,
  type Grade,
  type TargetKind,
} from "@airhythm/shared";
import type { SqlLike } from "./schema.js";
import { appendSweepEntry } from "./log.js";

/** One swept row: the player whose row changed, the target, and the target's
 *  own song time (`atMs` = `tMs` — the wire's `opp_miss.atMs`). */
export interface SweptTarget {
  playerId: string;
  noteId: number;
  kind: TargetKind;
  atMs: number;
}

/** The transaction handle (the open `transactionSync`'s SQL view — no nested
 *  transactions, no awaits inside). */
export type Tx = SqlLike;

/**
 * Sweep every due target in the current round, for BOTH players:
 *  - a pending row is due iff `tMs + maxWindowMs + PLAUSIBILITY_MARGIN_MS +
 *    GRACE_MS < nowServerSongMs` (strict — §5.6a's tie rule);
 *  - exactly those rows become `state='miss'`, `grade='miss'`;
 *  - each owner's aggregates are recomputed (the same chart-order walk
 *    `processBatch` uses — a still-pending target counts as a Miss for combo
 *    purposes only, §5.6d);
 *  - ONE `event_log` sweep row per player whose rows changed, ordered
 *    `(t, note_id, kind)` via the join.
 *
 * The round is resolved from the current selection (`room.round_attempt_id`) —
 * the single-active-round invariant. T11's finalization transition (not this
 * primitive) owns the case where a sweep must fire at the chart-end deadline
 * without a batch in flight; this primitive is the shared body it invokes.
 */
export function sweepDueTargets(tx: Tx, nowServerSongMs: number): SweptTarget[] {
  const attemptRow = tx
    .exec<{ round_attempt_id: string | null }>("SELECT round_attempt_id FROM room")
    .toArray();
  if (attemptRow.length === 0) return [];
  const attempt = attemptRow[0]!.round_attempt_id;
  if (attempt === null) return [];

  // Due rows, in `(player, t, note_id, kind)` order: the per-player log entry
  // follows chart order, and the sweep list is grouped per player.
  const due = tx
    .exec<{ player_id: string; note_id: number; kind: TargetKind; t_ms: number }>(
      "SELECT j.player_id, j.note_id, j.kind, c.t_ms " +
        "FROM target_judgements j " +
        "JOIN chart_targets c ON c.round_id = j.round_id AND c.note_id = j.note_id AND c.kind = j.kind " +
        "WHERE j.round_id = ? AND j.state = 'pending' " +
        "AND c.t_ms + c.max_window_ms + ? + ? < ? " +
        "ORDER BY j.player_id, c.t_ms, j.note_id, j.kind",
      attempt,
      PLAUSIBILITY_MARGIN_MS,
      GRACE_MS,
      nowServerSongMs,
    )
    .toArray();
  if (due.length === 0) return [];

  // Transition every due row: exactly the selected rows, to the sweep
  // spelling. `judged`/`miss` rows are terminal — never touched.
  const total = tx
    .exec<{ c: number }>("SELECT COUNT(*) AS c FROM target_judgements WHERE round_id = ?", attempt)
    .one().c;
  const players = new Map<string, SweptTarget[]>();
  for (const r of due) {
    tx.exec(
      "UPDATE target_judgements SET state = 'miss', grade = 'miss' WHERE round_id = ? AND player_id = ? AND note_id = ? AND kind = ?",
      attempt,
      r.player_id,
      r.note_id,
      r.kind,
    );
    const list = players.get(r.player_id) ?? [];
    list.push({ playerId: r.player_id, noteId: r.note_id, kind: r.kind, atMs: r.t_ms });
    players.set(r.player_id, list);
  }
  // The owners' aggregates — the same chart-order walk the batch commit runs
  // (`processBatch` step 7). A swept target (or any still-pending one the
  // sweep did not reach this call — it did not, one call resolves EVERY due
  // target) contributes weight 0 and resets the combo.
  for (const [playerId] of players) {
    const rows = tx
      .exec<{ state: string; grade: Grade | null }>(
        "SELECT j.state, j.grade FROM target_judgements j " +
          "JOIN chart_targets c ON c.round_id = j.round_id AND c.note_id = j.note_id AND c.kind = j.kind " +
          "WHERE j.round_id = ? AND j.player_id = ? ORDER BY c.t_ms, j.note_id, j.kind",
        attempt,
        playerId,
      )
      .toArray();
    let weightsSum = 0;
    let combo = 0;
    let maxCombo = 0;
    for (const row of rows) {
      const hit = row.state === "judged" && row.grade !== null && row.grade !== "miss";
      if (hit) {
        combo += 1;
        if (combo > maxCombo) maxCombo = combo;
        weightsSum += SCORE_WEIGHTS[row.grade as Grade];
      } else {
        combo = 0;
      }
    }
    tx.exec(
      "UPDATE players SET score = ?, combo = ?, max_combo = ?, weights_sum = ? WHERE player_id = ?",
      scoreFromWeights(weightsSum, total, maxCombo),
      combo,
      maxCombo,
      weightsSum,
      playerId,
    );
  }
  // ONE sweep log entry per player whose rows changed, `(t, note_id, kind)`
  // order carried by the scan. The entry's timestamp is the sweep instant.
  const sweptList: SweptTarget[] = [];
  for (const [playerId, swept] of players) {
    appendSweepEntry(tx, {
      roundId: attempt,
      playerId,
      sweptAtServerSongMs: nowServerSongMs,
      outcomes: swept.map((s) => ({ noteId: s.noteId, kind: s.kind, grade: "miss" })),
    });
    sweptList.push(...swept);
  }
  return sweptList;
}
