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
  MAX_FUTURE_HIT_LEAD_MS,
  MAX_HIT_DELIVERY_LAG_MS,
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

/** T60 — one self-buff interval, recorded on the round (replay source).
 *  `startSongMs`/`endSongMs` are SONG time (round start = 0); `endSongMs =
 *  startSongMs + durationMs` (registry-derived, never a wire field). */
export interface BuffInterval {
  skillId: string;
  startSongMs: number;
  endSongMs: number;
  multiplier: number;
}

/** A player's active self-buff intervals for one round. */
export type BuffIntervals = { wide: BuffInterval[]; score: BuffInterval[] };

/** `wide` eligibility (spec §T60 judgement-target rule): the note's
 *  SCHEDULED target time in [start, end) of an interval — never the
 *  reported hit time, never wall clock. */
export const isWideActiveAt = (targetMs: number, ivs: BuffInterval[]): boolean =>
  ivs.some((i) => targetMs >= i.startSongMs && targetMs < i.endSongMs);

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

/** Server-clock gate for a client-reported judgement.
 *
 * The client reports a chart-relative `dt`, not a trusted timestamp. The
 * reconstructed hit time may be at most MAX_FUTURE_HIT_LEAD_MS ahead of the
 * RoomDO's song clock (small allowance for ping/pong clock-estimation error),
 * and no more than MAX_HIT_DELIVERY_LAG_MS behind it (bounded client batching
 * plus network/jitter budget). Separately, the batch must arrive before the
 * same late deadline used by the pending-target sweep. The age cap prevents a
 * client from withholding a perfect claim until just before the 1 s miss sweep;
 * the deadline check prevents a delayed alarm from extending scoring.
 */
export function isServerTimeEligible(
  targetMs: number,
  claimedHitMs: number,
  recvServerSongMs: number,
  targetMaxWindowMs: number,
): boolean {
  if (![targetMs, claimedHitMs, recvServerSongMs, targetMaxWindowMs].every(Number.isFinite)) return false;
  const latestReceiveMs = targetMs + targetMaxWindowMs + PLAUSIBILITY_MARGIN_MS + GRACE_MS;
  return (
    claimedHitMs <= recvServerSongMs + MAX_FUTURE_HIT_LEAD_MS &&
    claimedHitMs >= recvServerSongMs - MAX_HIT_DELIVERY_LAG_MS &&
    recvServerSongMs <= latestReceiveMs
  );
}

/** Wide-aware grade: when `wideActive`, the Good cap scales ×1.2
 *  (110 → 132 for tap/head; 110 → 132 for tail — same cap, the TAIL
 *  acceptance is 150 → 180 but the Good GRADING cap is still JUDGE_WINDOWS.good). */
const gradeWide = (dt: number, wideActive: boolean): Grade => {
  if (!wideActive) return grade(dt);
  const absDt = Math.abs(dt);
  if (absDt <= JUDGE_WINDOWS.perfect) return "perfect";
  if (absDt <= JUDGE_WINDOWS.great) return "great";
  // Wide-scaled Good cap: JUDGE_WINDOWS.good × 1.2 rounded.
  if (absDt <= Math.round(JUDGE_WINDOWS.good * 1.2)) return "good";
  return "miss";
};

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
  /** T60 — the CASTING player's self-buff intervals. `wide` scales the windows
   *  PER NOTE TARGET TIME (spec §T60 judgement-target rule); `score` multiplies
   *  points by `multiplier` when the RECONSTRUCTED hit time (target + dt) falls
   *  in an interval. Undefined = no active buffs (all base behaviour). */
  buffIntervals?: BuffIntervals;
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
  /** T60 — the score ×1.25 multiplier in play during this batch (0 = none,
   *  1.25 = active); carried on the ack so the client's running total can
   *  predict-match the DO's recompute. */
  scoreMultiplier: number;
}

/** A target_judgements row joined with its chart_target, in CHART order. */
interface TargetRow {
  note_id: number;
  kind: TargetKind;
  state: string;
  grade: string | null;
  dt_ms: number | null;
  t_ms: number;
  max_window_ms: number;
}

/**
 * Steps 6–8 of the normative order (spec §5.6b), inside the handler's open
 * transaction: per-event validation + grading, the aggregate recompute, the
 * batch `event_log` row, and the trailing sweep (T10's body; T9's placeholder
 * returns `[]`). Invalid events are dropped and counted, never fatal. The
 * `judge_ack` the handler persists (step 9) is built from THIS outcome — the
 * post-sweep state — so the ack and the commit are one unit.
 *
 * `judgeIntervals`: the CASTING player's self-buff intervals (T60). `wide`
 * eligibility is decided PER NOTE TARGET TIME — `isWideActiveAt(row.t_ms,
 * wide)` — never by batch arrival or wall clock; `score` multiplies the
 * weight of every HIT whose reconstructed hit time (`row.t_ms + dt`) falls
 * in a `score` interval. Omit → base behaviour (all windows unscaled,
 * multiplier 1).
 */
