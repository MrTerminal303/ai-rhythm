// W4 T8 — the activation transaction (spec §5.3).
//
// Activation is ONE `transactionSync` commit: the rounds row, every
// chart_target, the two pending target_judgements per target (one per player),
// the round's boundaries + seed, the BOTH-players ack-cache reset, the phase
// move to SYNC_START, the armed `sync_start` deadline, the revision bump, and
// the physical alarm — all in one atomic callback. Nothing awaits inside it
// (the plan is computed OUTSIDE, by `planActivation` — §5.4b hash guard and
// the async `roundSeedHex`).
//
// The commit-before-delivery rule (spec §5.9b / review round 4 P3): the effect
// list carries the SNAPSHOT + revision captured INSIDE the committing
// transaction, so a two-commit catch-up emits BOTH revisions in order — never
// only the final one.
import type { SqlLike } from "./schema.js";
import type { ActivationPlan } from "./selection.js";
import { markClientReady } from "./audio-intent.js";

/** W4 T8 — `rounds.round_seed` is `BLOB CHECK (length = 32)`: the BOUNDARY
 *  helper that turns the plan's 64-hex `roundSeed` (the SHA-256 digest) into
 *  its 32-byte BLOB form. The `rounds` table stores the full digest; the wire
 *  form is the 64-char hex. The CHECK is the schema's own authority. */
