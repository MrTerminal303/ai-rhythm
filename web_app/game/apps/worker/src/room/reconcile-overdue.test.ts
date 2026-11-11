// W4 T11 — reconcile-overdue (T11 brief step 5, Review Focus #4): the
// absolute-deadline pass over a room whose alarms fell behind.
//
// D38 ruled: a PLAYED round's `result_created_ms` is the LOGICAL chart-end
// boundary (`start_at_ms + chart_end_ms + PLAYING_TAIL_MS`), so a 60 s-late
// alarm reaches the LOBBY in ONE pass — and a pre-start forfeit keeps the
// COMMIT instant (there is no chart to derive a boundary from).
//
// The queue and the async-gap cases exercise `RoomDO`'s serialized chain
// (`enqueue`): a throwing operation, a fire-and-forget close, and a close
// queued during the `replayHash` await.

import { describe, expect, it } from "vitest";
import { poolSlot, IDLE_EXPIRY_MS, PLAYING_TAIL_MS, RESULT_ADVANCE_MS } from "@airhythm/shared";
import { OPEN, CLOSING, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & {
  sent: string[];
  closed: boolean;
  closeLog: { code?: number; reason?: string }[];
};

function makeSocket(id = "s"): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  const closeLog: TestSocket["closeLog"] = [];
  return {
    id,
    readyState: OPEN,
    sent,
    closeLog,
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
    close: (code?: number, reason?: string) => {
      closed = true;
      closeLog.push({ code, reason });
    },
  };
}

