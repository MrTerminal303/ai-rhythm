// W5 T14 — the reconnect restore: the compact target-state checkpoint for ONE
// player + the source-aware audio restore metadata.
//
// THE CONTRACT (spec §2.4 five-step restore, v3 normative):
//  1. a rejoin is authenticated by `resumeToken` ONLY (never a bare
//     `playerId` — the public identity is not a credential);
//  2. the DO re-sends the public `state`, the player's PRIVATE `state_self`
//     slice, and a COMPACT target checkpoint (no per-note history replay —
//     PLAN §19);
//  3. the client rebuilds its highway from the checkpoint: committed hit →
//     settled, committed miss → settled, pending → live;
//  4. the audio re-anchors via `AudioClock.startAtCtxTime(now, atChartMs)`,
//     and the SOURCE decides where the bytes come from (pool = the bundled
//     asset by key; upload = a FRESH signed URL);
//  5. input resumes only after the `ResyncController` reports "aligned".
//
// A socket drop arms the ABSOLUTE 30 s forfeit deadline (spec §2.2
// precedence: the 30 s disconnect and the 20 s visibility are independent and
// the SOONER wins). A rejoin inside the window CANCELS the deadline.

import type { Grade, TargetKind } from "@airhythm/shared";
import { DISCONNECT_FORFEIT_MS } from "@airhythm/shared";
import type { RoomRow, SqlLike } from "./schema.js";
import { getAudioIntent, getRoundSelection } from "./audio-intent.js";
import type { StateSnapshot } from "./reconcile.js";
import { scheduleEvent } from "./scheduler.js";

/** One checkpoint entry: a target's durable state for ONE player. A `live`
 *  entry has `grade: null` (the client keeps it live); a `settled` entry
 *  carries its final grade. */
export interface TargetCheckpoint {
  roundId: string | null;
  entries: { noteId: number; kind: TargetKind; state: "live" | "settled"; grade: Grade | null }[];
}

/** The rejoining player's private slice. P1-1 R33/R34 + P2-4 R35 — the
 *  source-aware audio fields (the pre-R33 "always request a fresh signed
 *  download URL" contract is STALE: a pool-audio round has no Supabase
 *  object, and a pending `open` intent has no persisted Selection at all). */
export interface RestoreSelf {
  playerId: string;
  resumeToken: string;
  expectedSeq: number;
  audioContentHash: string | null;
  beatmapContentHash: string | null;
  audioSource: "pool" | "upload" | null;
  poolAudioKey: string | null;
  audioIntentStatus: "verified" | "orphaned" | "committed" | null;
  pendingUpload: { uploadId: string; audioContentHash: string | null } | null;
}

export interface RestoreBundle {
  publicState: StateSnapshot;
  self: RestoreSelf;
  checkpoint: TargetCheckpoint;
}

/** P1-7 — rebuild the checkpoint for ONE player from the durable
 *  `target_judgements` rows: a `judged` row is settled with its grade, a
 *  swept `miss` row is settled `miss`, a `pending` row stays live (grade
 *  null). NO history replay. `roundId = null` → an empty checkpoint. */
export function buildCheckpoint(tx: SqlLike, a: { roundId: string | null; playerId: string }): TargetCheckpoint {
  if (a.roundId === null) return { roundId: null, entries: [] };
  const myRow = tx.exec<{ player_id: string }>("SELECT player_id FROM players WHERE player_id = ?", a.playerId).toArray();
  if (myRow.length === 0) return { roundId: a.roundId, entries: [] };
  const rows = tx
    .exec<{ note_id: number; kind: TargetKind; state: string; grade: Grade | null }>(
      "SELECT note_id, kind, state, grade FROM target_judgements WHERE round_id = ? AND player_id = ? ORDER BY note_id, kind",
      a.roundId,
      a.playerId,
    )
    .toArray();
  return {
    roundId: a.roundId,
    entries: rows.map((r) => {
      const settled = r.state === "judged" || r.state === "miss";
      return {
        noteId: r.note_id,
        kind: r.kind,
        state: settled ? ("settled" as const) : ("live" as const),
        grade: settled ? (r.grade ?? "miss" as Grade) : null,
      };
    }),
  };
}

