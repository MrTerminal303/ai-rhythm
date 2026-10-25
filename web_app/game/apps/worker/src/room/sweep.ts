// W4 T9 — the batch's trailing sweep, placeholder only.
//
// The CONTRACT position is fixed: `processBatch` (judge.ts) calls
// `sweepDueTargets` after appending the batch `event_log` row and BEFORE the
// `judge_ack` is built — so the ack reflects the post-sweep state. T10 supplies
// the body (the due-deadline Miss resolution + its `sweep` log rows + the
// `opp_miss` effect set); until then it returns `[]` and the call site already
// exists in its final position.
//
// ponytail: empty `() => []` for T10 — the sweep deadlines, the swept-Miss
// `miss`/`miss` rows, and the opp_miss effect are T10's. T9's tests must NOT
// assert sweep outcomes.
import type { SqlLike } from "./schema.js";
import type { TargetKind } from "@airhythm/shared";

/** A target the trailing sweep resolved this batch — one `opp_miss` each (§5.3). */
export interface SweptTarget {
  noteId: number;
  kind: TargetKind;
  atMs: number;
}

export interface SweepArgs {
  roundId: string;
  playerId: string;
  recvServerSongMs: number;
}

export function sweepDueTargets(_tx: SqlLike, _a: SweepArgs): SweptTarget[] {
  // ponytail: T10 fills the body; the call site in processBatch stays put.
  return [];
}
