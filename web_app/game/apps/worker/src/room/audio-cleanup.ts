// W5 T10 — the two-stage audio-cleanup (P0-2: the scheduler's sync
// transactionSync CANNOT await an async Storage delete).
//
//   Stage 1 (sync, inside the outer transactionSync of processDueEvents):
//     `audioCleanupApply` is the `apply` callback — 'skip' (round still
//     live → { kind: 'rescheduled' }, P0-4 R8) or
//     { kind: 'deletion_pending', intent } (round done → the row goes
//     'deletion_pending'; nothing is deleted yet).
//   Stage 2 (async, the post-commit hook in room-do.ts):
//     `runDeletionIntent` — the .then/.catch contract the room-do hook
//     wires to its transactions + rearm.

import {
  scheduleEvent,
  recordCleanupFailure,
  type ApplyOutcome,
  type CleanupIntent,
  type ScheduledEvent,
} from "./scheduler.js";
import type { SqlLike } from "./schema.js";
import { AUDIO_RETENTION_POST_ROUND_MS } from "@airhythm/shared";

type RoomPhase =
  | "LOBBY"
  | "PICKING"
  | "PICKING_FINAL"
  | "PREPARING"
  | "SYNC_START"
  | "PLAYING"
  | "ROUND_RESULT"
  | "MATCH_RESULT"
  | "EXPIRED";

/** Stage 1 — the `apply` the RoomDO dispatcher passes to processDueEvents
 *  for `audio_cleanup` + `cleanup_retry` rows. Reads the room's CURRENT
 *  phase (the round still live → reschedule; finished → deletion_pending). */
export function audioCleanupApply(
  tx: SqlLike,
  e: ScheduledEvent,
  nowMs: number,
  roomPhase: RoomPhase,
): ApplyOutcome {
  const live =
    roomPhase === "PLAYING" ||
    roomPhase === "SYNC_START" ||
    roomPhase === "ROUND_RESULT" ||
    roomPhase === "PREPARING";
  if (live) {
    return { kind: "rescheduled", dueMs: nowMs + AUDIO_RETENTION_POST_ROUND_MS };
  }
  const objectKey = typeof e.payload.objectKey === "string" ? e.payload.objectKey : "";
  return {
    kind: "deletion_pending",
    intent: { intent: "delete", objectKey },
  };
}

/** Stage 2 handoff — the three-field form processDueEvents emits (P1-2
 *  R19: the executing-retry-row identity is explicit, never re-derived).
 *  The RoomDO wires this to its storage + sql; the .then/.catch bodies
 *  live in room-do.ts (they close over `this`). */
export interface DeletionIntentHandoff {
  originalEvent: ScheduledEvent;
  executingEventId: string;
  intent: CleanupIntent;
}

/** The post-commit .then transaction contract (P1-1 R21/R22): BOTH rows
 *  in ONE commit. RETRY-CHILD: the child → processed; the original →
 *  processed + attempt_count=0 + last_error/failed_at_ms cleared.
 *  DIRECT-ORIGINAL: only the original row. */
export function postCommitSuccessSql(a: DeletionIntentHandoff, nowMs: number): string[] {
  const statements: string[] = [];
  if (a.executingEventId !== a.originalEvent.id) {
    statements.push(
      "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ? WHERE id = ?",
      "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
    );
  } else {
    statements.push(
      "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
    );
  }
  void nowMs;
  void a;
  return statements;
}

/** The .catch transaction contract (P0-2 + P1-1 R21): recordCleanupFailure
 *  is the SINGLE budget authority — it marks the EXECUTING row failed,
 *  advances the original's attempt_count, and schedules the next retry
 *  against the ORIGINAL id iff the budget allows. */
export function postCommitFailureSql(
  a: DeletionIntentHandoff,
  error: string,
  nowMs: number,
  tx: SqlLike,
): void {
  recordCleanupFailure(tx, {
    originalEventId: a.originalEvent.id,
    executingEventId: a.executingEventId,
    error,
    nowMs,
    scheduleEvent: (ev) => scheduleEvent(tx, ev),
  });
}