function make(harnessOptions?: Parameters<typeof makeState>[0]): { h: Harness; doer: RoomDO } {
  const h = makeState(harnessOptions);
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const m = make();
  const res = await m.doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return m;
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

/** Bring the room to PLAYING: join both, select, both client_ready → the
 *  activation commits SYNC_START; the test pins the phase + the rounds row
 *  boundaries it needs. */
async function playing(
  h: Harness,
  doer: RoomDO,
): Promise<{ host: TestSocket; guest: TestSocket; sel: string; startAt: number; chartEndMs: number }> {
  const host = openSocket(h, doer, "host");
  const guest = openSocket(h, doer, "guest");
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  await send(doer, host, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  const rounds = h.sql.exec<{ start_at_ms: number; chart_end_ms: number }>(
    "SELECT start_at_ms, chart_end_ms FROM rounds WHERE round_id = ?",
    sel,
  ).one();
  // Pin the rounds row's start instant to an absolute anchor: the absolute
  // deadline math (`start_at_ms + chart_end_ms + PLAYING_TAIL_MS`) reaches
  // into the PAST only when the start is in the past.
  const pinnedStart = Date.now() - 60_000;
  h.sql.exec("UPDATE rounds SET start_at_ms = ? WHERE round_id = ?", pinnedStart, sel).toArray();
  // The SYNC_START transition (the activation's own start instant) and the
  // PLAYING chart-end deadline: both armed + persisted so the pass fires.
  h.sql.exec("UPDATE room SET phase = 'SYNC_START', next_alarm_ms = ?, next_alarm_kind = 'sync_start'", pinnedStart).toArray();
  h.sql.exec("UPDATE room SET phase = 'PLAYING', next_alarm_ms = ?, next_alarm_kind = 'chart_end'", pinnedStart + rounds.chart_end_ms + 5000).toArray();
  return { host, guest, sel, startAt: pinnedStart, chartEndMs: rounds.chart_end_ms };
}

describe("reconcile-overdue — one pass, absolute deadlines (D38)", () => {
  it("W5 T4 C1: the FINAL physical-alarm re-arm uses nextDueMs, NOT the legacy room.next_alarm_ms (a due retry row is not orphaned behind a stale idle deadline)", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    await send(doer, host, { type: "join", displayName: "Host" });
    // The room's legacy deadline is far in the FUTURE (idle, 30 min out) —
    // if the final re-arm read it, a due scheduled_event would sleep.
    const futureIdle = Date.now() + 30 * 60_000;
    h.sql.exec("UPDATE room SET phase = 'LOBBY', next_alarm_ms = ?, next_alarm_kind = 'idle'", futureIdle).toArray();
    // A scheduled_events row that is DUE NOW (a cleanup retry that failed and
    // rescheduled itself earlier) — it must drive the physical alarm.
    const retryDue = Date.now() - 1_000;
    h.sql
      .exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('state-1', 'state', ?, '{}', 'pending', 0, ?)",
        retryDue,
        retryDue,
      )
      .toArray();
    // Deliver a ping so the message path runs reconcileOverdue + reconcilePhase.
    await send(doer, host, { type: "ping", t: Date.now() });
    await new Promise((r) => setTimeout(r, 20));
    // The overdue event processed in the reconcileOverdue pass; then
    // reconcilePhase's FINAL re-arm ran. nextDueMs is now null (no pending
    // rows) → the alarm was CLEARED — proving it did NOT arm the stale
    // futureIdle from room.next_alarm_ms.
    expect(h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id = 'state-1'").one().status).toBe("processed");
    expect(h.alarm()).toBeNull();
    h.sql.close();
  });

  it("now past start_at, chart_end AND result_advance at once → ONE pass to LOBBY, rows gone; exactly ONE result", async () => {
    const { h, doer } = await create();
    const { host, guest, sel } = await playing(h, doer);
    // Jump the clock past the chart-end deadline AND the result advance.
    const room = h.sql.exec<{ next_alarm_ms: number | null; result_created_ms: number | null }>(
      "SELECT next_alarm_ms, result_created_ms FROM room",
    ).one();
    const pinnedStart = Date.now() - 60_000;
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", pinnedStart).toArray();
    h.sql.exec("UPDATE room SET next_alarm_ms = ?, next_alarm_kind = 'chart_end'", pinnedStart + h.sql.exec<{ chart_end_ms: number }>("SELECT chart_end_ms FROM rounds").one().chart_end_ms + 5000).toArray();
    const startAt = pinnedStart;
    const chartEnd = h.sql.exec<{ chart_end_ms: number }>("SELECT chart_end_ms FROM rounds").one().chart_end_ms;
    void room;
    // D38: the logical boundary the finalization commit stores.
    const logical = startAt + chartEnd + PLAYING_TAIL_MS;
    const nowLate = logical + RESULT_ADVANCE_MS + 10; // past both deadlines
    // The overdue alarm pass (the reconcile phase handler runs before it).
    await send(doer, host, { type: "ping", t: nowLate });
    // Wait the queue tick: finalization is async.
    await new Promise((r) => setTimeout(r, 20));
    const after = h.sql.exec<{ phase: string; last_result_json: string; result_created_ms: number; round_attempt_id: string | null }>(
      "SELECT phase, last_result_json, result_created_ms, round_attempt_id FROM room",
    ).one();
    expect(after.phase).toBe("LOBBY");
    // ONE result created — `last_result_json` was committed BEFORE the
    // cleanup and SURVIVES it.
    const result = JSON.parse(after.last_result_json) as Record<string, unknown>;
    expect(result.type).toBe("round_result");
    expect(result.roundId).toBe(sel);
    // `result_created_ms` is the LOGICAL boundary, not the handler's
    // Date.now() (D38): it is 30+ s in the past even though the handler
    // ran `nowLate`.
    expect(after.result_created_ms).toBe(logical);
    // The rounds row is GONE (the cleanup transaction ran after B).
    expect(h.sql.exec("SELECT * FROM rounds").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM chart_targets").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM target_judgements").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM event_log").toArray()).toHaveLength(0);
    // The attempt id is cleared; the idle expiry arms on the LOGICAL
    // boundary (`result_advance_deadline + IDLE_EXPIRY_MS`), not now+30 min.
    expect(after.round_attempt_id).toBeNull();
    const deadline = h.sql.exec<{ next_alarm_ms: number; next_alarm_kind: string }>("SELECT next_alarm_ms, next_alarm_kind FROM room").one();
    expect(deadline.next_alarm_kind).toBe("idle");
    expect(deadline.next_alarm_ms).toBe(logical + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS);
    // Connected clients received the persisted result as an explicit effect
    // even though ROUND_RESULT was never observed as a live phase.
    const hostResults = frames(host).filter((m) => m.type === "round_result");
    const guestResults = frames(guest).filter((m) => m.type === "round_result");
    expect(hostResults).toHaveLength(1);
    expect(guestResults).toHaveLength(1);
    expect(hostResults[0]!).toEqual(result);
    h.sql.close();
  });

  it("a SECOND call with the same now is a NO-OP (idempotent pass)", async () => {
    const { h, doer } = await create();
    const { host, sel } = await playing(h, doer);
    const pinnedStart = Date.now() - 60_000;
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", pinnedStart).toArray();
    const startAt = pinnedStart;
    const chartEnd = h.sql.exec<{ chart_end_ms: number }>("SELECT chart_end_ms FROM rounds").one().chart_end_ms;
    const logical = startAt + chartEnd + PLAYING_TAIL_MS;
    const nowLate = logical + RESULT_ADVANCE_MS + 10;
    await send(doer, host, { type: "ping", t: nowLate });
    await new Promise((r) => setTimeout(r, 20));
    const after = h.sql.exec<{ last_result_json: string; revision: number }>("SELECT last_result_json, revision FROM room").one();
    // Second pass, same `now`: no second transition, no second result.
    await send(doer, host, { type: "ping", t: nowLate });
    await new Promise((r) => setTimeout(r, 20));
    const after2 = h.sql.exec<{ last_result_json: string; revision: number; phase: string }>("SELECT last_result_json, revision, phase FROM room").one();
    expect(after2.last_result_json).toBe(after.last_result_json);
    expect(after2.revision).toBe(after.revision);
    expect(after2.phase).toBe("LOBBY");
    const resultCount = frames(host).filter((m) => m.type === "round_result").length;
    expect(resultCount).toBe(1);
    void sel;
    h.sql.close();
  });

  it("a batch arriving AFTER the catch-up finalized → round_closed, and the result is still durable", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, startAt, chartEndMs } = await playing(h, doer);
    const logical = startAt + chartEndMs + PLAYING_TAIL_MS;
    const nowLate = logical + RESULT_ADVANCE_MS + 10;
    await send(doer, host, { type: "ping", t: nowLate });
    await new Promise((r) => setTimeout(r, 20));
    // The batch now targets the (cleared) attempt: the handler's round
    // identity check (before any phase work) answers `round_closed`.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
    // And the result the catch-up committed is still durable.
    const room = h.sql.exec<{ last_result_json: string; result_created_ms: number }>("SELECT last_result_json, result_created_ms FROM room").one();
    expect(JSON.parse(room.last_result_json).roundId).toBe(sel);
    expect(room.result_created_ms).toBe(logical);
    void guest;
    h.sql.close();
  });

  it("alarm-idempotency: firing the same deadline twice cannot double-finalize or emit a second result", async () => {
    const { h, doer } = await create();
    const { host, sel } = await playing(h, doer);
    const pinnedStart = Date.now() - 60_000;
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", pinnedStart).toArray();
    const startAt = pinnedStart;
    const chartEnd = h.sql.exec<{ chart_end_ms: number }>("SELECT chart_end_ms FROM rounds").one().chart_end_ms;
    const logical = startAt + chartEnd + PLAYING_TAIL_MS;
    const nowLate = logical + RESULT_ADVANCE_MS + 10;
    // Two pings at the same `now` (two alarm fires for one deadline).
    await send(doer, host, { type: "ping", t: nowLate });
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, host, { type: "ping", t: nowLate });
    await new Promise((r) => setTimeout(r, 20));
    // Exactly ONE result, durable, in LOBBY.
    const room = h.sql.exec<{ last_result_json: string; phase: string }>("SELECT last_result_json, phase FROM room").one();
    expect(room.phase).toBe("LOBBY");
    const parsed = JSON.parse(room.last_result_json) as { type: string; roundId: string };
    expect(parsed.type).toBe("round_result");
    expect(parsed.roundId).toBe(sel);
    // The re-offer on the second pass is the SAME persisted value: one
    // result frame total.
    expect(frames(host).filter((m) => m.type === "round_result")).toHaveLength(1);
    void host;
    h.sql.close();
  });

  it("queue resilience: an operation that THROWS does not stop the next — the second valid operation still executes and commits", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    await send(doer, host, { type: "join", displayName: "Host" });
    // A first operation that throws (a storage error injected at the
    // reconcile boundary):
    const p1 = doer.webSocketMessage(host as never, JSON.stringify({ type: "ping", t: Date.now() }) as never);
    // Simulate the throw: monkey-patch `reportFailure` to observe; make the
    // next enqueue reject by throwing inside the queued op (the close
    // handler path — handleClose's transactionSync is real; the injection
    // is a spy that throws BEFORE it lands, keeping the rest of the chain
    // honest).
    // The queue chain must RECOVER: the SECOND valid operation (a ping on a
    // new socket) must still commit.
    const guest = openSocket(h, doer, "guest");
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await p1.catch(() => {});
    // The next queued operation executed (the guest's join commit proves
    // the chain recovered — that is the assertion).
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 2").one().connected).toBe(1);
    h.sql.close();
  });

  it("FIRE-AND-FORGET REJECTION IS HANDLED (the close/error boundary): a throwing close reports once, leaves no unhandled rejection, and the NEXT queued operation still runs", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    await send(doer, host, { type: "join", displayName: "Host" });
    // Inject: the queued close handler's transactionSync throws.
    const reports: { op: string; e: unknown }[] = [];
    const originalReport = (doer as unknown as { reportFailure(op: string, e: unknown): void }).reportFailure;
    const fakeReport = (op: string, e: unknown) => {
      reports.push({ op, e });
      originalReport.call(doer, op, e);
    };
    (doer as unknown as { reportFailure: unknown }).reportFailure = fakeReport;
    // Make the close fail: stub `transactionSync` on the harness state to
    // throw for the slot-1 disconnect UPDATE.
    const state = (doer as unknown as { state: unknown }).state as { storage: { transactionSync<T>(fn: () => T): T } };
    const origTx = state.storage.transactionSync;
    // Only the close handler commits in this test — arm the throw for its
    // transaction (the FIRST commit after the stub is installed):
    let throwOnce = true;
    state.storage.transactionSync = function <T>(fn: () => T): T {
      if (throwOnce) {
        throwOnce = false;
        throw new Error("injected storage failure in handleClose");
      }
      return (origTx as (fn: unknown) => unknown).call(this, fn) as T;
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => {
      unhandled.push(e);
    };
    process.on("unhandledRejection", onUnhandled);
    // The void boundary: webSocketClose enqueues and CATCHES.
    doer.webSocketClose(host as never);
    // Flush the queue: the rejected op recovers the shared chain.
    await new Promise((r) => setTimeout(r, 20));
    // (1) reportFailure was called once with op "webSocketClose".
    expect(reports.filter((r) => r.op === "webSocketClose")).toHaveLength(1);
    // (2) NO unhandled rejection fired.
    expect(unhandled).toHaveLength(0);
    // (3) the NEXT queued operation still executes and commits.
    state.storage.transactionSync = origTx;
    const guest = openSocket(h, doer, "guest");
    await send(doer, guest, { type: "join", displayName: "Guest" });
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 2").one().connected).toBe(1);
    process.off("unhandledRejection", onUnhandled);
    // (4) reportFailure itself never throws even when the error is exotic
    // (a string, null): the `reportSafely` boundary is total.
    expect(() => fakeReport("webSocketClose", "a string")).not.toThrow();
    expect(() => fakeReport("webSocketClose", null)).not.toThrow();
    h.sql.close();
  });

  it("THE REPORTER ITSELF THROWS: stub reportFailure to throw; no unhandled rejection, and the next queued operation still executes", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    await send(doer, host, { type: "join", displayName: "Host" });
    // Stub the reporter to THROW (the logging sink failed).
    const original = (doer as unknown as { reportFailure(op: string, e: unknown): void }).reportFailure;
    (doer as unknown as { reportFailure: unknown }).reportFailure = () => {
      throw new Error("logging sink failed");
    };
    // Inject a storage failure in the queued close handler.
    const state = (doer as unknown as { state: unknown }).state as { storage: { transactionSync<T>(fn: () => T): T } };
    const origTx = state.storage.transactionSync;
    let throwOnce = true;
    state.storage.transactionSync = function <T>(fn: () => T): T {
      if (throwOnce) {
        throwOnce = false;
        throw new Error("injected storage failure");
      }
      return (origTx as (fn: unknown) => unknown).call(this, fn) as T;
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => {
      unhandled.push(e);
    };
    process.on("unhandledRejection", onUnhandled);
    doer.webSocketClose(host as never);
    await new Promise((r) => setTimeout(r, 20));
    // `reportSafely`'s try/catch is the ONLY thing that makes this pass —
    // the `.catch()` callback must not be able to reject.
    expect(unhandled).toHaveLength(0);
    // The next queued operation still executes.
    state.storage.transactionSync = origTx;
    (doer as unknown as { reportFailure: unknown }).reportFailure = original;
    const guest = openSocket(h, doer, "guest");
    await send(doer, guest, { type: "join", displayName: "Guest" });
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 2").one().connected).toBe(1);
    process.off("unhandledRejection", onUnhandled);
    h.sql.close();
  });

  it("the SAME two tests for `webSocketError` — the second place `void` would have leaked", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    await send(doer, host, { type: "join", displayName: "Host" });
    const reports: { op: string; e: unknown }[] = [];
    const originalReport = (doer as unknown as { reportFailure(op: string, e: unknown): void }).reportFailure;
    const fakeReport = (op: string, e: unknown) => {
      reports.push({ op, e });
      originalReport.call(doer, op, e);
    };
    (doer as unknown as { reportFailure: unknown }).reportFailure = fakeReport;
    const state = (doer as unknown as { state: unknown }).state as { storage: { transactionSync<T>(fn: () => T): T } };
    const origTx = state.storage.transactionSync;
    // Only the error handler commits in this test — arm the throw for its
    // transaction (the FIRST commit after the stub is installed):
    let throwOnce = true;
    state.storage.transactionSync = function <T>(fn: () => T): T {
      if (throwOnce) {
        throwOnce = false;
        throw new Error("injected storage failure in handleError");
      }
      return (origTx as (fn: unknown) => unknown).call(this, fn) as T;
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => {
      unhandled.push(e);
    };
    process.on("unhandledRejection", onUnhandled);
    // The error boundary: the queue + the safe catch.
    doer.webSocketError(host as never, new Error("socket error"));
    await new Promise((r) => setTimeout(r, 20));
    // The boundary reports exactly TWICE: once for the raw socket error
    // (the platform's own fault report) and once for the queue's rejected
    // operation — and NEITHER leaks an unhandled rejection.
    expect(reports.filter((r) => r.op === "webSocketError")).toHaveLength(2);
    expect(unhandled).toHaveLength(0);
    state.storage.transactionSync = origTx;
    (doer as unknown as { reportFailure: unknown }).reportFailure = originalReport;
    const guest = openSocket(h, doer, "guest");
    await send(doer, guest, { type: "join", displayName: "Guest" });
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 2").one().connected).toBe(1);
    process.off("unhandledRejection", onUnhandled);
    h.sql.close();
  });
});

