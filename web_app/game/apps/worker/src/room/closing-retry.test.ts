// W4 T9 — the closing-phase retry semantics (spec §5.3): a batch accepted in
// PLAYING whose ack is lost retries in ROUND_RESULT and replays the ORIGINAL
// ack (never accepted:0); a NEW seq there is round_closed with no sequence
// consumed; and after the result deadline clears the attempt id, BOTH the
// retry and a new seq are round_closed.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  return {
    id: "s",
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
    close: () => {
      closed = true;
    },
  };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const h = makeState();
  const doer = new RoomDO(h.state as never, {});
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return { h, doer };
}

function openSocket(h: Harness, doer: RoomDO): TestSocket {
  const ws = makeSocket();
  doer.acceptSocket(ws as never);
  return ws;
}

async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** Play the round up to a committed seq-N batch; force the phase at each step. */
async function committedBatch(h: Harness, doer: RoomDO, seq: number, noteId: number): Promise<{ host: TestSocket; sel: string; hostId: string }> {
  const host = openSocket(h, doer);
  const guest = openSocket(h, doer);
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  await send(doer, host, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
  const target = h.sql.exec<{ t_ms: number }>("SELECT t_ms FROM chart_targets WHERE round_id = ? AND note_id = ? AND kind = 'tap'", sel, noteId).one();
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - target.t_ms).toArray();
  const evs = [{ noteId, kind: "tap", dt: 0 }];
  await send(doer, host, { type: "judge_batch", roundId: sel, seq, events: evs });
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  return { host, sel, hostId };
}

describe("closing-retry — a lost-ack retry in ROUND_RESULT", () => {
  it("replays the ORIGINAL ack (never accepted:0)", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await committedBatch(h, doer, 1, 0);
    const original = frames(host).find((m) => m.type === "judge_ack") as Record<string, unknown>;
    expect(original.accepted).toBe(1);
    // The chart-end transition: the phase moves to ROUND_RESULT (the result
    // deadline armed; the attempt id is still current until it clears).
    h.sql.exec("UPDATE room SET phase = 'ROUND_RESULT'").toArray();
    // The lost-ack retry: the IDENTICAL payload, the same seq.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    const acks = frames(host).filter((m) => m.type === "judge_ack" && m.seq === 1);
    expect(acks).toHaveLength(2); // original + the replay
    expect(acks[1]).toEqual(original); // the ORIGINAL ack, byte-identical
    expect(acks[1]!.accepted).toBe(1); // never an accepted:0 re-judgement
    // The retry consumed no sequence.
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBe(1);
    h.sql.close();
  });

  it("a NEW seq in ROUND_RESULT → round_closed, no sequence consumed", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await committedBatch(h, doer, 1, 0);
    h.sql.exec("UPDATE room SET phase = 'ROUND_RESULT'").toArray();
    const before = h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq;
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
    // Never seq_gap (the phase gate precedes the gap check) and no advance.
    expect(frames(host)).not.toContainEqual(expect.objectContaining({ code: "seq_gap" }));
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBe(before);
    h.sql.close();
  });

  it("after the result deadline clears the attempt id, BOTH retry and new seq → round_closed", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await committedBatch(h, doer, 1, 0);
    // The result-advance transition (T11 owns it; the test clears the attempt
    // id the way the deadline commit does): round_attempt_id → NULL.
    h.sql.exec("UPDATE room SET round_attempt_id = NULL, phase = 'LOBBY'").toArray();
    // The retry of the lost ack: the round is over for this attempt — a
    // replay of a cleared attempt is a round_closed, not a stored-ack resend.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
    // And a new seq against the same, now-stale, round id: round_closed too.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [] });
    const errors = frames(host).filter((m) => m.type === "error" && m.code === "round_closed");
    expect(errors).toHaveLength(2);
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBe(1); // untouched
    h.sql.close();
  });
});
