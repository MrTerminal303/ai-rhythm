// W5 T4 — the durable scheduler's crash-safe contracts on real node:sqlite
// (the harness runs the same DDL the Durable Object runs).
//
// Coverage (per the T4 brief): idempotent DDL, scheduleEvent replace,
// dueEvents visibility, the late-alarm double-fire no-op, the SAVEPOINT
// crash atomicity (a throwing apply rolls back ONLY its state mutation
// while the failed-mark + retry row commit in the outer transaction), the
// R5 retry-budget chain (retries #2/#3 reachable, failure #4 terminal),
// the audio_cleanup two-stage handoff, restart recovery, and the R35
// rearm regression.

import { describe, expect, it } from "vitest";
import { ensureSchema, type SqlLike } from "./schema.js";
import {
  cleanupRetryEventId,
  dueEvents,
  nextDueMs,
  processDueEvents,
  recordCleanupFailure,
  rearmFromDueEvents,
  requeueDeletionPending,
  RETRY_BACKOFF_MS,
  RETRY_MAX_ATTEMPTS,
  scheduleEvent,
  type ApplyOutcome,
  type ScheduledEvent,
} from "./scheduler.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;

/** A fresh harness with the schema ensured (the DDL runs at boot). */
function db(): { h: Harness; tx: SqlLike } {
  const h = makeState({ code: "234567" });
  ensureSchema(h.sql);
  // Seed the room row: the crash-atomicity + R35 tests observe room-row
  // mutations and the legacy `next_alarm_ms` column through real queries.
  h.sql
    .exec(
      "INSERT INTO room (code, generation, match_seed, created_ms, phase, revision) VALUES ('234567', 'g', ?, 0, 'LOBBY', 0)",
      new Uint8Array(16),
    )
    .toArray();
  return { h, tx: h.sql };
}

/** Read one row back (all ten columns the scheduler cares about). */
function row(tx: SqlLike, id: string) {
  const rows = tx
    .exec<{
      id: string;
      kind: string;
      due_ms: number;
      payload_json: string;
      status: string;
      failed_at_ms: number | null;
      last_error: string | null;
      attempt_count: number;
      created_at_ms: number;
      processed_at_ms: number | null;
    }>(
      "SELECT id, kind, due_ms, payload_json, status, failed_at_ms, last_error, attempt_count, created_at_ms, processed_at_ms FROM scheduled_events WHERE id = ?",
      id,
    )
    .toArray();
  if (rows.length === 0) return null;
  const r = rows[0]!;
  return { ...r, payload: JSON.parse(r.payload_json) as Record<string, unknown> };
}

const T0 = 1_000_000; // a fixed anchor; due_ms is absolute, never handler time

describe("W5 T4 — scheduled_events DDL (idempotent, STRICT)", () => {
  it("ensureSchema twice against the SAME database leaves one scheduled_events table + index (a repeat-DO-boot)", () => {
    const { h, tx } = db();
    ensureSchema(tx); // the second boot against the live database
    const tables = tx
      .exec<{ name: string; type: string }>("SELECT name, type FROM sqlite_master WHERE type IN ('table','index') AND (name = 'scheduled_events' OR name = 'scheduled_events_due')")
      .toArray();
    expect(tables.map((t) => t.type).sort()).toEqual(["index", "table"]);
    expect(tables.map((t) => t.name)).toEqual(["scheduled_events", "scheduled_events_due"]);
    h.sql.close();
  });
});

describe("scheduleEvent — insert-or-replace a PENDING event", () => {
  it("scheduling the same logical id twice leaves ONE row; the SECOND due_ms wins, created_at_ms is not re-stamped", () => {
    const { h, tx } = db();
    const now = T0 + 100;
    scheduleEvent(tx, { id: "pick-a1", kind: "state", dueMs: T0 + 5_000, payload: { attemptId: "a1" }, nowMs: now });
    // A re-arm at a LATER instant: due_ms moves, created_at_ms is NOT re-stamped.
    scheduleEvent(tx, { id: "pick-a1", kind: "state", dueMs: T0 + 9_000, payload: { attemptId: "a1" }, nowMs: T0 + 500 });
    const r = row(tx, "pick-a1")!;
    expect(r.due_ms).toBe(T0 + 9_000);
    expect(r.status).toBe("pending");
    expect(r.created_at_ms).toBe(now); // NOT T0 + 500 — the first-scheduled instant
    expect(row(tx, "pick-a2")).toBeNull();
    h.sql.close();
  });

  it("refuses to re-arm a 'deletion_pending' row (the post-commit hook owns it — no silent Stage-1 double-execution)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "ac-1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    tx.exec("UPDATE scheduled_events SET status = 'deletion_pending' WHERE id = 'ac-1'").toArray();
    expect(() =>
      scheduleEvent(tx, { id: "ac-1", kind: "audio_cleanup", dueMs: T0 + 5_000, payload: { uploadId: "u1" }, nowMs: T0 + 5_000 }),
    ).toThrow(/deletion_pending/);
    // The row was NOT re-armed (still deletion_pending, due_ms unchanged):
    expect(row(tx, "ac-1")!.status).toBe("deletion_pending");
    expect(row(tx, "ac-1")!.due_ms).toBe(T0);
    h.sql.close();
  });
});