/** P2-4 R35 — the reconnect forfeit deadline's event id. Scoped by
 *  (room, round, slot) so a stale event from a superseded round/attempt can
 *  never fire on a later one. */
export function disconnectForfeitEventId(roundId: string, slot: 1 | 2): string {
  return `disconnect-forfeit-${roundId}-${slot}`;
}

/** Record the socket drop: arm the ABSOLUTE 30 s forfeit deadline for the
 *  slot. In-tx; the caller owns the `transactionSync`. The `next_alarm_ms`
 *  column is the wakeup the physical alarm is re-armed from. Idempotent: a
 *  re-armed duplicate replaces the SAME event row (the deadline is absolute,
 *  so a second drop does not extend it). */
export function armDisconnectForfeit(
  tx: SqlLike,
  a: { row: RoomRow; slot: 1 | 2; nowMs: number; roundId: string | null },
): void {
  // No round is active: the drop owes no round forfeit (a LOBBY disconnect is
  // lobby activity — the caller's rearm owns that arm).
  if (a.row.round_attempt_id === null) return;
  const roundId = a.roundId ?? a.row.round_attempt_id;
  const deadlineMs = a.nowMs + DISCONNECT_FORFEIT_MS;
  scheduleEvent(tx, {
    id: disconnectForfeitEventId(roundId, a.slot),
    kind: "disconnect_forfeit",
    dueMs: deadlineMs,
    payload: { roundId, slot: a.slot, expectedDeadlineMs: deadlineMs },
    nowMs: a.nowMs,
  });
  // The forfeit flag + deadline (the double-forfeit finalization checks it).
  // Bump the disconnect generation: a re-armed duplicate drop re-arms the
  // SAME event row but the generation proves "a new drop landed" (a stale
  // `connected = 0` from an already-cleared drop does not re-arm).
  tx.exec(
    "UPDATE players SET pending_forfeit = 1, forfeit_arbitration_deadline_ms = ?, disconnect_generation = disconnect_generation + 1 WHERE slot = ?",
    deadlineMs,
    a.slot,
  );
  // Narrow the wakeup to the forfeit deadline when it is EARLIER than the
  // persisted one (`rearmEarliest`'s min rule — the deadline INSTANT narrows,
  // the persisted KIND is untouched: a `sync_start` / `chart_end` kind
  // overwrite here would make the transition's gate unreachable). The kind
  // is the authority for the transition; the instant alone is the authority
  // for the wakeup.
  const persisted = tx
    .exec<{ next_alarm_ms: number | null }>(
      "SELECT next_alarm_ms FROM room WHERE code = ?",
      a.row.code,
    )
    .toArray();
  const cur = persisted.length > 0 ? persisted[0]!.next_alarm_ms : null;
  if (cur === null || deadlineMs < cur) {
    tx.exec("UPDATE room SET next_alarm_ms = ? WHERE code = ?", deadlineMs, a.row.code);
  }
}

/** Cancel the armed disconnect forfeit for a slot. In-tx; the caller owns the
 *  transaction. The event row is DELETED (a terminal cancel) so the scheduler
 *  can never re-select it, and the slot's `pending_forfeit` flag is cleared. */
export function cancelDisconnectForfeit(tx: SqlLike, a: { row: RoomRow; slot: 1 | 2 }): void {
  if (a.row.round_attempt_id === null) return;
  tx.exec("DELETE FROM scheduled_events WHERE id = ?", disconnectForfeitEventId(a.row.round_attempt_id, a.slot));
  tx.exec("UPDATE players SET pending_forfeit = 0, forfeit_arbitration_deadline_ms = 0 WHERE slot = ?", a.slot);
}