function roundSeedBLOB(roundSeedHex: string): Uint8Array {
  // 64 hex chars = 32 bytes; the column holds all of it.
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number.parseInt(roundSeedHex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** What the activation transaction committed — the delivery effects. */
export interface ActivationCommit {
  /** The snapshot + revision as of THIS commit (for the `state` effect). */
  revision: number;
  startAtMs: number;
  roundId: string;
}

/**
 * Run the activation transaction against `commit` (the harness's
 * `transactionSync`; production hands over `this.state.storage.transactionSync`
 * with a `sql()` view passed in for reads). The plan is computed OUTSIDE the
 * callback (§5.4b hash guard + the async `roundSeedHex` are the one async
 * boundary); everything the commit writes — the rounds row, every
 * chart_target, the two pending target_judgements per target, the BOTH-players
 * ack-cache reset, the phase + deadline + revision — lands in ONE atomic unit.
 *
 * The physical alarm arms at the PERSISTED instant (workerd SQLite: a write
 * does not arm it) — called after the commit, like the join flow's lobby re-arm.
 * Returns the commit's delivery effects: the NEW revision (for the `state`
 * snapshot, captured with ITS revision so a catch-up emits both commits) and
 * the start instant (for the `start_at` frame that follows the `state`).
 */
export function activateRound(
  sql: SqlLike,
  commit: <T>(fn: () => T) => T,
  plan: ActivationPlan,
  roomCode: string,
  setAlarm: (t: number) => void,
  /** W5 T6 — the activating player's readiness row. The activation branch is
   *  triggered by the SECOND player's `client_ready`; that player's row was
   *  never written by the single-player `markClientReady` path (the first
   *  player's was). Without this, the P0-5 dual-hash gate in
   *  `transitionSyncStart` sees only ONE `audio_readiness` row and the
   *  SYNC_START → PLAYING transition is permanently skipped. */
  readiness?: {
    playerId: string;
    audioContentHash: string;
    beatmapContentHash: string;
    nowMs: number;
  },
): ActivationCommit {
  const alarmMs = plan.startAtMs;
  commit(() => {
    // 1. The rounds row under the attempt id (= roundId), with its seed + bounds.
    sql.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, start_at_ms, chart_end_ms, round_seed) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
      plan.roundId,
      plan.poolId,
      plan.songKey,
      plan.contentHash,
      plan.startAtMs,
      plan.chartEndMs,
      roundSeedBLOB(plan.roundSeed),
    );
    // 2. chart_targets: one row per target, straight from the pool's chart.
    for (const t of plan.targets) {
      sql.exec(
        "INSERT INTO chart_targets (round_id, note_id, kind, t_ms, max_window_ms) VALUES (?, ?, ?, ?, ?)",
        plan.roundId,
        t.noteId,
        t.kind,
        t.tMs,
        t.maxWindowMs,
      );
    }
    // 3. Two target_judgements per target (one per player), both pending.
    const players = sql
      .exec<{ player_id: string }>("SELECT player_id FROM players ORDER BY slot")
      .toArray();
    for (const p of players) {
      for (const t of plan.targets) {
        sql.exec(
          "INSERT INTO target_judgements (round_id, player_id, note_id, kind, state, grade, dt_ms) " +
            "VALUES (?, ?, ?, ?, 'pending', NULL, NULL)",
          plan.roundId,
          p.player_id,
          t.noteId,
          t.kind,
        );
      }
    }
    // 4. The BOTH-players ack-cache reset — in this SAME transaction: a new
    // round is a fresh sequence space; no stale acks survive activation.
    for (const p of players) {
      sql.exec(
        "UPDATE players SET last_seq = NULL, last_ack_seq = NULL, last_ack_json = NULL, last_ack_payload_hash = NULL " +
          "WHERE player_id = ?",
        p.player_id,
      );
    }
    // 4b. W4 T16: the activating player's `client_ready` is THIS commit —
    // persist `ready = 1` for EVERY player in the activation transaction.
    // Without this the activating (joining) player's ready flag stays 0 on
    // the wire: the activation branch in `handleClientReady` ran because the
    // OPPONENT was ready, so the own row was never written by the single-
    // player branch. A missing persist makes repeated `client_ready` from
    // the same player re-enter the activation branch (duplicate `rounds`
    // INSERT → PK violation, thrown silently) instead of the §5.9a
    // idempotent repeat.
    sql.exec("UPDATE players SET ready = 1 WHERE slot = ? OR slot = ?", 1, 2);
    // 4b-i. W5 T6 — persist the ACTIVATING player's audio_readiness row in the
    // SAME transaction. The first player's row came from the single-player
    // `markClientReady` path; this is the second. The P0-5 dual-hash gate
    // (`transitionSyncStart`) reads TWO agreeing rows to leave SYNC_START, so
    // both must exist by the activation commit.
    if (readiness !== undefined) {
      markClientReady(sql, {
        selectionId: plan.roundId,
        playerId: readiness.playerId,
        audioContentHash: readiness.audioContentHash,
        beatmapContentHash: readiness.beatmapContentHash,
        nowMs: readiness.nowMs,
      });
    }
    // 4c. W5 T12 (§3.3) — PIN the settings snapshot: the activation transaction
    // is the ONE point where the match's settings surface is fixed. Each
    // player's `settings_snapshot_json` (the pre-match write,
    // `set_presentation_settings`) is re-stamped as the match's pinned copy:
    // a mid-match `set_presentation_settings` writes the COLUMN again, but the
    // LIVE match reads the snapshot captured HERE, so it takes effect NEXT
    // match only. Neither player can change the other's readability — each
    // pane renders from ITS OWN pinned snapshot (the W6 contract: skills may
    // only CONSUME the pinned surface, never write it).
    const pinned = sql
      .exec<{ player_id: string; settings_snapshot_json: string | null }>(
        "SELECT player_id, settings_snapshot_json FROM players",
      )
      .toArray();
    for (const p of pinned) {
      sql.exec(
        "UPDATE players SET settings_snapshot_json = ? WHERE player_id = ?",
        p.settings_snapshot_json,
        p.player_id,
      );
    }
    // 5. Phase + the armed deadline + revision, one statement.
    sql.exec(
      "UPDATE room SET phase = 'SYNC_START', next_alarm_ms = ?, next_alarm_kind = 'sync_start', revision = revision + 1 WHERE code = ?",
      alarmMs,
      roomCode,
    );
  });
  // The physical alarm arms at the PERSISTED instant, post-commit (§5.9b: a
  // crash before the commit makes the alarm re-run the overdue transition).
  setAlarm(alarmMs);
  const revision = sql.exec<{ revision: number }>("SELECT revision FROM room WHERE code = ?", roomCode).one().revision;
  return { revision, startAtMs: plan.startAtMs, roundId: plan.roundId };
}
