// W4 T11 — the forfeit deadline (T11 brief step 7): a pre-start forfeit
// (spec §5.9a's table, the hash-mismatch case) has NO `rounds` row and NO
// `start_at_ms`, so its `result_advance` deadline comes from
// `room.result_created_ms` — the COMMIT instant, not a chart-derived
// boundary (the other half of D38). The room reaches LOBBY ~4 s later and
// an early alarm is a no-op.

import { describe, expect, it } from "vitest";
import { poolSlot, RESULT_ADVANCE_MS } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean; closeLog: { code?: number; reason?: string }[] };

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

function make(): { h: Harness; doer: RoomDO } {
  const h = makeState();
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

describe("forfeit-transitions — a pre-start forfeit's deadline", () => {
  it("a pre-start forfeit has NO rounds row and NO start_at_ms; result_advance comes from room.result_created_ms; it reaches LOBBY after ~4 s; an early alarm is a no-op", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    const guest = openSocket(h, doer, "guest");
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    // The host confirms; the GUEST's wrong hash is the §5.9a forfeit
    // trigger (opponent-matched case): ONE persisted round_result.
    await send(doer, host, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.contentHash,
    });
    // I4 (W5 T6): the FIRST mismatch re-sends the authoritative content; a
    // SECOND mismatch from the SAME player is the forfeit trigger.
    const wrongHash = {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "0000000000000000000000000000000000000000000000000000000000000000",
      audioContentHash: "0000000000000000000000000000000000000000000000000000000000000000",
    };
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    // The forfeit: NO rounds row was ever written (the round never
    // activated) — the deadline is the COMMIT instant alone.
    const row = h.sql.exec<{ phase: string; result_created_ms: number; next_alarm_ms: number; next_alarm_kind: string }>(
      "SELECT phase, result_created_ms, next_alarm_ms, next_alarm_kind FROM room",
    ).one();
    expect(row.phase).toBe("ROUND_RESULT");
    expect(h.sql.exec("SELECT * FROM rounds").toArray()).toHaveLength(0); // no start_at_ms to derive from
    expect(row.result_created_ms).toBeGreaterThan(0);
    // The result_advance deadline is the commit instant + 4 s (D38's
    // forfeit half):
    expect(row.next_alarm_kind).toBe("result_advance");
    expect(row.next_alarm_ms).toBe(row.result_created_ms + RESULT_ADVANCE_MS);
    // An EARLY pass (before the advance deadline) is a no-op: the phase
    // stays ROUND_RESULT, the deadline is untouched.
    const revBefore = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    await send(doer, host, { type: "ping", t: Date.now() });
    const after = h.sql.exec<{ phase: string; next_alarm_ms: number }>("SELECT phase, next_alarm_ms FROM room").one();
    expect(after.phase).toBe("ROUND_RESULT"); // still waiting for the advance
    expect(after.next_alarm_ms).toBe(row.next_alarm_ms);
    expect(h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision).toBe(revBefore);
    // The LOBBY transition lands on the next pass once the advance deadline
    // has come due: the test pins the deadline into the PAST (the reconcile
    // clock is the DO's own `now`, not the ping's `t`) and the transition
    // runs — one pass from ROUND_RESULT to LOBBY.
    h.sql.exec("UPDATE room SET next_alarm_ms = ?, result_created_ms = ?", Date.now() - 1, row.result_created_ms).toArray();
    await send(doer, host, { type: "ping", t: Date.now() });
    const lobby = h.sql.exec<{ phase: string; round_attempt_id: string | null }>(
      "SELECT phase, round_attempt_id FROM room",
    ).one();
    expect(lobby.phase).toBe("LOBBY");
    expect(lobby.round_attempt_id).toBeNull();
    // The room idles toward expiry on the LOGICAL boundary
    // (result_advance_deadline + IDLE — the round result's boundary, not
    // the late handler's now + 30 min):
    const deadline = h.sql.exec<{ next_alarm_ms: number; next_alarm_kind: string }>(
      "SELECT next_alarm_ms, next_alarm_kind FROM room",
    ).one();
    expect(deadline.next_alarm_kind).toBe("idle");
    // The pinned `result_created_ms` IS the forfeit's commit instant
    // (D38's forfeit half) — the arm is that instant + 4 s + 30 min,
    // captured exactly:
    const room2 = h.sql.exec<{ result_created_ms: number }>("SELECT result_created_ms FROM room").one();
    expect(deadline.next_alarm_ms).toBe(room2.result_created_ms + 4000 + 1_800_000);
    // The persisted result reached the recipient.
    const results = frames(host).filter((m) => m.type === "round_result");
    expect(results).toHaveLength(1);
    expect((results[0] as { forfeitBy: unknown }).forfeitBy).toBe("p2");
    h.sql.close();
  });

  it("the SECOND-round re-match is still reachable after a pre-start forfeit: the cleared attempt id means a fresh set_settings starts clean", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer, "host");
    const guest = openSocket(h, doer, "guest");
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel1 = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: sel1, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    // The GUEST never confirms: the host's cancellation is §5.9a case 2/3
    // (the selection is invalidated; no round_result).
    // I4 (W5 T6): the FIRST mismatch re-sends the authoritative content; a
    // SECOND mismatch from the SAME player is the forfeit trigger.
    const wrongHash = {
      type: "client_ready",
      selectionId: sel1,
      songKey: slot.songKey,
      beatmapContentHash: "1111111111111111111111111111111111111111111111111111111111111111",
      audioContentHash: "1111111111111111111111111111111111111111111111111111111111111111",
    };
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    // The GUEST mismatched while the HOST matched → §5.9a case 1: ONE
    // persisted round_result (the winner is the matched opponent), the
    // selection CLEARED with the result's retention… the re-match path is
    // the D38a successive match: a fresh set_settings mints a NEW attempt.
    const state = h.sql.exec<{ round_attempt_id: string | null; last_result_json: string | null; phase: string }>(
      "SELECT round_attempt_id, last_result_json, phase FROM room",
    ).one();
    expect(JSON.parse(state.last_result_json!)!.winner).toBe("p1");
    expect(JSON.parse(state.last_result_json!)!.forfeitBy).toBe("p2");
    // The advance deadline passed → the room is back in LOBBY (the
    // selection cleared when the round moved on; the result is re-offered
    // until the next selection).
    // The advance deadline passed → the room is back in LOBBY: the test
    // pins the deadline into the PAST (the reconcile clock is the DO's own
    // `now`, not the ping's `t`) and the transition runs on the next pass.
    const row = h.sql.exec<{ result_created_ms: number }>("SELECT result_created_ms FROM room").one();
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", Date.now() - 1).toArray();
    await send(doer, host, { type: "ping", t: Date.now() });
    void row;
    expect(h.sql.exec<{ phase: string; round_attempt_id: string | null }>("SELECT phase, round_attempt_id FROM room").one()).toEqual({
      phase: "LOBBY",
      round_attempt_id: null,
    });
    // A fresh selection works off the SAME room — D38a's successive
    // single-round matches.
    await send(doer, host, { type: "set_settings", poolId: "taps" });
    const sel2 = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    expect(sel2).not.toBe(sel1);
    h.sql.close();
  });
});