describe("dueEvents — visibility + ordering", () => {
  it("returns ONLY status='pending' AND due_ms <= now, ordered by due_ms", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "e3", kind: "state", dueMs: T0 + 20, payload: {}, nowMs: T0 });
    scheduleEvent(tx, { id: "e1", kind: "forfeit", dueMs: T0 + 10, payload: {}, nowMs: T0 });
    scheduleEvent(tx, { id: "e2", kind: "state", dueMs: T0 + 15, payload: {}, nowMs: T0 });
    scheduleEvent(tx, { id: "future", kind: "state", dueMs: T0 + 99, payload: {}, nowMs: T0 });
    const due = dueEvents(tx, T0 + 25);
    expect(due.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(due[0]!.kind).toBe("forfeit");
    expect(due[0]!.dueMs).toBe(T0 + 10);
    // The not-yet-due row is invisible
    expect(dueEvents(tx, T0 + 25).some((e) => e.id === "future")).toBe(false);
    h.sql.close();
  });

  it("P0-2: 'deletion_pending' rows are INVISIBLE to dueEvents — they wait for the post-commit hook", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "ac-1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    tx.exec("UPDATE scheduled_events SET status = 'deletion_pending' WHERE id = 'ac-1'").toArray();
    expect(dueEvents(tx, T0 + 5_000)).toEqual([]);
    h.sql.close();
  });
});

describe("the late-alarm double-fire no-op", () => {
  it("a LATE alarm (now = due + 40_000) returns the event once; a second processing pass never double-applies (its effects are empty)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1" }, nowMs: T0 });
    const nowLate = T0 + 40_000;
    let applied = 0;
    const apply = (t: SqlLike, e: ScheduledEvent): ApplyOutcome => {
      // The state guard on the SECOND pass: the transition already
      // committed → the event is OBSOLETE (terminally processed, never
      // left pending to be re-selected on every pass).
      if (row(t, "state-1")!.status === "processed") return { kind: "obsolete" };
      applied += 1;
      return { kind: "applied", effects: [{ type: "state", roundId: "r1" }] };
    };
    // The first pass: the event is due and applies exactly once.
    const p1 = h.state.storage.transactionSync(() => {
      return processDueEvents(h.sql, nowLate, apply);
    });
    expect(applied).toBe(1);
    expect(p1.processed).toEqual(["state-1"]);
    expect(row(h.sql, "state-1")!.status).toBe("processed");
    // The LATE alarm fires AGAIN over the same (already processed) row:
    // dueEvents no longer returns it, so the second pass's effects are
    // empty and it applied zero times.
    const p2 = h.state.storage.transactionSync(() => {
      return processDueEvents(h.sql, nowLate, apply);
    });
    expect(applied).toBe(1);
    expect(p2.effects).toEqual([]);
    expect(p2.processed).toEqual([]);
    h.sql.close();
  });
});

