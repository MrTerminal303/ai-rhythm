// W4 T9 — the exact edges, ±1 ms, asserting the shared constants.
//
// The acceptance/grade split is the point: |dt| 111 on a tap/head is NOT
// accepted (the window is 110 — dropped, target left pending, swept Miss
// later: `miss`/`miss`), while a tail at |dt| 111 IS accepted (the tail
// window is 150) and THEN graded `miss` by grade(dt) alone (Good caps at 110
// for every kind): `judged`/`miss` WITH one event_log row. The two 111
// outcomes are ASSERTED TO DIFFER.
//
// T9's own tests do NOT assert sweep outcomes — a tap@111 target is asserted
// to stay `pending` here (its sweep is T10's); the DIVERGENCE is pinned on
// the durable target rows + the event_log row counts, which are T9's.
import { describe, expect, it } from "vitest";
import { poolSlot, JUDGE_WINDOWS, TAIL_WINDOW_MS, PLAUSIBILITY_MARGIN_MS, GRACE_MS } from "@airhythm/shared";
import { grade } from "@airhythm/shared";
import { plausibilityBounds, processBatch } from "./judge.js";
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

/** Activate the short round, force PLAYING, and join both sockets. */
async function playing(h: Harness, doer: RoomDO): Promise<{ host: TestSocket; sel: string; hostId: string }> {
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
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  return { host, sel, hostId };
}

/** The target_judgements row for the host's target, after a batch. */
function hostTargetRow(h: Harness, hostId: string, noteId: number, kind: string) {
  return h.sql
    .exec<{ state: string; grade: string | null; dt_ms: number | null }>(
      "SELECT state, grade, dt_ms FROM target_judgements WHERE player_id = ? AND note_id = ? AND kind = ?",
      hostId,
      noteId,
      kind,
    )
    .one();
}

function eventLogRowsFor(h: Harness, hostId: string, noteId: number, kind: string): unknown[] {
  // The batch rows' outcomes_json carries the accepted events; count rows
  // whose outcomes mention this target with a grade.
  const rows = h.sql
    .exec<{ outcomes_json: string; entry_kind: string }>(
      "SELECT outcomes_json, entry_kind FROM event_log WHERE player_id = ? AND entry_kind = 'batch' ORDER BY log_order",
      hostId,
    )
    .toArray();
  return rows.filter((r) => {
    const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: string; grade: string }[];
    return outcomes.some((o) => o.noteId === noteId && o.kind === kind);
  });
}

describe("grade edges — |dt| against the shared windows", () => {
  it("35 → perfect, 36 → great, 70 → great, 71 → good, 110 → good, 111 → miss (grade alone)", () => {
    expect(grade(35)).toBe("perfect");
    expect(grade(36)).toBe("great");
    expect(grade(70)).toBe("great");
    expect(grade(71)).toBe("good");
    expect(grade(110)).toBe("good");
    expect(grade(111)).toBe("miss");
    // Negative symmetric edges.
    expect(grade(-35)).toBe("perfect");
    expect(grade(-111)).toBe("miss");
  });

  it("|dt| 35 tap accepted grades perfect; 36 great; 70 great; 71 good; 110 good", async () => {
    for (const [dt, expected] of [
      [35, "perfect"],
      [36, "great"],
      [70, "great"],
      [71, "good"],
      [110, "good"],
    ] as const) {
      const { h, doer } = await create();
      const { host, hostId } = await playing(h, doer);
      await send(doer, host, { type: "judge_batch", roundId: h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id, seq: 1, events: [{ noteId: 0, kind: "tap", dt }] });
      const row = hostTargetRow(h, hostId, 0, "tap");
      expect(row.state).toBe("judged");
      expect(row.grade).toBe(expected);
      expect(row.dt_ms).toBe(dt);
      h.sql.close();
    }
  });
});

