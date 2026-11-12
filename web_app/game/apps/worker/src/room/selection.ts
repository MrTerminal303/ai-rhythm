// W4 T8 — activation planning (spec §5.4b, §5.5).
//
// `planActivation` derives everything an activated round needs from the SHARED
// pool: the targets (one row per tap; head + tail per hold), the recomputed
// contentHash (the §5.4b guard), the round seed (the pinned `roundSeedHex`
// derivation, §5.8/T3), and the sync-start instant (`now + SYNC_START_MS`,
// §5.5). It never reads the room row: the caller passes the BLOB→hex boundary
// value (`matchSeedHex(room.match_seed)`) so nothing below the wire holds the
// seed as a string.
import { canonicalJson, hashBeatmap, roundSeedHex, SYNC_START_MS } from "@airhythm/shared";
import type { TargetKind } from "@airhythm/shared";
import { poolSlot, targetList, totalTargets, type PoolId } from "@airhythm/shared";

/** The activation plan: everything the activation transaction writes. */
export interface ActivationPlan {
  roundId: string;
  poolId: PoolId;
  songKey: string;
  contentHash: string;
  /** W5 T6 — the P0-5 dual-hash gate's second axis: the audio content
   *  hash (the §5.4b guard on the audio asset, distinct from the
   *  beatmap/content hash when the two are sourced differently — e.g.
   *  an upload selection where the audio hash is the verified upload
   *  hash, not the pool manifest hash). */
  audioContentHash: string;
  startAtMs: number;
  chartEndMs: number;
  /** The wire form of the round seed: the pinned 64-char lowercase hex. */
  roundSeed: string;
  totalTargets: number;
  targets: { noteId: number; kind: TargetKind; tMs: number; maxWindowMs: number }[];
}

export interface PlanActivationArgs {
  roundAttemptId: string;
  poolId: PoolId;
  nowMs: number;
  /** `matchSeedHex(room.match_seed)` — the BLOB→hex boundary from schema.ts. */
  matchSeedHex: string;
}

/**
 * Plan the round's activation. Recomputes `contentHash` from the pool's
 * canonical chart (§5.4b) and compares it with the pool's build-time guard: a
 * disagreement THROWS — the round is never silently accepted on a stale or
 * altered chart (the pool-drift gate `gen-pool` re-checks the same value in
 * CI; this is the runtime half of the guard).
 */
export async function planActivation(a: PlanActivationArgs): Promise<ActivationPlan> {
  const slot = poolSlot(a.poolId);
  if (slot === undefined) {
    throw new Error(`planActivation: unknown poolId ${String(a.poolId)}`);
  }
  // §5.4b: recompute the hash from the shared chart — the guard, not an input.
  const recomputed = await hashBeatmap(canonicalJson(slot.chart));
  if (recomputed !== slot.contentHash) {
    // A drift between the source chart and the generated guard: a build/test
    // failure, never a silently accepted round.
    throw new Error(
      `planActivation: pool ${a.poolId} contentHash drift (recomputed ${recomputed} != guard ${slot.contentHash})`,
    );
  }
  const roundSeed = await roundSeedHex(a.matchSeedHex, a.roundAttemptId);
  return {
    roundId: a.roundAttemptId,
    poolId: slot.id,
    songKey: slot.songKey,
    contentHash: recomputed,
    // W5 T6 — the pool audio's bundled-manifest content hash (the P0-5
    // dual-hash gate's second axis for pool audio; an upload selection's
    // audio hash is the verified upload hash, resolved from the DO's own
    // audio_intents row — NEVER the pool manifest hash).
    audioContentHash: slot.audioContentHash,
    startAtMs: a.nowMs + SYNC_START_MS,
    chartEndMs: slot.chartEndMs,
    roundSeed,
    totalTargets: totalTargets(slot.chart),
    targets: targetList(slot.chart).map((t) => ({ ...t })),
  };
}