describe("the 'obsolete' outcome — TERMINALLY processed (P0-1 R5)", () => {
  it("a `cleanup_retry` whose apply returns 'obsolete' marks the row terminally 'processed' — it is NOT left pending and never re-selected on a later pass", () => {
    const { h, tx } = db();
    // Seed the original's failed row + its retry-1 child (the pass that
    // scheduled the retry left the original failed, attempt_count 1):
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1" }, nowMs: T0 });
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'state-1'",
      T0,
    ).toArray();
    const childId = cleanupRetryEventId("state-1", 1);
    scheduleEvent(tx, { id: childId, kind: "cleanup_retry", dueMs: T0 + 5_000, payload: { eventId: "state-1" }, nowMs: T0 + 5_000 });
    let applyCalls: string[] = [];
    const apply = (t: SqlLike, e: ScheduledEvent): ApplyOutcome => {
      applyCalls.push(e.id);
      // The state guard (episode cleared / generation stale / match already
      // decided) says no action is needed:
      return { kind: "obsolete" };
    };
    const out = h.state.storage.transactionSync(() => processDueEvents(h.sql, T0 + 5_000, apply));
    // apply saw the CHILD's id (workEvent is the child re-applying the
    // original's kind+payload) — one call:
    expect(applyCalls).toEqual([childId]);
    // The row is TERMINALLY processed — NOT left pending:
    expect(out.processed).toContain(childId);
    expect(row(tx, childId)!.status).toBe("processed");
    expect(row(tx, childId)!.processed_at_ms).toBe(T0 + 5_000);
    // A LATER pass NEVER re-selects it (dueEvents filters on status='pending'):
    const out2 = h.state.storage.transactionSync(() => processDueEvents(h.sql, T0 + 5_000 + 60_000, apply));
    expect(out2.processed).toEqual([]);
    expect(applyCalls).toEqual([childId]); // unchanged — apply was NOT re-invoked
    expect(row(tx, childId)!.status).toBe("processed"); // still terminal
    // The original row is resolved terminal too (no work is owed; the
    // obsolete pass clears it — it is never re-selected):
    expect(row(tx, "state-1")!.status).toBe("processed");
    h.sql.close();
  });
});

describe("SAVEPOINT crash atomicity", () => {
  it("an `apply` that mutates a room row and then throws: ONLY that event's state mutation is rolled back; the failed-mark + cleanup_retry row COMMIT in the outer transaction", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1" }, nowMs: T0 });
    const apply = (t: SqlLike, e: ScheduledEvent): ApplyOutcome => {
      // The state mutation: commit a transition the caller can observe.
      t.exec("UPDATE room SET revision = revision + 1 WHERE code = '234567'").toArray();
      throw new Error("boom: the storage delete failed");
    };
    const revBefore = tx.exec<{ revision: number }>("SELECT revision FROM room WHERE code = '234567'").one().revision;
    const p = h.state.storage.transactionSync(() => {
      const out = processDueEvents(h.sql, T0, apply);
      // The room mutation landed INSIDE the outer tx — the assertion
      // below proves only the SAVEPOINT's business mutation rolled back
      // while the failed-mark + retry row survived.
      return out;
    });
    expect(p.failed).toEqual(["state-1"]);
    // The SAVEPOINT rolled back the event's own mutation:
    const revAfter = tx.exec<{ revision: number }>("SELECT revision FROM room WHERE code = '234567'").one().revision;
    expect(revAfter).toBe(revBefore);
    // The failed-mark committed on the ORIGINAL row:
    const orig = row(tx, "state-1")!;
    expect(orig.status).toBe("failed");
    expect(orig.attempt_count).toBe(1);
    expect(orig.last_error).toBe("boom: the storage delete failed");
    expect(orig.failed_at_ms).toBe(T0);
    // The retry row committed: the shared cleanupRetryEventId format,
    // backoff[0] = 5 s, payload names the ORIGINAL.
    const retry = row(tx, cleanupRetryEventId("state-1", 1))!;
    expect(retry.kind).toBe("cleanup_retry");
    expect(retry.status).toBe("pending");
    expect(retry.due_ms).toBe(T0 + RETRY_BACKOFF_MS[0]);
    expect(retry.payload).toEqual({ eventId: "state-1" });
    expect(retry.attempt_count).toBe(0);
    h.sql.close();
  });
});

