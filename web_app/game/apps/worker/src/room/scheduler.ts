// W5 T4 — the durable scheduler: `scheduled_events` + ONE physical alarm,
// crash-safe per-event processing.
//
// `processDueEvents` is called by the caller inside ONE outer
// `transactionSync` (the caller owns it); EACH due event's `apply` runs in
// its OWN SAVEPOINT inside it, so a failing apply rolls back only that
// event's state mutation while the failed-mark + retry row commit in the
// outer transaction (crash atomicity).
//
// P1-1 R35 — `nextDueMs` is the SOLE physical-alarm input in W5: every
// deadline is a persisted `scheduled_events` row. The legacy W4
// `room.next_alarm_ms` / `next_alarm_kind` columns are preserved for
// source-preservation tests ONLY — they never participate in alarm
// arithmetic here.

import type { SqlLike } from "./schema.js";
import { syncPhysicalAlarm, type StorageLike } from "./alarm.js";
import type { RoomRow } from "./schema.js";

export type ScheduledKind = "state" | "forfeit" | "audio_cleanup" | "cleanup_retry" | "disconnect_forfeit";
export type ScheduledStatus = "pending" | "deletion_pending" | "processed" | "failed";

/** P1-1 R8 — the audio-cleanup intent a Stage-1 success hands to the
 *  post-commit hook (`runDeletionIntent`, T10): `delete` = the async
 *  Storage delete owns the terminal transition; `skip` = the object is
 *  still in use and the event reschedules itself to a LATER due time. */
export interface CleanupIntent {
  intent: "delete" | "skip";
  objectKey: string;
}

/** P0-1/P0-2 (R5) — the `apply` outcome is a DISCRIMINATED UNION: the
 *  OUTCOME decides the row's next status, never the number of emitted
 *  effects (an 'applied' event may emit zero effects). */
export type ApplyOutcome =
  | { kind: "applied"; effects?: unknown[] }
  | { kind: "obsolete" }
  | { kind: "deletion_pending"; intent: CleanupIntent }
  | { kind: "rescheduled"; dueMs: number };

export interface ScheduledEvent {
  id: string;
  kind: ScheduledKind;
  dueMs: number;
  payload: Record<string, unknown>;
  status: ScheduledStatus;
  failedAtMs: number | null;
  lastError: string | null;
  attemptCount: number;
}

/** The `state`/`forfeit` transition signature the dispatcher injects. T4
 *  stubbed it with a no-op `() => ({ kind: "applied" })`; W5 T5 bound the
 *  REAL `RoomDO.applyScheduled(tx, e, now)` — the dispatcher routes the
 *  event's `kind` + payload to the spec §2.2 transition table. */
export type TransitionApply = (tx: SqlLike, e: ScheduledEvent) => ApplyOutcome;

// 3 elements: one backoff value per scheduled retry (retry #1 → 5 s,
// #2 → 30 s, #3 → 300 s). The 4th failure is terminal (no 4th retry).
export const RETRY_BACKOFF_MS: readonly [number, number, number] = [5_000, 30_000, 300_000];
// "3 retries against the ORIGINAL event are allowed" — failure #4 is terminal.
export const RETRY_MAX_ATTEMPTS = 3;

/** P2-3 R36 — SINGLE SOURCE OF TRUTH for the cleanup-retry event id
 *  (`cleanup_retry-<originalEventId>-<attempt>` — the T10 adoption
 *  target; the pre-R36 `retry-<attempt>-<originalEventId>` T4-only format
 *  is removed). Every retry id is formed here — no task restates the
 *  string literal. */
export function cleanupRetryEventId(originalEventId: string, attempt: number): string {
  return `cleanup_retry-${originalEventId}-${attempt}`;
}

/** Insert-or-replace a PENDING event. Same logical id = ONE row:
 *  re-scheduling REPLACES due_ms + payload; `created_at_ms` only re-stamps
 *  on a new INSERT, so a re-arm keeps the original creation instant.
 *  P0-2: 'deletion_pending' rows are NEVER re-armed by scheduleEvent —
 *  they are owned by the post-commit hook (T10), not the scheduler. */
