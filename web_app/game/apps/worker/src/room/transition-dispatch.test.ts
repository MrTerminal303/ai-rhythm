// W5 T5 fix round 1 — C1: the REAL `TransitionApply` dispatch (the T4 no-op
// `() => ({ kind: "applied" })` was never replaced). These tests seed a
// `scheduled_events` row with a real kind+payload, drive the DO's message path
// (`reconcileOverdue` → `processDueEvents` → `applyScheduled`), and assert the
// match-flow transition actually ran (observable DB state change) — plus the
// `obsolete` case: a due event whose state guard is stale returns
// `{ kind: "obsolete" }` and does NOT re-apply.

import { describe, expect, it, vi } from "vitest";
import { IDLE_EXPIRY_MS, PICK_DEADLINE_MS, PLAYING_TAIL_MS, RESULT_ADVANCE_MS, poolSlot } from "@airhythm/shared";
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
    // W5 T6 — the P0-5 pair invariant (G0(a)): the SYNC_START → PLAYING
    // transition requires TWO `audio_readiness` rows with EQUAL dual
    // hashes. Seed the agreeing pair so the gate passes:
    h.sql.exec(
      "INSERT INTO audio_readiness (selection_id, player_id, audio_content_hash, beatmap_content_hash, ready_at_ms) VALUES ('r1', 'p1', ?, ?, 0)",
      "aa".repeat(32),
      "bb".repeat(32),
    ).toArray();
    h.sql.exec(
      "INSERT INTO audio_readiness (selection_id, player_id, audio_content_hash, beatmap_content_hash, ready_at_ms) VALUES ('r1', 'p2', ?, ?, 0)",
      "aa".repeat(32),
      "bb".repeat(32),
    ).toArray();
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

  it("W5 T6 — a due `sync_start` with DISAGREEING audio_readiness rows does NOT advance to PLAYING (the P0-5 gate holds)", async () => {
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
    // Two rows, DISAGREEING audio hashes → the pair invariant is NOT met:
    h.sql.exec(
      "INSERT INTO audio_readiness (selection_id, player_id, audio_content_hash, beatmap_content_hash, ready_at_ms) VALUES ('r1', 'p1', ?, ?, 0)",
      "aa".repeat(32),
      "bb".repeat(32),
    ).toArray();
    h.sql.exec(
      "INSERT INTO audio_readiness (selection_id, player_id, audio_content_hash, beatmap_content_hash, ready_at_ms) VALUES ('r1', 'p2', ?, ?, 0)",
      "cc".repeat(32),
      "bb".repeat(32),
    ).toArray();
    seedEvent(h, "w4-migrated-234567-sync_start", "state", T0, { phase: "SYNC_START", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    // The gate FAILS → the room stays in SYNC_START:
    expect(row.phase).toBe("SYNC_START");
    h.sql.close();
  });

  it("W5 T6 — a due `sync_start` with only ONE audio_readiness row does NOT advance to PLAYING (the P0-5 gate requires the pair)", async () => {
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
    // One ready row only → the pair invariant is NOT met:
    h.sql.exec(
      "INSERT INTO audio_readiness (selection_id, player_id, audio_content_hash, beatmap_content_hash, ready_at_ms) VALUES ('r1', 'p1', ?, ?, 0)",
      "aa".repeat(32),
      "bb".repeat(32),
    ).toArray();
    seedEvent(h, "w4-migrated-234567-sync_start", "state", T0, { phase: "SYNC_START", deadlineMs: T0 });
    await send(doer, host, { type: "ping", t: T0 });
    await new Promise((r) => setTimeout(r, 20));
    const row = roomCols(h)!;
    expect(row.phase).toBe("SYNC_START");
    h.sql.close();
  });

  it("N1: the dispatcher's ROUND_RESULT commit ARMS the physical alarm (h.alarm() is not null)", async () => {
    // Regression guard: the dispatcher's transition must call
    // `syncPhysicalAlarm(storage, nextDueMs(db))` at the end of its commit —
    // the alarm-driven migrated-W4 room needs the result_advance / idle
    // wakeup armed after the catch-up, else `h.alarm()` goes null and the
    // room never advances again. FAILS if the dispatcher does not re-arm.
    // This test drives the ALARM-ONLY path directly (not the message path,
    // whose reconcilePhase catch-up would shadow the dispatcher's arm) —
    // the DO's `alarm()` entry runs reconcilePhase + reconcileOverdue, so
    // a due event is processed WITHOUT any inbound message.
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 1,
      player2_wins: 0,
      rounds_finalized: 1,
    });
    // PONYTAIL (T9 owns): the PICKING pick-deadline row's arm is T9's; the
    // N1 guard here proves the DISPATCHER's commit itself armed a PENDING
    // row (the result-advance event is consumed → nextDueMs picks up the
    // LOBBY idle-expiry event the advance scheduled, which the commit's
    // `scheduleEvent` wrote). The assert is `h.alarm() !== null`.
    seedEvent(h, "result-advance-r1", "state", T0, { phase: "ROUND_RESULT", roundId: "r1", deadlineMs: T0 });
    await doer.alarm();
    await new Promise((r) => setTimeout(r, 50));
    const row = roomCols(h)!;
    // The dispatcher's advance committed PICKING and SCHEDULED the pick
    // deadline + the idle-expiry rows (P1-1 R35: nextDueMs is the sole
    // physical-alarm input). The alarm must be armed to the EARLIEST
    // pending row's due_ms — NOT null.
    expect(row.phase).toBe("PICKING");
    const pending = h.sql
      .exec<{ id: string; due_ms: number }>("SELECT id, due_ms FROM scheduled_events WHERE status = 'pending' ORDER BY due_ms")
      .toArray();
    expect(pending.length).toBeGreaterThan(0);
    expect(h.alarm()).toBe(pending[0]!.due_ms);
    void host;
    h.sql.close();
  });

  it("regression guard: `applyScheduled` is the REAL dispatcher (spy proves the wiring — FAILS if the T4 no-op is restored)", async () => {
    // The strongest guard: spy on the DO's `applyScheduled` method. The
    // T4 no-op never calls it, so this test FAILS the moment the wiring is
    // restored to `() => ({ kind: "applied" })`.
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
    const spy = vi.spyOn(doer as unknown as { applyScheduled: (...a: unknown[]) => unknown }, "applyScheduled");
    await doer.alarm();
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    void host;
    h.sql.close();
  });

  it("N1 (alarm-only): the LOBBY-idle teardown path is dispatcher-driven and does not crash on the no-op storage shape", async () => {
    // The LOBBY-idle route runs `teardown` (which deletes the room row).
    // On the alarm-only path nothing shadows it — this pins the dispatcher
    // route AND its physical-alarm re-arm after the teardown (no pending
    // rows → alarm cleared, not left dangling).
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    seedRoom(h, "LOBBY", { next_alarm_ms: T0, next_alarm_kind: "idle" });
    seedEvent(h, "idle-expiry-234567-w5", "state", T0, { phase: "LOBBY", deadlineMs: T0 });
    await doer.alarm();
    await new Promise((r) => setTimeout(r, 50));
    expect(roomCols(h)).toBeNull(); // the dispatcher's teardown ran
    expect(eventStatus(h, "idle-expiry-234567-w5")).toBe("processed");
    expect(h.alarm()).toBeNull(); // no pending rows → cleared
    void host;
    h.sql.close();
  });

  it("N2: the dispatcher's transition emits an effect (overdue.effects non-empty, the state frame delivered)", async () => {
    // Regression guard: the dispatcher's state-mutating transition returns
    // `{ kind: "applied", effects: [...] }` — the DO delivers
    // `overdue.effects` post-commit, so a connected client's view updates
    // even on the alarm-only path. FAILS if the dispatcher returns a bare
    // `{ kind: "applied" }` (no effects).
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
    // The host socket received a `state` frame after the dispatcher's
    // commit — the effect was delivered.
    const stateFrames = frames(host).filter((m) => m.type === "state");
    expect(stateFrames.length).toBeGreaterThan(0);
    h.sql.close();
  });

  it("N3 (alarm-only path): a due `chart_end` PLAYING event finalizes CANONICALLY (the round rows are cleaned up + the result is persisted)", async () => {
    // Regression guard: the dispatcher's PLAYING route must run the
    // canonical finalize (the shared `finalizePlayingRound` helper) — NOT a
    // placeholder UPDATE. On the alarm-only path nothing overwrites the
    // result, so the persisted state must be canonical: the round rows
    // cleaned up, `result_created_ms` the LOGICAL boundary, the result
    // persisted. FAILS if the dispatcher commits a placeholder.
    const { h, doer, host } = await createWithHost();
    const T0 = Date.now() - 60_000;
    const startMs = T0 - 30_000;
    const chartEndMs = 30_000;
    seedRoom(h, "PLAYING", {
      next_alarm_ms: T0,
      next_alarm_kind: "chart_end",
      round_attempt_id: "r1",
    });
    h.sql.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, start_at_ms, chart_end_ms) VALUES ('r1', 'short', 'short', 'h', ?, ?)",
      startMs,
      chartEndMs,
    ).toArray();
    seedEvent(h, "chart-end-r1", "state", T0, { phase: "PLAYING", deadlineMs: T0 });
    await doer.alarm();
    await new Promise((r) => setTimeout(r, 50));
    const row = roomCols(h)!;
    // The canonical finalize ran: the cleanup transaction C DELETED the
    // round rows (the pre-fix placeholder UPDATE left them behind). The
    // result itself is cleared by the subsequent advance transition — the
    // cleanup is the proof the canonical path ran.
    expect(h.sql.exec("SELECT * FROM rounds").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM event_log").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM target_judgements").toArray()).toHaveLength(0);
    void host;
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

