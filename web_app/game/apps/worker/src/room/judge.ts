// W4 T9 — sender-scoped judge_batch: the per-target judging core, the
// plausibility bounds, and the canonical batch payload.
//
// The processing order is normative (spec §5.6b); the steps this module owns
// are 6–8: per-event validation, grading + aggregate recompute, and the batch
// `event_log` row followed by the trailing sweep. Steps 1–5 (reconcile, round
// identity, seq replay/conflict/stale, the phase gate before the gap check)
// live in the room-do.ts handler; step 9 (the ack persistence + commit) is the
// handler's transaction closing over this module's outcome.
//
// ACCEPTANCE and GRADE are two different tests and must not be conflated:
// acceptance is the per-kind window (`acceptanceMs = maxWindowMs`: 110 tap/head,
// 150 tail — inclusive, exclusive 1 ms past) and a failing event is DROPPED
// (the target stays `pending`, swept Miss later — `miss`/`miss`, a different
// durable outcome). Grade is `grade(dt)` alone, which caps Good at 110 for
// EVERY kind — so a tail at |dt| 111–150 is ACCEPTED and then graded `miss`
// (`judged`/`miss`).
import {
  JUDGE_WINDOWS,
  TAIL_WINDOW_MS,
  PLAUSIBILITY_MARGIN_MS,
  GRACE_MS,
  SCORE_WEIGHTS,
  ENERGY,
  grade,
  scoreFromWeights,
  stableJson,
  type Grade,
  type TargetKind,
} from "@airhythm/shared";
import type { SqlLike } from "./schema.js";
import { sweepDueTargets, type SweptTarget } from "./sweep.js";
import { appendBatchEntry } from "./log.js";

/** The transaction handle `processBatch` reads/writes through (the open
 *  `transactionSync`'s SQL view — no nested transactions, no awaits). */
export type Tx = SqlLike;

/** The per-kind window: 110 tap/head when wide buff NOT active,
 *  132 tap/head when wide buff IS active (×1.2 scale). The ACCEPTANCE
 *  bound as well as the plausibility window's base (spec §5.6a). */
const maxWindowMs = (kind: TargetKind, wideActive: boolean): number => {
  const base = kind === "tail" ? TAIL_WINDOW_MS : JUDGE_WINDOWS.good;
  return wideActive ? Math.round(base * 1.2) : base;
};

/** `plausibilityBounds` (spec §5.6a) — inclusive; the tail uses `t + d`. */
export function plausibilityBounds(kind: TargetKind, tMs: number, wideActive: boolean): { lo: number; hi: number } {
  const w = maxWindowMs(kind, wideActive);
  return { lo: tMs - w - PLAUSIBILITY_MARGIN_MS, hi: tMs + w + PLAUSIBILITY_MARGIN_MS + GRACE_MS };
}

/** One named predicate over a target row — it tests the GRADE, because a Miss
 *  has two durable spellings (`judged`/`miss` from a received event,
 *  `miss`/`miss` from the sweep) and a check on `state` alone would let a tail
 *  grade after an event-judged Miss. Pending, sweep-Missed and event-judged
 *  Miss targets are ALL ineligible. */
export function targetHit(state: string, gradeCol: string | null): boolean {
  return state === "judged" && gradeCol !== null && gradeCol !== "miss";
}

/** The canonical batch payload — the exact string the handler hashes for
 *  `last_ack_payload_hash` and this module stores as `event_log.canonical_json`.
 *  ONE definition so the two can never drift. */
export function canonicalBatchPayload(
  roundId: string,
  seq: number,
  events: { noteId: number; kind: TargetKind; dt: number }[],
): string {
  return stableJson({ roundId, seq, events });
}

export interface BatchArgs {
  roundId: string;
  playerId: string;
  seq: number;
  events: { noteId: number; kind: TargetKind; dt: number }[];
  recvServerSongMs: number;
  /** I2.2 — the per-DO damage-cap accumulators, threaded from the handler so a
   *  multi-batch round keeps ONE rolling window + ONE per-round total per player.
   *  Resolved PER PLAYER: the trailing sweep's misses belong to both players, so
   *  the guest's swept grants must not consume the sender's cap window. */
  capsFor?: (playerId: string) => DamageCaps;
}