export function scheduleEvent(
  tx: SqlLike,
  e: { id: string; kind: ScheduledKind; dueMs: number; payload: Record<string, unknown>; nowMs: number },
): void {
  // Re-scheduling REPLACES due_ms + payload on the SAME row (a legitimate
  // re-arm); a fresh INSERT stamps created_at_ms. A re-arm must NOT
  // re-stamp created_at_ms (the "FIRST scheduled" invariant, P0-2), so
  // read-then-update in the same tx (the caller owns the transaction).
  // The deletion_pending guard is explicit: an in-flight async Storage op
  // (T10) owns that row — re-arming it to 'pending' would double-execute
  // Stage 1 the moment the op lands.
  const existing = tx
    .exec<{ created_at_ms: number; status: string }>(
      "SELECT created_at_ms, status FROM scheduled_events WHERE id = ?",
      e.id,
    )
    .toArray();
  if (existing.length > 0 && existing[0]!.status === "deletion_pending") {
    throw new Error(`scheduleEvent: refusing to re-arm ${e.id} — a deletion_pending row is owned by the post-commit hook`);
  }
  const createdAt = existing.length > 0 ? existing[0]!.created_at_ms : e.nowMs;
  tx.exec(
    "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) " +
      "VALUES (?, ?, ?, ?, 'pending', 0, ?) " +
      "ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, due_ms = excluded.due_ms, payload_json = excluded.payload_json, status = 'pending', attempt_count = 0",
    e.id,
    e.kind,
    e.dueMs,
    JSON.stringify(e.payload),
    createdAt,
  );
}

/** P0-2: dueEvents selects ONLY status='pending' AND due_ms <= now, ordered
 *  by due_ms. 'deletion_pending' rows are invisible to the scheduler by
 *  design — they wait for the post-commit hook's storage acknowledgement. */
export function dueEvents(tx: SqlLike, nowMs: number): ScheduledEvent[] {
  const rows = tx
    .exec<{ id: string; kind: ScheduledKind; due_ms: number; payload_json: string; failed_at_ms: number | null; last_error: string | null; attempt_count: number }>(
      "SELECT id, kind, due_ms, payload_json, failed_at_ms, last_error, attempt_count FROM scheduled_events WHERE status = 'pending' AND due_ms <= ? ORDER BY due_ms",
      nowMs,
    )
    .toArray();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    dueMs: r.due_ms,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    status: "pending",
    failedAtMs: r.failed_at_ms,
    lastError: r.last_error,
    attemptCount: r.attempt_count,
  }));
}

/** The ONE input to the physical alarm: the earliest PENDING row's
 *  `due_ms`, or null when no pending row exists. */
export function nextDueMs(tx: SqlLike): number | null {
  const rows = tx
    .exec<{ due_ms: number }>(
      "SELECT due_ms FROM scheduled_events WHERE status = 'pending' ORDER BY due_ms LIMIT 1",
    )
    .toArray();
  return rows.length === 0 ? null : rows[0]!.due_ms;
}

/** Restart-reconciliation (P0-2): every row stuck in `deletion_pending`
 *  at boot is re-queued to 'pending' with due_ms = nowMs — the lost async
 *  op is retried from scratch, due the instant the first alarm fires.
 *  The caller owns the surrounding transaction. */
export function requeueDeletionPending(tx: SqlLike, nowMs: number): void {
  tx.exec(
    "UPDATE scheduled_events SET status = 'pending', due_ms = ?, attempt_count = 0, failed_at_ms = NULL, last_error = NULL WHERE status = 'deletion_pending'",
    nowMs,
  );
}

/** P1-2 R34 + P1-1 R35 — the DO-level alarm-reconciliation helper (T10's
 *  post-commit hooks call it): `nextDueMs(tx)` is the SOLE physical-alarm
 *  input — `room` (a RoomRow) is kept on the signature only for callers
 *  + a future disconnect-sweep narrowing; the legacy `next_alarm_ms`
 *  column NEVER participates here. desired === null → deleteAlarm; else
 *  setAlarm(desired). Post-commit only — the caller's transactionSync
 *  has already committed. Returns the armed instant (or null). */
export function rearmFromDueEvents(
  storage: Pick<StorageLike, "setAlarm" | "deleteAlarm">,
  _room: RoomRow,
  tx: SqlLike,
): number | null {
  void _room;
  const desired = nextDueMs(tx);
  syncPhysicalAlarm(storage, desired);
  return desired;
}

/** Centralized failure accounting (P0-5, R8) — the SINGLE place where a
 *  cleanup failure consumes the original event's retry budget. Called from
 *  BOTH (a) the scheduler's sync catch path and (b) T10's post-commit
 *  `runDeletionIntent` .catch path. One outer tx, both rows in the same
 *  commit: 1. the ORIGINAL row → failed + last_error + attempt_count+1
 *  (the budget lives here); 2. the executing CHILD row (when distinct) →
 *  terminal failed-mark, so it can never be re-selected (R6 P0-1); 3.
 *  the next retry is scheduled against the ORIGINAL id via the shared
 *  `cleanupRetryEventId` iff newAttemptCount <= RETRY_MAX_ATTEMPTS.
 *  `scheduleEvent` must be passed explicitly (the retry row it writes is
 *  part of the caller's outer transaction). */
