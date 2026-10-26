// W4 T11 — the physical-alarm reconciliation helper.
//
// The Durable Object's physical alarm and the persisted `room.next_alarm_ms`
// column are TWO separate states that must agree: the column is the durable
// absolute deadline; the physical alarm is only the wakeup. `syncPhysicalAlarm`
// reconciles them with the PERSISTED value as the authority — never `now()`.
// A persisted instant that is already past arms a physically-due alarm, so
// the next pass runs the overdue transition immediately instead of 30 minutes
// later; a physical alarm that disagrees with SQLite is REPLACED by the
// persisted value, never the reverse.
//
// `rearmEarliest` is the deadline policy a commit that CHANGED the room row
// must apply after it: the next wakeup is the earliest absolute deadline that
// still holds in the new phase. It narrows — never postpones — the persisted
// `room.next_alarm_ms`:
//
//  - a disconnected player (`connected = 0`) during `SYNC_START`, `PLAYING`,
//    or `ROUND_RESULT` owes a per-second fallback sweep
//    (`now + SWEEP_FALLBACK_MS`) whenever that is EARLIER than the persisted
//    deadline — §5.9b arms it only while a player is disconnected, and it
//    may never postpone an earlier deadline (arming it during PLAYING when
//    earlier than the chart end is the part that matters: a stale
//    `connected = 1` that suppressed the sweep is what this repairs);
//  - the forfeit/played-round boundary stays the PERSISTED column:
//    `result_advance` = `result_created_ms + RESULT_ADVANCE_MS` (a played
//    round's `result_created_ms` is the logical chart-end boundary, D38 —
//    never the handler instant; a forfeit's IS its commit instant);
//  - a LOBBY with `result_created_ms` set (a return from ROUND_RESULT) arms
//    idle expiry on the LOGICAL boundary
//    (`result_advance_deadline + IDLE_EXPIRY_MS`), not `now + IDLE_EXPIRY_MS`.
//
// The function takes the room row it was called with and `now` (the caller's
// clock); it never reads `now` on its own and returns `null` only when no
// wakeup is owed at all.

import { IDLE_EXPIRY_MS, RESULT_ADVANCE_MS, SWEEP_FALLBACK_MS, type Phase } from "@airhythm/shared";
import type { RoomRow } from "./schema.js";

/** The alarm-facing slice of the storage handle. `storage` in `ReconcileDeps`
 *  widens this; `sql` is the transaction handle `rearm` writes the narrowed
 *  deadline through. */
export interface StorageLike {
  setAlarm(t: number): void;
  deleteAlarm(): void;
}

/** Reconcile the DO's physical alarm with the persisted `next_alarm_ms`.
 *  The persisted value is the ONLY authority:
 *  - `desiredMs === null` → `deleteAlarm()` (no wakeup is owed);
 *  - a value → `setAlarm(desiredMs)` whether or not a physical alarm already
 *    exists (a mismatch is REPLACED — a physical alarm that disagrees with
 *    SQLite is stale; and a PAST persisted instant arms an already-due
 *    wakeup, which is exactly what lets a stale alarm catch up through the
 *    overdue transition in one pass).
 *
 *  NEVER derives `desired` from `now()` — the signature does not even take a
 *  clock. */
export function syncPhysicalAlarm(storage: StorageLike, desiredMs: number | null): void {
  if (desiredMs === null) {
    storage.deleteAlarm();
    return;
  }
  storage.setAlarm(desiredMs);
}

/**
 * The EARLIEST absolute deadline that still holds after a commit, as a
 * function of the room row it leaves, the disconnected-player input, and
 * `now` (the caller's clock — the only place a wall timestamp enters, and
 * only as a lobby-activity event).
 *
 * Policy (normative):
 * 1. `base = room.next_alarm_ms` — the persisted deadline; it wins whenever
 *    it is not past.
 * 2. A disconnected player narrows it: during `SYNC_START`, `PLAYING`, and
 *    `ROUND_RESULT`, `min(base, now + SWEEP_FALLBACK_MS)` — the fallback
 *    sweep may be armed earlier than the chart end, never later.
 * 3. Phase re-arms (logical boundaries only):
 *    - `LOBBY` with `result_created_ms` set (returned from `ROUND_RESULT`):
 *      `result_advance_deadline + IDLE_EXPIRY_MS`;
 *    - `LOBBY` otherwise (a lobby activity is the event): `now + IDLE_EXPIRY_MS`;
 *    - `ROUND_RESULT`: `result_advance_deadline` =
 *      `result_created_ms + RESULT_ADVANCE_MS` (the forfeit path stores the
 *      commit instant; the played path stores the logical boundary — D38).
 * 4. The result is the EARLIEST of `base` (if not past) and every applicable
 *    phase/disconnect arm; `null` only when there is no wakeup at all.
 */
export function rearmEarliest(
  storage: StorageLike,
  room: RoomRow,
  opts: { now: number; disconnectedCount: number },
): number | null {
  const { now, disconnectedCount } = opts;
  let earliest: number | null = room.next_alarm_ms;

  // A disconnected player during the round phases owes the per-second
  // fallback sweep (§5.9b) — arm it when earlier than the persisted deadline.
  if (
    disconnectedCount > 0 &&
    (room.phase === "SYNC_START" || room.phase === "PLAYING" || room.phase === "ROUND_RESULT")
  ) {
    const fallback = now + SWEEP_FALLBACK_MS;
    if (earliest === null || fallback < earliest) earliest = fallback;
  }

  if (room.phase === "LOBBY") {
    // Returning to LOBBY from ROUND_RESULT arms idle expiry on the LOGICAL
    // boundary (D38): result_advance_deadline + IDLE_EXPIRY_MS, never
    // now + IDLE_EXPIRY_MS. A lobby with no persisted result is a fresh
    // activity — arm at now + IDLE_EXPIRY_MS.
    if (room.result_created_ms !== null) {
      const boundary = room.result_created_ms + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS;
      if (earliest === null || boundary < earliest) earliest = boundary;
    } else if (earliest === null || now + IDLE_EXPIRY_MS < earliest) {
      earliest = now + IDLE_EXPIRY_MS;
    }
  } else if (room.phase === "ROUND_RESULT") {
    // The result advances on the persisted `result_created_ms` (D38).
    if (room.result_created_ms !== null) {
      const adv = room.result_created_ms + RESULT_ADVANCE_MS;
      if (earliest === null || adv < earliest) earliest = adv;
    }
  }
  // SYNC_START / PLAYING / EXPIRED: the persisted column IS the deadline
  // (the activation/finalization commits wrote it); the fallback rule above
  // already narrowed it. No further arm.
  return earliest;
}

/** `rearm` — narrow the persisted deadline via `rearmEarliest` and arm the
 *  physical alarm (the DO's `next_alarm_ms` column is the authority the
 *  caller's COMMIT writes; this call only turns it into a wakeup). Returns
 *  the armed instant (or `null`). */
export function rearm(storage: StorageLike, room: RoomRow, opts: { now: number; disconnectedCount: number }): number | null {
  const desired = rearmEarliest(storage, room, opts);
  syncPhysicalAlarm(storage, desired);
  return desired;
}

// The Phase import keeps the module honest about which phases the rearm
// policy covers.
export type { Phase };