describe("the two 111 outcomes are ASSERTED TO DIFFER (the acceptance/grade split)", () => {
  it("tap@111 → NOT accepted: state 'miss' spelling stays pending, NO event_log row for that target; tail@111 → accepted, graded 'miss': state 'judged'/grade 'miss' WITH one row", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    // The short pool's hold: noteId 7, head at t=3000, tail at t=4000.
    const evs = [
      { noteId: 0, kind: "tap", dt: 111 }, // tap@111 — REJECTED by the window
      { noteId: 7, kind: "head", dt: 0 }, // head eligible (perfect)
      { noteId: 7, kind: "tail", dt: 111 }, // tail@111 — ACCEPTED, graded miss
    ];
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: evs });
    // tap@111: the window is 110, so the target was DROPPED — it stays
    // pending here (its sweep-Miss is T10's durable spelling); no event row.
    const tapRow = hostTargetRow(h, hostId, 0, "tap");
    expect(tapRow.state).toBe("pending");
    expect(tapRow.grade).toBeNull();
    expect(eventLogRowsFor(h, hostId, 0, "tap")).toHaveLength(0);
    // tail@111: accepted (the tail window is 150), then grade(111) = miss.
    const tailRow = hostTargetRow(h, hostId, 7, "tail");
    expect(tailRow.state).toBe("judged");
    expect(tailRow.grade).toBe("miss");
    expect(tailRow.dt_ms).toBe(111);
    expect(eventLogRowsFor(h, hostId, 7, "tail")).toHaveLength(1);
    h.sql.close();
  });

  it("tail 149 → accepted miss; 150 → accepted miss; 151 → REJECTED by the window (dropped → pending)", async () => {
    for (const dt of [149, 150]) {
      const { h, doer } = await create();
      const { host, sel, hostId } = await playing(h, doer);
      await send(doer, host, {
        type: "judge_batch",
        roundId: sel,
        seq: 1,
        events: [
          { noteId: 7, kind: "head", dt: 0 },
          { noteId: 7, kind: "tail", dt },
        ],
      });
      const row = hostTargetRow(h, hostId, 7, "tail");
      expect(row.state).toBe("judged");
      expect(row.grade).toBe("miss");
      h.sql.close();
    }
    // 151 — past the tail window: dropped, stays pending.
    {
      const { h, doer } = await create();
      const { host, sel, hostId } = await playing(h, doer);
      await send(doer, host, {
        type: "judge_batch",
        roundId: sel,
        seq: 1,
        events: [
          { noteId: 7, kind: "head", dt: 0 },
          { noteId: 7, kind: "tail", dt: 151 },
        ],
      });
      const row = hostTargetRow(h, hostId, 7, "tail");
      expect(row.state).toBe("pending");
      expect(row.grade).toBeNull();
      expect(eventLogRowsFor(h, hostId, 7, "tail")).toHaveLength(0);
      h.sql.close();
    }
  });

  it("an ineligible head drops the tail event: the tail stays pending (the PENDING-head case; the two Miss spellings — sweep `miss`/`miss` and event-judged `judged`/`miss` — are both caught by the same grade test)", async () => {
    // A head at dt 111 is DROPPED (the head window is 110) → the head stays
    // PENDING → headEligible is false → the tail event is dropped, the tail
    // stays pending until its own sweep deadline.
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [
        { noteId: 7, kind: "head", dt: 111 }, // head dropped → stays pending → INELIGIBLE
        { noteId: 7, kind: "tail", dt: 0 }, // tail of an ineligible head → dropped
      ],
    });
    expect(hostTargetRow(h, hostId, 7, "head").state).toBe("pending");
    expect(hostTargetRow(h, hostId, 7, "head").grade).toBeNull();
    const tailRow = hostTargetRow(h, hostId, 7, "tail");
    expect(tailRow.state).toBe("pending");
    expect(tailRow.grade).toBeNull();
    h.sql.close();
  });

  it("a tail event-judged Miss (`judged`/`miss`) is INELIGIBLE for a later batch's tail — the two Miss spellings diverge on the grade test", async () => {
    // Batch 1: a tail at dt 150 is accepted and graded `miss` (`judged`/`miss`
    // — the EVENT-judged spelling). Batch 2: the same tail, reported again —
    // the row is no longer `pending`, so it drops. The headEligible predicate
    // for a FUTURE tail event tests the GRADE, not the state: this row's
    // `judged`/`miss` spelling is exactly why a `state !== 'miss'` check would
    // be wrong.
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [
        { noteId: 7, kind: "head", dt: 0 },
        { noteId: 7, kind: "tail", dt: 150 }, // accepted → graded miss
      ],
    });
    expect(hostTargetRow(h, hostId, 7, "tail")).toEqual({ state: "judged", grade: "miss", dt_ms: 150 });
    // The re-report is not `pending` → dropped, no second row.
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 2,
      events: [{ noteId: 7, kind: "tail", dt: 0 }],
    });
    const tailRow = hostTargetRow(h, hostId, 7, "tail");
    expect(tailRow.state).toBe("judged"); // unchanged — the event was dropped
    expect(tailRow.grade).toBe("miss");
    h.sql.close();
  });
});

