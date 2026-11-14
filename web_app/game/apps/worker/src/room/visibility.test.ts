// W5 T13 — the visibility protocol's six review edge cases (+ the
// ownership + rejoin + restart contracts) on real node:sqlite.
//
// The DO's `onVisibility` is the ONLY writer of the forfeit deadline; the
// client's `hidden` is telemetry that the server stamps, arms, and may
// ignore (duplicate / stale / not-owner). The forfeit event id
// `visibility-forfeit-<episodeId>` is the once-per-episode guard.

import { describe, expect, it } from "vitest";
import { ensureSchema, type SqlLike } from "./schema.js";
import { scheduleEvent, dueEvents, type ScheduledEvent } from "./scheduler.js";
import { onVisibility, visibilityForfeitDue } from "./visibility.js";
import { VISIBILITY_FORFEIT_MS } from "@airhythm/shared";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;

/** A harness seeded with a room row + both players (slot 1 + 2), so the
 *  sender-slot ownership check has a real `players` row to match against. */
function db(): { h: Harness; tx: SqlLike } {
  const h = makeState({ code: "234567" });
  ensureSchema(h.sql);
  h.sql
    .exec(
      "INSERT INTO room (code, generation, match_seed, created_ms, phase, revision, round_attempt_id) " +
        "VALUES ('234567', 'g', ?, 0, 'PLAYING', 0, 'round-1')",
      new Uint8Array(16),
    )
    .toArray();
  h.sql
    .exec(
      "INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen) VALUES " +
        "('p1', 1, 'A', 0, 1, 0), ('p2', 2, 'B', 0, 1, 0)",
    )
    .toArray();
  return { h, tx: h.sql };
}

const T0 = 1_000_000;
const ROUND_1 = "round-1";
const ROUND_2 = "round-2";
const EP_1 = "ep-1";
const EP_2 = "ep-2";

/** Read the persisted episode row (selection_id = the room's current round). */
function ep(tx: SqlLike, episodeId: string) {
  const rows = tx
    .exec<{ hidden: number; server_received_ms: number; deadline_ms: number | null; status: string }>(
      "SELECT hidden, server_received_ms, deadline_ms, status FROM visibility_episodes WHERE episode_id = ?",
      episodeId,
    )
    .toArray();
  return rows.length === 0 ? undefined : rows[0]!;
}

function sched(tx: SqlLike, id: string): ScheduledEvent | null {
  const rows = tx
    .exec<{ id: string; kind: string; due_ms: number; payload_json: string }>(
      "SELECT id, kind, due_ms, payload_json FROM scheduled_events WHERE id = ?",
      id,
    )
    .toArray();
  if (rows.length === 0) return null;
  const r = rows[0]!;
  return {
    id: r.id,
    kind: r.kind as ScheduledEvent["kind"],
    dueMs: r.due_ms,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    status: "pending",
    failedAtMs: null,
    lastError: null,
    attemptCount: 0,
  };
}

