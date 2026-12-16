// W4 T11 — `reconcilePhase`: the absolute-deadline pass over the room row.
//
// Every state-changing handler (each `webSocketMessage`, `webSocketClose`,
// `webSocketError`, `alarm()`, and the `fetch` create/upgrade path) runs
// `reconcilePhase` FIRST inside its serialized queue slot, so the durable
// phase state is current before any phase-dependent work. The pass is
// idempotent and sends NOTHING: it returns an ordered `effects` list the
// caller (`RoomDO`) delivers post-commit, in order.
//
// **Pass order (normative):** EXPIRED-recovery (if EXPIRED) → presence
// repair (DIRECTIONAL DOWN/UP; skipped on an EXPIRED pass: every socket is
// about to be closed and the rows deleted) → the phase transitions below.
// Each transition re-reads `room.phase` and no-ops unless it matches, so
// the whole function is idempotent on a second pass.
//
// **The async finalization, with the race closed.** Finalization
// (`PLAYING → ROUND_RESULT` at the chart-end deadline) needs
// `await replayHash(...)` — which `transactionSync`'s callback cannot do.
// The hash is computed OUTSIDE the transaction and transaction B re-checks
// its own preconditions:
//
//  A. the final sweep + the frozen aggregates (one `transactionSync`);
//  AWAIT `replayHash`; build the `RoundResult`;
//  B. the guarded `UPDATE room SET phase, last_result_json,
//     result_created_ms WHERE code=? AND phase='PLAYING' AND
//     round_attempt_id=?` + the `MAX(log_order)` re-check (0 rows or a log
//     mismatch ⇒ another path finalized; recompute at most twice and then
//     let the persisted result stand);
//  C. the cleanup transaction (rounds / chart_targets / target_judgements /
//     event_log + the round-scoped columns, the LOBBY re-arm on the LOGICAL
//     boundary — D38), after B commits.
//
// `result_created_ms` for a PLAYED round is the LOGICAL boundary
// `start_at_ms + chart_end_ms + PLAYING_TAIL_MS` (D38), NEVER the handler
// instant.

import {
  IDLE_EXPIRY_MS,
  PLAYING_TAIL_MS,
  RESULT_ADVANCE_MS,
  SYNC_START_MS,
  PICK_DEADLINE_MS,
  PREPARING_DEADLINE_MS,
  PREPARING_EXTENSION_MS,
  decideMatch,
  POOL,
  poolSlot,
  playerAccuracy,
  type Phase,
  type TargetKind,
} from "@airhythm/shared";
import { deriveDeadlines, matchSeedHex, W5_ROOM_DEFAULTS, type SqlLike } from "./schema.js";
import { findPoolSlot, serverPickFinal } from "./match-flow.js";
import { preparingGateMet, getRoundSelection } from "./audio-intent.js";
import type { RoomRow } from "./schema.js";
import { syncPhysicalAlarm, rearmEarliest } from "./alarm.js";
import { sweepDueTargets, type SweptTarget } from "./sweep.js";
import { replayHash, replayDecisions } from "./log.js";
import { teardown, type SocketLike } from "./expiry.js";
import { attachmentOf, parseAttachment } from "./attachment.js";
import {
  processDueEvents,
  nextDueMs,
  rearmFromDueEvents,
  scheduleEvent,
  type CleanupIntent,
  type ScheduledEvent,
  type TransitionApply,
} from "./scheduler.js";

/** W5 T4 — the DO-level `reconcileOverdue` hook: one `transactionSync` pass
 *  that drains every DUE event via `processDueEvents` — the caller's clock
 *  is `now` (the caller's `Date.now()`; `apply` is the T5-injected
 *  transition signature, a no-op in T4). The physical-alarm re-arm runs
 *  AFTER the commit (post-`processDueEvents`): the retry rows the failure
 *  path scheduled are covered by `nextDueMs` — `rearmFromDueEvents`
 *  deletes the alarm when no pending row remains.
 *
 *  CALLED EXACTLY ONCE PER PASS — the RoomDO's outer call site (in
 *  `room-do.ts`, immediately BEFORE `reconcilePhase`); it is deliberately
 *  NOT called inside `reconcilePhase` (review round 1, I2): a second call
 *  per op would re-drain the same due events and, worse, re-run the boot
 *  re-queue on every message. `requeueDeletionPending` is confined to the
 *  RoomDO CONSTRUCTOR's boot-time reconciliation pass (P0-2 Step 6) — it
 *  is NOT called here: a per-message re-queue would re-queue an in-flight
 *  `deletion_pending` child to `pending` + `due_ms=now` the moment T10's
 *  Storage op is async, double-executing Stage 1. */
export function reconcileOverdue(
  db: SqlLike,
  storage: ReconcileDeps["storage"],
  now: number,
  room: RoomRow,
  apply: TransitionApply,
): {
  effects: unknown[];
  processed: string[];
  failed: string[];
  deletionPending: Array<{ originalEvent: ScheduledEvent; executingEventId: string; intent: CleanupIntent }>;
} {
  let out: ReturnType<typeof processDueEvents> = { effects: [], processed: [], failed: [], deletionPending: [] };
  storage.transactionSync(() => {
    // workerd forbids SAVEPOINT/BEGIN inside transactionSync; pass an outer
    // savepoint id so processDueEvents skips its inner SAVEPOINT pair.
    out = processDueEvents(db, now, apply, "outer_reconcile");
  });
  rearmFromDueEvents(storage, room, db); // the post-commit re-arm (nextDueMs is the SOLE alarm input)
  return out;
}

/** The `state` broadcast snapshot shape (open record — the caller's
 *  builders own the fields; this module captures it inside the committing
 *  transaction, so a two-commit catch-up emits two distinct revisions in
 *  order). */
export type StateSnapshot = Record<string, unknown>;
/** The persisted `round_result` frame (open record). */
export type RoundResult = Record<string, unknown>;

/** One ordered, POST-COMMIT effect. The caller delivers these in order
 *  AFTER `reconcilePhase` resolves — reconciliation itself sends nothing
 *  (the effect-ownership rule). NO `closeAll`: expiry's close is INLINE
 *  between its marker commit and its delete (the documented exception), so
 *  it cannot be a post-commit effect. */
export type ReconcileEffect =
  | { kind: "broadcastState"; snapshot: StateSnapshot; revision: number }
  | { kind: "sendResult"; result: RoundResult }
  | { kind: "oppMiss"; slot: 1 | 2; noteId: number; target: TargetKind; atMs: number };

export interface ReconcileResult {
  transitions: Phase[];
  effects: ReconcileEffect[];
}

export interface ReconcileDeps {
  db: SqlLike;
  storage: {
    transactionSync<T>(fn: () => T): T;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
  };
  sockets: () => SocketLike[]; // ctx.getWebSockets(); filtered per broadcast.ts at DELIVERY time
  now: number; // the caller's Date.now() — never read inside
  code: string;
  generation: string;
  slotSocketGen: (slot: 1 | 2) => number | null;
  /** The pick-deadline budget (ms). W5 T20b: the DO passes `env.PICK_DEADLINE_MS`
   *  when set, so the attempt-2 deadline matches the set_match_settings mint. */
  pickDeadlineMs?: number;
}

/** The live-socket view `reconcilePhase` reads through `deps.sockets` —
 *  the attachment + `readyState` surface. */
