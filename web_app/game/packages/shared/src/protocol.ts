import { z } from "zod";
import { MAX_BATCH_EVENTS } from "./constants.js";
import { SKILLS, type SkillId } from "./skills.js";
import { canonicalSelectionSchema, pickSelectionInputSchema, type Selection } from "./multiplayer/selection.js";

export type { Selection };

// ---------------------------------------------------------------------------
// Closed error-code set (W4 T4). The guard classifies `unknown_type` against
// KNOWN_TYPES, never against zod.
// ---------------------------------------------------------------------------
export const ERROR_CODES = [
  "unknown_type",
  "bad_batch",
  "seq_conflict",
  "stale_seq",
  "seq_gap",
  "not_host",
  "no_selection",
  "stale_selection",
  "hash_mismatch",
  "room_full",
  "round_closed",
  "not_owner",
  "wrong_phase",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const FATAL_ERROR_CODES = ["hash_mismatch", "room_full"] as const satisfies readonly ErrorCode[];

export type Phase =
  | "LOBBY"
  | "PICKING"
  | "PICKING_FINAL"
  | "PREPARING"
  | "SYNC_START"
  | "PLAYING"
  | "ROUND_RESULT"
  | "MATCH_RESULT"
  | "EXPIRED";
export type MatchFormat = "BO3" | "BO5";
export type TargetKind = "tap" | "head" | "tail";
export type SlotName = "p1" | "p2";
export type AlarmKind = "idle" | "sync_start" | "chart_end" | "result_advance" | "sweep";
/** The wire name for the same set (`state.deadlineKind`). ONE definition, not two:
 *  `room/schema.ts` imports `AlarmKind` from here instead of redeclaring it, so the column and
 *  the field can never drift apart. */
export type DeadlineKind = AlarmKind;

// ---------------------------------------------------------------------------
// Shared value schemas
// ---------------------------------------------------------------------------

/** `matchSeed`: lowercase hex, 32 chars (raw 16-byte BLOB on disk, hex on the wire). */
const matchSeedSchema = z.string().regex(/^[0-9a-f]{32}$/);
/** `roundSeed`: lowercase hex, 64 chars. */
const roundSeedSchema = z.string().regex(/^[0-9a-f]{64}$/);

const phaseSchema = z.enum([
  "LOBBY",
  "PICKING",
  "PICKING_FINAL",
  "PREPARING",
  "SYNC_START",
  "PLAYING",
  "ROUND_RESULT",
  "MATCH_RESULT",
  "EXPIRED",
]);
const slotSchema = z.enum(["p1", "p2"]);
// W5 T5 — `pickerSlot` is a DB integer slot (1|2), NOT a slot name ("p1"|"p2"):
// it persists `room.picker_slot INTEGER CHECK (picker_slot IN (1,2))` on the
// DO side and the snapshot re-serves it as the raw integer.
const pickerSlotSchema = z.union([z.literal(1), z.literal(2)]);
const deadlineKindSchema = z.enum(["idle", "sync_start", "chart_end", "result_advance", "sweep"]);

// W5 T5 — P0-5: room-level `audioStatus` is RETIRED; readiness is per-player
// (the `audio_readiness` table). `clientReadyCount` is 0|1|2, derived from
// the row count — never a third value.
const clientReadyCountSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);

// W5 T5 — P1-2 R30: `match_result`'s endReason is the 5-value set. `clinch`
// (a player reaches the required wins) and `no_winner` (all scheduled rounds
// consumed, no winner) are the two terminal causes; `rounds_exhausted` is
// REMOVED as a dead duplicate of `no_winner` (no code path produced it).
// `forfeit` / `forfeit_double` / `host_left` are the mid-match terminations.
const matchEndReasonSchema = z.enum(["clinch", "no_winner", "forfeit", "forfeit_double", "host_left"]);

