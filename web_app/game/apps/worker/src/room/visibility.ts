// W5 T13 — the visibility protocol: the DO-stamped 20 s forfeit + six edge
// cases. The CLIENT's `visibility{episodeId, roundId, hidden}` frame is
// UNTRUSTED telemetry (background tabs throttle JS timers, so the client
// may under-report or forge). The DO is the ONLY authority: it stamps
// `server_received_ms` on receipt, arms/cancels the ABSOLUTE deadline, and
// processes the persisted event exactly once per `episodeId`.
//
// THE HONESTY NOTE (Step 6): visibility telemetry is client-reported and
// untrusted. The protocol guarantees SERVER-AUTHORITATIVE receipt + deadline
// processing — it never guarantees "the player was viewing". A fired
// forfeit is a fair-play POLICY signal, not proof of cheating: a player who
// keeps their tab hidden through the 20 s owes a forfeit on the round, the
// same as a player who disconnects. The DO cannot and does not claim to
// distinguish a tab-switch from a bot.

import type { SqlLike, RoomRow } from "./schema.js";
import { scheduleEvent } from "./scheduler.js";
import type { ApplyOutcome, ScheduledEvent } from "./scheduler.js";
import { VISIBILITY_FORFEIT_MS } from "@airhythm/shared";

/** The persisted episode the DO reads back on a restart. `hiddenAtMs` maps
 * to `server_received_ms`; `deadlineMs` to `deadline_ms` (null when
 * cleared). P2-4 R36: NO `cancelledAtMs` field — the DDL has no
 * `cancelled_at_ms` column; the authoritative cancellation record is
 * `status='cleared'` + `deadline_ms=NULL`. */
export interface VisibilityEpisode {
  episodeId: string;
  roundId: string;
  slot: 1 | 2;
  hiddenAtMs: number;
  deadlineMs: number | null;
}

export interface OnVisibilityArgs {
  row: RoomRow;
  /** The slot the frame targets. */
  slot: 1 | 2;
  episodeId: string;
  roundId: string;
  hidden: boolean;
  nowMs: number;
  /** The slot the SENDER's socket owns (from the attachment). When the
   *  sender does not own `slot`, the frame is `not-owner` (forgery). */
  senderSlot?: 1 | 2;
}

export interface OnVisibilityResult {
  armed: boolean;
  cancelled: boolean;
  ignored: "duplicate" | "stale" | "not-owner" | null;
}

const EVENT_KIND = "forfeit" as const;

/** The episode id the forfeit event uses — the once-per-episode guard:
 *  `visibility-forfeit-<episodeId>`, so it fires at most once per episode. */
export function visibilityForfeitEventId(episodeId: string): string {
  return `visibility-forfeit-${episodeId}`;
}

/** The single writer of the visibility episode row + the forfeit event.
 *  The CALLER owns the surrounding `transactionSync`; this is in-tx.
 *
 *  Edge cases (P0-3, all tested):
 *   - not-owner: the sender's slot (from the attachment) must equal `slot` —
 *     the DO's own socket registry already attaches each socket to its OWN
 *     slot, so a cross-player frame never reaches a matching slot.
 *   - duplicate: same episode, same state → no re-arm, no re-stamp.
 *   - cleared: first visible CLEARS status to 'cleared' + nulls deadline_ms;
 *     the scheduled forfeit is a no-op later.
 *   - stale: `roundId` not equal to the row's current `round_attempt_id` →
 *     dropped, never inserted.
 *   - fired: a visible arriving after the deadline fired does NOT cancel —
 *     the persisted absolute deadline wins (status='fired').
 *
 *  The rejoin/return clear (edge case 8) is a property of the `visible`
 *  path: a returning player's `visible` frame arrives under a FRESH
 *  episodeId; the prior open episode is CLOSED (`cleared`) in the same
 *  transaction, and the caller resets the disconnect generation.
 */