describe("the R5 retry-budget chain (retries #2/#3 reachable, failure #4 terminal)", () => {
  it("retry-1 FAILS → the ORIGINAL row's attempt_count becomes 2; cleanup_retry-<originalId>-2 is scheduled (NOT a terminal leaf)", () => {
    const { h, tx } = db();
    // Seed: the original failed once (the pass that scheduled retry-1):
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1" }, nowMs: T0 });
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'state-1'",
      T0,
    ).toArray();
    scheduleEvent(tx, {
      id: cleanupRetryEventId("state-1", 1),
      kind: "cleanup_retry",
      dueMs: T0 + 5_000,
      payload: { eventId: "state-1" },
      nowMs: T0 + 5_000,
    });
    const apply = (t: SqlLike, e: ScheduledEvent): ApplyOutcome => {
      throw new Error("e2");
    };
    h.state.storage.transactionSync(() => {
      processDueEvents(h.sql, T0 + 5_000, apply);
    });
    // The ORIGINAL row carries the budget (eligibility = the original's
    // attempt_count, NOT the failing row's kind — the R5 retraction):
    expect(row(tx, "state-1")!.attempt_count).toBe(2);
    expect(row(tx, "state-1")!.status).toBe("failed");
    // The EXECUTING retry-1 child row is terminal in the SAME outer tx
    // (R6 P0-1: a pending overdue child would hot-loop the next pass):
    const r1 = row(tx, cleanupRetryEventId("state-1", 1))!;
    expect(r1.status).toBe("failed");
    expect(r1.last_error).toBe("e2");
    // Exactly ONE retry-2 row, against the ORIGINAL id:
    const r2 = row(tx, cleanupRetryEventId("state-1", 2))!;
    expect(r2.status).toBe("pending");
    expect(r2.due_ms).toBe(T0 + 5_000 + RETRY_BACKOFF_MS[1]);
    expect(r2.payload).toEqual({ eventId: "state-1" });
    expect(row(tx, cleanupRetryEventId("state-1", 3))).toBeNull();
    h.sql.close();
  });

  it("the FOURTH failure against the ORIGINAL row is terminal: retry-1/2/3 each fail through a REAL processDueEvents pass (retry-2/3 scheduled by production code, not seeded), and no cleanup_retry-<originalId>-4 is ever created", () => {
    const { h, tx } = db();
    // The original failed once (its own pass scheduled retry-1):
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1" }, nowMs: T0 });
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'state-1'",
      T0,
    ).toArray();
    scheduleEvent(tx, {
      id: cleanupRetryEventId("state-1", 1),
      kind: "cleanup_retry",
      dueMs: T0 + 5_000,
      payload: { eventId: "state-1" },
      nowMs: T0 + 5_000,
    });
    const fail = () => {
      throw new Error("storage delete failed");
    };
    // retry-1's pass (its due is T0+5_000) — retry-2 is scheduled by the
    // PRODUCTION code path, at the backoff[1] instant.
    h.state.storage.transactionSync(() => processDueEvents(h.sql, T0 + 5_000, fail));
    expect(row(tx, cleanupRetryEventId("state-1", 2))!.status).toBe("pending");
    // retry-2's pass (its real due) — retry-3 is scheduled by production code:
    const retry2Due = row(tx, cleanupRetryEventId("state-1", 2))!.due_ms;
    h.state.storage.transactionSync(() => processDueEvents(h.sql, retry2Due, fail));
    expect(row(tx, cleanupRetryEventId("state-1", 3))!.status).toBe("pending");
    // retry-3's pass (its real due) — the 4th failure is TERMINAL:
    const retry3Due = row(tx, cleanupRetryEventId("state-1", 3))!.due_ms;
    h.state.storage.transactionSync(() => processDueEvents(h.sql, retry3Due, fail));
    expect(row(tx, "state-1")!.attempt_count).toBe(4);
    expect(row(tx, "state-1")!.status).toBe("failed");
    expect(row(tx, cleanupRetryEventId("state-1", 3))!.status).toBe("failed");
    // No retry-4 row is ever created:
    expect(row(tx, cleanupRetryEventId("state-1", 4))).toBeNull();
    // No pending row left: the alarm recomputes to null (terminal).
    expect(nextDueMs(tx)).toBeNull();
    h.sql.close();
  });

  it("a cleanup_retry RE-APPLIES the original kind+payload (the retry never re-invents work)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1", pickId: "p1" }, nowMs: T0 });
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'state-1'",
      T0,
    ).toArray();
    scheduleEvent(tx, {
      id: cleanupRetryEventId("state-1", 1),
      kind: "cleanup_retry",
      dueMs: T0 + 5_000,
      payload: { eventId: "state-1" },
      nowMs: T0 + 5_000,
    });
    const seen: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    h.state.storage.transactionSync(() => {
      processDueEvents(h.sql, T0 + 5_000, (t, e) => {
        seen.push({ kind: e.kind, payload: e.payload });
        return { kind: "applied" };
      });
    });
    // apply saw the ORIGINAL kind + payload, not the retry's own:
    expect(seen).toEqual([{ kind: "state", payload: { roundId: "r1", pickId: "p1" } }]);
    // The original's row resolved to processed on the sync success:
    const o = row(tx, "state-1")!;
    expect(o.status).toBe("processed");
    expect(o.attempt_count).toBe(0);
    expect(o.last_error).toBeNull();
    expect(o.failed_at_ms).toBeNull();
    expect(o.processed_at_ms).toBe(T0 + 5_000);
    const c = row(tx, cleanupRetryEventId("state-1", 1))!;
    expect(c.status).toBe("processed");
    h.sql.close();
  });

  it("RETRY_BACKOFF_MS is exactly [5_000, 30_000, 300_000] with RETRY_MAX_ATTEMPTS = 3 (the DECISIONS-logged quadruple)", () => {
    expect(RETRY_BACKOFF_MS).toEqual([5_000, 30_000, 300_000]);
    expect(RETRY_BACKOFF_MS).toHaveLength(3);
    expect(RETRY_MAX_ATTEMPTS).toBe(3);
    expect(cleanupRetryEventId("audio-cleanup-u1", 2)).toBe("cleanup_retry-audio-cleanup-u1-2");
  });

  it("P2-1 R37 — after EVERY failure the alarm re-arms to the NEXT retry row's due_ms; the terminal failure CLEARS it", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0, payload: { roundId: "r1" }, nowMs: T0 });
    const fail = () => {
      throw new Error("storage delete failed");
    };
    const alarms: number[] = []; // -1 = deleteAlarm
    const storage = {
      setAlarm: (t: number) => {
        alarms.push(t);
      },
      deleteAlarm: () => {
        alarms.push(-1);
      },
    };
    // A pass helper: process due events inside the outer tx, then rearm
    // post-commit (the exact shape the DO's message path uses).
    const pass = (now: number): void => {
      h.state.storage.transactionSync(() => processDueEvents(h.sql, now, fail));
      rearmFromDueEvents(storage, {} as never, tx);
    };
    pass(T0); // failure #1 on the original → retry-1
    expect(alarms).toEqual([T0 + 5_000]); // armed to retry-1's due_ms
    expect(nextDueMs(tx)).toBe(T0 + 5_000);
    pass(T0 + 5_000); // failure #2 (retry-1) → retry-2
    expect(alarms).toEqual([T0 + 5_000, T0 + 5_000 + 30_000]); // retry-2's due_ms
    expect(nextDueMs(tx)).toBe(T0 + 5_000 + 30_000);
    pass(T0 + 5_000 + 30_000); // failure #3 (retry-2) → retry-3
    expect(alarms).toEqual([T0 + 5_000, T0 + 5_000 + 30_000, T0 + 5_000 + 30_000 + 300_000]); // retry-3's due_ms
    expect(nextDueMs(tx)).toBe(T0 + 5_000 + 30_000 + 300_000);
    pass(T0 + 5_000 + 30_000 + 300_000); // failure #4 (retry-3) → TERMINAL
    expect(nextDueMs(tx)).toBeNull(); // no pending rows
    expect(alarms.at(-1)).toBe(-1); // rearm CLEARED the physical alarm
    h.sql.close();
  });
});

