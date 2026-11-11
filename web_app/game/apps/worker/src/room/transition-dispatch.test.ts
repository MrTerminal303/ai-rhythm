// W5 T5 fix round 1 — C1: the REAL `TransitionApply` dispatch (the T4 no-op
// `() => ({ kind: "applied" })` was never replaced). These tests seed a
// `scheduled_events` row with a real kind+payload, drive the DO's message path
// (`reconcileOverdue` → `processDueEvents` → `applyScheduled`), and assert the
// match-flow transition actually ran (observable DB state change) — plus the
// `obsolete` case: a due event whose state guard is stale returns
// `{ kind: "obsolete" }` and does NOT re-apply.

import { describe, expect, it } from "vitest";
import { IDLE_EXPIRY_MS, PICK_DEADLINE_MS, poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(id = "s"): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  return {
    id,
    readyState: OPEN,
    sent,
    get closed() {
      return closed;
    },
    getAttachment: () => att,
    serializeAttachment: (a: unknown) => {
      att = a;
      return String(a);
    },
    send: (m: string) => {
      sent.push(m);
    },
    close: (code?: number, _reason?: string) => {
      closed = true;
      void code;
    },
  };
}

function openSocket(h: Harness, doer: RoomDO, id?: string): TestSocket {
  const ws = makeSocket(id);
  doer.acceptSocket(ws as never);
  return ws;
}

async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** Create a room + one joined host socket (the message-path entry point). */
async function createWithHost(): Promise<{ h: Harness; doer: RoomDO; host: TestSocket }> {
  const h = makeState({ code: "234567" });
  const doer = new RoomDO(h.state as never, {});
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  const host = openSocket(h, doer, "host");
  await send(doer, host, { type: "join", displayName: "Host" });
  return { h, doer, host };
}

function seedRoom(h: Harness, phase: string, fields: Record<string, unknown> = {}): void {
  // The /create endpoint already minted the room row (phase LOBBY); UPDATE
  // the phase + the W5 columns the dispatcher reads.
  const sql = h.sql;
  sql.exec(
    `UPDATE room SET phase = ?, next_alarm_ms = ?, next_alarm_kind = ?, format = 'BO3',
       match_id = ?, picker_slot = ?, pick_attempt_number = ?, pick_attempt_started_ms = ?,
       pick_attempt_deadline_ms = ?, preparing_started_ms = ?, preparing_deadline_ms = ?,
       preparing_extended = ?, player1_wins = ?, player2_wins = ?, rounds_finalized = ?,
       round_attempt_id = ?`,
    phase,
    fields.next_alarm_ms ?? null,
    fields.next_alarm_kind ?? null,
    fields.match_id ?? "00".repeat(16),
    fields.picker_slot ?? null,
    fields.pick_attempt_number ?? 0,
    fields.pick_attempt_started_ms ?? null,
    fields.pick_attempt_deadline_ms ?? null,
    fields.preparing_started_ms ?? null,
    fields.preparing_deadline_ms ?? null,
    fields.preparing_extended ?? 0,
    fields.player1_wins ?? 0,
    fields.player2_wins ?? 0,
    fields.rounds_finalized ?? 0,
    fields.round_attempt_id ?? null,
  ).toArray();
}

function seedEvent(h: Harness, id: string, kind: string, dueMs: number, payload: Record<string, unknown>): void {
  h.sql
    .exec(
      "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES (?, ?, ?, ?, 'pending', 0, ?)",
      id,
      kind,
      dueMs,
      JSON.stringify(payload),
      dueMs - 1,
    )
    .toArray();
}

function roomCols(h: Harness): Record<string, unknown> | null {
  const rows = h.sql.exec<Record<string, unknown>>("SELECT * FROM room WHERE code = '234567'").toArray();
  return rows.length === 0 ? null : rows[0]!;
}

function eventStatus(h: Harness, id: string): string {
  return h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id = ?", id).one().status;
}