interface LiveSocket {
  readyState: number;
  getAttachment(): unknown;
  close(code?: number, reason?: string): void;
}

/** The `storage` slice's `transactionSync` returns its callback's value —
 *  use it as a commit flag (the callback assigns a local inside the DOWN
 *  repair, so a no-op commit is detectable). */
type TxResult = void;

/** Re-read the room row (the pass's idempotency anchor); `null` post-delete. */
function roomRow(db: SqlLike, code: string): RoomRow | null {
  const rows = db.exec<RoomRow>("SELECT * FROM room WHERE code = ?", code).toArray();
  if (rows.length === 0) return null;
  // W5 T5 — the `SELECT *` read-back is typed against the FULL W5 RoomRow
  // (15 new columns). A row written by a W4-era code path that only set the
  // W4 columns is read back with the W5-only fields as their DDL defaults
  // (SQLite guarantees the NOT NULL DEFAULT values; the NULLs stay null).
  // The spread of `W5_ROOM_DEFAULTS` is a TYPE-LEVEL bridge: the read value
  // structurally matches the W4 columns; the W5-only fields are guaranteed
  // by the DDL's defaults + the migration, so the spread is the documented
  // authority, not a runtime mutation.
  const r = rows[0]!;
  return { ...W5_ROOM_DEFAULTS, ...r } as RoomRow;
}