/** The in-memory D70 damage-cap state (rolling 10 s window + per-round total). */
export interface DamageCaps {
  window: { ms: number; amount: number }[];
  round: number;
}

export interface BatchOutcome {
  accepted: number;
  results: { noteId: number; kind: TargetKind; grade: Grade | null }[];
  score: number;
  combo: number;
  /** Rows this batch's trailing sweep resolved, so the handler can emit one opp_miss each (§5.3). */
  swept: SweptTarget[];
}

/** A target_judgements row joined with its chart_target, in CHART order. */
interface TargetRow {
  note_id: number;
  kind: TargetKind;
  state: string;
  grade: string | null;
  t_ms: number;
}

/**
 * Steps 6–8 of the normative order (spec §5.6b), inside the handler's open
 * transaction: per-event validation + grading, the aggregate recompute, the
 * batch `event_log` row, and the trailing sweep (T10's body; T9's placeholder
 * returns `[]`). Invalid events are dropped and counted, never fatal. The
 * `judge_ack` the handler persists (step 9) is built from THIS outcome — the
 * post-sweep state — so the ack and the commit are one unit.
 *
 * wideActive: whether a wide self-buff is active for the judging player,
 * scaling the four window concepts by ×1.2 at consumption.
 */
export function processBatch(tx: Tx, a: BatchArgs, wideActive: boolean): BatchOutcome {
  // Chart order `(t, note_id, kind)` — the join orders it; the combo recompute
  // walks it treating a still-`pending` target as a Miss for combo purposes only.
  const rows = tx
    .exec<TargetRow>(
      "SELECT j.note_id AS note_id, j.kind AS kind, j.state AS state, j.grade AS grade, c.t_ms AS t_ms " +
        "FROM target_judgements j " +
        "JOIN chart_targets c ON c.round_id = j.round_id AND c.note_id = j.note_id AND c.kind = j.kind " +
        "WHERE j.round_id = ? AND j.player_id = ? " +
        "ORDER BY c.t_ms, j.note_id, j.kind",
      a.roundId,
      a.playerId,
    )
    .toArray();
  const byTarget = new Map<string, TargetRow>();
  for (const r of rows) byTarget.set(`${r.note_id}:${r.kind}`, r);

  // Step 6: per-event validation + step 7's per-event grade. The row is
  // UPDATED per accepted event so a duplicate later in the SAME batch sees
  // `state != 'pending'` and drops.
  const results: { noteId: number; kind: TargetKind; grade: Grade | null }[] = [];
  for (const ev of a.events) {
    const row = byTarget.get(`${ev.noteId}:${ev.kind}`);
    if (row === undefined) continue; // target does not exist → drop
    if (row.state !== "pending") continue; // already reported → drop
    // ACCEPTANCE (no margin): |dt| <= the per-kind window — the exclusive
    // 1 ms past is the drop path (the target stays pending, swept later).
    if (Math.abs(ev.dt) > maxWindowMs(ev.kind, wideActive)) continue;
    // PLAUSIBILITY (spec §5.6a): the reported hit time `t + dt` inside the
    // bounds — a backstop; acceptance is the tighter gate on every side.
    const b = plausibilityBounds(ev.kind, row.t_ms, wideActive);
    const hitMs = row.t_ms + ev.dt;
    if (hitMs < b.lo || hitMs > b.hi) continue;
    // (tail) HEAD ELIGIBLE: the same note's head must itself be a hit — one
    // named predicate over the grade, not the state.
    if (ev.kind === "tail") {
      const head = byTarget.get(`${ev.noteId}:head`);
      if (head === undefined || !targetHit(head.state, head.grade)) continue;
    }
    // GRADE with grade(dt) — alone; its Good cap is 110 for every kind.
    const g = grade(ev.dt);
    tx.exec(
      "UPDATE target_judgements SET state = 'judged', grade = ?, dt_ms = ? WHERE round_id = ? AND player_id = ? AND note_id = ? AND kind = ?",
      g,
      ev.dt,
      a.roundId,
      a.playerId,
      ev.noteId,
      ev.kind,
    );
    row.state = "judged";
    row.grade = g;
    results.push({ noteId: ev.noteId, kind: ev.kind, grade: g });
  }

  // Step 8: the batch `event_log` row (`log_order` assigned by the log
  // append), then the trailing sweep — the sweep's call site is in its final
  // contract position: BEFORE the ack is built, inside the batch transaction.
  // The sweep re-writes the owners' aggregates as a side effect; step 8b
  // recomputes the SENDER's over the post-sweep rows so the ack carries
  // exactly what is durable when the transaction closes.
  appendBatchEntry(tx, {
    roundId: a.roundId,
    playerId: a.playerId,
    seq: a.seq,
    canonicalJson: canonicalBatchPayload(a.roundId, a.seq, a.events),
    recvServerSongMs: a.recvServerSongMs,
    outcomes: results,
  });
  const swept = sweepDueTargets(tx, a.recvServerSongMs);

  // W7 final-fix I2 — the judgement energy grants (D64 under D70). Grade-gains
  // ride the ACCEPTED results (perfect .3 / great .2 / good .1); an event-judged
  // miss is +4; each swept miss (the sweep resolved the row's owner to a Miss)
  // is +4 for THAT row's owner. Damage-channel grants (+4) are subject to the
  // rolling 20/10 s and per-round 80 caps via `grantDamage` (in-memory per-DO:
  // `caps` is threaded from the handler); grade-gains are NOT capped.
  const grantGain = (pid: string, amount: number): void => {
    tx.exec(
      "UPDATE players SET energy = MIN(100, MAX(0, energy + ?)) WHERE player_id = ?",
      amount,
      pid,
    );
  };
  const grantDamage = (pid: string, amount: number): void => {
    const caps = a.capsFor?.(pid) ?? { window: [], round: 0 };
    // The rolling window holds GRANTED amounts only (bots.ts addDamage semantics).
    caps.window = caps.window.filter((d) => d.ms > a.recvServerSongMs - 10_000);
    const rolling = caps.window.reduce((s, d) => s + d.amount, 0);
    const granted = Math.min(
      amount,
      Math.max(0, ENERGY.rollingDamageCap - rolling),
      Math.max(0, ENERGY.perRoundDamageCap - caps.round),
    );
    if (granted <= 0) return;
    caps.window.push({ ms: a.recvServerSongMs, amount: granted });
    caps.round += granted;
    grantGain(pid, granted);
  };
  for (const r of results) {
    if (r.grade === null) continue;
    if (r.grade === "miss") grantDamage(a.playerId, ENERGY.damage.miss);
    else grantGain(a.playerId, ENERGY.gain[r.grade]);
  }
  for (const s of swept) {
    grantDamage(s.playerId, ENERGY.damage.miss);
  }
  // Step 8b: the post-sweep recompute — the same chart-order walk over the
  // sender's post-sweep rows (`pending` is impossible after the sweep for the
  // due targets; the rest stay pending and count as a Miss for combo purposes,
  // §5.6d). This UPDATE lands in the SAME transaction as the sweep, so the
  // ack and the commit are one unit.
  const postRows = tx
    .exec<TargetRow>(
      "SELECT j.note_id AS note_id, j.kind AS kind, j.state AS state, j.grade AS grade, c.t_ms AS t_ms " +
        "FROM target_judgements j " +
        "JOIN chart_targets c ON c.round_id = j.round_id AND c.note_id = j.note_id AND c.kind = j.kind " +
        "WHERE j.round_id = ? AND j.player_id = ? " +
        "ORDER BY c.t_ms, j.note_id, j.kind",
      a.roundId,
      a.playerId,
    )
    .toArray();
  let weightsSum = 0;
  let combo = 0;
  let maxCombo = 0;
  for (const r of postRows) {
    if (targetHit(r.state, r.grade)) {
      combo += 1;
      if (combo > maxCombo) maxCombo = combo;
      weightsSum += SCORE_WEIGHTS[r.grade as Grade];
    } else {
      combo = 0;
    }
  }
  const totalTargets = postRows.length;
  const score = scoreFromWeights(weightsSum, totalTargets, maxCombo);
  tx.exec(
    "UPDATE players SET score = ?, combo = ?, max_combo = ?, weights_sum = ? WHERE player_id = ?",
    score,
    combo,
    maxCombo,
    weightsSum,
    a.playerId,
  );

  // Step 9's input: the ack is built from THIS post-sweep state.
  return { accepted: results.length, results, score, combo, swept };
}