// P0-6-B — `forfeitedSlots` array on each match_result round entry:
// [] = played round; ["p2"] = P1 solo-completed (P2 forfeited);
// ["p1","p2"] = double-forfeit (no_winner + forfeit_double endReason).
// The single `forfeitBy` field cannot express the last case.
const roundResultPlayerSchema = z.strictObject({
  playerId: z.string(),
  score: z.number().int(),
  accuracy: z.number().min(0).max(1),
  maxCombo: z.number().int(),
  judgements: z.strictObject({
    perfect: z.number().int(),
    great: z.number().int(),
    good: z.number().int(),
    miss: z.number().int(),
  }),
});

export const matchResultSchema = z.strictObject({
  type: z.literal("match_result"),
  matchId: z.string(),
  format: z.enum(["BO3", "BO5"]),
  winner: z.union([slotSchema, z.null()]),
  endReason: matchEndReasonSchema,
  player1Wins: z.number().int(),
  player2Wins: z.number().int(),
  rounds: z.array(
    z.strictObject({
      roundId: z.string(),
      songKey: z.string(),
      winner: z.union([slotSchema, z.literal("draw")]),
      forfeitedSlots: z.array(slotSchema),
      players: z.array(roundResultPlayerSchema),
    }),
  ),
});

const matchIdSchema = z.string().length(32);

const snapshotSchema = z.strictObject({
  revision: z.number(),
  room: z.strictObject({
    code: z.string(),
    phase: phaseSchema,
    hostId: z.string(),
    matchSeed: matchSeedSchema,
    selectedPoolId: z.string(),
    selectedContentHash: z.string(),
    // `selectionId` is on `room`, NOT on `round`: it is `room.round_attempt_id`,
    // present in every phase (null when there is no selection).
    selectionId: z.string().nullable(),
    // W5 T5 — the match-series fields (P0-5: `clientReadyCount` replaces the
    // retired room-level audioStatus; P1-02: `matchResultJson` is the
    // re-offered MATCH_RESULT payload; P1-1 R31: the full validated
    // canonical Selection, persisted in round_selections).
    format: z.enum(["BO3", "BO5"]),
    matchId: matchIdSchema.nullable(),
    player1Wins: z.number().int(),
    player2Wins: z.number().int(),
    matchEndReason: matchEndReasonSchema.nullable(),
    clientReadyCount: clientReadyCountSchema,
    matchResultJson: z.string().nullable(),
    pickerSlot: pickerSlotSchema.nullable(),
    pickDeadlineMs: z.number().nullable(),
    selection: canonicalSelectionSchema.nullable(),
  }),
  // `round` appears only once activated; its `roundId` equals `room.selectionId`.
  round: z
    .strictObject({
      roundId: z.string(),
      poolId: z.string(),
      contentHash: z.string(),
      roundSeed: roundSeedSchema,
    })
    .nullable(),
  // W4 T16 — `startAt` (the shared start instant the clients project onto
  // their audio clocks) was carried ONLY on the separate `start_at` frame,
  // so a client that missed that frame (the leave-lobby nav's re-join)
  // could never start the song: `/play`'s `begin` poll waits on
  // `room.startAt` and `anchor`, both null forever, and `clock` is never
  // started ("clock not started"). Carrying it in EVERY `state` snapshot
  // (the DO's `broadcastFrame` already fills it off `room.round_attempt_id`)
  // makes the field redundant-but-safe: the `start_at` frame stays the
  // canonical notice, but any `state` receipt after activation heals a
  // dropped socket without re-arming the alarm.
  startAt: z.strictObject({ serverTimeMs: z.number() }).nullable(),
  deadlineKind: deadlineKindSchema,
  players: z.array(
    z.strictObject({
      playerId: z.string(),
      displayName: z.string(),
      slot: slotSchema,
      ready: z.boolean(),
      connected: z.boolean(),
      score: z.number(),
      combo: z.number(),
      maxCombo: z.number(),
      accuracy: z.number(),
      weightsSum: z.number(),
      // W7 I2 — the live D64 energy (0–100) for the skill dock.
      energy: z.number(),
    }),
  ),
  deadlineMs: z.number().nullable(),
});