describe("the audio_cleanup two-stage handoff (P0-2 + P1-1 R23)", () => {
  it("a kind='audio_cleanup' apply returning intent 'delete': the EXECUTING row → 'deletion_pending'; it is NOT in `processed`; the `deletionPending` array carries the { originalEvent, executingEventId, intent } handoff", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    const out = h.state.storage.transactionSync(() =>
      processDueEvents(h.sql, T0, () => ({ kind: "deletion_pending" as const, intent: { intent: "delete", objectKey: "uploads/u1" } })),
    );
    expect(row(tx, "audio-cleanup-u1")!.status).toBe("deletion_pending");
    expect(out.processed).not.toContain("audio-cleanup-u1");
    expect(out.deletionPending).toEqual([
      {
        originalEvent: expect.objectContaining({ id: "audio-cleanup-u1", kind: "audio_cleanup", payload: { uploadId: "u1" } }),
        executingEventId: "audio-cleanup-u1",
        intent: { intent: "delete", objectKey: "uploads/u1" },
      },
    ]);
    h.sql.close();
  });

  it("a SUCCESSFUL cleanup_retry against an audio_cleanup original re-enters Stage 1: the EXECUTING CHILD row is 'deletion_pending' (NOT 'processed'); the ORIGINAL row RETAINS its 'failed' status", () => {
    const { h, tx } = db();
    // The original's pass scheduled the retry (original row = failed):
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'audio-cleanup-u1'",
      T0,
    ).toArray();
    scheduleEvent(tx, {
      id: cleanupRetryEventId("audio-cleanup-u1", 1),
      kind: "cleanup_retry",
      dueMs: T0 + 5_000,
      payload: { eventId: "audio-cleanup-u1" },
      nowMs: T0 + 5_000,
    });
    const out = h.state.storage.transactionSync(() =>
      processDueEvents(h.sql, T0 + 5_000, () => ({ kind: "deletion_pending" as const, intent: { intent: "delete", objectKey: "uploads/u1" } })),
    );
    // Stage-1 states at the end of the SYNC pass:
    const child = row(tx, cleanupRetryEventId("audio-cleanup-u1", 1))!;
    expect(child.status).toBe("deletion_pending");
    const orig = row(tx, "audio-cleanup-u1")!;
    expect(orig.status).toBe("failed"); // the original is resolved ONLY on the post-ack commit
    expect(orig.attempt_count).toBe(1); // the budget is untouched by the sync pass
    // The handoff names the CHILD row (the one in deletion_pending):
    expect(out.deletionPending[0]!.executingEventId).toBe(cleanupRetryEventId("audio-cleanup-u1", 1));
    expect(out.deletionPending[0]!.originalEvent.id).toBe("audio-cleanup-u1");
    expect(out.processed).toEqual([]);
    h.sql.close();
  });

  it("the POST-ACK success transaction resolves BOTH rows in ONE commit: the child → 'processed' + the original → 'processed' with attempt_count=0 + last_error/failed_at_ms cleared (P1-1 R21)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'audio-cleanup-u1'",
      T0,
    ).toArray();
    const childId = cleanupRetryEventId("audio-cleanup-u1", 1);
    scheduleEvent(tx, { id: childId, kind: "cleanup_retry", dueMs: T0 + 5_000, payload: { eventId: "audio-cleanup-u1" }, nowMs: T0 + 5_000 });
    tx.exec("UPDATE scheduled_events SET status = 'deletion_pending' WHERE id = ?", childId).toArray();
    // THE .then transaction (a SECOND sync transaction, ONE commit):
    h.state.storage.transactionSync(() => {
      const ackMs = T0 + 5_000 + 123;
      tx.exec(
        "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ? WHERE id = ?",
        ackMs,
        childId,
      );
      tx.exec(
        "UPDATE scheduled_events SET status = 'processed', processed_at_ms = ?, attempt_count = 0, last_error = NULL, failed_at_ms = NULL WHERE id = ?",
        ackMs,
        "audio-cleanup-u1",
      );
    });
    const child = row(tx, childId)!;
    expect(child.status).toBe("processed");
    expect(child.processed_at_ms).toBe(T0 + 5_000 + 123);
    const orig = row(tx, "audio-cleanup-u1")!;
    expect(orig.status).toBe("processed");
    expect(orig.attempt_count).toBe(0);
    expect(orig.last_error).toBeNull();
    expect(orig.failed_at_ms).toBeNull();
    h.sql.close();
  });
});