export function processBatch(tx: Tx, a: BatchArgs, judgeIntervals?: BuffIntervals): BatchOutcome {
  const wideIvs = judgeIntervals?.wide ?? [];
  const scoreIvs = judgeIntervals?.score ?? [];
  const wideAt = (tMs: number): boolean => isWideActiveAt(tMs, wideIvs);
  // Per-event score multiplier: the reconstructed hit time decides —
  // `hitTimeMs = t_ms + dt` (DO-recomputed from the plausibility-checked
  // client dt), never the batch arrival time.
  const scoreMultAt = (hitTimeMs: number): number =>
    scoreIvs.some((i) => hitTimeMs >= i.startSongMs && hitTimeMs < i.endSongMs) ? 1.25 : 1;
  // Chart order `(t, note_id, kind)` — the join orders it; the combo recompute
  // walks it treating a still-`pending` target as a Miss for combo purposes only.
  const rows = tx
    .exec<TargetRow>(
      "SELECT j.note_id AS note_id, j.kind AS kind, j.state AS state, j.grade AS grade, c.t_ms AS t_ms, c.max_window_ms AS max_window_ms " +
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
    // wide rule (spec §T60): the note's SCHEDULED target time in song frame
    // (`row.t_ms` — chart-relative, 0-based) is checked against the buff
    // interval. The buff interval start/end are SONG time (derived from
    // `start_at_ms` anchor) while `row.t_ms` is chart-relative. When the
    // round's `start_at_ms` is NULL (harness), the buff interval starts at
    // songMs 0 (= now - 0), and chart-relative t_ms values align with it.
    const wide = wideAt(row.t_ms);
    // ACCEPTANCE (no margin): |dt| <= the per-kind window — the exclusive
    // 1 ms past is the drop path (the target stays pending, swept later).
    if (Math.abs(ev.dt) > maxWindowMs(ev.kind, wide)) continue;
    // PLAUSIBILITY (spec §5.6a): the reported hit time `t + dt` inside the
    // bounds — a backstop; acceptance is the tighter gate on every side.
    const b = plausibilityBounds(ev.kind, row.t_ms, wide);
    const hitMs = row.t_ms + ev.dt;
    if (hitMs < b.lo || hitMs > b.hi) continue;
    // A syntactically valid `dt` is not proof that the hit has happened.
    // Reject claims materially ahead of the server clock, and reject packets
    // received after this target's persisted sweep deadline even if an alarm
    // has not run yet. `max_window_ms` is read from the same chart_targets row
    // used by sweepDueTargets, so the two paths share one late boundary.
    if (!isServerTimeEligible(row.t_ms, hitMs, a.recvServerSongMs, row.max_window_ms)) continue;
    // (tail) HEAD ELIGIBLE: the same note's head must itself be a hit — one
    // named predicate over the grade, not the state.
    if (ev.kind === "tail") {
      const head = byTarget.get(`${ev.noteId}:head`);
      if (head === undefined || !targetHit(head.state, head.grade)) continue;
    }
    // GRADE with gradeWide(dt, wide) — wide scales the Good cap ×1.2.
    const g = gradeWide(ev.dt, wide);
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
    row.dt_ms = ev.dt;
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
      "SELECT j.note_id AS note_id, j.kind AS kind, j.state AS state, j.grade AS grade, j.dt_ms AS dt_ms, c.t_ms AS t_ms, c.max_window_ms AS max_window_ms " +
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
      // T60 score rule: weight × multiplier iff the RECONSTRUCTED hit time
      // (target + durable dt) is inside a score interval — the interval,
      // never the arrival, decides.
      const mult = r.dt_ms !== null ? scoreMultAt(r.t_ms + r.dt_ms) : 1;
      weightsSum += SCORE_WEIGHTS[r.grade as Grade] * mult;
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

  // Step 9's input: the ack is built from THIS post-sweep state. The
  // multiplier flag rides the outcome so the handler's ack can carry it
  // (the client's score-prediction seam multiplies the same interval).
  const multiplierInPlay = scoreIvs.length > 0 ? 1.25 : 1;
  return { accepted: results.length, results, score, combo, swept, scoreMultiplier: multiplierInPlay };
}
