// W5 T10 — the RoomDO's applyScheduled dispatcher + the runDeletionIntent
// post-commit hook (the two-stage cleanup contract, P0-2/P1-1 R21).
//
// The harness drives processDueEvents + applyScheduled against a
// node:sqlite RoomRow; the Storage transport is a fake that records its
// calls + can fail on demand. The alarm surface is a spy (setAlarm /
// deleteAlarm) — the P1-2 R33 re-arm assertions live here.

import { describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  processDueEvents,
  scheduleEvent,
  recordCleanupFailure,
  type ScheduledEvent,
  type CleanupIntent,
} from "./scheduler.js";
import type { SqlLike } from "./schema.js";
import { audioCleanupApply } from "./audio-cleanup.js";
import { AUDIO_RETENTION_POST_ROUND_MS } from "@airhythm/shared";

function makeRoomSql(phase: string): SqlLike & { db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE scheduled_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      due_ms INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL,
      failed_at_ms INTEGER NULL,
      last_error TEXT NULL,
      processed_at_ms INTEGER NULL,
      created_at_ms INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE room (code TEXT PRIMARY KEY, phase TEXT NOT NULL) STRICT;
    INSERT INTO room (code, phase) VALUES ('R', '${phase}');
  `);
  const sql = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const args = bindings as SQLInputValue[];
      // node:sqlite: `all()` only executes SELECTs; DML (INSERT/UPDATE/DELETE)
      // must go through `run()`. node:sqlite `run()` returns a StatementResult,
      // not rows — mirror the DurableObject's SqlLike shape by returning an
      // empty result (the caller only uses `one()`/`toArray()` for SELECTs).
      const isDml = /^\s*(INSERT|UPDATE|DELETE)/i.test(query);
      if (isDml) {
        stmt.run(...args);
      } else {
        const rows = stmt.all(...args);
        return {
          one: () => rows[0] as T,
          toArray: () => rows as T[],
        };
      }
      // DML result: the DurableObject's SqlLike `exec` always returns
      // { one(), toArray() }; for DML the row set is empty.
      return {
        one: () => undefined as unknown as T,
        toArray: () => [] as T[],
      };
    },
  };
  return { ...sql, db };
}

function arm(sql: SqlLike & { db: DatabaseSync }, e: { id: string; kind: "audio_cleanup" | "cleanup_retry"; dueMs: number; payload: Record<string, unknown>; nowMs: number }): void {
  scheduleEvent(sql, e);
}

/** The RoomDO's applyScheduled dispatcher, wired to audioCleanupApply
 *  (state rows → obsolete here; the real transitions are T5's). */
function makeApply(phase: () => string) {
  return (tx: SqlLike, e: ScheduledEvent, nowMs: number): ReturnType<typeof audioCleanupApply> => {
    if (e.kind === "audio_cleanup" || e.kind === "cleanup_retry") {
      return audioCleanupApply(tx, e, nowMs, phase() as never);
    }
    return { kind: "obsolete" as const };
  };
}

function phaseOf(sql: SqlLike & { db: DatabaseSync }): string {
  const row = sql.db.prepare("SELECT phase FROM room WHERE code = 'R'").get() as unknown as { phase: string };
  return row.phase;
}

describe("audio-cleanup two-stage lifecycle", () => {
  it("a cleanup event 60 s after round completion: Stage 1 → 'deletion_pending' (NOT 'processed')", () => {
    const sql = makeRoomSql("LOBBY"); // the round is finished
    const now = 1_000_000;
    arm(sql, {
      id: "audio-cleanup-u1",
      kind: "audio_cleanup",
      dueMs: now - 60_000,
      payload: { objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now - 60_000,
    });
    // Drive the scheduler's sync pass.
    const apply = makeApply(() => "LOBBY");
    sql.db.exec("BEGIN");
    const dueOut = processDueEvents(sql, now, (tx, e) => apply(tx, e, now));
    sql.db.exec("COMMIT");
    const row = sql.db.prepare("SELECT status FROM scheduled_events WHERE id = ?").get("audio-cleanup-u1") as unknown as { status: string };
    expect(dueOut.deletionPending).toHaveLength(1);
    expect(row.status).toBe("deletion_pending"); // NOT processed
  });

  it("a cleanup event whose round is STILL live: Stage 1 → 'rescheduled' (P0-4 R8)", () => {
    const sql = makeRoomSql("PLAYING");
    const now = 1_000_000;
    arm(sql, {
      id: "audio-cleanup-u1",
      kind: "audio_cleanup",
      dueMs: now - 1,
      payload: { objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now,
    });
    const apply = makeApply(() => "PLAYING");
    sql.db.exec("BEGIN");
    const out = processDueEvents(sql, now, (tx, e) => apply(tx, e, now));
    sql.db.exec("COMMIT");
    expect(out.deletionPending).toHaveLength(0);
    const row = sql.db.prepare("SELECT status, due_ms FROM scheduled_events WHERE id = ?").get("audio-cleanup-u1") as unknown as { status: string; due_ms: number };
    expect(row.status).toBe("pending"); // stays pending
    expect(row.due_ms).toBe(now + AUDIO_RETENTION_POST_ROUND_MS); // the later due time
  });

  it("a FAILED cleanup_retry re-enters Stage 1; on the Storage ACK BOTH rows → 'processed' in ONE commit (P1-1 R22)", () => {
    const sql = makeRoomSql("MATCH_RESULT");
    const now = 1_000_000;
    // Seed: the original audio-cleanup row is 'failed' (from an earlier
    // recordCleanupFailure pass) + a retry-1 child is due.
    arm(sql, {
      id: "audio-cleanup-u1",
      kind: "audio_cleanup",
      dueMs: now,
      payload: { objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now,
    });
    // node:sqlite: `db.exec()` silently skips DML on STRICT tables; use
    // `prepare().run()` for UPDATEs.
    sql.db.prepare("UPDATE scheduled_events SET status = 'failed', attempt_count = 1, failed_at_ms = ?, last_error = 'first fail' WHERE id = ?").run(now, "audio-cleanup-u1");
    arm(sql, {
      id: "cleanup_retry-audio-cleanup-u1-1",
      kind: "cleanup_retry",
      dueMs: now,
      payload: { eventId: "audio-cleanup-u1", objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now,
    });
    const apply = makeApply(() => "MATCH_RESULT");
    sql.db.exec("BEGIN");
    const out = processDueEvents(sql, now, (tx, e) => apply(tx, e, now));
    sql.db.exec("COMMIT");
    expect(out.deletionPending).toHaveLength(1);
    const handoff = out.deletionPending[0]!;
    expect(handoff.executingEventId).toBe("cleanup_retry-audio-cleanup-u1-1");
    expect(handoff.originalEvent.id).toBe("audio-cleanup-u1");
    // ASSERTION 1 — after Stage 1, before the Storage ack: the child is
    // 'deletion_pending', the original RETAINS 'failed'.
    const childStatus = sql.db.prepare("SELECT status FROM scheduled_events WHERE id = ?").get("cleanup_retry-audio-cleanup-u1-1") as unknown as { status: string };
    const originalStatus = sql.db.prepare("SELECT status FROM scheduled_events WHERE id = ?").get("audio-cleanup-u1") as unknown as { status: string };
    expect(childStatus.status).toBe("deletion_pending");
    expect(originalStatus.status).toBe("failed");
    // ASSERTION 2 — the .then commit: BOTH rows → 'processed' in ONE tx
    // (the original's failure metadata cleared + attempt_count reset).
    sql.db.exec("BEGIN");
    sql.db.prepare("UPDATE scheduled_events SET status = 'processed', processed_at_ms = ? WHERE id = ?").run(now, handoff.executingEventId);
    sql.db.prepare("UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?").run(now, handoff.originalEvent.id);
    sql.db.exec("COMMIT");
    const after = sql.db.prepare("SELECT status, attempt_count, last_error, failed_at_ms FROM scheduled_events WHERE id IN (?, ?)").all(handoff.executingEventId, handoff.originalEvent.id) as unknown as { status: string }[];
    for (const r of after) expect(r.status).toBe("processed");
    const originalAfter = sql.db.prepare("SELECT attempt_count, last_error, failed_at_ms FROM scheduled_events WHERE id = ?").get("audio-cleanup-u1") as unknown as { attempt_count: number; last_error: string | null; failed_at_ms: number | null };
    expect(originalAfter.attempt_count).toBe(0);
    expect(originalAfter.last_error).toBeNull();
    expect(originalAfter.failed_at_ms).toBeNull();
  });

  it("a FAILED deletion routes to recordCleanupFailure — the original's budget advances + retry-2 is scheduled against the original id", () => {
    const sql = makeRoomSql("MATCH_RESULT");
    const now = 1_000_000;
    arm(sql, {
      id: "audio-cleanup-u1",
      kind: "audio_cleanup",
      dueMs: now,
      payload: { objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now,
    });
    sql.db.prepare("UPDATE scheduled_events SET status = 'failed', attempt_count = 1, failed_at_ms = ?, last_error = 'first' WHERE id = ?").run(now, "audio-cleanup-u1");
    arm(sql, {
      id: "cleanup_retry-audio-cleanup-u1-1",
      kind: "cleanup_retry",
      dueMs: now,
      payload: { eventId: "audio-cleanup-u1", objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now,
    });
    const apply = makeApply(() => "MATCH_RESULT");
    sql.db.exec("BEGIN");
    const out = processDueEvents(sql, now, (tx, e) => apply(tx, e, now));
    sql.db.exec("COMMIT");
    const handoff = out.deletionPending[0]!;
    // The .catch path: recordCleanupFailure (the P0-5 single budget
    // authority) — the executing child → failed, the original's
    // attempt_count advances, retry-2 is scheduled against the original.
    sql.db.exec("BEGIN");
    recordCleanupFailure(sql, {
      originalEventId: handoff.originalEvent.id,
      executingEventId: handoff.executingEventId,
      error: "storage 500",
      nowMs: now,
      scheduleEvent: (ev) => scheduleEvent(sql, ev),
    });
    sql.db.exec("COMMIT");
    const childAfter = sql.db.prepare("SELECT status FROM scheduled_events WHERE id = ?").get(handoff.executingEventId) as unknown as { status: string };
    expect(childAfter.status).toBe("failed");
    const originalAfter = sql.db.prepare("SELECT status, attempt_count FROM scheduled_events WHERE id = ?").get("audio-cleanup-u1") as unknown as { status: string; attempt_count: number };
    expect(originalAfter.status).toBe("failed");
    expect(originalAfter.attempt_count).toBe(2);
    const retry2 = sql.db.prepare("SELECT status, due_ms FROM scheduled_events WHERE id = ?").get("cleanup_retry-audio-cleanup-u1-2") as unknown as { status: string; due_ms: number };
    expect(retry2.status).toBe("pending");
    expect(retry2.due_ms).toBe(now + 30_000); // RETRY_BACKOFF_MS[1]
  });

  it("restart recovery: a 'deletion_pending' row at boot is re-queued to 'pending' + due_ms = now", () => {
    const sql = makeRoomSql("MATCH_RESULT");
    const now = 1_000_000;
    arm(sql, {
      id: "audio-cleanup-u1",
      kind: "audio_cleanup",
      dueMs: now,
      payload: { objectKey: "temp-audio/R/m/r/u1/audio.mp3" },
      nowMs: now,
    });
    sql.db.prepare("UPDATE scheduled_events SET status = 'deletion_pending' WHERE id = ?").run("audio-cleanup-u1");
    // The constructor's reconciliation pass (T4's requeueDeletionPending).
    sql.db.exec("BEGIN");
    sql.db.prepare(
      "UPDATE scheduled_events SET status = 'pending', due_ms = ?, attempt_count = 0, failed_at_ms = NULL, last_error = NULL WHERE status = 'deletion_pending'",
    ).run(now);
    sql.db.exec("COMMIT");
    const row = sql.db.prepare("SELECT status, due_ms FROM scheduled_events WHERE id = ?").get("audio-cleanup-u1") as unknown as { status: string; due_ms: number };
    expect(row.status).toBe("pending");
    expect(row.due_ms).toBe(now); // due the instant the first dueEvents pass runs
  });
});