describe("recordCleanupFailure — centralized failure accounting (P0-5, R8)", () => {
  it("advances the ORIGINAL row's budget + marks the executing child row terminal + schedules the next retry against the ORIGINAL id (one outer tx, both rows)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    // The first failure already ran: the ORIGINAL row carries attempt_count 1
    // + the scheduled retry-1 child (the state this helper is called from).
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'audio-cleanup-u1'",
      T0,
    ).toArray();
    const childId = cleanupRetryEventId("audio-cleanup-u1", 1);
    scheduleEvent(tx, { id: childId, kind: "cleanup_retry", dueMs: T0 + 5_000, payload: { eventId: "audio-cleanup-u1" }, nowMs: T0 + 5_000 });
    h.state.storage.transactionSync(() => {
      recordCleanupFailure(tx, {
        originalEventId: "audio-cleanup-u1",
        executingEventId: childId,
        error: "storage delete failed",
        nowMs: T0 + 5_000,
        scheduleEvent: (ev) => scheduleEvent(tx, ev),
      });
    });
    // 1. the ORIGINAL row: failed-mark + attempt_count 1 → 2:
    const orig = row(tx, "audio-cleanup-u1")!;
    expect(orig.status).toBe("failed");
    expect(orig.attempt_count).toBe(2);
    expect(orig.last_error).toBe("storage delete failed");
    expect(orig.failed_at_ms).toBe(T0 + 5_000);
    // 2. the EXECUTING child row: terminal, never re-selectable:
    const child = row(tx, childId)!;
    expect(child.status).toBe("failed");
    expect(child.last_error).toBe("storage delete failed");
    // 3. the next retry row against the ORIGINAL id:
    const r2 = row(tx, cleanupRetryEventId("audio-cleanup-u1", 2))!;
    expect(r2.status).toBe("pending");
    expect(r2.due_ms).toBe(T0 + 5_000 + RETRY_BACKOFF_MS[1]);
    h.sql.close();
  });

  // R2's finding (the `recordCleanupFailure` back-to-back double-consume):
  // the contract is ONE increment per `recordCleanupFailure` call. A
  // back-to-back SECOND call for the SAME original event (a double `.catch`
  // from a retried delete) re-increments (the row is already 'failed'; the
  // second call bumps again 2 → 3). This test PINS that per-call behavior.
  // R2's Minor notes it is a LOW-PROBABILITY theoretical double-consume
  // (the `scheduleEvent` `deletion_pending` guard prevents the double
  // EXECUTION of Stage 1 on the current DO path, so a second `.catch` on
  // the same logical failure is not reachable today); no code fix — the
  // per-call invariant is the documented contract.
  it("a back-to-back second failure for the SAME original row re-increments by exactly 1 per call (the per-call budget contract)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    // The original failed once (the state a retry's Stage-1 failure leaves):
    tx.exec(
      "UPDATE scheduled_events SET status = 'failed', failed_at_ms = ?, last_error = 'e1', attempt_count = 1 WHERE id = 'audio-cleanup-u1'",
      T0,
    ).toArray();
    const childId = cleanupRetryEventId("audio-cleanup-u1", 1);
    scheduleEvent(tx, { id: childId, kind: "cleanup_retry", dueMs: T0 + 5_000, payload: { eventId: "audio-cleanup-u1" }, nowMs: T0 + 5_000 });

    // FAILURE 1: the real helper against the retry-1 child (the executing
    // row). This bumps the ORIGINAL 1 → 2 and schedules retry-2.
    h.state.storage.transactionSync(() => {
      recordCleanupFailure(tx, {
        originalEventId: "audio-cleanup-u1",
        executingEventId: childId,
        error: "storage delete failed",
        nowMs: T0 + 5_000,
        scheduleEvent: (ev) => scheduleEvent(tx, ev),
      });
    });
    const after1 = row(tx, "audio-cleanup-u1")!;
    expect(after1.attempt_count).toBe(2);

    // FAILURE 2 (the double-consume scenario): a SECOND back-to-back failure
    // for the SAME original event lands in its own transactionSync. The
    // original is ALREADY 'failed' (failure 1 marked it). The second call
    // re-increments 2 → 3: the per-call contract is exactly ONE increment
    // per `recordCleanupFailure` call — a double `.catch` therefore
    // consumes the budget ONCE PER CALL.
    h.state.storage.transactionSync(() => {
      recordCleanupFailure(tx, {
        originalEventId: "audio-cleanup-u1",
        executingEventId: childId,
        error: "storage delete failed again",
        nowMs: T0 + 10_000,
        scheduleEvent: (ev) => scheduleEvent(tx, ev),
      });
    });
    const after2 = row(tx, "audio-cleanup-u1")!;
    // Pinned: the second call advanced the budget by exactly 1 (2 → 3).
    expect(after2.attempt_count).toBe(3);
    h.sql.close();
  });
});