describe("W5 T13 — onVisibility (six review edge cases + ownership)", () => {
  it("hidden arms visibility-forfeit-<episodeId> at serverReceivedAt + VISIBILITY_FORFEIT_MS", () => {
    const { tx } = db();
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    expect(r).toEqual({ armed: true, cancelled: false, ignored: null });
    expect(ep(tx, EP_1)).toMatchObject({ hidden: 1, server_received_ms: T0, deadline_ms: T0 + VISIBILITY_FORFEIT_MS, status: "open" });
    const s = sched(tx, `visibility-forfeit-${EP_1}`);
    expect(s).not.toBeNull();
    expect(s!.dueMs).toBe(T0 + VISIBILITY_FORFEIT_MS);
    expect(s!.payload).toMatchObject({ episodeId: EP_1, roundId: ROUND_1, slot: 1 });
  });

  it("a duplicate hidden does NOT re-arm (the deadline is unchanged)", () => {
    const { tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    const before = sched(tx, `visibility-forfeit-${EP_1}`);
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 + 5_000 });
    expect(r).toEqual({ armed: false, cancelled: false, ignored: "duplicate" });
    const after = sched(tx, `visibility-forfeit-${EP_1}`);
    expect(after!.dueMs).toBe(before!.dueMs);
    expect(ep(tx, EP_1)!.server_received_ms).toBe(T0); // NOT re-stamped
  });

  it("the FIRST visible with a valid episode CLEARS the persisted status to 'cleared', nulls deadline_ms, and the scheduled forfeit is a no-op when it later fires (P0-3)", () => {
    const { tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: false, nowMs: T0 + 1_000 });
    expect(r).toEqual({ armed: false, cancelled: true, ignored: null });
    const row = ep(tx, EP_1)!;
    expect(row.status).toBe("cleared");
    expect(row.deadline_ms).toBeNull();
    // the armed event still EXISTS in scheduled_events until it fires — the
    // reconciler no-ops it because status='cleared':
    const outcome = visibilityForfeitDue(tx, sched(tx, `visibility-forfeit-${EP_1}`)!);
    expect(outcome).toEqual({ kind: "obsolete" });
  });

  it("a SECOND visible on the same episode is a no-op duplicate (status already 'cleared')", () => {
    const { tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: false, nowMs: T0 + 1_000 });
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: false, nowMs: T0 + 2_000 });
    expect(r).toEqual({ armed: false, cancelled: false, ignored: "duplicate" });
    expect(ep(tx, EP_1)!.status).toBe("cleared");
  });

  it("visible arriving AT the deadline: the persisted absolute deadline wins (no cancel)", () => {
    const { tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    // The forfeit FIRES exactly at the deadline first (the persisted clock wins):
    const fired = visibilityForfeitDue(tx, sched(tx, `visibility-forfeit-${EP_1}`)!);
    expect(fired).toMatchObject({ kind: "applied" });
    expect(ep(tx, EP_1)!.status).toBe("fired");
    // The visible arriving AT that same instant must NOT cancel a fired forfeit:
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: false, nowMs: T0 + VISIBILITY_FORFEIT_MS });
    expect(r).toEqual({ armed: false, cancelled: false, ignored: "duplicate" });
    expect(ep(tx, EP_1)!.status).toBe("fired");
  });

  it("a stale event (older roundId, or a previous episodeId) is dropped", () => {
    const { tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    // stale roundId — the current round is round-2 in the row under test:
    const r1 = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_2 } as never, slot: 1, episodeId: EP_2, roundId: ROUND_1, hidden: true, nowMs: T0 + 1_000 });
    expect(r1).toEqual({ armed: false, cancelled: false, ignored: "stale" });
    expect(ep(tx, EP_2)).toBeUndefined(); // never inserted
    const rows = tx.exec("SELECT COUNT(*) AS n FROM visibility_episodes WHERE episode_id = ?", EP_2).toArray();
    expect(rows[0]!.n).toBe(0);
    // stale episodeId — same round, but the row already carries this episode
    // under a PRIOR round's identity (roundId mismatch on the persisted row):
    const r2 = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_2, hidden: true, nowMs: T0 + 2_000 });
    expect(r2).toEqual({ armed: false, cancelled: false, ignored: "stale" });
    expect(ep(tx, EP_1)!.status).toBe("open"); // the EP_1 row untouched
  });

  it("a visibility frame from a player who does not own the sender's slot is rejected (no cross-player forgery)", () => {
    const { tx } = db();
    // p2's socket sends hidden for SLOT 1 — p2 does not own slot 1:
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 2, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0, senderSlot: 1 });
    expect(r).toEqual({ armed: false, cancelled: false, ignored: "not-owner" });
    expect(sched(tx, `visibility-forfeit-${EP_1}`)).toBeNull(); // nothing armed
    expect(tx.exec("SELECT COUNT(*) AS n FROM visibility_episodes").one().n).toBe(0);
  });

  it("a rejoin/return event CLEARS both counters (visibility and disconnect)", () => {
    const { tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    // the socket drops mid-round: the disconnect counter rises (connected=0,
    // disconnect_generation++), mirroring the DO's socket-close path:
    tx.exec("UPDATE players SET connected = 0, disconnect_generation = disconnect_generation + 1 WHERE slot = 1");
    // …the player returns (a fresh episode, the rejoin's `visible`):
    const r = onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_2, roundId: ROUND_1, hidden: false, nowMs: T0 + 30_000 });
    expect(r).toEqual({ armed: false, cancelled: false, ignored: null });
    // BOTH counters cleared: the visibility episode closed AND the disconnect
    // generation reset (connected=1, generation back to 0):
    const p = tx.exec<{ connected: number; disconnect_generation: number }>("SELECT connected, disconnect_generation FROM players WHERE slot = 1").one();
    expect(p.connected).toBe(1);
    expect(p.disconnect_generation).toBe(0);
    expect(ep(tx, EP_1)!.status).toBe("cleared");
    expect(tx.exec("SELECT COUNT(*) AS n FROM visibility_episodes WHERE status = 'open'").one().n).toBe(0);
  });

  it("the forfeit event fires ONCE per episodeId even after a DO restart", () => {
    const { h, tx } = db();
    onVisibility(tx, { row: { code: "234567", round_attempt_id: ROUND_1 } as never, slot: 1, episodeId: EP_1, roundId: ROUND_1, hidden: true, nowMs: T0 });
    // restart: the event rows SURVIVE (durable storage) — replay the pass.
    // The real dispatcher (`processDueEvents`) marks the row 'processed' in
    // the same tx after a successful apply; mirror that here so the second
    // pass has nothing due.
    const pass = (): Array<{ kind: string; effects?: unknown[] }> => {
      const due = dueEvents(tx, T0 + VISIBILITY_FORFEIT_MS + 1);
      const out: Array<{ kind: string; effects?: unknown[] }> = [];
      for (const e of due) {
        out.push(visibilityForfeitDue(tx, e));
        tx.exec("UPDATE scheduled_events SET status = 'processed' WHERE id = ?", e.id);
      }
      return out;
    };
    const first = pass();
    expect(first[0]!.kind).toBe("applied");
    expect(ep(tx, EP_1)!.status).toBe("fired");
    const second = pass();
    expect(second).toEqual([]); // nothing due — already processed
    expect(h.alarm()).toBeNull();
  });
});
