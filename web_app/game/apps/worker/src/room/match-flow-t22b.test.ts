// T22b — the DO win-bump: `finalizePlayingRound` bumps the match's win
// counters + `rounds_finalized` in the SAME `transactionSync` as the
// `ROUND_RESULT` phase move (atomic, gated on the commit — a stale guard
// returns early WITHOUT running the bump, so a concurrent finalizer's
// round never double-bumps). The plan gap this closes: `decideMatch`
// READS these counters to drive `advance` vs `winner`, but nothing WROTE
// them — a live BO3 played to 0–0 forever and the series could never
// clinch (the T22.3b spec's `player1Wins === 2` / `endReason = "clinch"`
// assertion is reachable only with this fix).
//
// The harness: `makeState`'s node:sqlite view (the same SQL the DO runs,
// the same commit/rollback semantics). The winners are DERIVED from the
// seeded `event_log` outcomes through the REAL `replayDecisions` (the
// §5.6d cross-check path), not stubbed: p1-win = p1's outcomes carry the
// full grades while p2's carry none (p2 sweeps to all-Miss); the draw =
// no log rows at all (both sweep to all-Miss, equal scores).

import { describe, expect, it } from "vitest";
import { decideMatch } from "@airhythm/shared";
import { finalizePlayingRound, type ReconcileDeps, type RoundResult } from "./reconcile.js";
import { makeState } from "../test-harness.js";

type H = ReturnType<typeof makeState>;

function roomRow(h: H): Record<string, unknown> {
  const rows = h.sql.exec<Record<string, unknown>>("SELECT * FROM room WHERE code = '234567'").toArray();
  return rows[0]!;
}

function seedPlayingRound(h: H, a: { winner: "p1" | "p2" | "draw"; roundId?: string; phase?: string }): void {
  const roundId = a.roundId ?? "r1";
  const seed = new Uint8Array(16);
  h.sql.exec(
    `INSERT INTO room (code, generation, host_id, match_seed, created_ms, phase, revision,
       next_alarm_ms, next_alarm_kind, format, match_id, round_attempt_id,
       player1_wins, player2_wins, rounds_finalized)
     VALUES ('234567', 'g', 'h', ?, 0, ?, 0, NULL, NULL, 'BO3', ?, ?, 0, 0, 0)`,
    seed,
    a.phase ?? "PLAYING",
    "00".repeat(16),
    roundId,
  );
  h.sql.exec(
    "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, start_at_ms, chart_end_ms) VALUES (?, 'short', 'short', 'h', 0, 10000)",
    roundId,
  );
  // The players table (both slots) + the chart (two shared targets):
  // `replayDecisions` reads BOTH tables.
  h.sql.exec(
    "INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen) VALUES ('u1', 1, 'one', 0, 1, 0), ('u2', 2, 'two', 0, 1, 0)",
  );
  h.sql.exec(
    "INSERT INTO chart_targets (round_id, note_id, kind, t_ms, max_window_ms) VALUES (?, 0, 'tap', 1000, 300), (?, 1, 'tap', 2000, 300)",
    roundId,
    roundId,
  );
  const batch = (order: number, pid: string, outcomes: Array<{ noteId: number; kind: string; grade: string | null }>) =>
    h.sql.exec(
      "INSERT INTO event_log (round_id, log_order, entry_kind, player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json) VALUES (?, ?, 'batch', ?, 0, NULL, 1000, ?)",
      roundId,
      order,
      pid,
      JSON.stringify(outcomes),
    );
  if (a.winner === "p1") {
    // p1 perfects both shared targets; p2 has no log rows (sweeps to
    // all-Miss) → p1's score > 0 = p2's score.
    batch(0, "u1", [
      { noteId: 0, kind: "tap", grade: "perfect" },
      { noteId: 1, kind: "tap", grade: "perfect" },
    ]);
  } else if (a.winner === "p2") {
    batch(0, "u2", [
      { noteId: 0, kind: "tap", grade: "perfect" },
      { noteId: 1, kind: "tap", grade: "perfect" },
    ]);
  }
  // draw: no log rows at all — both players sweep to all-Miss (equal 0).
}

function deps(h: H, now: number): ReconcileDeps {
  const s = h.state.storage as unknown as ReconcileDeps["storage"];
  return {
    db: h.sql as unknown as ReconcileDeps["db"],
    storage: s,
    sockets: () => [],
    now,
    code: "234567",
    generation: "g",
    slotSocketGen: () => null,
  };
}

function finalize(h: H, winner: "p1" | "p2" | "draw"): Promise<{ persisted: boolean; result: RoundResult }> {
  seedPlayingRound(h, { winner });
  return finalizePlayingRound(h.sql, h.state.storage as unknown as ReconcileDeps["storage"], {
    code: "234567",
    roundId: "r1",
    now: 4_000_000_000, // the D38 logical boundary — a fixed constant, not Date.now()
    startMs: 0,
    chartEndMs: 10_000,
    totalTargets: 2,
    playerIds: ["u1", "u2"],
  });
}