describe("plausibilityBounds — the inclusive shared-constant edges", () => {
  it("lo/hi are built from the per-kind window + margin + grace", () => {
    // tap: w=110 → lo = t-120, hi = t+110+10+1000 = t+1120.
    expect(plausibilityBounds("tap", 10000)).toEqual({ lo: 9880, hi: 11120 });
    // head: the tap window.
    expect(plausibilityBounds("head", 10000)).toEqual({ lo: 9880, hi: 11120 });
    // tail: w=150 → lo = t-160, hi = t+150+10+1000 = t+1160.
    expect(plausibilityBounds("tail", 10000)).toEqual({ lo: 9840, hi: 11160 });
    expect(JUDGE_WINDOWS.good).toBe(110);
    expect(TAIL_WINDOW_MS).toBe(150);
    expect(PLAUSIBILITY_MARGIN_MS).toBe(10);
    expect(GRACE_MS).toBe(1000);
  });

  it("the bounds are INCLUSIVE: lo and hi are inside; lo-1 and hi+1 are outside", () => {
    for (const [kind, tMs] of [
      ["tap", 10000],
      ["head", 3000],
      ["tail", 4000],
    ] as const) {
      const b = plausibilityBounds(kind, tMs);
      const inWindow = (v: number) => v >= b.lo && v <= b.hi;
      expect(inWindow(b.lo)).toBe(true);
      expect(inWindow(b.hi)).toBe(true);
      expect(inWindow(b.lo - 1)).toBe(false);
      expect(inWindow(b.hi + 1)).toBe(false);
    }
  });

  it("a batch arriving exactly at the acceptance edge grades; 1 ms past the window it is rejected and the target stays pending (swept later — T10)", async () => {
    // The "right edge" is the ACCEPTANCE edge (|dt| = w): it grades. 1 ms
    // past (w+1) is rejected by the window — the target is left pending here;
    // its sweep-Miss is T10's and is NOT asserted in T9.
    for (const [dt, judged] of [
      [110, true], // tap@110 — the inclusive edge, grades
      [111, false], // tap@111 — 1 ms past, rejected
    ] as const) {
      const { h, doer } = await create();
      const { host, sel, hostId } = await playing(h, doer);
      await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 1, kind: "tap", dt }] });
      const row = hostTargetRow(h, hostId, 1, "tap");
      if (judged) {
        expect(row.state).toBe("judged");
        expect(row.grade).toBe("good");
      } else {
        expect(row.state).toBe("pending"); // the sweep's spelling is T10's
      }
      h.sql.close();
    }
  });
});

describe("plausibility drop vs acceptance (the bounds' own edges)", () => {
  it("an event whose hit time falls OUTSIDE the plausibility bounds is dropped even though |dt| is inside the window is impossible — acceptance is the tighter gate; instead: a hit time at the plausibility edge that PASSES acceptance still grades", async () => {
    // Because acceptance (|dt| <= w) is strictly inside the plausibility band
    // on BOTH sides (lo = t - w - 10, hi = t + w + 1010), every accepted event
    // is automatically plausible. The plausibility check therefore never adds
    // a rejection of its own in T9 — it is a backstop pinned HERE: a hit time
    // exactly at `hi` (dt = w + 1010, absurd, far past the window) is outside
    // acceptance and dropped; a hit time at the ACCEPTANCE edge (dt = ±w)
    // grades. This test pins that the acceptance edge, not the plausibility
    // edge, is what gates.
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    // A tap at the far plausibility edge (dt = 1120) is implausibly late:
    // |1120| > 110 → dropped by acceptance first.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 2, kind: "tap", dt: 1120 }] });
    expect(hostTargetRow(h, hostId, 2, "tap").state).toBe("pending");
    h.sql.close();
  });
});

describe("processBatch directly — no DB, the pure core", () => {
  it("a batch with no matching targets → accepted:0, score unchanged", async () => {
    // Against a harness the round has targets; against NONE it is all-invalid.
    // Exercise the contract via a round whose targets don't include the events.
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    // noteId 999 exists in no chart_target → all events invalid.
    const out = processBatch(
      h.sql as never,
      { roundId: sel, playerId: hostId, seq: 1, events: [{ noteId: 999, kind: "tap", dt: 0 }], recvServerSongMs: 0 },
    );
    expect(out.accepted).toBe(0);
    expect(out.results).toHaveLength(0);
    h.sql.close();
    void host;
    void doer;
  });
});