export function onVisibility(tx: SqlLike, a: OnVisibilityArgs): OnVisibilityResult {
  const { row, slot, episodeId, roundId, hidden, nowMs } = a;

  // not-owner: the sender's own slot must match the targeted slot.
  if (a.senderSlot !== undefined && a.senderSlot !== slot) {
    return { armed: false, cancelled: false, ignored: "not-owner" };
  }

  const currentRound = row.round_attempt_id;
  // stale: the frame's roundId is older than (or not) the row's current
  // round — the DO's reconciliation has already moved on.
  if (currentRound !== null && roundId !== currentRound) {
    return { armed: false, cancelled: false, ignored: "stale" };
  }

  const existing = tx
    .exec<{ status: string; hidden: number; deadline_ms: number | null; server_received_ms: number }>(
      "SELECT status, hidden, deadline_ms, server_received_ms FROM visibility_episodes WHERE episode_id = ?",
      episodeId,
    )
    .toArray();

  if (hidden) {
    if (existing.length > 0) {
      // duplicate hidden: the deadline is NOT re-armed; the original
      // creation instant survives.
      return { armed: false, cancelled: false, ignored: "duplicate" };
    }
    const deadlineMs = nowMs + VISIBILITY_FORFEIT_MS;
    tx.exec(
      "INSERT INTO visibility_episodes (selection_id, player_id, episode_id, hidden, server_received_ms, deadline_ms, status) " +
        "VALUES (?, ?, ?, 1, ?, ?, 'open')",
      currentRound ?? row.code,
      slot === 1 ? "p1" : "p2",
      episodeId,
      nowMs,
      deadlineMs,
    );
    scheduleEvent(tx, {
      id: visibilityForfeitEventId(episodeId),
      kind: EVENT_KIND,
      dueMs: deadlineMs,
      payload: { episodeId, roundId, slot },
      nowMs,
    });
    return { armed: true, cancelled: false, ignored: null };
  }

  // visible path:
  if (existing.length === 0) {
    // No open episode for this id — either a fresh visible that never
    // hidden (return banner) OR a rejoin/return event (a fresh episodeId
    // after the socket dropped). Mark it 'cleared' so a late duplicate
    // visible is a no-op, and — critically for the rejoin/return case —
    // the prior open episode (if any) under the SAME slot is CLOSED too
    // (the visibility counter), AND the disconnect generation is reset
    // (the disconnect counter). Both are in the same transaction, so a
    // crash after this commit never double-clears.
    tx.exec(
      "UPDATE visibility_episodes SET status = 'cleared', deadline_ms = NULL " +
        "WHERE selection_id = ? AND player_id = ? AND status = 'open'",
      currentRound ?? row.code,
      slot === 1 ? "p1" : "p2",
    );
    tx.exec(
      "UPDATE players SET connected = 1, disconnect_generation = 0 WHERE slot = ?",
      slot,
    );
    tx.exec(
      "INSERT INTO visibility_episodes (selection_id, player_id, episode_id, hidden, server_received_ms, deadline_ms, status) " +
        "VALUES (?, ?, ?, 0, ?, NULL, 'cleared')",
      currentRound ?? row.code,
      slot === 1 ? "p1" : "p2",
      episodeId,
      nowMs,
    );
    return { armed: false, cancelled: false, ignored: null };
  }
  const r = existing[0]!;
  if (r.status === "fired") {
    // The persisted absolute deadline WON: a visible arriving after (or at)
    // the fired forfeit does NOT cancel it. No-op duplicate.
    return { armed: false, cancelled: false, ignored: "duplicate" };
  }
  if (r.status === "cleared") {
    // Second visible on an already-cleared episode: no-op duplicate.
    return { armed: false, cancelled: false, ignored: "duplicate" };
  }
  // status='open' + deadline_ms set: the FIRST visible CLEARS the persisted
  // episode (the P2-4 R36 authoritative cancellation record). The scheduled
  // forfeit is a no-op later (it re-checks status in-tx).
  tx.exec(
    "UPDATE visibility_episodes SET status = 'cleared', deadline_ms = NULL WHERE episode_id = ?",
    episodeId,
  );
  return { armed: false, cancelled: true, ignored: null };
}

export type VisibilityForfeitOutcome =
  | { kind: "obsolete" }
  | { kind: "applied"; effects: Array<{ type: string }> };

/** The forfeit-event apply: `visibilityForfeitDue`. In-tx re-checks the
 *  episode status (P0-3): if the episode was CLEARED (the first visible
 *  beat the deadline), the event is a no-op — the row is already processed
 *  by `processDueEvents`, so it cannot re-fire after a DO restart.
 *
 *  The event fires ONCE per `episodeId` (the id is the guard): the
 *  scheduler's `processed` status + `dueEvents` SELECT `status='pending'`
 *  mean a re-selected row is impossible. */
export function visibilityForfeitDue(tx: SqlLike, e: ScheduledEvent): VisibilityForfeitOutcome {
  const p = e.payload as { episodeId?: string; roundId?: string; slot?: 1 | 2 };
  const episodeId = typeof p.episodeId === "string" ? p.episodeId : "";
  if (episodeId === "") return { kind: "obsolete" };
  const rows = tx
    .exec<{ status: string; deadline_ms: number | null; selection_id: string }>(
      "SELECT status, deadline_ms, selection_id FROM visibility_episodes WHERE episode_id = ?",
      episodeId,
    )
    .toArray();
  if (rows.length === 0) {
    // The episode row was deleted (the round advanced, the match finalized):
    // the forfeit is terminal — the round it was owed on no longer exists.
    return { kind: "obsolete" };
  }
  const r = rows[0]!;
  if (r.status === "cleared") {
    // The visible beat the deadline: the forfeit is a no-op. The event row
    // is marked processed by the caller; the episode stays 'cleared'.
    return { kind: "obsolete" };
  }
  if (r.status === "fired") {
    // Already fired — idempotent replay (a DO restart re-delivering the
    // event must not double-forfeit). No-op.
    return { kind: "obsolete" };
  }
  // status='open' + deadline_ms set: the absolute deadline WON. Mark fired.
  tx.exec("UPDATE visibility_episodes SET status = 'fired' WHERE episode_id = ?", episodeId);
  // The round-level forfeit effect rides the existing `state` broadcast:
  // the DO's `applyScheduled` routes the `forfeit` kind + payload to the
  // match-flow arbitration (T12) — the visibility forfeit is a POLICY
  // signal (the round's miss count accrues while hidden), not a
  // round-cancelling event. Emit the state effect so the snapshot refresh.
  return { kind: "applied", effects: [{ type: "state" }] };
}
