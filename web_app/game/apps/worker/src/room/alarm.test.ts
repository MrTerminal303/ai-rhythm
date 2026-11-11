// W4 T11 — the physical-alarm reconciliation (T11 brief step 1).
//
// `syncPhysicalAlarm` arms the DO's physical alarm from the PERSISTED
// `room.next_alarm_ms` column — the durable authority. The four cases:
//
//  - next_alarm_ms in the PAST with NO physical alarm → arm that persisted
//    instant (already due); reconciliation therefore runs immediately
//    rather than 30 min later;
//  - a physical alarm that DISAGREES with SQLite is REPLACED by the
//    persisted value, never the reverse;
//  - next_alarm_ms NULL with a physical alarm → deleteAlarm;
//  - syncPhysicalAlarm never derives `desired` from now(): a storage whose
//    `getAlarm()` is fixed shows setAlarm receives EXACTLY the persisted
//    value, whatever the wall clock reads.

import { describe, expect, it } from "vitest";
import { syncPhysicalAlarm, rearmEarliest, type StorageLike } from "./alarm.js";
import type { RoomRow } from "./schema.js";

/** A fake storage: records every alarm call, never touches the wall clock. */
function fakeStorage(getAlarmValue: () => number | null): {
  storage: StorageLike & { getAlarm(): number | null };
  calls: { op: "set" | "delete"; t?: number }[];
} {
  const calls: { op: "set" | "delete"; t?: number }[] = [];
  const storage = {
    getAlarm: getAlarmValue,
    setAlarm: (t: number) => {
      calls.push({ op: "set", t });
    },
    deleteAlarm: () => {
      calls.push({ op: "delete" });
    },
    sql: null as never,
  };
  return { storage, calls };
}

function row(overrides: Partial<RoomRow>): RoomRow {
  return {
    code: "234567",
    generation: "gen",
    host_id: "h",
    match_seed: new Uint8Array(16),
    created_ms: 0,
    phase: "LOBBY",
    revision: 0,
    selected_pool_id: null,
    selected_content_hash: null,
    round_attempt_id: null,
    next_alarm_ms: null,
    next_alarm_kind: null,
    last_result_json: null,
    result_created_ms: null,
    format: "BO3",
    match_id: null,
    player1_wins: 0,
    player2_wins: 0,
    rounds_finalized: 0,
    pick_attempt_id: null,
    pick_attempt_number: 0,
    pick_attempt_started_ms: null,
    pick_attempt_deadline_ms: null,
    picker_slot: null,
    preparing_started_ms: null,
    preparing_deadline_ms: null,
    preparing_extended: 0,
    match_result_json: null,
    match_end_reason: null,
    ...overrides,
  };
}

describe("syncPhysicalAlarm", () => {
  it("arms a PAST persisted instant when no physical alarm exists (an already-due wakeup)", () => {
    const past = Date.now() - 60_000; // the persisted deadline is an hour… no, a minute… PAST
    const { storage, calls } = fakeStorage(() => null);
    syncPhysicalAlarm(storage, past);
    expect(calls).toEqual([{ op: "set", t: past }]);
  });

  it("REPLACES a disagreeing physical alarm with the persisted value (SQLite wins)", () => {
    const { storage, calls } = fakeStorage(() => 1_000); // the physical alarm claims 1000
    const persisted = 42;
    syncPhysicalAlarm(storage, persisted);
    // The persisted value is armed verbatim — the old value is simply
    // overwritten; the reverse (copying `have` into SQLite) never happens.
    expect(calls).toEqual([{ op: "set", t: 42 }]);
    expect(calls[0]!.t).toBe(42);
    expect(calls[0]!.t).not.toBe(1_000);
  });

  it("NULL next_alarm_ms with a physical alarm → deleteAlarm", () => {
    const { storage, calls } = fakeStorage(() => 9_999);
    syncPhysicalAlarm(storage, null);
    expect(calls).toEqual([{ op: "delete" }]);
  });

  it("NULL next_alarm_ms without a physical alarm → still deleteAlarm (idempotent)", () => {
    const { storage, calls } = fakeStorage(() => null);
    syncPhysicalAlarm(storage, null);
    expect(calls).toEqual([{ op: "delete" }]);
  });

  it("never derives `desired` from now(): setAlarm receives EXACTLY the persisted value", () => {
    // A storage whose getAlarm is fixed at one instant; pass a value the
    // wall clock could never have produced on its own and assert the
    // exact pass-through.
    const { storage, calls } = fakeStorage(() => 1999_0101_000_000);
    const desired = 12_345;
    syncPhysicalAlarm(storage, desired);
    expect(calls.map((c) => c.t)).toEqual([12_345]);
  });
});