// ---------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------

const joinSchema = z.strictObject({
  type: z.literal("join"),
  displayName: z.string(),
  resumeToken: z.string().optional(),
  token: z.string().optional(),
});

const setSettingsSchema = z.strictObject({
  type: z.literal("set_settings"),
  poolId: z.string(),
});

const clientReadySchema = z.strictObject({
  type: z.literal("client_ready"),
  selectionId: z.string(),
  songKey: z.string(),
  beatmapContentHash: z.string(),
  audioContentHash: z.string(),
});

// W5 T5 — P1-7 (R8): the settings split into two distinct frames with
// distinct authorization rules. `set_match_settings` is HOST ONLY (the host's
// choice; written to the `room` row; any other sender is refused BEFORE the
// state machine, no state change). `set_presentation_settings` is ANY
// authenticated player, OWN ROW ONLY (the frame carries no slot field — the
// DO always routes it to the SENDER's row; a cross-player write would
// require forging the socket identity, which the auth layer already
// prevents). The `poolId` + `format` fields are optional so a mid-series
// host re-pick (or a presentation-only update) does not require a full
// re-send of the match settings.
const setMatchSettingsSchema = z.strictObject({
  type: z.literal("set_match_settings"),
  poolId: z.string().optional(),
  format: z.enum(["BO3", "BO5"]).optional(),
});

// P1-7 (R8) — the per-player presentation snapshot. Each player writes to
// their OWN `players.settings_snapshot_json` row; the structure is pinned
// here so the DO's snapshot builder and the client's renderer read the same
// shape (the per-player pane renders from its OWN row, never the
// opponent's — T12 §3.3 / T16 P1-10 ownership rule).
const setPresentationSettingsSchema = z.strictObject({
  type: z.literal("set_presentation_settings"),
  backgroundRule: z
    .strictObject({ style: z.enum(["solid", "grid", "art"]), dim: z.number().min(0).max(100), motion: z.boolean() })
    .optional(),
  presentation: z
    .strictObject({ graphicsTier: z.enum(["high", "low"]), effectsLevel: z.enum(["full", "reduced", "off"]) })
    .optional(),
});

// W5 T5 — P1-5 R24: upload/download URL request frames (requestId
// correlation; each request has a client-side timeout; errors return a
// typed `audio_url_error` frame). P2-2 R25 — "timeout" is a CLIENT-LOCAL
// outcome, NOT a DO frame. P2-5 R35 — the DO-side `audio_url_error`
// `pool_audio_no_upload` code is the server-side backstop for a pool-audio
// selection (a valid client's source-aware branch never requests a
// download URL for pool audio).
const requestUploadIntentSchema = z.strictObject({
  type: z.literal("request_upload_intent"),
  requestId: z.string(),
  ext: z.enum(["mp3", "webm"]),
});

const requestDownloadUrlSchema = z.strictObject({
  type: z.literal("request_download_url"),
  requestId: z.string(),
  selectionId: z.string(),
});

const judgeBatchEventSchema = z.strictObject({
  noteId: z.number(),
  kind: z.enum(["tap", "head", "tail"]),
  // No range check here: per-event plausibility / rejection is the DO's job.
  dt: z.number().finite(),
});

const judgeBatchSchema = z.strictObject({
  type: z.literal("judge_batch"),
  roundId: z.string(),
  seq: z.number(),
  events: z.array(judgeBatchEventSchema).max(MAX_BATCH_EVENTS),
});

const pingSchema = z.strictObject({
  type: z.literal("ping"),
  t: z.number(),
});

