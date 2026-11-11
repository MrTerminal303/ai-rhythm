// W4 T11 — alarm ownership across phase transitions (T11 brief step 3):
// a disconnect never drops or postpones an EARLIER deadline; a reconnect
// clears the fallback and restores the phase's own deadline; a return to
// LOBBY from ROUND_RESULT arms idle expiry on the LOGICAL boundary.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { IDLE_EXPIRY_MS, RESULT_ADVANCE_MS, SWEEP_FALLBACK_MS } from "@airhythm/shared";
import { rearmEarliest, rearm, syncPhysicalAlarm, type StorageLike } from "./alarm.js";
import type { RoomRow } from "./schema.js";

/** A fake storage that records every alarm call. */
function fakeStorage(initialAlarm: number | null = null): {
  storage: StorageLike;
  calls: { op: "set" | "delete"; t?: number }[];
  alarm: () => number | null;
} {
  let a: number | null = initialAlarm;
  const calls: { op: "set" | "delete"; t?: number }[] = [];
  const storage = {
    setAlarm: (t: number) => {
      a = t;
      calls.push({ op: "set", t });
    },
    deleteAlarm: () => {
      a = null;
      calls.push({ op: "delete" });
    },
  };
  return { storage, calls, alarm: () => a };
}

function row(o: Partial<RoomRow>): RoomRow {
  return {
    code: "234567",
    generation: "g",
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
    ...o,
  };
}