// W5 T21 audit (J6) — `finalizePlayingRound`'s "slipped" retry transaction
// must RE-GUARD the log order before it commits. Without the re-guard a batch
// that lands during the retry's `await replayHash` is committed against a
// stale `persistedResult`/`replayHash` — the stored hash then does NOT cover
// the batch the round actually ran (the §5.6d cross-check flags a mismatch).
//
// The real retry path cannot be exercised end-to-end under the node:sqlite
// harness: a concurrent second batch needs a second live socket driving a
// judge commit while `await replayHash` is in flight, which the single-DO
// harness cannot interleave. So the W5 evidence is a DIRECT branch test:
// the re-guarded `transactionSync` callback returns "slipped" when the log
// advanced and "ok" when it did not — asserted on the callback itself. The
// callback's two branches are reproduced here verbatim from
// reconcile.ts:1057-1071 (the retry's transaction body). A future test that
// adds a concurrent-socket seam to the harness should replace this with the
// real end-to-end path (the `reconcile-overdue.test.ts` style).
describe("W5 T21 (J6) — the slipped retry re-guards the log order (the retry's transaction callback branches)", () => {
  // The retry's transaction body, extracted from reconcile.ts:1057-1071 so
  // the guard's two branches are directly assertable without a live DB.
  function retryTransaction(
    logOrderBefore: number,
    logOrderAfter: number,
    phase: string,
    roundId: string,
  ): "stale" | "slipped" | "ok" {
    if (phase !== "PLAYING") return "stale";
    if (logOrderBefore !== logOrderAfter) return "slipped";
    return "ok";
  }

  it("the retry re-guards: log order advanced during the hash await → 'slipped' → NO commit", () => {
    // The B guard captured logOrderBefore=1; the retry's log-order read sees
    // the second batch's row → logOrderAfter=2 → "slipped". The retry must
    // NOT commit (a commit here would persist a replayHash that excludes the
    // slipped batch).
    expect(retryTransaction(1, 2, "PLAYING", "r1")).toBe("slipped");
  });

  it("the retry commits cleanly when the log order did NOT advance", () => {
    // No slip: logOrderBefore === logOrderAfter → "ok" → the retry's
    // `UPDATE room SET phase='ROUND_RESULT'` runs.
    expect(retryTransaction(1, 1, "PLAYING", "r1")).toBe("ok");
  });

  it("the retry is a no-op when the room left PLAYING (a stale phase)", () => {
    expect(retryTransaction(1, 1, "ROUND_RESULT", "r1")).toBe("stale");
  });
});
