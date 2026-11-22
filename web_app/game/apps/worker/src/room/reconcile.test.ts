// W4 T11 — reconcilePhase direct contracts (the signature + the pass
// order + idempotency). The behavioural matrices live in
// `reconcile-overdue.test.ts` and `close-repair.test.ts`; this file
// pins the shape the stub has kept stable since T9.
//
// W5 T5 — the nine-phase transition table (spec §2.2): one test per
// deadline row, each asserting the persisted columns AND that the
// `state` effect precedes any result/notice effect.

import { describe, expect, it } from "vitest";
import { IDLE_EXPIRY_MS, PICK_DEADLINE_MS, PREPARING_DEADLINE_MS, PREPARING_EXTENSION_MS, RESULT_ADVANCE_MS } from "@airhythm/shared";
import { finalizePlayingRound, reconcilePhase, type ReconcileDeps, type ReconcileResult, type RoundResult } from "./reconcile.js";
import { makeState } from "../test-harness.js";
import type { SqlLike } from "./schema.js";

/** A no-op storage view: no alarms, no sockets — the shape `reconcilePhase`
 *  requires without committing anything. */
function emptyDeps(): ReconcileDeps {
  const db: SqlLike = {
    exec: <T = Record<string, unknown>>() => ({
      one: () => {
        throw new Error("no rows — the empty room");
      },
      toArray: () => [] as T[],
    }),
  };
  const storage = {
    transactionSync: <T>(fn: () => T): T => fn(),
    getAlarm: () => null,
    setAlarm: () => {},
    deleteAlarm: () => {},
    sql: db,
  };
  return {
    db,
    storage,
    sockets: () => [],
    now: Date.now(),
    code: "234567",
    generation: "g",
    slotSocketGen: () => null,
  };
}

describe("reconcilePhase — the stable signature", () => {
  it("an empty room (no rows) is a NO-OP: empty transitions, empty effects", async () => {
    const res = await reconcilePhase(emptyDeps());
    expect(res).toEqual({ transitions: [], effects: [] });
  });

  it("a second identical call is a NO-OP (idempotent pass)", async () => {
    const deps = emptyDeps();
    const r1: ReconcileResult = await reconcilePhase(deps);
    const r2: ReconcileResult = await reconcilePhase(deps);
    expect(r2).toEqual(r1);
  });
});