export function recordCleanupFailure(
  tx: SqlLike,
  a: { originalEventId: string; executingEventId: string; error: string; nowMs: number; scheduleEvent: (e: { id: string; kind: ScheduledKind; dueMs: number; payload: Record<string, unknown>; nowMs: number }) => void },
): void {
  tx.exec(
    "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = ?, attempt_count = attempt_count + 1 WHERE id = ?",
    a.nowMs,
    a.error,
    a.originalEventId,
  );
  if (a.executingEventId !== a.originalEventId) {
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = ? WHERE id = ?",
      a.nowMs,
      a.error,
      a.executingEventId,
    );
  }
  const rows = tx
    .exec<{ attempt_count: number }>("SELECT attempt_count FROM scheduled_events WHERE id = ?", a.originalEventId)
    .toArray();
  const newAttemptCount = rows.length === 0 ? 0 : rows[0]!.attempt_count;
  if (newAttemptCount <= RETRY_MAX_ATTEMPTS) {
    const backoff = RETRY_BACKOFF_MS[newAttemptCount - 1] ?? 0; // ponytail: array is 3-long, newAttemptCount<=3; null-guard is the typechecker's ask, not a runtime path
    a.scheduleEvent({
      id: cleanupRetryEventId(a.originalEventId, newAttemptCount),
      kind: "cleanup_retry",
      dueMs: a.nowMs + backoff,
      payload: { eventId: a.originalEventId },
      nowMs: a.nowMs,
    });
  }
}

/** The whole protocol in one call. The CALLER owns the OUTER transaction;
 *  each event's `apply` runs in its own SAVEPOINT (per the module doc),
 *  so a failing apply rolls back only that event's state mutation while
 *  the failed-mark + retry row commit with the outer transaction.
 *  'obsolete' is terminally processed; 'deletion_pending' hands the async
 *  Storage delete to the post-commit hook (T10) without the scheduler
 *  marking it processed; 'rescheduled' keeps the row pending at a new
 *  later due_ms (P0-4, R8). Eligibility for the next retry is the
 *  ORIGINAL row's attempt_count, never the failing row's kind (R5 P0-1
 *  retraction). `state`/`forfeit` outcomes ride the injected `apply`;
 *  'cleanup_retry' re-applies the original kind+payload from its
 *  payload.eventId row (the retry never re-invents work). */
