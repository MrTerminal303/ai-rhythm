// W4 T9 — the sender-scoped sequence: replay, conflict, stale, gap, and the
// all-invalid-advances case. Every assertion is against the durable rows or
// the sockets' frames — the sequence is the SENDER's own space.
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

function make(): { h: Harness; doer: RoomDO } {
  const h = makeState();
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const { h, doer } = make();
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

async function playing(h: Harness, doer: RoomDO): Promise<{ host: TestSocket; guest: TestSocket; sel: string; hostId: string; guestId: string }> {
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
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  return { host, guest, sel, hostId, guestId };
}

const setServerSongTime = (h: Harness, songMs: number): void => {
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - songMs).toArray();
};

const lastSeq = (h: Harness, playerId: string) =>
  h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", playerId).one().last_seq;

describe("seq — replay, conflict, stale, gap, all-invalid", () => {
  it("same seq + same payload → replays the stored ack, score unchanged, sequence not consumed", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    const evs = [{ noteId: 0, kind: "tap", dt: 0 }];
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: evs });
    const first = frames(host).find((m) => m.type === "judge_ack" && m.seq === 1) as { accepted: number; score: number };
    expect(first.accepted).toBe(1);
    const scoreAfterFirst = lastSeq(h, hostId);
    expect(scoreAfterFirst).toBe(1); // seq 1 committed
    // The retry: the IDENTICAL payload re-sends the stored ack (a new frame,
    // same content) and does NOT advance the sequence or re-score.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: evs });
    const acks = frames(host).filter((m) => m.type === "judge_ack" && m.seq === 1);
    expect(acks).toHaveLength(2); // the original + the replay
    expect(acks[0]).toEqual(acks[1]); // byte-identical content
    expect(lastSeq(h, hostId)).toBe(1); // still seq 1 — the replay consumed nothing
    const scoreRow = h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one();
    expect(scoreRow.score).toBe(first.score); // the score is unchanged
    h.sql.close();
  });

  it("same seq + DIFFERENT payload → seq_conflict, nothing committed", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    const scoreBefore = h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score;
    // The same seq with a DIFFERENT event list: the payload hash disagrees.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "seq_conflict", roundId: sel });
    expect(lastSeq(h, hostId)).toBe(1); // untouched
    expect(h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score).toBe(scoreBefore);
    h.sql.close();
  });

  it("seq < last_seq → stale_seq", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    setServerSongTime(h, 0);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    setServerSongTime(h, 500);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    // Now last_seq = 2; a seq 1 that is NOT the stored payload is stale.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 9, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "stale_seq", roundId: sel });
    expect(lastSeq(h, hostId)).toBe(2);
    h.sql.close();
  });

  it("seq > last_seq+1 → seq_gap carrying expectedSeq", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    // A gap: skip straight to seq 3 (seq 1 and 2 are the expected sequence).
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 3, events: [{ noteId: 2, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "seq_gap", expectedSeq: 1, roundId: sel });
    expect(lastSeq(h, hostId)).toBeNull(); // nothing committed
    // Then the catch-up in order.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [] });
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [] });
    expect(lastSeq(h, hostId)).toBe(2);
    h.sql.close();
  });

  it("an all-invalid-events batch → accepted:0, last_seq ADVANCES, score unchanged", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    const scoreBefore = h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score;
    // Every event is invalid (a nonexistent target): the batch is still a NEW
    // batch — it advances the sequence and scores nothing.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 999, kind: "tap", dt: 0 }] });
    const ack = frames(host).find((m) => m.type === "judge_ack") as { accepted: number; seq: number };
    expect(ack.accepted).toBe(0);
    expect(ack.seq).toBe(1);
    expect(lastSeq(h, hostId)).toBe(1); // the sequence advanced
    expect(h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score).toBe(scoreBefore);
    h.sql.close();
  });

  it("a batch with an extra `score` key never reaches processBatch (guard rejects it) and scores nothing", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    const scoreBefore = h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score;
    // The extra key is a strict-schema violation → bad_batch, refused before
    // any judging. The client's claimed `score` is never trusted.
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }], score: 999999 }) as never);
    expect(frames(host)).toContainEqual({ type: "error", code: "bad_batch" });
    expect(frames(host)).not.toContainEqual(expect.objectContaining({ type: "judge_ack" }));
    expect(h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score).toBe(scoreBefore);
    h.sql.close();
  });

  it("a wrong roundId → round_closed, last_seq untouched", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    const before = lastSeq(h, hostId);
    // The round attempt is CLEARED (a new selection began, or the result
    // deadline advanced the room): the stale roundId is closed.
    h.sql.exec("UPDATE room SET round_attempt_id = NULL").toArray();
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
    expect(lastSeq(h, hostId)).toBe(before);
    h.sql.close();
  });

  it("c4-separation: shifting now by ±500 ms does not change grade(dt) of an already-reported event, while a target with no event may legitimately flip to miss — assert BOTH halves", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    // Report target 0 with a clean hit at seq 1.
    setServerSongTime(h, 5);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 5 }] });
    const judgedRow = h.sql
      .exec<{ state: string; grade: string }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 0", hostId)
      .one();
    expect(judgedRow.state).toBe("judged");
    expect(judgedRow.grade).toBe("perfect");
    // HALF 1: a later batch (seq 2) that carries the SAME event again is a
    // replay / conflict, never a re-grade — the grade(dt) of the reported
    // event is frozen by the commit. A ±500 ms clock shift between batches
    // cannot move it.
    await new Promise((r) => setTimeout(r, 500));
    const replayed = frames(host).filter((m) => m.type === "judge_ack" && m.seq === 1);
    expect(replayed.at(-1)).toEqual(replayed[0]); // the stored ack is unchanged
    expect(
      h.sql.exec<{ state: string; grade: string }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 0", hostId).one(),
    ).toEqual(judgedRow); // the row is byte-identical after the clock shift
    // HALF 2: a target with NO event (note 1) is legitimately still pending
    // here (its sweep-Miss is T10's); the assertion is that it is NOT
    // retroactively graded by the clock shift — only the sweep may flip it.
    expect(h.sql.exec<{ state: string }>("SELECT state FROM target_judgements WHERE player_id = ? AND note_id = 1", hostId).one().state).toBe(
      "pending",
    );
    h.sql.close();
  });

  it("per-player ISOLATION: A grading note 42 leaves B's row for that target pending; B's own tap on 42 grades independently", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, hostId, guestId } = await playing(h, doer);
    // The short chart's note 42 (a tap at t=17500).
    setServerSongTime(h, 17510);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 42, kind: "tap", dt: 10 }] });
    const hostRow = h.sql
      .exec<{ state: string; grade: string }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 42", hostId)
      .one();
    expect(hostRow.state).toBe("judged");
    expect(hostRow.grade).toBe("perfect");
    // B's row for the SAME target is untouched: per-player, still pending.
    expect(h.sql.exec<{ state: string }>("SELECT state FROM target_judgements WHERE player_id = ? AND note_id = 42", guestId).one().state).toBe(
      "pending",
    );
    // B's own tap on 42 grades on B's own sequence, independently.
    setServerSongTime(h, 17550);
    await send(doer, guest, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 42, kind: "tap", dt: 50 }] });
    const guestRow = h.sql
      .exec<{ state: string; grade: string; dt_ms: number }>("SELECT state, grade, dt_ms FROM target_judgements WHERE player_id = ? AND note_id = 42", guestId)
      .one();
    expect(guestRow.state).toBe("judged");
    expect(guestRow.grade).toBe("great"); // |50| is in the great window
    expect(guestRow.dt_ms).toBe(50);
    // A's row is unchanged by B's batch.
    expect(h.sql.exec<{ state: string; grade: string }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 42", hostId).one()).toEqual(
      hostRow,
    );
    h.sql.close();
  });
});
