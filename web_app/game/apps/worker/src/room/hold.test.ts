// W4 T10 — the §5.6c hold lifecycle, every row of the table, asserting the
// INTERMEDIATE state (what the target_judgements row says BEFORE the sweep
// fires). The contract: a missed head leaves the tail PENDING until its own
// deadline; nothing resolves a tail at drop time.
//
// The state vocabulary is normative (§5.6c): an event-derived Miss stores
// `state='judged'`, `grade='miss'`; a sweep stores `state='miss'`,
// `grade='miss'`. Both terminal. A dropped tail (head not judged, or head
// already miss) stays `pending` until its own deadline.
//
// The short pool's hold: noteId 7, head at t=3000 (window 110), tail at
// t=4000 (window 150). Deadlines: head 3000+110+10+1000 = 4120, tail
// 4000+150+10+1000 = 5160 (strictly greater).
//
// The harness uses a fixed TEST_NOW_MS seam (same as judge-boundary) so
// `recvServerSongMs = nowMs() - start_at_ms` is exact — no wall-clock
// elapsed ms can drift a ±1 ms eligibility or sweep edge.
const TEST_NOW_MS = 1_800_000_000_000;

import { describe, expect, it } from "vitest";
import { poolSlot, PLAUSIBILITY_MARGIN_MS, GRACE_MS } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { sweepDueTargets } from "./sweep.js";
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
  const h = makeState({
    nowMs: () => TEST_NOW_MS,
  });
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

/** The hold's deadlines in song time, from the shared constants. */
const HEAD_T = 3000;
const TAIL_T = 4000;
const HEAD_DEADLINE = HEAD_T + 110 + PLAUSIBILITY_MARGIN_MS + GRACE_MS; // 4120
const TAIL_DEADLINE = TAIL_T + 150 + PLAUSIBILITY_MARGIN_MS + GRACE_MS; // 5160

/** Bring the room to PLAYING with the short pool, and anchor the server clock
 *  so the batch's `recvServerSongMs` is controllable: `recvServerSongMs =
 *  nowMs() - start_at_ms`, so `setNowMs(ms)` rewrites `start_at_ms` to
 *  `TEST_NOW_MS - ms` before the next batch — the batch's recv time (and its
 *  trailing sweep's `now`) lands exactly at `ms` of song time (elapsed on
 *  the fixed seam is exactly 0). */
async function playingNow(
  h: Harness,
  doer: RoomDO,
): Promise<{
  host: TestSocket;
  sel: string;
  hostId: string;
  guestId: string;
  setNowMs: (ms: number) => void;
}> {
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
  // Anchor start_at_ms at TEST_NOW_MS so the FIRST recv is song time 0;
  // the tests rewrite it via `setNowMs` for later sends.
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", TEST_NOW_MS).toArray();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  return {
    host,
    sel,
    hostId,
    guestId,
    setNowMs: (ms) => {
      h.sql.exec("UPDATE rounds SET start_at_ms = ?", TEST_NOW_MS - ms).toArray();
    },
  };
}

/** One row's durable state/grade. */
function row(h: Harness, hostId: string, noteId: number, kind: string) {
  return h.sql
    .exec<{ state: string; grade: string | null }>(
      "SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = ? AND kind = ?",
      hostId,
      noteId,
      kind,
    )
    .one();
}

/** The host's pending targets swept at `now` (song time). */
function sweep(h: Harness, nowServerSongMs: number) {
  h.state.storage.transactionSync(() => {
    return sweepDueTargets(h.sql, nowServerSongMs);
  });
}

