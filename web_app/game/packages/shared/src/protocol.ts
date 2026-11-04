import { z } from "zod";
import { MAX_BATCH_EVENTS } from "./constants.js";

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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const FATAL_ERROR_CODES = ["hash_mismatch", "room_full"] as const satisfies readonly ErrorCode[];

export type Phase = "LOBBY" | "SYNC_START" | "PLAYING" | "ROUND_RESULT" | "EXPIRED";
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

const phaseSchema = z.enum(["LOBBY", "SYNC_START", "PLAYING", "ROUND_RESULT", "EXPIRED"]);
const slotSchema = z.enum(["p1", "p2"]);
const deadlineKindSchema = z.enum(["idle", "sync_start", "chart_end", "result_advance", "sweep"]);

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

export const clientMessageSchema = z.discriminatedUnion("type", [
  joinSchema,
  setSettingsSchema,
  clientReadySchema,
  judgeBatchSchema,
  pingSchema,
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

const roundResultPlayerSchema = z.strictObject({
  playerId: z.string(),
  score: z.number(),
  accuracy: z.number(),
  maxCombo: z.number(),
  judgements: z.strictObject({
    perfect: z.number(),
    great: z.number(),
    good: z.number(),
    miss: z.number(),
  }),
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
});

export const serverMessageSchema = z.discriminatedUnion("type", [
  stateSchema,
  stateSelfSchema,
  startAtSchema,
  judgeAckSchema,
  oppJudgeSchema,
  oppMissSchema,
  roundResultSchema,
  pongSchema,
  errorSchema,
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