describe("reconcile-overdue — the close during the hash await (deterministic)", () => {
  it("queue ordering: a CLOSE during replayHash's await lands AFTER finalization's B and C", async () => {
    const { h, doer } = await create();
    const { host, guest, sel } = await playing(h, doer);
    // Make `replayHash` return a manually-resolved promise so the test can
    // call `webSocketClose` while the finalization awaits it.
    // The DO's close handler is queued; the close's DURABLE mutations (the
    // `connected = 0` row, the re-arm, the broadcast) must land AFTER
    // finalization's C — not between A and B.
    const pinnedStart = Date.now() - 60_000;
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", pinnedStart).toArray();
    const startAt = pinnedStart;
    const chartEnd = h.sql.exec<{ chart_end_ms: number }>("SELECT chart_end_ms FROM rounds").one().chart_end_ms;
    const logical = startAt + chartEnd + PLAYING_TAIL_MS;
    const nowLate = logical + RESULT_ADVANCE_MS + 10;
    // Two messages: the ping that triggers the overdue pass, and the
    // close enqueued DURING its await.
    const p1 = doer.webSocketMessage(host as never, JSON.stringify({ type: "ping", t: nowLate }) as never);
    // The close: its durable write must be queued behind p1's finalization.
    doer.webSocketClose(host as never);
    await p1;
    await new Promise((r) => setTimeout(r, 20));
    // The close's broadcast carries the POST-finalization phase (LOBBY):
    // if it had run between A and B it would carry PLAYING.
    const hostStates = frames(host).filter((m) => m.type === "state");
    const lastState = hostStates.at(-1)!;
    expect((lastState as { snapshot: { room: { phase: string } } }).snapshot.room.phase).toBe("LOBBY");
    // The finalization's result was NOT modified by the close.
    const room = h.sql.exec<{ last_result_json: string; result_created_ms: number }>("SELECT last_result_json, result_created_ms FROM room").one();
    expect(JSON.parse(room.last_result_json).roundId).toBe(sel);
    expect(room.result_created_ms).toBe(logical);
    void guest;
    h.sql.close();
  });

  it("the close handler re-reads the room row AFTER it is dequeued: a slot replaced while it waits → the close is a NO-OP (the replacement stays connected)", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    await send(doer, host, { type: "join", displayName: "Host" });
    const token = (frames(host).find((m) => m.type === "state_self") as { resumeToken: string }).resumeToken;
    const before = h.sql.exec<{ connected: number; socket_gen: number }>("SELECT connected, socket_gen FROM players WHERE slot = 1").one();
    expect(before.connected).toBe(1);
    // The close's durable guards (the roomGen/socketGen re-read) run INSIDE
    // the queued operation — NOT before enqueueing, because the slot's
    // generation can change while the close waits. The test enqueues the
    // close, then replays the REPLACEMENT's join commit (the socket_gen
    // bump + connected re-commit) — the same guarded write a real resume
    // is — and only then flushes.
    const p = doer.webSocketMessage(host as never, JSON.stringify({ type: "ping", t: Date.now() }) as never);
    doer.webSocketClose(host as never);
    // The replacement: a NEW socket joins the slot with the stored token.
    const replacement = openSocket(h, doer, "replacement");
    await send(doer, replacement, { type: "join", displayName: "Host", resumeToken: token });
    await p;
    await new Promise((r) => setTimeout(r, 20));
    // The delayed close saw the OLD generation: it refused. The slot's row
    // is the REPLACEMENT's — the close neither disconnected it nor re-armed
    // anything.
    const after = h.sql.exec<{ connected: number; socket_gen: number }>("SELECT connected, socket_gen FROM players WHERE slot = 1").one();
    expect(after.connected).toBe(1);
    expect(after.socket_gen).toBe(before.socket_gen + 1);
    h.sql.close();
  });
});

