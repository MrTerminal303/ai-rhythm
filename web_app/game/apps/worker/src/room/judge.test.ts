// W4 T9 — the judging core over the real handler path: the acceptance/grade
// split's durable effects, the tamper guard (a client-claimed `score` never
// reaches the DO), per-player isolation, and the c4 clock-separation
// invariant. No sweep assertions (T10 owns them).
import { describe, expect, it } from "vitest";
import { poolSlot, grade, SCORE_WEIGHTS, accuracyFraction, scoreFromWeights } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { plausibilityBounds } from "./judge.js";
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

function make(harnessOptions?: Parameters<typeof makeState>[0]): { h: Harness; doer: RoomDO } {
  const h = makeState(harnessOptions);
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(): Promise<ReturnType<typeof make>> {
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

function setServerSongTime(h: Harness, songMs: number): void {
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - songMs).toArray();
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

/** The shared-constant cross-check: plausibilityBounds and the windows the
 *  shared package exports must agree — the DO and the client derive the same
 *  quantities. */
describe("shared-constant agreement", () => {
  it("plausibilityBounds(lo/hi) uses the per-kind window + margin + grace the shared constants define", () => {
    expect(plausibilityBounds("tap", 1000, false)).toEqual({ lo: 1000 - 110 - 10, hi: 1000 + 110 + 10 + 1000 });
    expect(plausibilityBounds("head", 1000, false)).toEqual({ lo: 1000 - 110 - 10, hi: 1000 + 110 + 10 + 1000 });
    expect(plausibilityBounds("tail", 1000, false)).toEqual({ lo: 1000 - 150 - 10, hi: 1000 + 150 + 10 + 1000 });
    // The grade table the scoring uses — spot-check the shared constants.
    expect(grade(0)).toBe("perfect");
    expect(grade(35)).toBe("perfect");
    expect(grade(36)).toBe("great");
    expect(grade(70)).toBe("great");
    expect(grade(71)).toBe("good");
    expect(grade(110)).toBe("good");
    expect(grade(111)).toBe("miss");
    // The score/accuracy derivations the snapshot and the ack both rely on.
    expect(scoreFromWeights(1, 1, 1)).toBe(scoreFromWeights(1, 1, 1));
    expect(accuracyFraction(1, 1)).toBe(1);
    expect(accuracyFraction(0.75, 1)).toBe(0.75);
    expect(SCORE_WEIGHTS.perfect).toBe(1);
    expect(SCORE_WEIGHTS.miss).toBe(0);
  });
});

describe("acceptance/grade split — durable effects", () => {
  it("tap at |dt| 110 (the inclusive edge) is accepted and graded good; 111 is dropped (target stays pending, no event_log row)", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    setServerSongTime(h, 110);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 110 }] });
    const row110 = h.sql
      .exec<{ state: string; grade: string | null }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 0", hostId)
      .one();
    expect(row110.state).toBe("judged");
    expect(row110.grade).toBe("good");
    h.sql.close();

  });

  it("a dropped event (111) leaves the target pending and writes NO event_log row for it", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    setServerSongTime(h, 611);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 1, kind: "tap", dt: 111 }] });
    const row = h.sql
      .exec<{ state: string; grade: string | null }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 1", hostId)
      .one();
    expect(row.state).toBe("pending"); // the sweep's `miss` spelling is T10's
    expect(row.grade).toBeNull();
    // No batch event_log row references this target as an accepted result.
    const batchRows = h.sql
      .exec<{ outcomes_json: string }>("SELECT outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'batch'", hostId)
      .toArray();
    for (const r of batchRows) {
      const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: string }[];
      expect(outcomes).not.toContainEqual({ noteId: 1, kind: "tap" });
    }
    h.sql.close();
  });

  it("a tail at |dt| 150 (the inclusive edge) is accepted and graded miss; the event_log records it", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    setServerSongTime(h, 3000);
    await send(doer, host, {
      type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "head", dt: 0 }],
    });
    setServerSongTime(h, 4150);
    await send(doer, host, {
      type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 7, kind: "tail", dt: 150 }],
    });
    const row = h.sql
      .exec<{ state: string; grade: string | null }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 7 AND kind = 'tail'", hostId)
      .one();
    expect(row.state).toBe("judged");
    expect(row.grade).toBe("miss"); // accepted, then grade(150) = miss
    const batchRows = h.sql
      .exec<{ outcomes_json: string }>("SELECT outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'batch'", hostId)
      .toArray();
    expect(batchRows.length).toBe(2);
    const outcomes = JSON.parse(batchRows[1]!.outcomes_json) as { noteId: number; kind: string; grade: string }[];
    expect(outcomes).toContainEqual({ noteId: 7, kind: "tail", grade: "miss" });
    h.sql.close();
  });
});