describe("restart recovery (P0-2)", () => {
  it("a 'deletion_pending' row present at boot is re-queued to 'pending' + due_ms=now by the constructor's reconciliation pass", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    tx.exec("UPDATE scheduled_events SET status = 'deletion_pending' WHERE id = 'audio-cleanup-u1'").toArray();
    // The boot-time pass:
    h.state.storage.transactionSync(() => requeueDeletionPending(tx, T0 + 500));
    const r = row(tx, "audio-cleanup-u1")!;
    expect(r.status).toBe("pending");
    expect(r.due_ms).toBe(T0 + 500);
    expect(r.attempt_count).toBe(0);
    // It is due THE INSTANT the first alarm fires:
    expect(dueEvents(tx, T0 + 500).map((e) => e.id)).toEqual(["audio-cleanup-u1"]);
    h.sql.close();
  });
});

describe("rescheduled (P0-4, R8)", () => {
  it("an apply returning 'rescheduled' keeps the row 'pending' + moves due_ms to the new later time (NOT processed, NOT deletion_pending)", () => {
    const { h, tx } = db();
    scheduleEvent(tx, { id: "audio-cleanup-u1", kind: "audio_cleanup", dueMs: T0, payload: { uploadId: "u1" }, nowMs: T0 });
    const out = h.state.storage.transactionSync(() =>
      processDueEvents(h.sql, T0, () => ({ kind: "rescheduled" as const, dueMs: T0 + 20_000 })),
    );
    const r = row(tx, "audio-cleanup-u1")!;
    expect(r.status).toBe("pending");
    expect(r.due_ms).toBe(T0 + 20_000);
    // The row is NOT processed — it MUST NOT appear in `processed` (it is
    // re-selected by the next dueEvents pass at the new due_ms):
    expect(out.processed).toEqual([]);
    expect(out.deletionPending).toEqual([]);
    // nextDueMs recomputes from the updated row (the alarm input):
    expect(nextDueMs(tx)).toBe(T0 + 20_000);
    h.sql.close();
  });
});

