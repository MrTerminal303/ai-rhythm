// P1-2 R21 — the four-state audio-intent lifecycle (open → verified →
// committed | orphaned) + the canonical Selection writers/readers + the
// `client_ready` readiness writer.
//
// The DDL lives in schema.ts (`audio_intents` table + the `audio_intents_round`
// index + the `audio_intents_one_open_per_player` partial unique index,
// P1-1 R39). `round_selections` is T5's table (P1-3 R28) — this module owns
// the WRITERS/READERS (`persistSelection` / `getRoundSelection`), not the DDL.
//
// `markClientReady` is the ONLY writer of `audio_readiness` rows (the
// `client_ready` handler in room-do.ts calls it). Upload verification
// (`markVerified`) writes the `audio_intents.status` column ONLY — it never
// inserts an audio_readiness row (server-verify ≠ client-decode; P1-4 R24).

import {
  MAX_BEATMAP_INLINE_BYTES,
  audioObjectKey,
  beatmapInlineUtf8Bytes,
  type Selection,
} from "@airhythm/shared";
import { scheduleEvent } from "./scheduler.js";
import type { SqlLike } from "./schema.js";

/** P2-8 R24 — the POST-byte-cap structural check on an imported beatmap
 *  (run AFTER `beatmapInlineUtf8Bytes`'s pre-filter): the notes / timing
 *  point bound (P0-2: mirrors packages/beatmap-formats's osu-import MAX_
 *  NOTES / MAX_TIMING_POINTS — module-private there; the DO's own inline
 *  structural check lives here, NOT in the T12 import pipeline). The cap
 *  rejection (below) and this structural rejection are DISTINCT stages. */
const MAX_NOTES = 10_000;
const MAX_TIMING_POINTS = 10_000;

/** P2-8 R24 — the POST-byte-cap structural check on an imported beatmap
 *  (run AFTER `beatmapInlineUtf8Bytes`'s pre-filter): the notes / timing
 *  point bound. A parse failure is a structural rejection — distinct from
 *  the cap rejection. Throws when violated. */
export function validateImportedBeatmap(inline: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(inline);
  } catch {
    throw new Error("invalid_beatmap_json");
  }
  const notes = Array.isArray((parsed as { notes?: unknown }).notes) ? (parsed as { notes: unknown[] }).notes : [];
  if (notes.length > MAX_NOTES) throw new Error(`beatmap too many notes (limit ${MAX_NOTES})`);
  const timing = Array.isArray((parsed as { timing?: unknown }).timing) ? (parsed as { timing: unknown[] }).timing : [];
  if (timing.length > MAX_TIMING_POINTS) throw new Error(`beatmap too many timing points (limit ${MAX_TIMING_POINTS})`);
}

/** P1-2 R21 — the four-state lifecycle (the pre-R21 'uploaded' state +
 *  `markUploaded` are REMOVED: `uploaded` was written and read in the SAME
 *  transaction as `verified`, so it was never observably distinct). */
export interface AudioIntent {
  uploadId: string;
  roomId: string;
  matchId: string;
  roundId: string;
  playerId: string;
  objectKey: string;
  status: "open" | "verified" | "orphaned" | "committed";
  createdAtMs: number;
  expiresAtMs: number;
  /** P1-4 R24 — the verified metadata, mirrored from the `verified_*`
   *  columns; `null` until `markVerified` persists them. */
  verifiedMetadata: {
    sha256: string;
    durationMs: number;
    codec: string;
    sampleRate: number;
    channels: number;
  } | null;
}

// P1-1 R39 — the open-intent slot limit (at most one open intent per
// (room, match, player); enforced by the partial unique index, plus the
// lookup guard below for the crash-recovery path).
const AUDIO_MAX_OPEN_INTENTS = 1;
// P1-2 R25 — the intent's TTL: 24 h from creation (the abandoned-object
// retention; T10's nightly sweep is the primary cleanup trigger).
const AUDIO_RETENTION_ABANDONED_MS = 24 * 3_600_000;

function nowMs(): number {
  return Date.now();
}