// W7 T18 — cast frame: client requests a skill cast into a loadout slot.
// `skillId` is a registry key (the SKILLS registry is the single source of the
// enum — never hand-typed strings); the DO resolves cost/cooldown from it.
// `seq` is the client's per-socket monotonically-increasing cast sequence;
// the DO uses it for replay idempotency (a re-sent seq is a no-op).
// Exported: the worker's cast handler (room-do.ts handleCast) parses with it
// directly for cast-specific narrowing + the `bad_batch` rejection frame.
export const castSchema = z.strictObject({
  type: z.literal("cast"),
  skillId: z.enum(Object.keys(SKILLS) as [SkillId, ...SkillId[]]),
  loadoutSlot: z.enum(["p1", "p2"]),
  seq: z.number(),
});

export const clientMessageSchema = z.discriminatedUnion("type", [
  joinSchema,
  setSettingsSchema,
  setMatchSettingsSchema,
  setPresentationSettingsSchema,
  clientReadySchema,
  judgeBatchSchema,
  // W5 T5 — the pick frame: the UNTRUSTED browser input validated against
  // pickSelectionInputSchema (P1-4 R28), wrapped into the frame's shape.
  // The transform produces `{ type: "pick", selection: <input> }`.
  z.strictObject({
    type: z.literal("pick"),
    selection: pickSelectionInputSchema,
  }),
  z.strictObject({
    type: z.literal("progress"),
    stage: z.enum(["upload", "download", "decode"]),
    pct: z.number().min(0).max(100),
  }),
  z.strictObject({
    type: z.literal("visibility"),
    episodeId: z.string(),
    roundId: z.string(),
    hidden: z.boolean(),
  }),
  z.strictObject({ type: z.literal("forfeit_match") }),
  z.strictObject({ type: z.literal("leave_room") }),
  z.strictObject({ type: z.literal("request_rematch") }),
  z.strictObject({
    type: z.literal("audio_acked"),
    uploadId: z.string(),
    claimedSha256: z.string(),
    // P2-7 R24 — nested strict object: an unknown property INSIDE metadata
    // is rejected, not just at the top level.
    metadata: z.strictObject({
      durationMs: z.number(),
      codec: z.string(),
      sampleRate: z.number(),
      channels: z.number(),
    }),
  }),
  requestUploadIntentSchema,
  requestDownloadUrlSchema,
  pingSchema,
  castSchema,
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** Derived from the union's own options — never hand-listed, so it cannot drift. */
export const KNOWN_TYPES: ReadonlySet<string> = new Set(clientMessageSchema.options.map((o) => o.shape.type.value));

// ---------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------

const stateSchema = z.strictObject({
  type: z.literal("state"),
  snapshot: snapshotSchema,
});

const stateSelfSchema = z.strictObject({
  type: z.literal("state_self"),
  playerId: z.string(),
  resumeToken: z.string(),
  expectedSeq: z.number(),
  // W5 T5 — per-player hashes (never broadcast): null while the player is
  // not yet ready for the current selection.
  audioContentHash: z.string().nullable(),
  beatmapContentHash: z.string().nullable(),
});

// W5 T14 — the RESUME-only restore frame: the source-aware audio branch +
// the compact checkpoint (spec §2.4 five-step). The plain first join sends
// NONE of these — the `state_self` wire shape above is unchanged.
const restoreSchema = z.strictObject({
  type: z.literal("restore"),
  playerId: z.string(),
  audioSource: z.union([z.literal("pool"), z.literal("upload")]).nullable(),
  poolAudioKey: z.string().nullable(),
  audioIntentStatus: z.enum(["verified", "orphaned", "committed"]).nullable(),
  pendingUpload: z
    .strictObject({
      uploadId: z.string(),
      audioContentHash: z.string().nullable(),
    })
    .nullable(),
  checkpoint: z
    .strictObject({
      roundId: z.string().nullable(),
      entries: z.array(
        z.strictObject({
          noteId: z.number(),
          kind: z.enum(["tap", "head", "tail"]),
          state: z.enum(["live", "settled"]),
          grade: z.enum(["perfect", "great", "good", "miss"]).nullable(),
        }),
      ),
    }),
});

const startAtSchema = z.strictObject({
  type: z.literal("start_at"),
  serverTimeMs: z.number(),
  roundId: z.string(),
});

const judgeResultSchema = z.strictObject({
  noteId: z.number(),
  kind: z.enum(["tap", "head", "tail"]),
  grade: z.enum(["perfect", "great", "good", "miss"]),
});

const judgeAckSchema = z.strictObject({
  type: z.literal("judge_ack"),
  roundId: z.string(),
  seq: z.number(),
  accepted: z.number(),
  results: z.array(judgeResultSchema),
  score: z.number(),
  combo: z.number(),
});

const oppJudgeSchema = z.strictObject({
  type: z.literal("opp_judge"),
  noteId: z.number(),
  kind: z.enum(["tap", "head", "tail"]),
  grade: z.enum(["perfect", "great", "good", "miss"]),
});

const oppMissSchema = z.strictObject({
  type: z.literal("opp_miss"),
  noteId: z.number(),
  kind: z.enum(["tap", "head", "tail"]),
  atMs: z.number(),
});

// P2-5 R35: the DO→client reply frames for
// the audio-transfer protocol. Older DO frames omit the existence fields and
// still carry a signed PUT URL. Current frames are a strict two-branch
// contract: fresh upload => upload URL; already-present object => reuse with
// no URL capability at all (the browser re-hashes its local file and ACKs).
const uploadIntentBase = {
  type: z.literal("upload_intent"),
  requestId: z.string(),
  uploadId: z.string(),
  objectKey: z.string(),
  expiresAtMs: z.number(),
};
// A single schema entry for the outer discriminated union — covers all three
// wire shapes (legacy, fresh upload, reuse) with optional fields that are
// only present in some branches. Runtime validation delegates to the
// sub-schemas via `z.refine` to reject malformed combos.
export const uploadIntentSchema = z.strictObject({
  ...uploadIntentBase,
  signedUrl: z.string().optional(),
  exists: z.boolean().optional(),
  uploadUrlKind: z.enum(["upload", "reuse"]).optional(),
}).refine(
  (v) => {
    // legacy: no exists / uploadUrlKind fields at all
    if (v.exists === undefined && v.uploadUrlKind === undefined) return v.signedUrl !== undefined;
    // fresh upload: exists=false, kind=upload, must carry signedUrl
    if (v.exists === false && v.uploadUrlKind === "upload") return v.signedUrl !== undefined;
    // reuse: exists=true, kind=reuse, NO signedUrl allowed
    if (v.exists === true && v.uploadUrlKind === "reuse") return v.signedUrl === undefined;
    return false;
  },
  "upload_intent: invalid shape",
);

const downloadUrlSchema = z.strictObject({
  type: z.literal("download_url"),
  requestId: z.string(),
  selectionId: z.string(),
  signedUrl: z.string(),
  expiresAtMs: z.number(),
});

const audioUrlErrorSchema = z.strictObject({
  type: z.literal("audio_url_error"),
  requestId: z.string(),
  code: z.enum(["not_owner", "stale_selection", "expired", "server_error", "pool_audio_no_upload", "wrong_phase"]),
  message: z.string(),
});

const roundResultSchema = z.strictObject({
  type: z.literal("round_result"),
  roundId: z.string(),
  winner: z.union([slotSchema, z.literal("draw")]),
  forfeitBy: z.union([slotSchema, z.null()]),
  players: z.array(roundResultPlayerSchema),
  replayHash: z.string(),
});

const pongSchema = z.strictObject({
  type: z.literal("pong"),
  t: z.number(),
  serverTimeMs: z.number(),
});

const errorSchema = z.strictObject({
  type: z.literal("error"),
  code: z.enum(ERROR_CODES),
  expectedSeq: z.number().optional(),
  roundId: z.string().optional(),
  message: z.string().optional(),
});

// The picker’s transient progress is relayed only to the other joined player.
// It is deliberately not persisted into the durable room snapshot.
const opponentProgressSchema = z.strictObject({
  type: z.literal("opponent_progress"),
  slot: slotSchema,
  stage: z.enum(["upload", "download", "decode"]),
  pct: z.number().min(0).max(100),
});

// W5 T5 — P1-1 R31: `audio_verify_error` (a SEPARATE server→client frame,
// distinct from `audio_url_error`): the audio-verify step fails. Correlated
// to the upload by `uploadId`, NOT a requestId — `audio_acked` is
// fire-and-forget, so a verify failure CANNOT ride the `audio_url_error` +
// requestId pending-map contract. The picker surfaces a RECOVERABLE error;
// the room stays in PICKING.
const audioVerifyErrorSchema = z.strictObject({
  type: z.literal("audio_verify_error"),
  uploadId: z.string(),
  code: z.literal("server_error"),
  message: z.string(),
});

// ---------------------------------------------------------------------------
// W7 T18 — skill-cast lifecycle frames (server -> client).
// The six D18 cast-rejection reasons, fixed order
// wrong_phase > cooldown > insufficient_energy > immune > overlap > unsupported_in_v1.
// ---------------------------------------------------------------------------
const CAST_REJECTION_CODES = [
  "wrong_phase",
  "cooldown",
  "insufficient_energy",
  "immune",
  "overlap",
  "unsupported_in_v1",
] as const;
export type CastRejectionCode = (typeof CAST_REJECTION_CODES)[number];

// `fx_start`: a cast resolved successfully; broadcast to all recipients.
// Carries `skillId` (M5): even the visual layer must know which effect to render.
// `songTimestampMs` (T59): the server's song time when fx_start was sent —
// required by fade/speed effects to compute elapsed time for interpolation.
const fxStartSchema = z.strictObject({
  type: z.literal("fx_start"),
  loadoutSlot: slotSchema,
  seq: z.number(),
  skillId: z.string(),
  playerId: z.string(),
  songTimestampMs: z.number(),
});

// `fx_telegraph`: 1000 ms tell window before the effect lands on the target.
const fxTelegraphSchema = z.strictObject({
  type: z.literal("fx_telegraph"),
  loadoutSlot: slotSchema,
  seq: z.number(),
  skillId: z.string(),
  targetSlot: slotSchema,
});

// `fx_blocked`: the target's Shield consumed the incoming cast. `fx_blocked` is
// a SUCCESS for the attacker (still costs energy); it is NOT `fx_start`.
const fxBlockedSchema = z.strictObject({
  type: z.literal("fx_blocked"),
  loadoutSlot: slotSchema,
  seq: z.number(),
});

// `fx_rejected`: the cast was refused before any cost; carries the rejection
// code in fixed precedence. A rejected cast spends nothing.
const fxRejectedSchema = z.strictObject({
  type: z.literal("fx_rejected"),
  loadoutSlot: slotSchema,
  seq: z.number(),
  code: z.enum(CAST_REJECTION_CODES),
});

// `fx_end`: the effect window closed (immunity expires ~4 s after cleanse).
const fxEndSchema = z.strictObject({
  type: z.literal("fx_end"),
  loadoutSlot: slotSchema,
  seq: z.number(),
});

export { roundResultPlayerSchema, snapshotSchema, stateSelfSchema, restoreSchema, roundResultSchema };

export const serverMessageSchema = z.discriminatedUnion("type", [
  stateSchema,
  stateSelfSchema,
  restoreSchema,
  startAtSchema,
  judgeAckSchema,
  oppJudgeSchema,
  oppMissSchema,
  roundResultSchema,
  matchResultSchema,
  uploadIntentSchema,
  downloadUrlSchema,
  audioUrlErrorSchema,
  audioVerifyErrorSchema,
  opponentProgressSchema,
  fxStartSchema,
  fxTelegraphSchema,
  fxBlockedSchema,
  fxRejectedSchema,
  fxEndSchema,
  pongSchema,
  errorSchema,
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