describe("nextDueMs + rearm (P1-1 R35 — nextDueMs is the SOLE alarm input)", () => {
  it("nextDueMs is null with no pending rows, else the earliest pending due_ms", () => {
    const { h, tx } = db();
    expect(nextDueMs(tx)).toBeNull();
    scheduleEvent(tx, { id: "e2", kind: "state", dueMs: T0 + 20, payload: {}, nowMs: T0 });
    scheduleEvent(tx, { id: "e1", kind: "state", dueMs: T0 + 10, payload: {}, nowMs: T0 });
    expect(nextDueMs(tx)).toBe(T0 + 10);
    h.sql.close();
  });

  it("P1-1 R35 regression: a stale legacy room.next_alarm_ms does NOT re-arm the physical alarm — rearm() feeds it ONLY from nextDueMs (null → deleteAlarm)", () => {
    const { h, tx } = db();
    // A migrated W4 room row: the legacy column STILL holds the old
    // deadline — it must not be read.
    const room = tx.exec<{ code: string; next_alarm_ms: number | null }>("SELECT code, next_alarm_ms FROM room WHERE code = '234567'").one();
    expect(room.next_alarm_ms).toBeNull();
    tx.exec("UPDATE room SET next_alarm_ms = ?, next_alarm_kind = 'sync_start' WHERE code = '234567'", T0 + 4_000).toArray();
    const alarms: number[] = [];
    const storage = {
      setAlarm: (t: number) => {
        alarms.push(t);
      },
      deleteAlarm: () => {
        alarms.push(-1);
      },
    };
    // The migrated event row + its processing:
    scheduleEvent(tx, { id: "state-1", kind: "state", dueMs: T0 + 4_000, payload: {}, nowMs: T0 });
    // (1) armed to the pending row's due_ms:
    expect(rearmFromDueEvents(storage, { ...room, next_alarm_ms: T0 + 4_000 } as never, tx)).toBe(T0 + 4_000);
    expect(alarms).toEqual([T0 + 4_000]);
    h.state.storage.transactionSync(() => {
      processDueEvents(h.sql, T0 + 4_000, () => ({ kind: "applied" as const }));
    });
    // (2) post-commit rearm: no pending rows → CLEARED — even though the
    // legacy room.next_alarm_ms still says T0 + 4_000:
    const roomStale = tx.exec<{ code: string; next_alarm_ms: number | null }>("SELECT code, next_alarm_ms FROM room WHERE code = '234567'").one();
    expect(roomStale.next_alarm_ms).toBe(T0 + 4_000); // the legacy column is stale
    expect(rearmFromDueEvents(storage, roomStale as never, tx)).toBeNull();
    expect(alarms).toEqual([T0 + 4_000, -1]);
    h.sql.close();
  });
});