describe("rearmEarliest — the earliest deadline policy", () => {
  it("a disconnect during PLAYING arms the fallback sweep only when it is EARLIER than the chart end", () => {
    const now = 1_000_000;
    void now;
    const mk = (room: RoomRow, disconnected: number): number | null => {
      const { storage } = fakeStorage(() => null);
      return rearmEarliest(storage, room, { now, disconnectedCount: disconnected });
    };
    // The persisted deadline IS the chart end (the finalization/fallback
    // writer set it). A disconnected player owes the 1 s fallback sweep:
    // it is armed only when it is EARLIER than the persisted deadline.
    const chartEnd = now + 2000; // chart end is 2 s out — later than 1 s
    expect(mk(row({ phase: "PLAYING", next_alarm_ms: chartEnd }), 1)).toBe(now + 1000);
    // chart end 500 ms PAST now: the fallback (1 s) would POSTPONE it —
    // the persisted deadline wins, never postponed.
    const chartEndSoon = now + 500;
    expect(mk(row({ phase: "PLAYING", next_alarm_ms: chartEndSoon }), 1)).toBe(chartEndSoon);
    // No disconnected player: the fallback is NOT armed (spec §5.9b arms
    // it only while a player is connected = 0).
    expect(mk(row({ phase: "PLAYING", next_alarm_ms: chartEnd }), 0)).toBe(chartEnd);
  });

  it("a RECONNECT clears the fallback: the persisted deadline alone stands", () => {
    const now = 5;
    const { storage } = fakeStorage(() => null);
    const chartEnd = now + 40_000;
    // Disconnected: the fallback is owed.
    expect(rearmEarliest(storage, row({ phase: "PLAYING", next_alarm_ms: chartEnd }), { now, disconnectedCount: 1 })).toBe(now + 1000);
    // Reconnected: no disconnected player — the chart end returns, undisturbed.
    expect(rearmEarliest(storage, row({ phase: "PLAYING", next_alarm_ms: chartEnd }), { now, disconnectedCount: 0 })).toBe(chartEnd);
  });

  it("returning to LOBBY from ROUND_RESULT arms idle expiry on the LOGICAL boundary, not now + 30 min", () => {
    const now = 100_000;
    const { storage } = fakeStorage(() => null);
    // A played round's result was created at the logical boundary (D38) and
    // advances 4000 past it; the LOBBY idle expiry arms 30 min past THAT —
    // a 60 s-late handler that returned to the lobby earlier armed it at
    // `now + 30 min`, so the logical boundary must not be postponed either.
    const resultCreated = 50_000; // in the PAST: the handler is 50 s late
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: resultCreated + 4000 + 1_800_000, result_created_ms: resultCreated }), { now, disconnectedCount: 0 })).toBe(
      resultCreated + 4000 + 1_800_000, // the logical boundary — not now + 30 min
    );
    // …and when the logical boundary is FURTHER than now + 30 min (the
    // handler is early), now + 30 min wins (the earliest deadline still
    // holds).
    const earlyResultCreated = now + 1_900_000; // 31 min from now
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: earlyResultCreated + 4000 + 1_800_000, result_created_ms: earlyResultCreated }), { now, disconnectedCount: 0 })).toBe(
      earlyResultCreated + 4000 + 1_800_000,
    );
  });

  it("an idle LOBBY with a fresh activity arms now + 30 min", () => {
    const now = 7;
    const { storage } = fakeStorage(() => null);
    const got = rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: null }), { now, disconnectedCount: 0 });
    expect(got).toBe(now + 1_800_000);
  });

  it("an earlier persisted LOBBY deadline is NEVER postponed by the activity", () => {
    const now = 7;
    const { storage } = fakeStorage(() => null);
    // The room was created 30 min ago with its deadline 10 s from now: the
    // join/activity must not push it to now + 30 min.
    const persisted = now + 10_000;
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: persisted }), { now, disconnectedCount: 0 })).toBe(persisted);
  });

  it("ROUND_RESULT advances on the persisted result_created_ms (D38), with the fallback only when disconnected", () => {
    const now = 1_000;
    const { storage } = fakeStorage(() => null);
    const created = now + 3_000;
    // Connected: the result advance (created + 4000) is the deadline.
    expect(rearmEarliest(storage, row({ phase: "ROUND_RESULT", next_alarm_ms: created + 4000, result_created_ms: created }), { now, disconnectedCount: 0 })).toBe(created + 4000);
    // Disconnected AND the advance is later than the fallback: fallback wins.
    const lateAdvance = now + 50_000;
    expect(rearmEarliest(storage, row({ phase: "ROUND_RESULT", next_alarm_ms: lateAdvance, result_created_ms: lateAdvance - 4000 }), { now, disconnectedCount: 1 })).toBe(now + 1000);
  });
});