/** Read an intent row by uploadId; `null` when absent. */
export function getAudioIntent(tx: SqlLike, uploadId: string): AudioIntent | null {
  const rows = tx
    .exec<{
      upload_id: string;
      room_id: string;
      match_id: string;
      round_id: string;
      player_id: string;
      object_key: string;
      status: string;
      created_ms: number;
      expires_ms: number;
      verified_sha256: string | null;
      verified_duration_ms: number | null;
      verified_codec: string | null;
      verified_sample_rate: number | null;
      verified_channels: number | null;
    }>("SELECT * FROM audio_intents WHERE upload_id = ?", uploadId)
    .toArray();
  if (rows.length === 0) return null;
  const r = rows[0]!;
  return {
    uploadId: r.upload_id,
    roomId: r.room_id,
    matchId: r.match_id,
    roundId: r.round_id,
    playerId: r.player_id,
    objectKey: r.object_key,
    status: r.status as AudioIntent["status"],
    createdAtMs: r.created_ms,
    expiresAtMs: r.expires_ms,
    verifiedMetadata:
      r.verified_sha256 === null
        ? null
        : {
            sha256: r.verified_sha256,
            durationMs: r.verified_duration_ms!,
            codec: r.verified_codec!,
            sampleRate: r.verified_sample_rate!,
            channels: r.verified_channels!,
          },
  };
}

/** P1-1 R36 — openIntent: idempotent recovery contract.
 *
 *  1. LOOK for an existing 'open' intent for the same
 *     (roomId, matchId, roundId, playerId).
 *  2. If one exists and `nowMs < its expires_ms`: RETURN that SAME intent.
 *     (The S2/S3 Storage-URL minting happens OUTSIDE this tx, in the
 *     DO's async handler body — P1-2 R39.)
 *  3. If one exists but is EXPIRED: ORPHAN it atomically (status='orphaned'
 *     + schedule the abandoned-object cleanup event at `AUDIO_RETENTION_
 *     ABANDONED_MS`) in the SAME transaction, then CREATE the new intent.
 *  4. No existing open intent: create as before (mint uploadId + objectKey,
 *     enforce the limit at the point of creation).
 *
 * The partial unique index enforces at most one open row per
 * (room, match, player); this lookup makes the slot-limit explicit at the
 * application layer (the crash-recovery guard). */