export function processDueEvents(
  tx: SqlLike,
  nowMs: number,
  apply: (tx: SqlLike, e: ScheduledEvent) => ApplyOutcome,
  outerSavepoint?: string,
): {
  effects: unknown[];
  processed: string[];
  failed: string[];
  deletionPending: Array<{ originalEvent: ScheduledEvent; executingEventId: string; intent: CleanupIntent }>;
} {
  const effects: unknown[] = [];
  const processed: string[] = [];
  const failed: string[] = [];
  const deletionPending: Array<{ originalEvent: ScheduledEvent; executingEventId: string; intent: CleanupIntent }> = [];

  const originalOf = (e: ScheduledEvent): ScheduledEvent | null => {
    // A cleanup_retry child names its ORIGINAL via payload.eventId; a
    // non-retry row IS its original.
    const originalId = typeof e.payload.eventId === "string" ? e.payload.eventId : e.id;
    if (originalId === e.id) return e;
    const rows = tx
      .exec<{ id: string; kind: ScheduledKind; due_ms: number; payload_json: string; failed_at_ms: number | null; last_error: string | null; attempt_count: number; status: ScheduledStatus }>(
        "SELECT id, kind, due_ms, payload_json, status, failed_at_ms, last_error, attempt_count FROM scheduled_events WHERE id = ?",
        originalId,
      )
      .toArray();
    // A child whose ORIGINAL row is gone (deleted/expired) is TERMINAL:
    // never crash the whole pass (a `rows[0]!` TypeError here would abort
    // the outer transaction and hot-loop every remaining event). Skip it.
    if (rows.length === 0) return null;
    const r = rows[0]!;
    return {
      id: r.id,
      kind: r.kind,
      dueMs: r.due_ms,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      status: r.status,
      failedAtMs: r.failed_at_ms,
      lastError: r.last_error,
      attemptCount: r.attempt_count,
    };
  };

  const run = (e: ScheduledEvent, n: number): void => {
    // Resolve the event `apply` actually sees: a cleanup_retry child
    // re-applies the ORIGINAL kind+payload (the retry never re-invents
    // work — P0-1, R5 chain identity).
    const original = originalOf(e);
    if (original === null) {
      // The original row vanished (T10/T12 hot-loop shape): mark the
      // executing row terminal so it can never be re-selected, and skip.
      tx.exec(
        "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'original event row missing' WHERE id = ?",
        nowMs,
        e.id,
      );
      failed.push(e.id);
      return;
    }
    const workEvent: ScheduledEvent = original.id === e.id ? e : { ...e, kind: original.kind, payload: original.payload };
    const savepoint = outerSavepoint ?? `se_${n}`;
    const openSavepoint = outerSavepoint === undefined;
    if (openSavepoint) tx.exec(`SAVEPOINT ${savepoint}`);
    let outcome: ApplyOutcome;
    try {
      outcome = apply(tx, workEvent);
    } catch (err) {
      // ROLLBACK TO keeps the savepoint open; RELEASE closes it — the
      // event's OWN state mutation is rolled back, and the failed-mark
      // + retry row below commit with the outer transaction (crash
      // atomicity: both survive even though the business mutation did not).
      if (openSavepoint) {
        tx.exec(`ROLLBACK TO ${savepoint}`);
        tx.exec(`RELEASE ${savepoint}`);
      }
      recordCleanupFailure(tx, {
        originalEventId: original.id,
        executingEventId: e.id,
        error: err instanceof Error ? err.message : String(err),
        nowMs,
        scheduleEvent: (ev) => scheduleEvent(tx, ev),
      });
      failed.push(e.id);
      return;
    }
    if (outcome.kind === "obsolete") {
      // TERMINALLY processed: the state guard (episode cleared, generation
      // stale, match already decided) says no action is needed — the row
      // must NOT stay 'pending' and be re-selected on the next pass.
      tx.exec(
        "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
        nowMs,
        original.id,
      );
      if (e.kind === "cleanup_retry" && e.id !== original.id) {
        tx.exec(
          "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
          nowMs,
          e.id,
        );
      }
      processed.push(e.id);
    } else if (outcome.kind === "deletion_pending") {
      // P0-2: the EXECUTING row goes to 'deletion_pending' (the retry
      // child when this pass re-entered Stage 1 via a cleanup_retry;
      // the original row itself when it ran directly). For a
      // state/forfeit original the original row is ALSO resolved to
      // processed in the same tx; for an audio_cleanup original it
      // RETAINS its pre-pass status (failed, from the pass that
      // scheduled the retry) — the async Storage delete owns the
      // terminal transition (P1-1 R23 two-stage model).
      if (original.kind !== "audio_cleanup") {
        tx.exec(
          "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
          nowMs,
          original.id,
        );
        processed.push(original.id);
      }
      tx.exec("UPDATE scheduled_events SET status = 'deletion_pending' WHERE id = ?", e.id);
      deletionPending.push({ originalEvent: original, executingEventId: e.id, intent: outcome.intent });
    } else if (outcome.kind === "rescheduled") {
      // P0-4 (R8): keep status='pending', move due_ms to the new later
      // time — the row is NOT processed (it stays 'pending' and is
      // re-selected by the NEXT dueEvents pass when the new due_ms arrives),
      // so it MUST NOT be reported in `processed`. nextDueMs (the alarm
      // input) is recomputed from the updated row by the caller.
      tx.exec("UPDATE scheduled_events SET due_ms = ? WHERE id = ?", outcome.dueMs, e.id);
    } else {
      // 'applied': state mutation committed. For a state/forfeit ORIGINAL
      // the original row is resolved to processed here too; for an
      // audio_cleanup original the post-ack transaction owns it (P1-1 R23).
      if (e.kind === "cleanup_retry" && original.kind !== "audio_cleanup") {
        tx.exec(
          "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
          nowMs,
          original.id,
        );
      }
      tx.exec(
        "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
        nowMs,
        e.id,
      );
      effects.push(...(outcome.effects ?? []));
      processed.push(e.id);
    }
    if (openSavepoint) tx.exec(`RELEASE ${savepoint}`);
  };

  const due = dueEvents(tx, nowMs);
  due.forEach((e, i) => run(e, i + 1));
  return { effects, processed, failed, deletionPending };
}