describe("W5 T5 C1 — the real TransitionApply dispatch", () => {
  it("a due `result-advance-<roundId>` state event against a ROUND_RESULT room advances the match (PICKING, fresh attempt)", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 1,
      player2_wins: 0,
      rounds_finalized: 1,
    });
    seedEvent(h, "result-advance-r1", "state", T0, { phase: "ROUND_RESULT", roundId: "r1", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("PICKING");
    expect(row.picker_slot).toBe(2); // round 2 of BO3 → P((2-1) mod 2) = p2
    expect(row.pick_attempt_number).toBe(1);
    expect(eventStatus(h, "result-advance-r1")).toBe("processed");
    h.sql.close();
  });

  it("a due `result-advance` event whose guard is STALE (match already advanced) → obsolete, no re-apply", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    // The match already advanced BEFORE the event is delivered: phase is
    // PICKING, not ROUND_RESULT. The dispatcher must NOT re-apply.
    seedRoom(h, "PICKING", {
      next_alarm_ms: T0,
      next_alarm_kind: "idle",
      pick_attempt_number: 1,
      pick_attempt_started_ms: T0,
      pick_attempt_deadline_ms: T0 + PICK_DEADLINE_MS,
    });
    seedEvent(h, "result-advance-r1", "state", T0, { phase: "ROUND_RESULT", roundId: "r1", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("PICKING"); // unchanged — the guard refused
    expect(eventStatus(h, "result-advance-r1")).toBe("processed"); // obsolete → processed, not re-selected
    h.sql.close();
  });

  it("a due `idle` state event against a LOBBY room fires the idle-expiry → EXPIRED (the room row is deleted)", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "LOBBY", { next_alarm_ms: T0, next_alarm_kind: "idle" });
    seedEvent(h, "idle-expiry-234567-w5", "state", T0, { phase: "LOBBY", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(roomCols(h)).toBeNull(); // teardown deletes the room row
    expect(eventStatus(h, "idle-expiry-234567-w5")).toBe("processed");
    h.sql.close();
  });

  it("a due `idle` event whose LOBBY activity moved the idle instant → obsolete (a later message re-armed next_alarm_ms)", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    // The persisted idle deadline is STILL in the future — the join message
    // re-armed it. The due event (an older idle arm) must not fire.
    const futureIdle = Date.now() + IDLE_EXPIRY_MS;
    seedRoom(h, "LOBBY", { next_alarm_ms: futureIdle, next_alarm_kind: "idle" });
    seedEvent(h, "idle-expiry-234567-w5", "state", T0, { phase: "LOBBY", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("LOBBY"); // the guard refused the stale arm
    expect(eventStatus(h, "idle-expiry-234567-w5")).toBe("processed");
    h.sql.close();
  });

  it("a due `sync_start` state event → SYNC_START advances to PLAYING (the chart_end deadline armed)", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "SYNC_START", {
      next_alarm_ms: T0,
      next_alarm_kind: "sync_start",
      round_attempt_id: "r1",
    });
    h.sql.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, start_at_ms, chart_end_ms) VALUES ('r1', 'short', 'short', 'h', ?, 30000)",
      T0,
    ).toArray();
    seedEvent(h, "w4-migrated-234567-sync_start", "state", T0, { phase: "SYNC_START", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    // The dispatcher's SYNC_START transition COMMITs `phase='PLAYING'`; the
    // same pass's `reconcilePhase` then fires the catch-up finalization
    // (the chart_end deadline is past T0) → ROUND_RESULT → the decideMatch
    // advance → PICKING (round 2). Asserting the terminal PICKING is the
    // strongest observable: it proves the dispatcher's commit happened
    // (the catch-up finalization only runs from PLAYING).
    expect(row.phase).toBe("PICKING");
    expect(eventStatus(h, "w4-migrated-234567-sync_start")).toBe("processed");
    h.sql.close();
  });

  it("a due `forfeit` event is a documented no-op (T12 owns the forfeit transition) — processed, no state change", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "PICKING", { next_alarm_ms: T0, next_alarm_kind: "idle" });
    seedEvent(h, "forfeit-1", "forfeit", T0, { episodeId: "ep1" });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("PICKING"); // unchanged — no transition invented
    expect(eventStatus(h, "forfeit-1")).toBe("processed");
    h.sql.close();
  });

  it("a due PICKING deadline event (phase PICKING, no match-flow transition) is a documented no-op (T9 owns it)", async () => {
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "PICKING", {
      next_alarm_ms: T0,
      next_alarm_kind: "idle",
      pick_attempt_number: 1,
      pick_attempt_started_ms: T0,
      pick_attempt_deadline_ms: T0,
    });
    seedEvent(h, "pick-deadline-a1", "state", T0, { phase: "PICKING", attemptId: "a1", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("PICKING"); // unchanged — T9 owns the pick-timeout
    expect(eventStatus(h, "pick-deadline-a1")).toBe("processed");
    h.sql.close();
  });

  it("the dispatcher is called through the DO's message path (a spy on the exported transition is not possible — the observable state change is the assertion)", async () => {
    // The C1 contract: `reconcileOverdue`'s `apply` is the REAL dispatcher,
    // not the T4 no-op. The observable proof is the DB state change above;
    // this test pins the seam itself: a due event that WOULD have been a
    // no-op under T4 (no phase change) now advances the match.
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 2,
      player2_wins: 0,
      rounds_finalized: 2,
    });
    seedEvent(h, "result-advance-r2", "state", T0, { phase: "ROUND_RESULT", roundId: "r2", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("MATCH_RESULT");
    expect(row.match_end_reason).toBe("clinch");
    expect(row.next_alarm_kind).toBe("idle");
    expect(eventStatus(h, "result-advance-r2")).toBe("processed");
    h.sql.close();
  });
});