describe("T22b — the win-bump in `finalizePlayingRound` (the plan gap)", () => {
  it("a p1-win round bumps `player1_wins` 0→1 + `rounds_finalized` 0→1", async () => {
    const h = makeState();
    const res = await finalize(h, "p1");
    expect(res.persisted).toBe(true);
    expect((res.result as { winner: string }).winner).toBe("p1");
    const row = roomRow(h);
    expect(row.player1_wins).toBe(1);
    expect(row.player2_wins).toBe(0);
    expect(row.rounds_finalized).toBe(1);
    h.sql.close();
  });

  it("a p2-win round bumps `player2_wins` 0→1 + `rounds_finalized` 0→1", async () => {
    const h = makeState();
    const res = await finalize(h, "p2");
    expect(res.persisted).toBe(true);
    expect((res.result as { winner: string }).winner).toBe("p2");
    const row = roomRow(h);
    expect(row.player1_wins).toBe(0);
    expect(row.player2_wins).toBe(1);
    expect(row.rounds_finalized).toBe(1);
    h.sql.close();
  });

  it("a draw round bumps NEITHER win counter but bumps `rounds_finalized` 0→1", async () => {
    const h = makeState();
    const res = await finalize(h, "draw");
    expect(res.persisted).toBe(true);
    // Spec §2.2: a no-winner round never auto-awards — the counters stay
    // 0 while the round itself IS finalized.
    expect((res.result as { winner: string }).winner).toBe("draw");
    const row = roomRow(h);
    expect(row.player1_wins).toBe(0);
    expect(row.player2_wins).toBe(0);
    expect(row.rounds_finalized).toBe(1);
    h.sql.close();
  });

  it("a STALE finalize (the room left PLAYING) does NOT bump the counters", async () => {
    const h = makeState();
    // Seed the p1-win round, then move the room out of PLAYING (a
    // concurrent finalizer's phase move) BEFORE the B transaction: the
    // stale guard returns early WITHOUT running the bump — no commit, no
    // double-bump.
    seedPlayingRound(h, { winner: "p1", phase: "ROUND_RESULT" });
    const res = await finalizePlayingRound(h.sql, h.state.storage as unknown as ReconcileDeps["storage"], {
      code: "234567",
      roundId: "r1",
      now: 4_000_000_000,
      startMs: 0,
      chartEndMs: 10_000,
      totalTargets: 2,
      playerIds: ["u1", "u2"],
    });
    expect(res.persisted).toBe(false);
    const row = roomRow(h);
    expect(row.player1_wins).toBe(0);
    expect(row.player2_wins).toBe(0);
    expect(row.rounds_finalized).toBe(0);
    h.sql.close();
  });
});

describe("T22b — `decideMatch`'s live assertions (the counters it READS are now WRITTEN)", () => {
  it("a BO3 at 1–0 after r2 (rounds_finalized = 2) → `advance` (NOT a winner)", () => {
    // The live assertion that r2 of a BO3 does NOT clinch: 1 win < 2
    // required + 2 rounds < 3 scheduled → the series advances to r3.
    expect(
      decideMatch({ format: "BO3", player1Wins: 1, player2Wins: 0, scheduledRounds: 3, roundsFinalized: 2 }),
    ).toEqual({ kind: "advance" });
  });

  it("a BO3 at 2–0 (rounds_finalized = 2) → `winner` p1 (the clinch)", () => {
    // The clinch the plan gap made UNREACHABLE: 2 wins >= 2 required →
    // the match terminates at r2 (the T22.3b spec's terminal verdict).
    expect(
      decideMatch({ format: "BO3", player1Wins: 2, player2Wins: 0, scheduledRounds: 3, roundsFinalized: 2 }),
    ).toEqual({ kind: "winner", winner: "p1" });
  });
});

// Test 7 (the brief's forfeit-by-timeout path): VERIFIED ABSENT — no
// `rounds_finalized` bump to add. The only writers of a `ROUND_RESULT`
// phase are: (1) `finalizePlayingRound`'s B transaction (the played round —
// now the bump site); (2) the DO's `handleHashMismatch` pre-start forfeit
// (room-do.ts, §5.9a — ALWAYS carries a winner = the opponent, so it is a
// WIN, not a "no-winner forfeit round"; it also predates the
// `rounds` row's activation, so `decideMatch` never counts it). The
// PREPARING deadline-second branch (reconcile.ts, `preparing_extended = 1`)
// deliberately stays in PREPARING (the PONYTAIL marker defers the forfeit
// to the DO's message handler, which lands through `handleHashMismatch`).
// No path writes `ROUND_RESULT` without `finalizePlayingRound` on a played
// round, so there is no forfeit-side `rounds_finalized` bump to add.