/** `reconcilePhase` — the ordered pass. See the module doc. */
export async function reconcilePhase(deps: ReconcileDeps): Promise<ReconcileResult> {
  const { db, storage, now, code, generation, slotSocketGen, sockets } = deps;
  const result: ReconcileResult = { transitions: [], effects: [] };

  const row = roomRow(db, code);
  if (row === null) return result; // no row: a no-op pass (post-expiry)

  // W5 T4 — `reconcileOverdue` is called EXACTLY ONCE per pass, by the
  // RoomDO (the outer `room-do.ts` call site), BEFORE `reconcilePhase` runs.
  // It is NOT called here: a second call would re-run `requeueDeletionPending`
  // on every message (re-queueing an in-flight `deletion_pending` child to
  // `pending` + due_ms=now the moment T10's Storage op is async) and drain the
  // same due events twice. The boot-time re-queue is confined to the RoomDO
  // constructor's reconciliation pass (P0-2 Step 6).

  // --- EXPIRED-recovery: first in every pass when phase = 'EXPIRED'.
  // Presence repair is SKIPPED (the rows are deleted in the same pass).
  if (row.phase === "EXPIRED") {
    teardown(db, storage as never, sockets, now, code);
    result.transitions.push("EXPIRED");
    return result;
  }

  // --- PRESENCE REPAIR (step 0, DIRECTIONAL).
  const liveSockets: LiveSocket[] = sockets() as unknown as LiveSocket[];
  const eligible = (slot: 1 | 2): boolean =>
    liveSockets.some((ws) => {
      const att = parseAttachment(attachmentOf(ws));
      if (att === null || att.joined === false) return false;
      if (att.roomGen !== generation || att.slot !== slot) return false;
      if (att.socketGen !== slotSocketGen(slot)) return false;
      return ws.readyState === 1; // OPEN
    });

  for (const slot of [1, 2] as const) {
    const p = db.exec<{ player_id: string; connected: 0 | 1; slot: 1 | 2 }>("SELECT player_id, connected, slot FROM players WHERE slot = ?", slot).toArray();
    if (p.length === 0) continue; // the slot has no player
    const isConnected = p[0]!.connected === 1;
    const isLive = eligible(slot);

    if (isConnected && !isLive) {
      // DOWN: the close handler's commit FAILED (or never ran) — the
      // socket is gone but the row still says connected = 1. Repair:
      // mark disconnected and apply the §5.9a socket-close row for the
      // CURRENT phase (never a POSTPONING re-arm; the LOBBY repair takes
      // the lobby-activity arm at now + IDLE_EXPIRY). Idempotent: the
      // second pass sees connected = 0 and skips the whole branch (the
      // `isConnected` read at the top is the anchor).
      const rowNow = roomRow(db, code)!;
      let changed = false;
      storage.transactionSync(() => {
        db.exec("UPDATE players SET connected = 0 WHERE slot = ? AND socket_gen = ? AND connected = 1", slot, slotSocketGen(slot)).toArray();
        changed = true;
        rearmAfterDisconnect(db, storage, code, rowNow, now);
      });
      if (changed) {
        // The `state` broadcast (or nothing when no player is left
        // connected — the caller's `recipients` filter handles that).
        const committed = roomRow(db, code)!;
        result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, committed), revision: committed.revision + 1 });
        result.transitions.push(committed.phase);
      }
      continue;
    }

    if (!isConnected && isLive) {
      // UP: an eligible, OPEN, current-generation `joined:true` socket on a
      // 0 row is an ORPHAN the DO no longer trusts (a socket can CARRY
      // presence but not GRANT it — the committed join row is the
      // authority). FAIL CLOSED: close THAT socket, no row write, no
      // deadline re-arm, one report. The socket stays on the registry
      // while CLOSING and a CLOSING socket is not `isEligible`, so the
      // branch stops firing on the next pass (no loop, no repeated
      // close).
      // A REPLACED socket (`socketGen` older than the slot's current
      // value) is SKIPPED: it belongs to the join path's own cleanup.
      for (const ws of liveSockets) {
        const att = parseAttachment(attachmentOf(ws));
        if (
          att !== null &&
          att.joined === true &&
          att.slot === slot &&
          att.roomGen === generation &&
          att.socketGen === slotSocketGen(slot) &&
          att.socketGen >= 1 &&
          ws.readyState === 1
        ) {
          ws.close(4000, "state mismatch");
        }
      }
      continue;
    }
  }

  // --- THE PHASE TRANSITIONS.
  const transitions: Phase[] = [];

  // LOBBY ∧ now ≥ idle_expiry → the teardown (the caller's `now`, passed
  // through). The LOBBY idle deadline is the room's PERSISTED deadline —
  // the creation/join/repair commit's absolute arm (D38): the teardown
  // fires when `now` has passed it.
  {
    const cur = roomRow(db, code)!;
    if (cur.phase === "LOBBY" && cur.next_alarm_ms !== null && now >= cur.next_alarm_ms) {
      // W5 T5 (P1-3 R34): the persisted `next_alarm_ms` IS the idle
      // deadline — a migrated LOBBY room's deadline is the W4
      // `next_alarm_ms` (the migration's `idle` mapping inserts a
      // persisted scheduled_events row at that instant), NOT a
      // re-derived `now + IDLE_EXPIRY_MS`. The teardown fires at the
      // persisted instant.
      teardown(db, storage as never, sockets, now, code);
      result.transitions.push("LOBBY");
      return result;
    }
  }

  // W5 T5 — MATCH_RESULT ∧ now ≥ idle_expiry → EXPIRED (terminal; the
  // spec §2.2 row). The persisted `next_alarm_ms` IS the idle deadline
  // (MATCH_RESULT arms idle at now + IDLE_EXPIRY_MS on entry). The
  // teardown deletes the room row (spec §5.9a: no tombstone).
  {
    const cur = roomRow(db, code)!;
    if (cur.phase === "MATCH_RESULT" && cur.next_alarm_ms !== null && now >= cur.next_alarm_ms) {
      teardown(db, storage as never, sockets, now, code);
      result.transitions.push("MATCH_RESULT");
      return result;
    }
  }

  // SYNC_START ∧ now ≥ start_at_ms → PLAYING (the guarded UPDATE; the
  // activation commit's own `start_at_ms` IS the deadline). GATED on the
  // persisted alarm being DUE — a pinned `start_at_ms` with no armed
  // `sync_start` deadline does not fire the transition on a message pass
  // (the activation's own alarm owns it; a test rewrite of `start_at_ms`
  // without the matching `next_alarm_ms` is not a live round).
  {
    const cur = roomRow(db, code)!;
    if (cur.phase === "SYNC_START" && cur.next_alarm_ms !== null && cur.next_alarm_kind === "sync_start" && now >= cur.next_alarm_ms) {
      const selId = cur.round_attempt_id ?? "";
      const startAtRow = db.exec<{ start_at_ms: number }>("SELECT start_at_ms FROM rounds WHERE round_id = ?", selId).toArray();
      const startMs = startAtRow.length > 0 ? startAtRow[0]!.start_at_ms : cur.next_alarm_ms!;
      storage.transactionSync(() => {
        // G0(a) — P0-5 pair invariant: the SYNC_START → PLAYING transition
        // requires TWO `audio_readiness` rows for the activated selection
        // with EQUAL `audio_content_hash` + `beatmap_content_hash`. The gate
        // reads INSIDE the same transaction as the phase UPDATE, so the
        // check and the commit are atomic (no TOCTOU between the read and
        // the phase move). A missing/mismatched pair → NO phase move: the
        // room stays in SYNC_START with its persisted deadline unchanged
        // (the T9 forfeit deadline owns the terminal case — PONYTAIL-marked).
        const agree = db
          .exec<{ c: number }>(
            `SELECT COUNT(*) AS c FROM (
               SELECT audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ?
               GROUP BY audio_content_hash, beatmap_content_hash HAVING COUNT(*) = 2
             )`,
            selId,
          )
          .one().c;
        if (agree < 1) return; // the gate FAILS → no phase move
        db.exec(
          "UPDATE room SET phase = 'PLAYING', next_alarm_ms = ?, next_alarm_kind = 'chart_end', revision = revision + 1 WHERE code = ? AND phase = 'SYNC_START'",
          startMs,
          code,
        );
        syncPhysicalAlarm(storage, startMs);
      });
      transitions.push("SYNC_START");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // PLAYING ∧ now ≥ chart_end_deadline → the final sweep + the async
  // finalization (the A → await → B → C race-closure; D38's logical
  // boundary). GATED on the persisted `next_alarm_ms` deadline: the
  // transition fires when the DO's own alarm (the chart-end wakeup the
  // activation/finalization commits armed) has come due — NOT when a test
  // (or a stale persisted alarm) simply rewrote `start_at_ms`. A pinned
  // `start_at_ms` with no armed `chart_end` deadline is the batch-driven
  // sweep's territory, not this transition's.
  {
    const cur = roomRow(db, code)!;
    if (cur.phase === "PLAYING" && cur.round_attempt_id !== null) {
      // W5 T14 — the rounds row is present only for ACTIVATED rounds. A
      // forced-phase test (or a forfeit that moved the room to a round
      // phase with no `rounds` row) has no chart to sweep: the transition
      // is not owed. The `sweep` fallback (a disconnected player's
      // per-second sweep) still runs via the disconnect arm; the chart-end
      // transition itself is the round's own alarm's business.
      const startAtRow = db
        .exec<{ start_at_ms: number; chart_end_ms: number }>(
          "SELECT start_at_ms, chart_end_ms FROM rounds WHERE round_id = ?",
          cur.round_attempt_id,
        )
        .toArray();
      if (startAtRow.length === 0) {
        // No rounds row: the chart-end deadline cannot fire — a PLAYING
        // phase without an activated round is the disconnect-forfeit's
        // territory (T14's absolute deadline owns it).
      }
      if (startAtRow.length > 0) {
        const { start_at_ms: startMs, chart_end_ms: chartEndMs } = startAtRow[0]!;
        const { chartEndDeadlineMs } = deriveDeadlines(startMs, chartEndMs);
        if (now >= chartEndDeadlineMs && cur.next_alarm_ms !== null && now >= cur.next_alarm_ms) {
          const roundId = cur.round_attempt_id;
          // --- TRANSACTION A: the final sweep + the frozen aggregates.
          let swept: SweptTarget[] = [];
          let totalTargets = 0;
          storage.transactionSync(() => {
            swept = sweepDueTargets(db, now - startMs);
            const distinct = db
              .exec<{ c: number }>(
                "SELECT COUNT(*) AS c FROM (SELECT note_id, kind FROM target_judgements WHERE round_id = ? GROUP BY note_id, kind)",
                roundId,
              )
              .one();
            totalTargets = distinct.c;
          });
          // --- AWAIT the replay hash OUTSIDE any transaction (the race
          // window the guards below close). T5 fix round 2 (N3): the B+C
          // canonical finalize is the SHARED `finalizePlayingRound` helper
          // (the dispatcher's alarm-only path calls the SAME code — DRY).
          const players = db.exec<{ player_id: string }>("SELECT player_id FROM players ORDER BY slot").toArray();
          const fin = await finalizePlayingRound(db, storage, {
            code,
            roundId,
            now,
            startMs,
            chartEndMs,
            totalTargets,
            playerIds: players.map((p) => p.player_id),
          });
          if (fin.persisted) {
            result.effects.push({ kind: "sendResult", result: fin.result });
            // T5: the cleanup's phase update may have folded the LOBBY
            // transition into C (a catch-up past the advance window);
            // record it so the caller's effects list is complete.
            const afterCleanup = roomRow(db, code);
            if (afterCleanup !== null && afterCleanup.phase === "LOBBY") transitions.push("ROUND_RESULT");
          }
          transitions.push("PLAYING");
          // The swept targets' `oppMiss` effects: ONE per swept target, the
          // only path a finalization sweep's misses take to the wire (the
          // recipient is the OTHER player's slot, resolved at delivery
          // time — a disconnected opponent simply receives nothing).
          const slotOfPlayer = new Map(players.map((p, i) => [p.player_id, (i === 0 ? 1 : 2) as 1 | 2]));
          for (const s of swept) {
            const ownerSlot = slotOfPlayer.get(s.playerId);
            if (ownerSlot === undefined) continue;
            result.effects.push({
              kind: "oppMiss",
              slot: ownerSlot === 1 ? 2 : 1,
              noteId: s.noteId,
              target: s.kind,
              atMs: s.atMs,
            });
          }
        }
      }
    }
  }

  // ROUND_RESULT ∧ now ≥ result_advance → LOBBY (the cleanup transition,
  // the logical boundary: result_advance_deadline + IDLE_EXPIRY, NOT now +
  // IDLE — D38). GATED on the persisted deadline being due: a forfeit's
  // `result_advance` deadline is `result_created_ms + 4000` (the commit
  // instant, no chart to derive from), so `next_alarm_ms` is the authority
  // the early-alarm no-op asserts.
  // W5 T5 — the ROUND_RESULT deadline is the decideMatch-driven transition
  // (PICKING | PICKING_FINAL | MATCH_RESULT), NOT W4's LOBBY-return. In a
  // match, the round result advances the series; W4's LOBBY-return only
  // applies when the match is NOT active (the pre-W5 shape). Gate the
  // W4 LOBBY-return transition on the absence of W5 match state:
  // a W5 room (format/match_id set, match_end_reason nullable) whose
  // ROUND_RESULT deadline is due goes to the decideMatch path below
  // instead.
  {
    const cur = roomRow(db, code)!;
    // W5 T5 — in a W5 match (match_id set, not yet MATCH_RESULT), the
    // ROUND_RESULT deadline is the decideMatch-driven transition, NOT the
    // W4 LOBBY-return. The W4 cleanup transition still applies to a
    // pre-W5 room (match_id null) or a MATCH_RESULT-tail room.
    const isW5MatchActive =
      cur.match_end_reason !== null || cur.match_id !== null;
    if (cur.phase === "ROUND_RESULT" && cur.next_alarm_ms !== null && now >= cur.next_alarm_ms && !isW5MatchActive) {
      storage.transactionSync(() => {
        const curPhase = db.exec<{ phase: string }>("SELECT phase FROM room WHERE code = ?", code).one();
        if (curPhase.phase !== "ROUND_RESULT") return;
        const resultCreatedMs = db.exec<{ result_created_ms: number | null }>("SELECT result_created_ms FROM room WHERE code = ?", code).one().result_created_ms;
        const idleMs = resultCreatedMs !== null ? resultCreatedMs + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS : now + IDLE_EXPIRY_MS;
        // The round-scoped columns clear with the transition (D38a's
        // successive-match path: the attempt id is invalidated the moment
        // the round leaves ROUND_RESULT — a fresh selection mints a NEW
        // attempt id, so `client_ready` is refused until a new
        // `set_settings`); `last_result_json` is RETAINED (the
        // re-offer) and cleared by the next selection instead.
        db.exec("UPDATE room SET phase = 'LOBBY', next_alarm_ms = ?, next_alarm_kind = 'idle', round_attempt_id = NULL, selected_pool_id = NULL, selected_content_hash = NULL, revision = revision + 1 WHERE code = ? AND phase = 'ROUND_RESULT'", idleMs, code);
        syncPhysicalAlarm(storage, idleMs);
      });
      transitions.push("ROUND_RESULT");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // ---------------------------------------------------------------------
  // W5 T5 — the nine-phase transition table (spec §2.2). The deadline rows
  // fire from the persisted `next_alarm_ms` (the PERSISTED instant — never
  // re-derived from now()); the event-driven rows fire on message commit.
  // Each branch asserts persisted columns AND that the `state` effect
  // precedes any result/notice effect.
  // ---------------------------------------------------------------------

  // PICKING ∧ deadline ∧ attempt 1 → attempt 2 with a FRESH deadline (the
  // attempt-2 startedAt IS now; deadline = now + PICK_DEADLINE_MS).
  {
    const cur = roomRow(db, code)!;
    if (
      cur.phase === "PICKING" &&
      cur.pick_attempt_number === 1 &&
      cur.pick_attempt_deadline_ms !== null &&
      now >= cur.pick_attempt_deadline_ms
    ) {
      storage.transactionSync(() => {
        db.exec(
          `UPDATE room SET pick_attempt_number = 2, pick_attempt_started_ms = ?,
             pick_attempt_deadline_ms = ?, revision = revision + 1
           WHERE code = ? AND phase = 'PICKING' AND pick_attempt_number = 1`,
          now,
          now + (deps.pickDeadlineMs ?? PICK_DEADLINE_MS),
          code,
        );
      });
      transitions.push("PICKING");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // PICKING ∧ deadline ∧ attempt 2 → PREPARING: the DO derives the
  // deterministic pool Selection from roundSeed, persists it via
  // persistSelection (T6), and enters PREPARING. The pool song is the
  // PERSISTED pick (serverPickFinal, T5 Step 8b) — never Math.random.
  //
  // M4 — `roundNumber` is the current round's ordinal read from the PERSISTED
  // `rounds_finalized` counter + 1 (the room's own series state, NOT the
  // cleaned-up `rounds` table). `alreadyPlayedSongKeys` is the PERSISTED
  // played set: the `rounds` table's `song_key` for the finalized rounds
  // (rounds whose `start_at_ms` is non-null are the ACTIVATED ones; T9's
  // finalize owns the win-bump + the `rounds`-table song-key retention —
  // PONYTAIL: when T9 persists `rounds_finalized` per played round, the
  // `alreadyPlayedSongKeys` read switches to `SELECT song_key FROM rounds`
  // over the PERSISTED rows; until then the empty array is the documented
  // oldest-repeats fallback, which `serverPickFinal` treats as
  // "oldest-repeats over the full pool").
  //
  // The persistSelection call is OUTSIDE the `transactionSync` callback (the
  // function is async); the SELECT for the previous selection id + the
  // UPSERT run in the SAME transaction as the phase move so a crash leaves
  // the selection + the phase consistent. The upload claim guard + the
  // beatmapInline cap are skipped (a pool selection has no inline beatmap +
  // no upload claim).
  {
    const cur = roomRow(db, code)!;
    if (
      cur.phase === "PICKING" &&
      cur.pick_attempt_number === 2 &&
      cur.pick_attempt_deadline_ms !== null &&
      now >= cur.pick_attempt_deadline_ms
    ) {
      // The pool's deterministic final pick (the PERSISTED pick — T5's
      // `serverPickFinal`; the song is NEVER a fresh `Math.random()`):
      // resolve it to a pool Selection + persist it in the SAME transaction
      // as the PREPARING entry.
      const matchId = cur.match_id ?? "00".repeat(16);
      const roundId = cur.round_attempt_id ?? "00".repeat(16);
      // I3 (W5 T6) — PREPARING-entry gate source read: the round's SELECTED
      // audio source + uploadId come from the PERSISTED round selection
      // (P1-3 R28 — the snapshot + reconnect path's authority; a round with
      // no selection yet holds a pool selection the gate always passes,
      // since pool audio has no `audio_intents` row). The gate + the
      // transition commit are the SAME pass (no TOCTOU).
      const persisted = getRoundSelection(db, roundId);
      const audioSource = persisted?.audioSource ?? "pool";
      const gateUploadId =
        audioSource === "upload" ? (persisted as { uploadId: string }).uploadId : "";
      const roundNumber = cur.rounds_finalized + 1;
      const playedRows = db
        .exec<{ song_key: string }>(
          "SELECT song_key FROM rounds WHERE round_id != ? AND start_at_ms IS NOT NULL",
          roundId,
        )
        .toArray();
      const alreadyPlayedSongKeys = playedRows.map((r) => r.song_key);
      const pick = await serverPickFinal({
        matchSeedHex: matchSeedHex(cur.match_seed),
        roundNumber,
        alreadyPlayedSongKeys,
        pool: POOL,
      });
      const slot = findPoolSlot(pick.songKey);
      if (slot === undefined) {
        // An unknown pool key is REJECTED (P1-1 R33): the pick is not
        // persisted, the room stays in PICKING.
        transitions.push("PICKING");
        result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
        return result;
      }
      const selection = {
        selectionId: roundId,
        audioSource: "pool" as const,
        poolAudioKey: slot.songKey,
        audioContentHash: slot.audioContentHash,
        beatmapSource: "pool" as const,
        poolBeatmapKey: slot.songKey,
        beatmapContentHash: slot.beatmapContentHash,
      };
      // PONYTAIL (upgrade: T9's `pickSelection` wire-in replaces this DO-
      // derived pool selection with the picker's Selection): the PREPARING
      // entry PERSISTS the pool's deterministic final pick. A pool
      // selection always PASSES the PREPARING-entry gate (I3 — the bundled
      // manifest is the audio authority; there is no `audio_intents` row
      // for pool audio), so the gate check is structural here — the
      // upload branch runs when T9 persists an upload Selection for the
      // round. The gate read + the transition commit are the SAME pass,
      // no TOCTOU.
      if (!preparingGateMet(db, gateUploadId, audioSource)) {
        // Gate FAILS (an unverified upload selection): no phase move, no
        // re-arm — the persisted deadline stays DUE, so the NEXT pass
        // re-derives the same deterministic pick + re-checks the gate.
        return result;
      }
      storage.transactionSync(() => {
        db.exec(
          `UPDATE room SET phase = 'PREPARING',
             preparing_started_ms = ?, preparing_deadline_ms = ?,
             pick_attempt_number = 0, pick_attempt_id = NULL,
             pick_attempt_started_ms = NULL, pick_attempt_deadline_ms = NULL,
             revision = revision + 1
           WHERE code = ? AND phase = 'PICKING' AND pick_attempt_number = 2`,
          now,
          now + PREPARING_DEADLINE_MS,
          code,
        );
        // P1-3 R28 — persist the pool's deterministic final pick (the
        // DO-resolved selection; the PONYTAIL-marked T5 no-op now commits
        // it in the SAME transaction as the PREPARING entry).
        const prevRow = db.exec<{ selection_id: string }>(
          "SELECT selection_id FROM round_selections WHERE round_id = ?",
          roundId,
        ).toArray();
        if (prevRow.length > 0 && prevRow[0]!.selection_id !== selection.selectionId) {
          db.exec("DELETE FROM audio_readiness WHERE selection_id = ?", prevRow[0]!.selection_id);
        }
        db.exec(
          `INSERT INTO round_selections
             (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (round_id) DO UPDATE SET
             selection_id = excluded.selection_id,
             selection_json = excluded.selection_json,
             server_verified_at_ms = excluded.server_verified_at_ms`,
          selection.selectionId,
          matchId,
          roundId,
          JSON.stringify(selection),
          now,
          now,
        );
      });
      transitions.push("PICKING");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // PICKING_FINAL entry gate: the PONYTAIL-marked T5 no-op now PERSISTS
  // the pool's deterministic final pick (the `serverPickFinal`-derived
  // selection, resolved through the bundled manifest — P1-1 R33) in the
  // SAME transaction as the PREPARING entry.
  //
  // M4 — `roundNumber` is the PERSISTED `rounds_finalized` + 1 (the current
  // round's ordinal; the BO5 final round is round 5, the BO3 final is round
  // 3 — NOT round 1). `alreadyPlayedSongKeys` is the PERSISTED played set
  // (the `rounds` table's `song_key` for the finalized rounds — the rounds
  // whose `start_at_ms` is non-null are ACTIVATED; the oldest-repeats rule
  // uses these to exclude already-played songs from the final pick).
  {
    const cur = roomRow(db, code)!;
    if (cur.phase === "PICKING_FINAL") {
      const matchId = cur.match_id ?? "00".repeat(16);
      const roundId = cur.round_attempt_id ?? "00".repeat(16);
      // I3 (W5 T6) — PREPARING-entry gate source read: the round's SELECTED
      // audio source + uploadId come from the PERSISTED round selection
      // (P1-3 R28 — the snapshot + reconnect path's authority; a round with
      // no selection yet holds a pool selection the gate always passes,
      // since pool audio has no `audio_intents` row). The gate + the
      // transition commit are the SAME pass (no TOCTOU).
      const persisted = getRoundSelection(db, roundId);
      const audioSource = persisted?.audioSource ?? "pool";
      const gateUploadId =
        audioSource === "upload" ? (persisted as { uploadId: string }).uploadId : "";
      const roundNumber = cur.rounds_finalized + 1;
      const playedRows = db
        .exec<{ song_key: string }>(
          "SELECT song_key FROM rounds WHERE round_id != ? AND start_at_ms IS NOT NULL",
          roundId,
        )
        .toArray();
      const alreadyPlayedSongKeys = playedRows.map((r) => r.song_key);
      // M4 — call `match-flow.ts`'s export (the ONLY owner of the pick math);
      // the index math is NOT inlined here.
      const pick = await serverPickFinal({
        matchSeedHex: matchSeedHex(cur.match_seed),
        roundNumber,
        alreadyPlayedSongKeys,
        pool: POOL,
      });
      const slot = findPoolSlot(pick.songKey);
      if (slot === undefined) {
        // An unknown pool key is REJECTED (P1-1 R33): the pick is not
        // persisted, the room stays in PICKING_FINAL.
        transitions.push("PICKING_FINAL");
        result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
        return result;
      }
      const selection = {
        selectionId: roundId,
        audioSource: "pool" as const,
        poolAudioKey: slot.songKey,
        audioContentHash: slot.audioContentHash,
        beatmapSource: "pool" as const,
        poolBeatmapKey: slot.songKey,
        beatmapContentHash: slot.beatmapContentHash,
      };
      // PONYTAIL (upgrade: T9's `pickSelection` wire-in replaces this DO-
      // derived pool selection with the picker's Selection; the upload
      // branch of the gate runs when T9 persists an upload selection):
      // the gate read + the transition commit are the SAME pass (no
      // TOCTOU). Pool audio ALWAYS passes I3 — the bundled manifest is
      // the audio authority (there is no `audio_intents` row for pool
      // audio); an upload audio passes only when `audio_intents.status`
      // is `'verified'`.
      if (!preparingGateMet(db, gateUploadId, audioSource)) {
        // Gate FAILS (an unverified upload selection): no phase move, no
        // re-arm — the persisted deadline stays DUE, so the NEXT pass
        // re-derives the same deterministic pick + re-checks the gate.
        return result;
      }
      storage.transactionSync(() => {
        db.exec(
          `UPDATE room SET phase = 'PREPARING',
             preparing_started_ms = ?, preparing_deadline_ms = ?,
             revision = revision + 1
           WHERE code = ? AND phase = 'PICKING_FINAL'`,
          now,
          now + PREPARING_DEADLINE_MS,
          code,
        );
        // P1-3 R28 — the PICKING_FINAL entry persists the pool's
        // deterministic final pick in the SAME transaction as the phase
        // move (the PONYTAIL-marked T5 no-op now commits the selection).
        const prevRow = db.exec<{ selection_id: string }>(
          "SELECT selection_id FROM round_selections WHERE round_id = ?",
          roundId,
        ).toArray();
        if (prevRow.length > 0 && prevRow[0]!.selection_id !== selection.selectionId) {
          db.exec("DELETE FROM audio_readiness WHERE selection_id = ?", prevRow[0]!.selection_id);
        }
        db.exec(
          `INSERT INTO round_selections
             (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (round_id) DO UPDATE SET
             selection_id = excluded.selection_id,
             selection_json = excluded.selection_json,
             server_verified_at_ms = excluded.server_verified_at_ms`,
          selection.selectionId,
          matchId,
          roundId,
          JSON.stringify(selection),
          now,
          now,
        );
      });
      transitions.push("PICKING_FINAL");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // PREPARING ∧ deadline (extended = 0) → deadline + PREPARING_EXTENSION_MS,
  // preparing_extended = 1 (the single extension).
  {
    const cur = roomRow(db, code)!;
    if (
      cur.phase === "PREPARING" &&
      cur.preparing_extended === 0 &&
      cur.preparing_deadline_ms !== null &&
      now >= cur.preparing_deadline_ms
    ) {
      storage.transactionSync(() => {
        db.exec(
          `UPDATE room SET preparing_deadline_ms = ?, preparing_extended = 1,
             revision = revision + 1
           WHERE code = ? AND phase = 'PREPARING' AND preparing_extended = 0`,
          cur.preparing_deadline_ms! + PREPARING_EXTENSION_MS,
          code,
        );
      });
      transitions.push("PREPARING");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // ROUND_RESULT ∧ result_advance → the decideMatch-driven transition
  // (PICKING | PICKING_FINAL | MATCH_RESULT). The penultimate round of a
  // live series → PICKING_FINAL (the deterministic final pick); a decided
  // series → MATCH_RESULT (the match_result frame is the DO's
  // `matchResult` effect, T9's finalization owns it).
  // GATED on next_alarm_kind = 'result_advance': W4's LOBBY-return
  // transition also fires at a ROUND_RESULT deadline (the cleanup
  // transition, `result_advance_deadline + IDLE_EXPIRY`), so the
  // KIND is the discriminator — only the match-advance path (the
  // `result_advance`-kinded deadline) drives decideMatch.
  {
    const cur = roomRow(db, code)!;
    if (
      cur.phase === "ROUND_RESULT" &&
      cur.next_alarm_kind === "result_advance" &&
      cur.next_alarm_ms !== null &&
      now >= cur.next_alarm_ms
    ) {
      const decision = decideMatch({
        format: cur.format,
        player1Wins: cur.player1_wins,
        player2Wins: cur.player2_wins,
        scheduledRounds: cur.format === "BO3" ? 3 : 5,
        roundsFinalized: cur.rounds_finalized,
      });
      if (decision.kind === "winner" || decision.kind === "no_winner") {
        const endReason = decision.kind === "winner" ? "clinch" : "no_winner";
        const idleMs = now + IDLE_EXPIRY_MS;
        storage.transactionSync(() => {
          db.exec(
            `UPDATE room SET phase = 'MATCH_RESULT', match_end_reason = ?,
               next_alarm_ms = ?, next_alarm_kind = 'idle',
               revision = revision + 1
             WHERE code = ? AND phase = 'ROUND_RESULT'`,
            endReason,
            idleMs,
            code,
          );
          syncPhysicalAlarm(storage, idleMs);
        });
      } else {
        const scheduledRounds = cur.format === "BO3" ? 3 : 5;
        const nextRoundNumber = cur.rounds_finalized + 1;
        const isPenultimate = nextRoundNumber === scheduledRounds;
        const targetPhase: "PICKING" | "PICKING_FINAL" = isPenultimate ? "PICKING_FINAL" : "PICKING";
        const pickerSlot: 1 | 2 = nextRoundNumber % 2 === 1 ? 1 : 2; // P((N-1) mod 2): round 1 = p1
        const attemptId = crypto.randomUUID();
        storage.transactionSync(() => {
          db.exec(
            `UPDATE room SET phase = ?,
               round_attempt_id = ?,
               pick_attempt_id = ?, pick_attempt_number = 1,
               pick_attempt_started_ms = ?, pick_attempt_deadline_ms = ?,
               picker_slot = ?,
               last_result_json = NULL, result_created_ms = NULL,
               next_alarm_ms = ?, next_alarm_kind = 'idle',
               revision = revision + 1
             WHERE code = ? AND phase = 'ROUND_RESULT'`,
            targetPhase,
            attemptId,
            attemptId,
            now,
            now + PICK_DEADLINE_MS,
            pickerSlot,
            now + IDLE_EXPIRY_MS,
            code,
          );
          syncPhysicalAlarm(storage, now + IDLE_EXPIRY_MS);
        });
      }
      transitions.push("ROUND_RESULT");
      result.effects.push({ kind: "broadcastState", snapshot: snapshotOf(db, roomRow(db, code)!), revision: cur.revision + 1 });
    }
  }

  // --- The post-pass physical-alarm sync (the general rule: the alarm is
  // re-armed after the last commit, never derived from now()).
  // W5 T4 P1-1 R35 — `nextDueMs` is the SOLE physical-alarm input: the
  // legacy `room.next_alarm_ms` still drives W4's own phase-deadline math
  // above, but the FINAL re-arm reads the scheduled_events table — a retry
  // row due at T+300 s must not be orphaned behind a stale idle deadline.
  const post = roomRow(db, code);
  if (post !== null) {
    syncPhysicalAlarm(storage, nextDueMs(db));
  }

  result.transitions.push(...transitions);
  return result;
}

/** The DOWN-repair's phase-aware deadline re-arm: the same arm a SUCCESSFUL
 *  close would have committed — never a POSTPONE. In a round phase the
 *  earliest-deadline rule applies (the fallback sweep during PLAYING, when
 *  earlier than the chart end, is the part that matters); in LOBBY the
 *  disconnect is lobby *activity* (the stated exception to absolute
 *  derivation): re-arm idle at now + IDLE_EXPIRY. */
function rearmAfterDisconnect(db: SqlLike, storage: ReconcileDeps["storage"], code: string, row: RoomRow, now: number): number | null {
  if (row.phase === "LOBBY") {
    // The LOBBY disconnect is lobby *activity* (the stated exception to
    // absolute derivation): the arm a successful close would have
    // committed — `now + IDLE_EXPIRY_MS`.
    const idle = now + IDLE_EXPIRY_MS;
    db.exec("UPDATE room SET revision = revision + 1, next_alarm_ms = ?, next_alarm_kind = 'idle' WHERE code = ?", idle, code);
    syncPhysicalAlarm(storage, idle);
    return idle;
  }
  // W4 T16 fix — a round-phase deadline (sync_start / chart_end) is NEVER
  // clobbered by the disconnect's arm: the deadline INSTANT is narrowed to
  // the fallback sweep when earlier, but the persisted KIND (the
  // transition's gate) is left untouched. An idle kind overwrite here
  // would make the SYNC_START → PLAYING transition (gated on kind =
  // `sync_start`) unreachable forever — the round stalls in the 3.5 s
  // sync window and never starts.
  // A round phase: the earliest deadline — the fallback sweep (a
  // disconnected player owes it) or the phase's persisted deadline. The
  // fallback may never POSTPONE the earlier one (`rearmEarliest` takes
  // the min).
  const earliest = rearmEarliest(storage, row, { now, disconnectedCount: 1 });
  if (earliest !== null) {
    db.exec("UPDATE room SET revision = revision + 1, next_alarm_ms = ? WHERE code = ?", earliest, code);
    syncPhysicalAlarm(storage, earliest);
  }
  return earliest;
}

/** The `state` snapshot as of the pass (the effect's payload — the CALLER's
 *  `deliverReconcileEffect` sends this exact value; it is captured from the
 *  room row so a two-commit catch-up emits two distinct revisions in order,
 *  and no later state is broadcast in place of an earlier one). */
function snapshotOf(db: SqlLike, row: RoomRow): StateSnapshot {
  const players = db
    .exec<{ player_id: string; slot: 1 | 2; display_name: string; ready: 0 | 1; connected: 0 | 1; score: number; combo: number; max_combo: number; weights_sum: number; energy: number }>(
      "SELECT player_id, slot, display_name, ready, connected, score, combo, max_combo, weights_sum, energy FROM players ORDER BY slot",
    )
    .toArray();
  // W4 T16: carry `round` + `startAt` on the reconcile-pass snapshot too —
  // a state broadcast that omits them reads as "round not activated" and
  // a client that missed the activation's own frames (the leave-lobby
  // nav's re-join) can never start the song. The DO's `broadcastFrame`
  // already fills both off `room.round_attempt_id`; mirror that here so
  // every `state` frame is self-sufficient.
  let round: Record<string, unknown> | null = null;
  let startAt: { serverTimeMs: number } | null = null;
  if (row.round_attempt_id !== null) {
    const r = db
      .exec<{ round_id: string; pool_id: string; content_hash: string; round_seed: Uint8Array | null; start_at_ms: number | null }>(
        "SELECT round_id, pool_id, content_hash, round_seed, start_at_ms FROM rounds WHERE round_id = ?",
        row.round_attempt_id,
      )
      .toArray();
    if (r.length > 0) {
      const rr = r[0]!;
      round = {
        roundId: rr.round_id,
        poolId: rr.pool_id,
        contentHash: rr.content_hash,
        roundSeed: rr.round_seed === null ? "" : matchSeedHex(rr.round_seed),
      };
      startAt = { serverTimeMs: rr.start_at_ms ?? 0 };
    }
  }
  return {
    revision: row.revision,
    room: {
      code: row.code,
      phase: row.phase,
      hostId: row.host_id ?? "",
      // W4 T16: the client's zod `snapshotSchema` is strict — `matchSeed` is
      // REQUIRED on `room`. The DO's `broadcastFrame` fills it off the raw
      // BLOB; a reconcile-pass snapshot that omits it makes the client's
      // `safeParse` reject EVERY state frame on the re-join socket, so
      // `selectedPoolId` / `ready` / `round` never reach the view and the
      // round can never activate on that client.
      matchSeed: matchSeedHex(row.match_seed),
      selectedPoolId: row.selected_pool_id ?? "",
      selectedContentHash: row.selected_content_hash ?? "",
      selectionId: row.round_attempt_id,
      // W5 T5/T12 parity (FIX-LOOP R1) — the DO snapshot (room-do.ts) carries
      // the match-series block; snapshotOf never got it, so EVERY
      // reconcile-pass `state` frame failed the client's strict schema (the
      // same safeParse → onStatus("error") misfire as the I2 energy seam).
      // Same sources as the DO producer: the row + the readiness count.
      format: row.format,
      matchId: row.match_id,
      player1Wins: row.player1_wins,
      player2Wins: row.player2_wins,
      matchEndReason: row.match_end_reason,
      matchResultJson: row.match_result_json,
      pickerSlot: row.picker_slot,
      pickDeadlineMs: row.pick_attempt_deadline_ms,
      clientReadyCount: (() => {
        const c = db.exec<{ n: number }>("SELECT COUNT(*) AS n FROM audio_readiness").toArray()[0]?.n ?? 0;
        return c >= 2 ? 2 : c;
      })(),
      selection: null, // the DO producer sends a hard null here too (room-do.ts)
    },
    round,
    deadlineMs: row.next_alarm_ms,
    deadlineKind: row.next_alarm_kind,
    startAt,
    players: players.map((p) => ({
      playerId: p.player_id,
      displayName: p.display_name,
      slot: p.slot === 1 ? "p1" : "p2",
      ready: p.ready === 1,
      connected: p.connected === 1,
      score: p.score,
      combo: p.combo,
      maxCombo: p.max_combo,
      // W5 T19 (item 10) — the LIVE-snapshot accuracy, computed from the
      // committed `weights_sum` + the pool's target count (T10's own comment:
      // "T10 derives accuracy from the committed aggregates"). NOT a
      // hard-coded 0: a mid-round snapshot (phase ≠ ROUND_RESULT) shows the
      // running accuracy; a pre-round / no-pool snapshot is 0 (the pool is
      // unresolved, `playerAccuracy`'s guard). The terminal round_result
      // frame carries the FINAL computed accuracy via `buildPlayedResult`.
      accuracy: playerAccuracy(p.weights_sum, poolSlot(row.selected_pool_id ?? "")),
      weightsSum: p.weights_sum,
      // W7 FIX-LOOP R1 (I2 seam) — same strict-schema requirement as the DO
      // snapshot producer (room-do.ts): the client safeParses both.
      energy: p.energy,
    })),
  };
}

/** T5 fix round 2 (N3) — the SHARED canonical PLAYING-finalize step:
 *  transaction B (the guarded `UPDATE room SET phase='ROUND_RESULT'` with
 *  the log-order re-check, bounded retry max 2) + transaction C (the
 *  cleanup AFTER B commits: the round-scoped rows + columns, the LOBBY
 *  fold when the clock is past the advance window) + the physical-alarm
 *  re-arm inside C. Both the message path (`reconcilePhase`'s PLAYING
 *  branch) and the dispatcher's alarm-only path call THIS — one code
 *  path, not two (DRY). Returns `{ persisted, result }` — `persisted`
 *  is false when a concurrent writer already finalized (the "stale"
 *  guard) and the persisted result stands; the CALLER owns the
 *  `sendResult` effect push (only on `persisted`).
 *
 *  The async hash await lives OUTSIDE any `transactionSync` (the race
 *  the B re-checks close): a batch that slips in during the await moves
 *  `MAX(log_order)` → B returns "slipped" → recompute ONCE, re-run B.
 */
export async function finalizePlayingRound(
  db: SqlLike,
  storage: ReconcileDeps["storage"],
  a: {
    code: string;
    roundId: string;
    now: number;
    startMs: number;
    chartEndMs: number;
    totalTargets: number;
    playerIds: string[];
  },
): Promise<{ persisted: boolean; result: RoundResult }> {
  const { code, roundId, now, startMs, chartEndMs, totalTargets, playerIds } = a;
  const resultCreatedMs = startMs + chartEndMs + PLAYING_TAIL_MS; // D38: the LOGICAL boundary
  let persistedResult = buildPlayedResult(
    roundId,
    replayDecisions(db, roundId, totalTargets),
    playerIds,
    await replayHash(db, roundId),
  );
  let persisted = false;
  for (let attempt = 0; attempt < 2 && !persisted; attempt++) {
    const logOrderBefore = db.exec<{ m: number | null }>("SELECT MAX(log_order) AS m FROM event_log WHERE round_id = ?", roundId).one().m;
    const outcome = storage.transactionSync(() => {
      const curPhase = db.exec<{ phase: string; round_attempt_id: string | null }>("SELECT phase, round_attempt_id FROM room WHERE code = ?", code).one();
      if (curPhase.phase !== "PLAYING" || curPhase.round_attempt_id !== roundId) return "stale" as const;
      const logOrderAfter = db.exec<{ m: number | null }>("SELECT MAX(log_order) AS m FROM event_log WHERE round_id = ?", roundId).one().m;
      if (logOrderBefore !== logOrderAfter) return "slipped" as const;
      db.exec(
        "UPDATE room SET phase = 'ROUND_RESULT', last_result_json = ?, result_created_ms = ?, next_alarm_ms = ?, next_alarm_kind = 'result_advance', revision = revision + 1 WHERE code = ? AND phase = 'PLAYING' AND round_attempt_id = ?",
        JSON.stringify(persistedResult),
        resultCreatedMs,
        resultCreatedMs + RESULT_ADVANCE_MS,
        code,
        roundId,
      );
      // T22b — the win-bump, in the SAME transaction as the phase move so the
      // bump is atomic with the finalize and GATED on this commit (stale/
      // slipped return above without reaching here, so a concurrent
      // finalizer's round never double-bumps). A draw bumps neither win
      // counter (spec §2.2: a no-winner round never auto-awards) but always
      // finalizes a round; decideMatch's allScheduledRoundsConsumed counts
      // rounds, not wins.
      db.exec(
        "UPDATE room SET player1_wins = player1_wins + ?, player2_wins = player2_wins + ?, rounds_finalized = rounds_finalized + 1 WHERE code = ? AND phase = 'ROUND_RESULT'",
        persistedResult.winner === "p1" ? 1 : 0,
        persistedResult.winner === "p2" ? 1 : 0,
        code,
      );
      return "ok" as const;
    });
    if (outcome === "stale") return { persisted: false, result: persistedResult };
    if (outcome === "slipped") {
      // ponytail: the "slipped" branch is dead code in the serialized DO —
      // a concurrent finalizer that commits `event_log` in the `await
      // replayHash` window has ALREADY moved the phase off PLAYING, so the
      // stale guard above returns "stale", never "slipped". The T21 J6 test
      // reproduces the guard as a pure function, not the real tx. Upgrade
      // path: re-read `logOrderBefore` post-`await` to enforce a real
      // max-2 bound if the slip race ever becomes reachable (W6 may
      // re-arm this branch — it is NOT deleted).
      // The initial B transaction saw the log already advance under our feet,
      // so a second batch landed in the race window `await replayHash` opened.
      // The retry MUST re-guard the log order before it commits: without it
      // a third batch slid in during this await, the retry commits against a
      // stale `persistedResult`/`replayHash`, and the stored `replayHash` no
      // longer covers the batch the round actually ran (the §5.6d
      // cross-check flags a hash mismatch). Re-check, then commit.
      const freshHash = await replayHash(db, roundId);
      persistedResult = buildPlayedResult(roundId, replayDecisions(db, roundId, totalTargets), playerIds, freshHash);
      const retry = storage.transactionSync(() => {
        const curPhase = db.exec<{ phase: string; round_attempt_id: string | null }>("SELECT phase, round_attempt_id FROM room WHERE code = ?", code).one();
        if (curPhase.phase !== "PLAYING" || curPhase.round_attempt_id !== roundId) return "stale" as const;
        const logOrderAfter = db.exec<{ m: number | null }>("SELECT MAX(log_order) AS m FROM event_log WHERE round_id = ?", roundId).one().m;
        if (logOrderBefore !== logOrderAfter) return "slipped" as const;
        db.exec(
          "UPDATE room SET phase = 'ROUND_RESULT', last_result_json = ?, result_created_ms = ?, next_alarm_ms = ?, next_alarm_kind = 'result_advance', revision = revision + 1 WHERE code = ? AND phase = 'PLAYING' AND round_attempt_id = ?",
          JSON.stringify(persistedResult),
          resultCreatedMs,
          resultCreatedMs + RESULT_ADVANCE_MS,
          code,
          roundId,
        );
        // T22b — the win-bump (same tx, same gating as the first attempt):
        // see the note above the first attempt.
        db.exec(
          "UPDATE room SET player1_wins = player1_wins + ?, player2_wins = player2_wins + ?, rounds_finalized = rounds_finalized + 1 WHERE code = ? AND phase = 'ROUND_RESULT'",
          persistedResult.winner === "p1" ? 1 : 0,
          persistedResult.winner === "p2" ? 1 : 0,
          code,
        );
        return "ok" as const;
      });
      if (retry !== "ok") return { persisted: false, result: persistedResult };
      persisted = true;
      break;
    }
    persisted = true;
  }
  if (!persisted) return { persisted: false, result: persistedResult };
  // --- TRANSACTION C: the cleanup (AFTER B commits). One transaction:
  // children first (the round-scoped rows), then the round-scoped columns.
  // A CATCH-UP (now already past the result-advance idle deadline) folds
  // the LOBBY transition into this commit (D38's one-pass reachability);
  // a pass whose clock is inside the advance window leaves phase
  // ROUND_RESULT, and the ROUND_RESULT transition (its own result_advance
  // deadline) lands in a LATER pass.
  const idleMs = resultCreatedMs + RESULT_ADVANCE_MS + IDLE_EXPIRY_MS;
  storage.transactionSync(() => {
    db.exec("DELETE FROM event_log WHERE round_id = ?", roundId);
    db.exec("DELETE FROM target_judgements WHERE round_id = ?", roundId);
    db.exec("DELETE FROM chart_targets WHERE round_id = ?", roundId);
    db.exec("DELETE FROM rounds WHERE round_id = ?", roundId);
    if (now >= idleMs) {
      db.exec(
        "UPDATE room SET round_attempt_id = NULL, selected_pool_id = NULL, selected_content_hash = NULL, " +
          "phase = 'LOBBY', next_alarm_ms = ?, next_alarm_kind = 'idle', revision = revision + 1 WHERE code = ? AND phase = 'ROUND_RESULT'",
        idleMs,
        code,
      );
      syncPhysicalAlarm(storage, idleMs);
    } else {
      db.exec("UPDATE room SET round_attempt_id = NULL, selected_pool_id = NULL, selected_content_hash = NULL WHERE code = ?", code);
      syncPhysicalAlarm(storage, resultCreatedMs + RESULT_ADVANCE_MS);
    }
  });
  return { persisted: true, result: persistedResult };
}

/** Build the played round's `RoundResult` from the frozen aggregates + the
 *  replay hash. The winner is the higher score (a `draw` when equal —
 *  `forfeitBy` null); the pre-start forfeit's result is built by the
 *  CALLER (it has no aggregates to derive from). */
export function buildPlayedResult(
  roundId: string,
  aggregates: Record<string, { score: number; accuracy: number; maxCombo: number; judgements: Record<string, number> }>,
  playerIds: string[],
  replayHashValue: string,
): RoundResult {
  const scored = playerIds.map((playerId) => ({
    playerId,
    ...(aggregates[playerId] ?? {
      score: 0,
      accuracy: 0,
      maxCombo: 0,
      judgements: { perfect: 0, great: 0, good: 0, miss: 0 },
    }),
  }));
  const winner =
    scored.length === 2 && scored[0]!.score !== scored[1]!.score ? (scored[0]!.score > scored[1]!.score ? "p1" : "p2") : "draw";
  return {
    type: "round_result",
    roundId,
    winner,
    forfeitBy: null,
    players: scored,
    replayHash: replayHashValue,
  };
}