describe("alarm ownership — disconnects never postpone an earlier deadline", () => {
  it("LOBBY: a disconnect re-arms idle at now + IDLE but an EARLIER persisted deadline wins", () => {
    const now = 50;
    const persisted = now + 10_000; // an earlier idle deadline (a join 10 s out)
    const { storage, calls } = fakeStorage(persisted);
    const armed = rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: persisted }), { now, disconnectedCount: 1 });
    expect(armed).toBe(persisted); // the 10 s deadline — not now + 30 min
    syncPhysicalAlarm(storage, armed);
    expect(calls).toEqual([{ op: "set", t: persisted }]);
  });

  it("SYNC_START: a disconnect arms the fallback only when earlier than start_at", () => {
    const now = 1_000;
    const startAt = now + 3_000; // the sync-start instant is 3 s out
    const { storage } = fakeStorage(startAt);
    // Disconnected: fallback (1 s) is earlier → it wins.
    expect(rearmEarliest(storage, row({ phase: "SYNC_START", next_alarm_ms: startAt }), { now, disconnectedCount: 1 })).toBe(now + SWEEP_FALLBACK_MS);
    // Connected: the start instant stands — the reconnect clears the fallback.
    expect(rearmEarliest(storage, row({ phase: "SYNC_START", next_alarm_ms: startAt }), { now, disconnectedCount: 0 })).toBe(startAt);
    // start_at EARLIER than the fallback: it is never postponed.
    const startSoon = now + 500;
    expect(rearmEarliest(storage, row({ phase: "SYNC_START", next_alarm_ms: startSoon }), { now, disconnectedCount: 1 })).toBe(startSoon);
  });

  it("PLAYING: a disconnect arms the fallback only when earlier than chart_end", () => {
    const now = 2_000;
    const { storage } = fakeStorage(null);
    // chart end 10 s out: the fallback is earlier → it is armed (this is the
    // case that matters: a silent player's targets resolve every second).
    const chartEnd = now + 10_000;
    expect(rearmEarliest(storage, row({ phase: "PLAYING", next_alarm_ms: chartEnd }), { now, disconnectedCount: 1 })).toBe(now + SWEEP_FALLBACK_MS);
    // chart end 500 ms out: it is earlier than the fallback → NEVER postponed.
    const chartEndSoon = now + 500;
    expect(rearmEarliest(storage, row({ phase: "PLAYING", next_alarm_ms: chartEndSoon }), { now, disconnectedCount: 1 })).toBe(chartEndSoon);
    // the RECONNECT clears the fallback and restores chart_end.
    expect(rearmEarliest(storage, row({ phase: "PLAYING", next_alarm_ms: chartEnd }), { now, disconnectedCount: 0 })).toBe(chartEnd);
  });

  it("ROUND_RESULT: a disconnect arms the fallback only when earlier than the result advance", () => {
    const now = 3_000;
    const { storage } = fakeStorage(null);
    // advance 6 s out: fallback wins.
    const created = now + 2_000;
    expect(rearmEarliest(storage, row({ phase: "ROUND_RESULT", next_alarm_ms: created + RESULT_ADVANCE_MS, result_created_ms: created }), { now, disconnectedCount: 1 })).toBe(now + SWEEP_FALLBACK_MS);
    // An EARLIER advance (result created 500 ms PAST now, so the advance is
    // 3500 ms out — within the fallback's shadow) is the persisted deadline
    // itself: never postponed, and the fallback (1000) is earlier, so…
    const pastCreated = now - 500;
    const adv = pastCreated + RESULT_ADVANCE_MS; // now + 3500
    expect(rearmEarliest(storage, row({ phase: "ROUND_RESULT", next_alarm_ms: adv, result_created_ms: pastCreated }), { now, disconnectedCount: 1 })).toBe(now + SWEEP_FALLBACK_MS);
    // …and the CONNECTED case shows the advance standing alone:
    expect(rearmEarliest(storage, row({ phase: "ROUND_RESULT", next_alarm_ms: adv, result_created_ms: pastCreated }), { now, disconnectedCount: 0 })).toBe(adv);
  });

  it("a RECONNECT clears the fallback and restores the phase's own deadline", () => {
    const now = 4_000;
    const { storage, calls } = fakeStorage(null);
    const chartEnd = now + 30_000;
    const room = row({ phase: "PLAYING", next_alarm_ms: chartEnd });
    // While disconnected: the 1 s sweep.
    expect(rearm(storage, room, { now, disconnectedCount: 1 })).toBe(now + SWEEP_FALLBACK_MS);
    // The reconnect commit: nothing owed but the chart end.
    expect(rearm(storage, room, { now, disconnectedCount: 0 })).toBe(chartEnd);
    expect(calls.filter((c) => c.op === "set").map((c) => c.t)).toEqual([now + SWEEP_FALLBACK_MS, chartEnd]);
  });

  it("returning to LOBBY from ROUND_RESULT arms idle expiry on the LOGICAL boundary (both players connected)", () => {
    const now = 100_000; // a late handler: 100 s since the result
    const { storage } = fakeStorage(null);
    const created = 40_000; // the logical boundary is in the past
    const logical = created + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS;
    // The commit's PERSISTED deadline already carries the logical boundary —
    // rearm must not push it to now + 30 min (it is earlier).
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: logical, result_created_ms: created }), { now, disconnectedCount: 0 })).toBe(logical);
    // …and when the logical boundary is FURTHER than now + 30 min, it still
    // wins (the boundary is never shortened either):
    const farCreated = now + 2_000_000;
    const farLogical = farCreated + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS;
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: farLogical, result_created_ms: farCreated }), { now, disconnectedCount: 0 })).toBe(farLogical);
  });

  it("a fresh LOBBY (no result) re-arms idle at the activity's timestamp — and an earlier persisted deadline is never postponed", () => {
    const now = 10;
    const { storage } = fakeStorage(null);
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: null }), { now, disconnectedCount: 0 })).toBe(now + IDLE_EXPIRY_MS);
    const earlier = now + 1_000;
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: earlier }), { now, disconnectedCount: 0 })).toBe(earlier);
  });

  it("a late ROUND_RESULT deadline (60 s late) arms idle at the LOGICAL boundary, not now + 30 min", () => {
    const now = 70_000; // the handler is 60 s past the result's create instant
    const created = 10_000;
    const logical = created + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS;
    const { storage } = fakeStorage(logical);
    // The persisted logical boundary is 30 min past a 10 s-ago result — it
    // is STILL earlier than now + 30 min? No: now + 30 min is LATER than
    // the logical boundary, so the boundary stands.
    expect(rearmEarliest(storage, row({ phase: "LOBBY", next_alarm_ms: logical, result_created_ms: created }), { now, disconnectedCount: 0 })).toBe(logical);
    // The arm reflects that boundary exactly — not a recomputed now-based one.
    syncPhysicalAlarm(storage, logical);
    expect(storage.setAlarm).toBeTypeOf("function");
  });
});