export function openIntent(
  tx: SqlLike,
  a: { roomId: string; matchId: string; roundId: string; playerId: string; ext: string; nowMs: number },
): AudioIntent {
  // Step 1 — LOOK for an open intent for THIS round + player.
  const openRows = tx
    .exec<{ upload_id: string; expires_ms: number }>(
      "SELECT upload_id, expires_ms FROM audio_intents WHERE room_id = ? AND match_id = ? AND round_id = ? AND player_id = ? AND status = 'open'",
      a.roomId,
      a.matchId,
      a.roundId,
      a.playerId,
    )
    .toArray();

  if (openRows.length > 0) {
    const row = openRows[0]!;
    // Step 2 — the intent is still live: return the SAME intent.
    if (a.nowMs < row.expires_ms) {
      const existing = getAudioIntent(tx, row.upload_id);
      if (existing !== null) return existing;
    }
    // Step 3 — the intent is EXPIRED: orphan it atomically + arm cleanup,
    // then fall through to create the fresh intent (the orphaned row no
    // longer counts against the partial-unique open slot).
    orphanIntent(tx, row.upload_id, a.nowMs);
  }

  // Step 4 — create the new intent (enforce the limit at creation).
  const openCount = tx
    .exec<{ c: number }>(
      "SELECT COUNT(*) AS c FROM audio_intents WHERE room_id = ? AND match_id = ? AND player_id = ? AND status = 'open'",
      a.roomId,
      a.matchId,
      a.playerId,
    )
    .one().c;
  if (openCount >= AUDIO_MAX_OPEN_INTENTS) {
    throw new Error(
      `audio_intents: the player already has ${openCount} open intent(s); AUDIO_MAX_OPEN_INTENTS = ${AUDIO_MAX_OPEN_INTENTS}`,
    );
  }

  const uploadId = crypto.randomUUID().replace(/-/g, "").slice(0, 32);
  // §2.3 step 1 verbatim — the DO owns the objectKey (the trusted source;
  // NEVER client-supplied).
  const objectKey = audioObjectKey({
    roomId: a.roomId,
    matchId: a.matchId,
    roundId: a.roundId,
    uploadId,
    ext: a.ext,
  });

  tx.exec(
    `INSERT INTO audio_intents
       (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    uploadId,
    a.roomId,
    a.matchId,
    a.roundId,
    a.playerId,
    objectKey,
    a.nowMs,
    a.nowMs + AUDIO_RETENTION_ABANDONED_MS,
  );
  return getAudioIntent(tx, uploadId)!;
}

/** P1-4 R24 — markVerified atomically:
 *  (1) confirms the intent is still 'open' (a no-op when already verified —
 *      the P1-3 R20 crash-recovery guard),
 *  (2) validates the returned metadata,
 *  (3) persists all FIVE verified_* columns,
 *  (4) sets status='verified'.
 *  The DDL's all-or-nothing CHECK enforces the metadata completeness at
 *  the SQL level; the validation here guards the same bounds in JS.
 *  Does NOT insert an audio_readiness row: upload verification is the
 *  audio_intents.status column ONLY. */
export function markVerified(
  tx: SqlLike,
  uploadId: string,
  verified: { sha256: string; durationMs: number; codec: string; sampleRate: number; channels: number },
  nowMs: number,
): void {
  const row = getAudioIntent(tx, uploadId);
  if (row === null) return; // unknown intent — no-op (crash recovery)
  // P1-3 R20: an already-'verified'/'committed'/'orphaned' row is a no-op.
  if (row.status !== "open") return;

  // Metadata validation (the JS mirror of the DDL CHECKs):
  if (!/^[0-9a-f]{64}$/.test(verified.sha256)) {
    throw new Error("markVerified: sha256 must be 64 lowercase hex chars");
  }
  if (!(verified.durationMs > 0) || verified.durationMs > 360_000) {
    throw new Error("markVerified: durationMs out of range (0, 360000]");
  }
  if (!["mp3", "ogg", "webm-audio"].includes(verified.codec)) {
    throw new Error(`markVerified: unknown codec '${verified.codec}'`);
  }
  if (![44100, 48000, 96000].includes(verified.sampleRate)) {
    throw new Error(`markVerified: sampleRate ${verified.sampleRate} not in {44100, 48000, 96000}`);
  }
  if (![1, 2, 6].includes(verified.channels)) {
    throw new Error(`markVerified: channels ${verified.channels} not in {1, 2, 6}`);
  }

  tx.exec(
    `UPDATE audio_intents SET
       status = 'verified',
       verified_sha256 = ?,
       verified_duration_ms = ?,
       verified_codec = ?,
       verified_sample_rate = ?,
       verified_channels = ?
     WHERE upload_id = ? AND status = 'open'`,
    verified.sha256,
    verified.durationMs,
    verified.codec,
    verified.sampleRate,
    verified.channels,
    uploadId,
  );
  void nowMs; // the P1-3 R20 no-op guard is the status read above
}

/** P1-4 R24 / P2-1 R25 — markClientReady: the ONLY writer of
 *  audio_readiness rows. Called by the `client_ready` handler in room-do.ts.
 *  One row per player per selection; the P0-5 pair invariant (two rows,
 *  equal dual hashes) is checked by the DO's activation gate. */
export function markClientReady(
  tx: SqlLike,
  a: { selectionId: string; playerId: string; audioContentHash: string; beatmapContentHash: string; nowMs: number },
): void {
  tx.exec(
    `INSERT INTO audio_readiness
       (selection_id, player_id, audio_content_hash, beatmap_content_hash, ready_at_ms)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (selection_id, player_id) DO UPDATE SET
       audio_content_hash = excluded.audio_content_hash,
       beatmap_content_hash = excluded.beatmap_content_hash,
       ready_at_ms = excluded.ready_at_ms`,
    a.selectionId,
    a.playerId,
    a.audioContentHash,
    a.beatmapContentHash,
    a.nowMs,
  );
}

/** P1-2 R36 — orphanIntent: moves status to 'orphaned' + schedules the
 *  `audio-cleanup-<uploadId>` abandoned-object cleanup event at
 *  now + AUDIO_RETENTION_ABANDONED_MS (T10's nightly sweep's primary
 *  trigger). */
export function orphanIntent(tx: SqlLike, uploadId: string, nowMs: number): void {
  tx.exec(
    `UPDATE audio_intents SET status = 'orphaned' WHERE upload_id = ? AND status = 'open'`,
    uploadId,
  );
  scheduleEvent(tx, {
    id: `audio-cleanup-${uploadId}`,
    kind: "audio_cleanup",
    dueMs: nowMs + AUDIO_RETENTION_ABANDONED_MS,
    payload: { uploadId, intent: "delete" },
    nowMs,
  });
}

/** P1-2 R36 — isCurrentIntent: true when the intent's row still maps to
 *  the room's CURRENT round (a late `audio_acked` from a superseded intent
 *  is refused by the DO's stale-intent guard, P1-3 R20). */
export function isCurrentIntent(tx: SqlLike, uploadId: string, roundId: string): boolean {
  const row = getAudioIntent(tx, uploadId);
  if (row === null) return false;
  return row.roundId === roundId;
}

/** P1-3 R28 — persistSelection: write the round's Selection to
 *  `round_selections` (UPSERT on `round_id`, one row per round).
 *
 *  For a re-pick: REPLACE the existing row's selection_id + selection_json
 *  + re-stamp `server_verified_at_ms`, AND DELETE the previous
 *  selection's audio_readiness rows in the SAME transaction (a re-pick
 *  invalidates the old selection's client_ready state; a stale row for a
 *  replaced selection must not satisfy the P0-5 pair invariant).
 *
 *  The `beatmapInline` byte cap is enforced BEFORE JSON.parse or hashing:
 *  P2-8 R24 + P2-1 R25 — an oversized payload is rejected whole, never
 *  truncated. */
export async function persistSelection(
  tx: SqlLike,
  a: { matchId: string; roundId: string; selection: Selection; nowMs: number },
): Promise<void> {
  const sel = a.selection;

  // P2-8 R24 + P2-1 R25 — the beatmapInline byte cap is a UTF-8 byte
  // pre-filter BEFORE any parse/hash:
  if (sel.beatmapSource === "import" && sel.beatmapInline) {
    const bytes = beatmapInlineUtf8Bytes(sel.beatmapInline);
    if (bytes > MAX_BEATMAP_INLINE_BYTES) {
      throw new Error(
        `beatmapInline exceeds MAX_BEATMAP_INLINE_BYTES (${bytes} > ${MAX_BEATMAP_INLINE_BYTES} UTF-8 bytes; the pre-parse cap, P2-8 R24 + P2-1 R25)`,
      );
    }
  }

  // P1-2 R36 — CLEANUP CLAIM GUARD: a claimed upload (deletion_pending /
  // processed / terminal failed `audio-cleanup-<uploadId>` event) is
  // non-reusable. The check reads the `scheduled_events` original + its
  // retry children (the `cleanup_retry` row's `payload.eventId` carries
  // the ORIGINAL `audio-cleanup-<uploadId>` id — P2-3 R36's
  // `cleanupRetryEventId` is the shared id helper).
  if (sel.audioSource === "upload" && sel.uploadId) {
    const originalId = `audio-cleanup-${sel.uploadId}`;
    const claimed = tx
      .exec<{ status: string; payload_json: string }>(
        `SELECT status, payload_json FROM scheduled_events WHERE id = ? OR (kind = 'cleanup_retry' AND payload_json LIKE ?)`,
        originalId,
        `%${originalId}%`,
      )
      .toArray()
      .some((r) => r.status === "deletion_pending" || r.status === "processed" || r.status === "failed");
    if (claimed) {
      throw new Error(`stale_selection: upload ${sel.uploadId} is claimed by the cleanup pipeline`);
    }
  }

  // P2-8 R24 + P2-1 R25 — the beatmapInline byte cap is a UTF-8 byte
  // pre-filter BEFORE any parse/hash. The rejection error names the
  // `MAX_BEATMAP_INLINE_BYTES` cap so a caller (or test) can prove the CAP
  // tripped, NOT the post-cap structural stage:
  if (sel.beatmapSource === "import" && sel.beatmapInline) {
    const bytes = beatmapInlineUtf8Bytes(sel.beatmapInline);
    if (bytes > MAX_BEATMAP_INLINE_BYTES) {
      throw new Error(`beatmapInline exceeds MAX_BEATMAP_INLINE_BYTES: ${bytes} > ${MAX_BEATMAP_INLINE_BYTES} UTF-8 bytes (the pre-parse cap)`);
    }
    // Post-cap structural check (notes / timing-point bound — the
    // T12 import pipeline owns the full canonical schema validation, P0-2).
    // A structural rejection names the bound it tripped, NEVER the cap:
    validateImportedBeatmap(sel.beatmapInline);
  }

  // P1-3 R28 — re-pick invalidation: delete the previous selection's
  // audio_readiness rows. The deletion key is the PREVIOUS selection id
  // (the row stored for this round BEFORE this persist). A re-pick with
  // the SAME selection id is a no-op (the current row already IS the new
  // selection; its readiness rows are still valid). The delete MUST run
  // BEFORE the UPSERT (the SELECT-then-UPSERT sequence inside the same
  // `transactionSync` callback): after the UPSERT the SELECT returns the
  // NEW row, so the deletion would target the just-written id instead
  // of the replaced one.
  const prevRow = tx
    .exec<{ selection_id: string }>(
      "SELECT selection_id FROM round_selections WHERE round_id = ?",
      a.roundId,
    )
    .toArray();
  const oldSelId = prevRow.length > 0 ? prevRow[0]!.selection_id : null;
  if (oldSelId !== null && oldSelId !== sel.selectionId) {
    tx.exec("DELETE FROM audio_readiness WHERE selection_id = ?", oldSelId);
  }

  tx.exec(
    `INSERT INTO round_selections
       (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (round_id) DO UPDATE SET
       selection_id = excluded.selection_id,
       selection_json = excluded.selection_json,
       server_verified_at_ms = excluded.server_verified_at_ms`,
    sel.selectionId,
    a.matchId,
    a.roundId,
    JSON.stringify(sel),
    a.nowMs,
    a.nowMs,
  );
}

/** P1-3 R28 — getRoundSelection: the persisted Selection for a round,
 *  or null when the round has no selection yet. The snapshot + reconnect
 *  path call this, never a client-memory read. */
export function getRoundSelection(tx: SqlLike, roundId: string): Selection | null {
  const rows = tx
    .exec<{ selection_json: string }>(
      "SELECT selection_json FROM round_selections WHERE round_id = ?",
      roundId,
    )
    .toArray();
  if (rows.length === 0) return null;
  return JSON.parse(rows[0]!.selection_json) as Selection;
}

// ---------------------------------------------------------------------------
// P2-8 R24 + P2-1 R25 — the beatmapInline byte cap + the DO-side pre-parse
// validation. The DO measures the UTF-8 byte length of `beatmapInline`
// BEFORE JSON.parse or hashing; oversize → reject the pick, no
// truncation. The structural checks (notes / timing points) run AFTER
// the byte pre-filter.
// ---------------------------------------------------------------------------

/** The beatmapInline byte cap, measured in UTF-8 bytes (TextEncoder), NOT
 *  the JS string `.length`. The pre-parse pre-filter: `oversize` when
 *  `encodedLength > MAX_BEATMAP_INLINE_BYTES`. */
export function beatmapInlineByteLength(s: string): number {
  return beatmapInlineUtf8Bytes(s);
}

export { MAX_BEATMAP_INLINE_BYTES };