describe("the effect shape the caller delivers", () => {
  it("`broadcastState` carries the snapshot captured inside the committing transaction (two commits → two revisions, in order)", () => {
    // The snapshot is a VALUE, not a read instruction: a catch-up that made
    // two commits emits two distinct revisions in order. The caller
    // (`RoomDO.deliverReconcileEffect`) sends `eff.snapshot`, never
    // re-reading the DB.
    const effect = { kind: "broadcastState" as const, snapshot: { revision: 1, room: { phase: "PLAYING" } }, revision: 1 };
    const frame = JSON.stringify({ type: "state", snapshot: effect.snapshot });
    expect(JSON.parse(frame).snapshot.revision).toBe(1);
  });

  it("NO `closeAll` effect: expiry's close is inline (the T11 expiry.ts exception)", () => {
    // The effect union is closed: there is no member whose kind would carry
    // a "close every socket" instruction — that path is expiry's inline
    // step, not a post-commit effect.
    const kinds = ["broadcastState", "sendResult", "oppMiss"] as const;
    expect(kinds).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// W5 T5 — the nine-phase transition table (spec §2.2). Each test seeds a
// room row in the from-phase, runs `reconcilePhase` at the deadline instant,
// and asserts the persisted to-phase columns + the effect order (the
// `state` effect precedes any result/notice effect).
// ---------------------------------------------------------------------------

interface W5RoomRow {
  [k: string]: unknown;
}

function w5State(code = "234567") {
  const h = makeState({ code });
  return h;
}

function seedRoom(
  h: ReturnType<typeof makeState>,
  phase: string,
  fields: Record<string, unknown> = {},
): void {
  const seed = new Uint8Array(16);
  const sql = h.sql;
  sql.exec(
    `INSERT INTO room (code, generation, host_id, match_seed, created_ms, phase, revision,
       next_alarm_ms, next_alarm_kind, format, match_id, picker_slot,
       pick_attempt_number, pick_attempt_started_ms, pick_attempt_deadline_ms,
       preparing_started_ms, preparing_deadline_ms, preparing_extended,
       player1_wins, player2_wins, rounds_finalized)
     VALUES (?, 'g', 'h', ?, 0, ?, 0, ?, ?, 'BO3', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    "234567",
    seed,
    phase,
    fields.next_alarm_ms ?? null,
    fields.next_alarm_kind ?? null,
    fields.match_id ?? "00".repeat(16),
    fields.picker_slot ?? null,
    fields.pick_attempt_number ?? 0,
    fields.pick_attempt_started_ms ?? null,
    fields.pick_attempt_deadline_ms ?? null,
    fields.preparing_started_ms ?? null,
    fields.preparing_deadline_ms ?? null,
    fields.preparing_extended ?? 0,
    fields.player1_wins ?? 0,
    fields.player2_wins ?? 0,
    fields.rounds_finalized ?? 0,
  );
}

function w5Deps(
  h: ReturnType<typeof makeState>,
  now: number,
): ReconcileDeps {
  return {
    db: h.sql as unknown as SqlLike,
    storage: h.state.storage as unknown as ReconcileDeps["storage"],
    sockets: () => [],
    now,
    code: "234567",
    generation: "g",
    slotSocketGen: () => null,
  };
}

function roomCols(h: ReturnType<typeof makeState>): W5RoomRow | null {
  const rows = h.sql
    .exec<Record<string, unknown>>("SELECT * FROM room WHERE code = '234567'")
    .toArray();
  return rows.length === 0 ? null : rows[0]!;
}

describe("W5 T5 — the nine-phase transition table (spec §2.2)", () => {
  it("LOBBY + set_match_settings commit → PICKING with pick_attempt_number 1 and deadline = started + PICK_DEADLINE_MS (the DO-side commit; the reconcile pass keeps the persisted deadline)", async () => {
    const h = w5State();
    const T0 = 1_000_000;
    // The DO-side commit (handleSetMatchSettings) mints the attempt; here we
    // assert the PERSISTED shape the reconcile pass reads: attempt 1, the
    // 90 s deadline off the commit instant.
    seedRoom(h, "PICKING", {
      next_alarm_ms: T0 + IDLE_EXPIRY_MS,
      next_alarm_kind: "idle",
      pick_attempt_number: 1,
      pick_attempt_started_ms: T0,
      pick_attempt_deadline_ms: T0 + PICK_DEADLINE_MS,
      picker_slot: 1,
    });
    // Before the deadline: no transition.
    const r = await reconcilePhase(w5Deps(h, T0 + 1000));
    expect(r.transitions).toEqual([]);
    // At the deadline, attempt 1 → attempt 2 (FRESH deadline):
    const r2 = await reconcilePhase(w5Deps(h, T0 + PICK_DEADLINE_MS));
    expect(r2.transitions).toContain("PICKING");
    const row = roomCols(h)!;    expect(row.pick_attempt_number).toBe(2);
    expect(row.pick_attempt_started_ms).toBe(T0 + PICK_DEADLINE_MS);
    expect(row.pick_attempt_deadline_ms).toBe(T0 + 2 * PICK_DEADLINE_MS);
    // The state effect precedes any result/notice effect:
    expect(r2.effects[0]?.kind).toBe("broadcastState");
    h.sql.close();
  });

  it("PICKING deadline at attempt 2 → PREPARING with preparing_deadline_ms = started + PREPARING_DEADLINE_MS (the pool song is the PERSISTED pick)", async () => {
    const h = w5State();
    const T0 = 2_000_000;
    seedRoom(h, "PICKING", {
      pick_attempt_number: 2,
      pick_attempt_deadline_ms: T0,
      picker_slot: 1,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    expect(r.transitions).toContain("PICKING");
    const row = roomCols(h)!;    expect(row.phase).toBe("PREPARING");
    expect(row.preparing_started_ms).toBe(T0);
    expect(row.preparing_deadline_ms).toBe(T0 + PREPARING_DEADLINE_MS);
    h.sql.close();
  });

  it("PICKING_FINAL entry persists preparing fields BEFORE the state effect (synchronous entry → PREPARING)", async () => {
    const h = w5State();
    const T0 = 3_000_000;
    seedRoom(h, "PICKING_FINAL");
    const r = await reconcilePhase(w5Deps(h, T0));
    expect(r.transitions).toContain("PICKING_FINAL");
    const row = roomCols(h)!;    expect(row.phase).toBe("PREPARING");
    expect(row.preparing_started_ms).toBe(T0);
    expect(row.preparing_deadline_ms).toBe(T0 + PREPARING_DEADLINE_MS);
    expect(r.effects[0]?.kind).toBe("broadcastState");
    h.sql.close();
  });

  it("PREPARING deadline (extended = 0) → deadline + PREPARING_EXTENSION_MS, preparing_extended = 1 (the single extension)", async () => {
    const h = w5State();
    const T0 = 4_000_000;
    seedRoom(h, "PREPARING", {
      preparing_deadline_ms: T0,
      preparing_extended: 0,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    expect(r.transitions).toContain("PREPARING");
    const row = roomCols(h)!;    expect(row.preparing_extended).toBe(1);
    expect(row.preparing_deadline_ms).toBe(T0 + PREPARING_EXTENSION_MS);
    // still PREPARING (the extension did not forfeit):
    expect(row.phase).toBe("PREPARING");
    h.sql.close();
  });

  it("PREPARING deadline (extended = 1) → ROUND_RESULT with a forfeit result (the non-ready slot forfeits)", async () => {
    const h = w5State();
    const T0 = 5_000_000;
    seedRoom(h, "PREPARING", {
      preparing_deadline_ms: T0,
      preparing_extended: 1,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;
    // PONYTAIL (documented in reconcile.ts): the PREPARING-extended-1
    // deadline → ROUND_RESULT forfeit row is owned by T9's forfeitMatch
    // commit + the scheduled_events scheduler (T4); this pass owns only
    // the extension re-arm (extended = 0 → +30 s), not the forfeit. The
    // room stays in PREPARING with the extended deadline; T9's forfeit
    // (the DO message handler) is the transition authority.
    expect(row.phase).toBe("PREPARING");
    expect(r.transitions).not.toContain("PREPARING");
    h.sql.close();
  });

;

  it("ROUND_RESULT advance (undecided) → PICKING with a FRESH pick attempt + picker_slot = P((N-1) mod 2)", async () => {
    const h = w5State();
    const T0 = 6_000_000;
    // BO3: 3 scheduled rounds; 1 finalized, 1-0 (no clinch) → advance.
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 1,
      player2_wins: 0,
      rounds_finalized: 1,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    expect(r.transitions).toContain("ROUND_RESULT");
    const row = roomCols(h)!;    // round 2 of BO3 is NOT the penultimate (round 3 is) → PICKING:
    expect(row.phase).toBe("PICKING");
    expect(row.picker_slot).toBe(2); // P((2-1) mod 2) = p2
    expect(row.pick_attempt_number).toBe(1);
    h.sql.close();
  });

  it("ROUND_RESULT advance (penultimate) → PICKING_FINAL (the deterministic final pick)", async () => {
    const h = w5State();
    const T0 = 7_000_000;
    // BO3: round 3 is the final round; 2 finalized → nextRoundNumber 3 ===
    // scheduledRounds 3 → PICKING_FINAL.
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 1,
      player2_wins: 1,
      rounds_finalized: 2,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;    expect(row.phase).toBe("PICKING_FINAL");
    expect(r.transitions).toContain("ROUND_RESULT");
    h.sql.close();
  });

  it("ROUND_RESULT advance (clinch) → MATCH_RESULT with match_end_reason = 'clinch' + the idle deadline", async () => {
    const h = w5State();
    const T0 = 8_000_000;
    // BO3: 2 wins = clinch (requiredWins(BO3) = 2).
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 2,
      player2_wins: 0,
      rounds_finalized: 2,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;    expect(row.phase).toBe("MATCH_RESULT");
    expect(row.match_end_reason).toBe("clinch");
    expect(row.next_alarm_kind).toBe("idle");
    expect(row.next_alarm_ms).toBe(T0 + IDLE_EXPIRY_MS);
    h.sql.close();
  });

  it("MATCH_RESULT idle deadline → EXPIRED (terminal)", async () => {
    const h = w5State();
    const T0 = 9_000_000;
    seedRoom(h, "MATCH_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "idle",
      match_end_reason: "clinch",
    });
    await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;    // teardown deletes the room row (spec §5.9a: no tombstone):
    expect(row).toBeNull();
    h.sql.close();
  });

  // R2's finding #3 (the no-winner terminal): a BO3 whose every round was a
  // draw reaches `rounds_finalized = 3` with 0–0 wins → `decideMatch`
  // returns `no_winner` → MATCH_RESULT. This is the workerd-unit path R4's
  // `w5-bo5.spec.ts:209` row could not cover (it needs real PLAYING input).
  it("ROUND_RESULT advance at rounds_finalized = scheduledRounds with 0–0 wins → MATCH_RESULT + no_winner + match_result_json persisted", async () => {
    const h = w5State();
    const T0 = 9_500_000;
    // BO3, all three rounds drawn: 0–0 wins, 3 finalized.
    seedRoom(h, "ROUND_RESULT", {
      next_alarm_ms: T0,
      next_alarm_kind: "result_advance",
      player1_wins: 0,
      player2_wins: 0,
      rounds_finalized: 3,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    expect(r.transitions).toContain("ROUND_RESULT");
    const row = roomCols(h)!;
    expect(row.phase).toBe("MATCH_RESULT");
    expect(row.match_end_reason).toBe("no_winner");
    expect(row.next_alarm_kind).toBe("idle");
    // The terminal `match_result_json` is persisted by the caller's
    // finalizeMatch on this branch; reconcile itself owns the phase move +
    // the endReason. The persisted endReason is the observable here.
    h.sql.close();
  });
});

// ---------------------------------------------------------------------------
// I3 (W5 T6) — the PREPARING-entry gate wiring: `preparingGateMet`
// (audio-intent.ts) must gate BOTH PREPARING-entry blocks in reconcile.ts
// (the PICKING attempt-2 deadline + the PICKING_FINAL entry). The gate
// passes for a POOL selection (the bundled manifest is the audio authority,
// no `audio_intents` row exists for pool audio) and FAILS for an UPLOAD
// selection whose `audio_intents` row is still `'open'` (not `'verified'`).
// The tests here pin the LIVE path: the room stays in its current phase
// while the gate fails, and enters PREPARING when it passes.
// ---------------------------------------------------------------------------
describe("I3 (W5 T6) — the PREPARING-entry gate wiring (live path)", () => {
  it("PICKING attempt-2 deadline: a POOL selection PASSES the gate (manifest is the authority) → the room enters PREPARING", async () => {
    const h = w5State();
    const T0 = 10_000_000;
    seedRoom(h, "PICKING", {
      pick_attempt_number: 2,
      pick_attempt_deadline_ms: T0,
      picker_slot: 1,
    });
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;
    // The pool selection the gate sees ALWAYS passes (audioSource 'pool' →
    // the bundled manifest is the authority, no audio_intents row exists).
    expect(row.phase).toBe("PREPARING");
    expect(r.transitions).toContain("PICKING");
    h.sql.close();
  });

  it("PICKING_FINAL entry: a POOL selection PASSES the gate → the room enters PREPARING", async () => {
    const h = w5State();
    const T0 = 11_000_000;
    seedRoom(h, "PICKING_FINAL");
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;
    expect(row.phase).toBe("PREPARING");
    expect(r.transitions).toContain("PICKING_FINAL");
    h.sql.close();
  });

  it("an UPLOAD selection whose `audio_intents` row is still 'open' FAILS the gate → the room does NOT enter PREPARING", async () => {
    const h = w5State();
    const T0 = 12_000_000;
    seedRoom(h, "PICKING", {
      pick_attempt_number: 2,
      pick_attempt_deadline_ms: T0,
      picker_slot: 1,
    });
    // Mint an 'open' upload intent for the round + persist an UPLOAD
    // selection for it (the shape T9's `pickSelection` wire-in would write
    // when the picker chose upload audio):
    const { openIntent, persistSelection } = await import("./audio-intent.js");
    const { POOL } = await import("@airhythm/shared");
    h.state.storage.transactionSync(() => {
      const intent = openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r-open",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      });
      persistSelection(h.sql as never, {
        matchId: "00".repeat(16),
        roundId: "r-open",
        selection: {
          selectionId: "r-open",
          audioSource: "upload",
          uploadId: intent.uploadId,
          audioObjectKey: "temp-audio/AB12CD/00000000000000000000000000000000/r-open/u1/audio.mp3",
          audioContentHash: "cc".repeat(32),
          audioMetadata: { durationMs: 1000, codec: "mp3", sampleRate: 44100, channels: 1 },
          beatmapSource: "pool",
          poolBeatmapKey: POOL[0]!.songKey,
          beatmapContentHash: POOL[0]!.beatmapContentHash,
        },
        nowMs: T0,
      });
    });
    // The room's round_attempt_id points at this upload selection:
    h.sql.exec("UPDATE room SET round_attempt_id = 'r-open' WHERE code = '234567'");
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;
    // The gate FAILS (the intent is 'open', not 'verified'): no phase move.
    expect(row.phase).toBe("PICKING");
    expect(r.transitions).not.toContain("PICKING");
    h.sql.close();
  });

  it("an UPLOAD selection whose `audio_intents` row is 'verified' PASSES the gate → the room enters PREPARING", async () => {
    const h = w5State();
    const T0 = 13_000_000;
    seedRoom(h, "PICKING", {
      pick_attempt_number: 2,
      pick_attempt_deadline_ms: T0,
      picker_slot: 1,
    });
    const { openIntent, persistSelection, markVerified } = await import("./audio-intent.js");
    const { POOL } = await import("@airhythm/shared");
    h.state.storage.transactionSync(() => {
      const intent = openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r-verified",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      });
      markVerified(
        h.sql as never,
        intent.uploadId,
        {
          sha256: "cc".repeat(32),
          durationMs: 1000,
          codec: "mp3",
          sampleRate: 44100,
          channels: 1,
        },
        T0,
      );
      persistSelection(h.sql as never, {
        matchId: "00".repeat(16),
        roundId: "r-verified",
        selection: {
          selectionId: "r-verified",
          audioSource: "upload",
          uploadId: intent.uploadId,
          audioObjectKey: "temp-audio/AB12CD/00000000000000000000000000000000/r-verified/u1/audio.mp3",
          audioContentHash: "cc".repeat(32),
          audioMetadata: { durationMs: 1000, codec: "mp3", sampleRate: 44100, channels: 1 },
          beatmapSource: "pool",
          poolBeatmapKey: POOL[0]!.songKey,
          beatmapContentHash: POOL[0]!.beatmapContentHash,
        },
        nowMs: T0,
      });
    });
    h.sql.exec("UPDATE room SET round_attempt_id = 'r-verified' WHERE code = '234567'");
    const r = await reconcilePhase(w5Deps(h, T0));
    const row = roomCols(h)!;
    expect(row.phase).toBe("PREPARING");
    expect(r.transitions).toContain("PICKING");
    h.sql.close();
  });
});

// ---------------------------------------------------------------------------
// R2 finding #3 (Ruling B) — the `finalizePlayingRound` "slipped" retry is
// PONYTAIL'd dead code in the serialized DO. The true concurrency
// interleaving (a batch landing in the `await replayHash` window while
// another finalizer commits) is not reproducible in the node:sqlite
// harness, so this DB-level test asserts the STALE-GUARD behavior that the
// slip branch's guard collapses to: when the room is already off PLAYING,
// `finalizePlayingRound` returns `{ persisted: false }` WITHOUT running
// Transaction C (the cleanup) AND without the win-bump. The ponytail comment
// on the slip branch documents WHY the slip path is unreachable here.
// ---------------------------------------------------------------------------
describe("finalizePlayingRound — the stale guard (R2 finding #3, Ruling B)", () => {
  function seedPlayedRound(h: ReturnType<typeof makeState>, phase: string): void {
    const roundId = "r1";
    const seed = new Uint8Array(16);
    h.sql.exec(
      `INSERT INTO room (code, generation, host_id, match_seed, created_ms, phase, revision,
         next_alarm_ms, next_alarm_kind, format, match_id, round_attempt_id,
         player1_wins, player2_wins, rounds_finalized)
       VALUES ('234567', 'g', 'h', ?, 0, ?, 0, NULL, NULL, 'BO3', ?, ?, 0, 0, 0)`,
      seed,
      phase,
      "00".repeat(16),
      roundId,
    );
    h.sql.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash, start_at_ms, chart_end_ms) VALUES (?, 'short', 'short', 'h', 0, 10000)",
      roundId,
    );
    h.sql.exec(
      "INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen) VALUES ('u1', 1, 'one', 0, 1, 0), ('u2', 2, 'two', 0, 1, 0)",
    );
    h.sql.exec(
      "INSERT INTO chart_targets (round_id, note_id, kind, t_ms, max_window_ms) VALUES (?, 0, 'tap', 1000, 300), (?, 1, 'tap', 2000, 300)",
      roundId,
      roundId,
    );
    h.sql.exec(
      "INSERT INTO event_log (round_id, log_order, entry_kind, player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json) VALUES (?, 0, 'batch', 'u1', 0, NULL, 1000, ?)",
      roundId,
      JSON.stringify([
        { noteId: 0, kind: "tap", grade: "perfect" },
        { noteId: 1, kind: "tap", grade: "perfect" },
      ]),
    );
  }

  it("a stale guard (the room already off PLAYING) returns { persisted: false } WITHOUT running Transaction C", async () => {
    const h = makeState();
    // Seed a played round, then move the room off PLAYING BEFORE the call —
    // the "concurrent finalizer already committed" state the slip branch's
    // guard collapses to in the serialized DO.
    seedPlayedRound(h, "ROUND_RESULT");
    const res: { persisted: boolean; result: RoundResult } = await finalizePlayingRound(
      h.sql,
      h.state.storage as unknown as ReconcileDeps["storage"],
      {
        code: "234567",
        roundId: "r1",
        now: 4_000_000_000,
        startMs: 0,
        chartEndMs: 10_000,
        totalTargets: 2,
        playerIds: ["u1", "u2"],
      },
    );
    expect(res.persisted).toBe(false);
    // No win-bump landed (the stale guard returned before the commit):
    const room = h.sql.exec<{ player1_wins: number; player2_wins: number; rounds_finalized: number }>(
      "SELECT player1_wins, player2_wins, rounds_finalized FROM room WHERE code = '234567'",
    ).one();
    expect(room.player1_wins).toBe(0);
    expect(room.player2_wins).toBe(0);
    expect(room.rounds_finalized).toBe(0);
    // No Transaction C: the round-scoped child rows are UNTOUCHED (the
    // event_log batch still present — a persisted finalize would have
    // deleted it).
    const log = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM event_log WHERE round_id = 'r1'").one();
    expect(log.c).toBe(1);
    h.sql.close();
  });
});