/** Build the FULL restore bundle for a rejoining player. The public state is
 *  the caller's snapshot; on the reconnect path the caller passes a placeholder
 *  (`{}`) because the `publicState` slice is unused on the reconnect path —
 *  the `restore` frame serializes only the `self` slice + checkpoint. The
 *  `self` slice carries the private recovery metadata + the source-aware
 *  audio fields. */
export function buildRestoreBundle(
  tx: SqlLike,
  a: { row: RoomRow; playerId: string; resumeToken: string; publicState: StateSnapshot },
): RestoreBundle {
  const selection = a.row.round_attempt_id === null ? null : getRoundSelection(tx, a.row.round_attempt_id);

  let audioSource: RestoreSelf["audioSource"] = null;
  let poolAudioKey: string | null = null;
  let audioContentHash: string | null = null;
  let beatmapContentHash: string | null = null;
  let audioIntentStatus: RestoreSelf["audioIntentStatus"] = null;
  let pendingUpload: RestoreSelf["pendingUpload"] = null;

  if (selection !== null) {
    audioSource = selection.audioSource;
    audioContentHash = selection.audioContentHash;
    beatmapContentHash = selection.beatmapContentHash;
    if (selection.audioSource === "pool") {
      poolAudioKey = selection.poolAudioKey;
      // No `audio_intents` row exists for pool audio (the bundled manifest is
      // the authority) — null by construction.
    } else {
      const intent = getAudioIntent(tx, selection.uploadId);
      // The three RESOLVED statuses are reported verbatim; 'open' is NOT
      // reachable here (an unverified upload has no persisted Selection).
      const s = intent?.status;
      audioIntentStatus = s === "verified" || s === "orphaned" || s === "committed" ? s : null;
    }
  } else if (a.row.round_attempt_id !== null) {
    // No persisted Selection: a PICKING round whose upload intent is still
    // 'open' (the verify round-trip is in flight) is surfaced SEPARATELY.
    const pending = tx
      .exec<{ upload_id: string; verified_sha256: string | null }>(
        "SELECT upload_id, verified_sha256 FROM audio_intents WHERE room_id = ? AND player_id = ? AND status = 'open' ORDER BY created_ms LIMIT 1",
        a.row.code,
        a.playerId,
      )
      .toArray();
    if (pending.length > 0) {
      pendingUpload = { uploadId: pending[0]!.upload_id, audioContentHash: pending[0]!.verified_sha256 };
    }
  }

  // No active round: no sequence space + an empty checkpoint.
  if (a.row.round_attempt_id === null) {
    return {
      publicState: a.publicState,
      self: {
        playerId: a.playerId,
        resumeToken: a.resumeToken,
        expectedSeq: 1,
        audioContentHash,
        beatmapContentHash,
        audioSource,
        poolAudioKey,
        audioIntentStatus,
        pendingUpload,
      },
      checkpoint: { roundId: null, entries: [] },
    };
  }
  const roundId = a.row.round_attempt_id;
  const myRow = tx.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", a.playerId).toArray();
  const myLastSeq = myRow.length > 0 ? myRow[0]!.last_seq : null;
  const roundActivated = tx.exec("SELECT 1 FROM rounds WHERE round_id = ?", roundId).toArray().length > 0;
  return {
    publicState: a.publicState,
    self: {
      playerId: a.playerId,
      resumeToken: a.resumeToken,
      expectedSeq: roundActivated ? (myLastSeq ?? 0) + 1 : 1,
      audioContentHash,
      beatmapContentHash,
      audioSource,
      poolAudioKey,
      audioIntentStatus,
      pendingUpload,
    },
    // No active round: an empty checkpoint (the client rebuilds nothing).
    checkpoint: buildCheckpoint(tx, { roundId, playerId: a.playerId }),
  };
}