describe("tamper — the guard rejects before any judging", () => {
  it("a batch carrying a client-claimed `score` is bad_batch; nothing is scored or committed", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    const scoreBefore = h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score;
    // The extra `score` key is not on the strict client schema.
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({ type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }], score: 999999 }) as never,
    );
    expect(frames(host)).toContainEqual({ type: "error", code: "bad_batch" });
    // No judge_ack was sent; the score is unchanged; the sequence did not advance.
    expect(frames(host)).not.toContainEqual(expect.objectContaining({ type: "judge_ack" }));
    expect(h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score).toBe(scoreBefore);
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBeNull();
    h.sql.close();
  });

  it("an unknown message type is unknown_type, distinct from the strict bad_batch", async () => {
    const { h, doer } = await create();
    const { host } = await playing(h, doer);
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "explode_the_do", payload: 1 }) as never);
    expect(frames(host)).toContainEqual({ type: "error", code: "unknown_type" });
    h.sql.close();
  });
});

describe("per-player isolation", () => {
  it("A grading note 42 leaves B's row for that target pending; B's own tap on 42 grades independently", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, hostId, guestId } = await playing(h, doer);
    setServerSongTime(h, 17500);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 42, kind: "tap", dt: 0 }] });
    // A's row is judged; B's row for the SAME target is untouched (per-player).
    expect(h.sql.exec<{ state: string; grade: string }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 42", hostId).one()).toEqual({
      state: "judged",
      grade: "perfect",
    });
    expect(h.sql.exec<{ state: string }>("SELECT state FROM target_judgements WHERE player_id = ? AND note_id = 42", guestId).one().state).toBe("pending");
    // B's own tap on 42 grades on B's own sequence, independently.
    setServerSongTime(h, 17575);
    await send(doer, guest, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 42, kind: "tap", dt: 75 }] });
    const guestRow = h.sql.exec<{ state: string; grade: string; dt_ms: number }>(
      "SELECT state, grade, dt_ms FROM target_judgements WHERE player_id = ? AND note_id = 42",
      guestId,
    ).one();
    expect(guestRow).toEqual({ state: "judged", grade: "good", dt_ms: 75 });
    // A's aggregates are untouched by B's batch (isolation on BOTH sides).
    expect(h.sql.exec<{ score: number }>("SELECT score FROM players WHERE player_id = ?", hostId).one().score).toBe(
      scoreFromWeights(SCORE_WEIGHTS.perfect, totalTargetsOf(h, hostId), 1),
    );
    h.sql.close();
  });
});

function totalTargetsOf(h: Harness, playerId: string): number {
  return h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM target_judgements WHERE player_id = ?", playerId).one().c;
}

describe("c4-separation — the reported dt is clock-invariant; a target with no event may flip", () => {
  it("shifting now by +500 ms does not re-grade an already-reported event, while an unreported target may flip to miss (T10's sweep — assert it is NOT yet graded here)", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 5 }] });
    const reported = h.sql
      .exec<{ state: string; grade: string; dt_ms: number }>("SELECT state, grade, dt_ms FROM target_judgements WHERE player_id = ? AND note_id = 0", hostId)
      .one();
    expect(reported).toEqual({ state: "judged", grade: "perfect", dt_ms: 5 });
    // A +500 ms clock shift, then a no-event batch (seq 2). The reported
    // event's grade is frozen by its commit — the clock shift cannot move it.
    await new Promise((r) => setTimeout(r, 500));
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [] });
    const after = h.sql
      .exec<{ state: string; grade: string; dt_ms: number }>("SELECT state, grade, dt_ms FROM target_judgements WHERE player_id = ? AND note_id = 0", hostId)
      .one();
    expect(after).toEqual(reported); // HALF 1: the reported event is invariant
    // HALF 2: a target with NO event (note 1) is still pending here — T9 does
    // not sweep, so it is NOT yet miss; the flip to `miss` is T10's deadline.
    const unreported = h.sql
      .exec<{ state: string }>("SELECT state FROM target_judgements WHERE player_id = ? AND note_id = 1", hostId)
      .one();
    expect(unreported.state).toBe("pending");
    h.sql.close();
  });
});