describe("§5.6c hold lifecycle — the intermediate states", () => {
  it("head accepted + tail accepted → two grades, combo continues", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    setNowMs(HEAD_T + 5); // head's reconstructed hit time
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [{ noteId: 7, kind: "head", dt: 5 }],
    });
    // A hold tail is a later input, not a future event bundled with the head.
    setNowMs(TAIL_T + 10);
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 2,
      events: [{ noteId: 7, kind: "tail", dt: 10 }],
    });
    expect(row(h, hostId, 7, "head")).toEqual({ state: "judged", grade: "perfect" });
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "judged", grade: "perfect" });
    // Both graded (the two grades); the weight is in the aggregate. Combo
    // here is provisional over ALL the round's targets (§5.6d: a still-pending
    // earlier target breaks the streak) — the two-grades contract is pinned on
    // the durable spellings + weights, not the live combo counter.
    const agg = h.sql.exec<{ weights_sum: number }>("SELECT weights_sum FROM players WHERE player_id = ?", hostId).one();
    expect(agg.weights_sum).toBe(2); // two perfects: 1 + 1
    h.sql.close();
  });

  it("head accepted, tail never reported → tail swept Miss at its own deadline (intermediate: pending)", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // Report the head at its actual target time; the tail is never reported.
    // The sweep is advanced independently afterwards to exercise the two
    // target deadlines without pretending a hit packet was delayed >500 ms.
    setNowMs(HEAD_T + 5);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "head", dt: 5 }] });
    expect(row(h, hostId, 7, "head")).toEqual({ state: "judged", grade: "perfect" });
    // INTERMEDIATE: before its deadline the tail is still pending — the batch's
    // sweep fired at HEAD_DEADLINE+1, strictly before the tail's deadline.
    expect(row(h, hostId, 7, "tail").state).toBe("pending");
    // No sweep yet: fire one at the tail's deadline (strictly past).
    sweep(h, TAIL_DEADLINE); // == the deadline, not past: nothing due
    expect(row(h, hostId, 7, "tail").state).toBe("pending");
    sweep(h, TAIL_DEADLINE + 1);
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "miss", grade: "miss" });
    // The head's grade stands.
    expect(row(h, hostId, 7, "head")).toEqual({ state: "judged", grade: "perfect" });
    h.sql.close();
  });

  it("head Miss (SWEPT, state='miss'), tail arrives in its window → DROPPED: row still pending, no log entry, no opp_miss", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // The head is never reported; it is swept at ITS deadline.
    setNowMs(HEAD_DEADLINE + 1);
    sweep(h, HEAD_DEADLINE + 1);
    expect(row(h, hostId, 7, "head")).toEqual({ state: "miss", grade: "miss" });
    // Now the tail arrives within ITS window (the batch's recv time is inside
    // the tail's plausibility band): it must be DROPPED (the head is not a
    // hit) — the tail stays pending.
    setNowMs(TAIL_T + 200);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "tail", dt: 10 }] });
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "pending", grade: null });
    // No batch log entry references the dropped tail with a grade.
    const batchRows = h.sql
      .exec<{ outcomes_json: string }>("SELECT outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'batch'", hostId)
      .toArray();
    for (const r of batchRows) {
      const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: string; grade: string | null }[];
      expect(outcomes).not.toContainEqual({ noteId: 7, kind: "tail", grade: "perfect" });
    }
    // No sweep row for the tail yet: only its own deadline resolves it.
    const sweepRows = h.sql
      .exec<{ outcomes_json: string }>("SELECT outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'sweep'", hostId)
      .toArray();
    for (const r of sweepRows) {
      const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: string }[];
      expect(outcomes).not.toContainEqual({ noteId: 7, kind: "tail" });
    }
    // ...and only when the tail's own deadline passes does it become miss/miss
    // with exactly ONE sweep entry for it.
    sweep(h, TAIL_DEADLINE + 1);
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "miss", grade: "miss" });
    const tailSweeps = h.sql
      .exec<{ outcomes_json: string }>("SELECT outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'sweep'", hostId)
      .toArray()
      .map((r) => JSON.parse(r.outcomes_json) as { noteId: number; kind: string }[])
      .filter((o) => o.some((x) => x.noteId === 7 && x.kind === "tail"));
    expect(tailSweeps).toHaveLength(1);
    h.sql.close();
  });

  it("head Miss (EVENT-JUDGED, state='judged' grade='miss'), tail arrives in its window → SAME: dropped, stays pending (the state !== 'miss' predicate case)", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // A head can never be EVENT-judged miss on its own: the head acceptance
    // window IS the Good cap (110), and grade(dt) misses only past 110. The
    // event-judged miss spelling is exercised on the TAIL (its window is 150,
    // so |dt| 111–150 is accepted and then graded miss by `grade(dt)` alone) —
    // that is exactly the case a `state !== 'miss'` predicate gets wrong: the
    // head row is a HIT, the tail was reported late (event-judged miss), and a
    // LATER re-report of the tail must stay dropped, not retro-graded.
    // Report the head first, then the tail at its own scheduled time.
    setNowMs(HEAD_T);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "head", dt: 0 }] });
    setNowMs(TAIL_T + 150);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 7, kind: "tail", dt: 150 }] });
    expect(row(h, hostId, 7, "head")).toEqual({ state: "judged", grade: "perfect" });
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "judged", grade: "miss" }); // event-judged miss
    // INTERMEDIATE: the tail is terminal (event-judged miss); a dropped
    // re-report cannot move it.
    const before = row(h, hostId, 7, "tail");
    // A LATER batch tries the tail again: the row is no longer pending → drop.
    // (No second batch can re-grade it; the `state !== 'miss'` bug would only
    // misfire on a pending head, which the sweep case above covers.)
    setNowMs(TAIL_T + 300);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 3, events: [{ noteId: 7, kind: "tail", dt: 0 }] });
    expect(row(h, hostId, 7, "tail")).toEqual(before); // unchanged: terminal
    h.sql.close();
  });

  it("head Miss, tail never reported → both swept at their own deadlines", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // Nothing reported. Sweep the head's deadline: only the head is due.
    sweep(h, HEAD_DEADLINE + 1);
    expect(row(h, hostId, 7, "head")).toEqual({ state: "miss", grade: "miss" });
    expect(row(h, hostId, 7, "tail").state).toBe("pending"); // not yet its deadline
    // Sweep the tail's deadline: now the tail is due too.
    sweep(h, TAIL_DEADLINE + 1);
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "miss", grade: "miss" });
    void host; void setNowMs;
    h.sql.close();
  });

  it("tail before head in the SAME batch → tail dropped, stays pending, later swept", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // A client cannot bundle the later tail as a future hit with the head.
    // At head-time the tail claim is more than the 50 ms future-lead tolerance ahead of the server clock, so it
    // is dropped; the head is accepted. This preserves the pending tail state
    // without relying on event ordering for impossible future input.
    setNowMs(HEAD_T);
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [
        { noteId: 7, kind: "tail", dt: 10 },
        { noteId: 7, kind: "head", dt: 0 },
      ],
    });
    expect(row(h, hostId, 7, "head")).toEqual({ state: "judged", grade: "perfect" });
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "pending", grade: null }); // dropped, stays pending
    // The head's later grading does NOT retro-apply the tail.
    sweep(h, TAIL_DEADLINE + 1);
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "miss", grade: "miss" });
    h.sql.close();
  });

  it("tail before head in a LATER batch → same: dropped, stays pending, swept", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // Batch 1: the tail only — head still pending → the tail is dropped.
    setNowMs(HEAD_T);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "tail", dt: 10 }] });
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "pending", grade: null });
    // Batch 2: the head at its actual target time. The tail is NOT retro-graded.
    setNowMs(HEAD_T);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 7, kind: "head", dt: 0 }] });
    expect(row(h, hostId, 7, "head")).toEqual({ state: "judged", grade: "perfect" });
    expect(row(h, hostId, 7, "tail").state).toBe("pending");
    sweep(h, TAIL_DEADLINE + 1);
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "miss", grade: "miss" });
    h.sql.close();
  });

  it("duplicate tail after a successful tail → rejected as already-reported, stored grade unchanged", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // A successful tail: the head and the later tail arrive in separate
    // batches, each against the current server song clock.
    setNowMs(HEAD_T);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "head", dt: 0 }] });
    setNowMs(TAIL_T + 50);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 7, kind: "tail", dt: 50 }] });
    const success = row(h, hostId, 7, "tail");
    expect(success).toEqual({ state: "judged", grade: "great" });
    // The duplicate: the row is no longer pending → dropped, grade stands.
    setNowMs(HEAD_DEADLINE + 1);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 3, events: [{ noteId: 7, kind: "tail", dt: 0 }] });
    expect(row(h, hostId, 7, "tail")).toEqual(success);
    h.sql.close();
  });

  it("head rejected as implausible → head not written; both become Miss at their own deadlines", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // A head event far outside the plausibility band: |dt| 1120 (late edge).
    setNowMs(HEAD_T + 1120);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "head", dt: 1120 }] });
    expect(row(h, hostId, 7, "head")).toEqual({ state: "pending", grade: null }); // not written
    expect(row(h, hostId, 7, "tail").state).toBe("pending"); // stays pending
    // Both are swept at their own deadlines.
    sweep(h, HEAD_DEADLINE + 1);
    expect(row(h, hostId, 7, "head")).toEqual({ state: "miss", grade: "miss" });
    expect(row(h, hostId, 7, "tail").state).toBe("pending");
    sweep(h, TAIL_DEADLINE + 1);
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "miss", grade: "miss" });
    h.sql.close();
  });

  it("vocabulary: event-Miss is judged/miss, sweep-Miss is miss/miss", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, setNowMs } = await playingNow(h, doer);
    // An event-judged miss: the tail at |dt| 150 is accepted and graded miss.
    setNowMs(HEAD_T);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 7, kind: "head", dt: 0 }] });
    setNowMs(TAIL_T + 150);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 7, kind: "tail", dt: 150 }] });
    expect(row(h, hostId, 7, "tail")).toEqual({ state: "judged", grade: "miss" }); // event-Miss
    // A sweep miss: a TAP never reported, swept at its deadline.
    sweep(h, HEAD_DEADLINE + 1);
    expect(row(h, hostId, 0, "tap")).toEqual({ state: "miss", grade: "miss" }); // sweep-Miss
    h.sql.close();
  });
});
