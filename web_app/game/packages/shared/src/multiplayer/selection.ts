// W5 T5 — the pick input (UNTRUSTED browser payload) + the canonical Selection
// type + `audioObjectKey` (the upload audio's Supabase object path, a T6
// helper the protocol references; the upload-facing helpers — persistSelection
// / getRoundSelection — are T6's, this file only owns the wire shape + key).
//
// P1-4 R28 — `pickSelectionInputSchema` is the runtime Zod schema for the
// UNTRUSTED pick input. The DO validates the `pick` frame against it and then
// constructs the canonical `Selection` from the input + its own trusted state
// (selectionId, content hashes, the upload objectKey, verified metadata are
// NEVER client-supplied — P2-4 R26: a `pick` that carries any of them is
// rejected by the strictObject below).
//
// P1-4 R29 — `canonicalSelectionSchema` is a SEPARATE zod value: the runtime
// schema for the CANONICAL Selection the server re-serves inside the snapshot
// (`snapshot.room.selection`). It describes the four canonical combinations
// (the discriminated TS union's runtime form) including the DO-created
// selectionId, the content hashes, and the variant's trusted fields. The
// snapshot parser validates the nested value against it (the W4 browser-parse
// pattern) — the pre-R29 "a selectionSchema is not defined" comment is STALE.

import { z } from "zod";
import { MAX_BEATMAP_INLINE_BYTES } from "../constants.js";

/** The untrusted pick input — four legal source combinations (P1-4 R28).
 *  Each variant is a strictObject: an unknown field (a client-supplied
 *  selectionId, a content hash, an objectKey, metadata) fails the frame.
 *  The frame itself already carries `type: "pick"` (`clientMessageSchema`'s
 *  wrapper), so the input does NOT repeat it — a second literal would make the
 *  nested value fail the strict schema for every real frame.
 *  `poolAudioKey` / `poolBeatmapKey` are the bundled pool-slot `id`
 *  ("short" | "taps", `pool.generated.ts` `GeneratedSlot.id`) — the UI's
 *  contract; the DO resolves them by id and persists the slot's `songKey` in
 *  the canonical Selection.
 *  `beatmapInline` is a non-empty UTF-8 string; the MAX_BEATMAP_INLINE_BYTES
 *  byte cap is a DO-side pre-filter measured BEFORE parse (P2-8 R24 / P2-1
 *  R25 — the schema only proves non-empty, never the byte count). */
const poolPoolPickInputSchema = z.strictObject({
  audioSource: z.literal("pool"),
  poolAudioKey: z.string().min(1),
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string().min(1),
});

const poolImportPickInputSchema = z.strictObject({
  audioSource: z.literal("pool"),
  poolAudioKey: z.string().min(1),
  beatmapSource: z.literal("import"),
  beatmapInline: z.string().min(1),
});

const uploadPoolPickInputSchema = z.strictObject({
  audioSource: z.literal("upload"),
  uploadId: z.string().min(1),
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string().min(1),
});

const uploadImportPickInputSchema = z.strictObject({
  audioSource: z.literal("upload"),
  uploadId: z.string().min(1),
  beatmapSource: z.literal("import"),
  beatmapInline: z.string().min(1),
});

export const pickSelectionInputSchema = z.union([
  poolPoolPickInputSchema,
  poolImportPickInputSchema,
  uploadPoolPickInputSchema,
  uploadImportPickInputSchema,
]);

export type PickSelectionInput = z.infer<typeof pickSelectionInputSchema>;

// ---------------------------------------------------------------------------
// Loadout validation: K=min(3,N) where N=count(§S release=v1).
// Per the N=4 ruling (Dec 2026), all four V1 skills (flip, blur, shield, cleanse)
// remain release:v1, so the dock shows exactly 3 skill slots.
// The December 6 slip rule that would downgrade rows 3–4 to v1.1 is obsolete.
// ---------------------------------------------------------------------------

/** pool audio (bundled asset, resolved by key) + pool beatmap. */
export interface PoolPoolSelection {
  selectionId: string;
  audioSource: "pool";
  poolAudioKey: string;
  audioContentHash: string;
  beatmapSource: "pool";
  poolBeatmapKey: string;
  beatmapContentHash: string;
}

/** pool audio + an imported beatmap (the inline bytes are the chart source). */
export interface PoolImportSelection {
  selectionId: string;
  audioSource: "pool";
  poolAudioKey: string;
  audioContentHash: string;
  beatmapSource: "import";
  beatmapInline: string;
  beatmapMetadata: BeatmapMetadata;
  beatmapContentHash: string;
}

/** uploaded audio (the DO's own audio_intents row) + pool beatmap. */
export interface UploadPoolSelection {
  selectionId: string;
  audioSource: "upload";
  uploadId: string;
  audioObjectKey: string;
  audioContentHash: string;
  audioMetadata: { durationMs: number; codec: string; sampleRate: number; channels: number };
  beatmapSource: "pool";
  poolBeatmapKey: string;
  beatmapContentHash: string;
}

/** uploaded audio + an imported beatmap. */
export interface UploadImportSelection {
  selectionId: string;
  audioSource: "upload";
  uploadId: string;
  audioObjectKey: string;
  audioContentHash: string;
  audioMetadata: { durationMs: number; codec: string; sampleRate: number; channels: number };
  beatmapSource: "import";
  beatmapInline: string;
  beatmapMetadata: BeatmapMetadata;
  beatmapContentHash: string;
}

export type Selection =
  | PoolPoolSelection
  | PoolImportSelection
  | UploadPoolSelection
  | UploadImportSelection;

/** P1-4 R29 — the runtime schema for the CANONICAL Selection (the snapshot's
 *  `selection` field). A separate value from pickSelectionInputSchema: it
 *  validates the nested value at the browser boundary (the snapshot is
 *  browser-parsed, the W4 pattern). */
const audioMetadataSchema = z.strictObject({
  durationMs: z.number(),
  codec: z.string(),
  sampleRate: z.number(),
  channels: z.number(),
});

const beatmapMetadataSchema = z.strictObject({
  difficulty: z.string(),
  durationMs: z.number(),
  noteCount: z.number(),
});

const hashSchema = z.string().regex(/^[0-9a-f]{64}$/); // P2-4 R30: lowercase hex SHA-256

/** The canonical Selection's metadata shapes, re-exported for the DO +
 *  clients (P2-7 R24 — z.strictObject nested). */
export type AudioMetadata = z.infer<typeof audioMetadataSchema>;
export type BeatmapMetadata = z.infer<typeof beatmapMetadataSchema>;

const poolPoolCanonicalSchema = z.strictObject({
  selectionId: z.string().min(1),
  audioSource: z.literal("pool"),
  poolAudioKey: z.string().min(1),
  audioContentHash: hashSchema,
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string().min(1),
  beatmapContentHash: hashSchema,
});

const poolImportCanonicalSchema = z.strictObject({
  selectionId: z.string().min(1),
  audioSource: z.literal("pool"),
  poolAudioKey: z.string().min(1),
  audioContentHash: hashSchema,
  beatmapSource: z.literal("import"),
  beatmapInline: z.string().min(1),
  beatmapMetadata: beatmapMetadataSchema,
  beatmapContentHash: hashSchema,
});

const uploadPoolCanonicalSchema = z.strictObject({
  selectionId: z.string().min(1),
  audioSource: z.literal("upload"),
  uploadId: z.string().min(1),
  audioObjectKey: z.string().min(1),
  audioContentHash: hashSchema,
  audioMetadata: audioMetadataSchema,
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string().min(1),
  beatmapContentHash: hashSchema,
});

const uploadImportCanonicalSchema = z.strictObject({
  selectionId: z.string().min(1),
  audioSource: z.literal("upload"),
  uploadId: z.string().min(1),
  audioObjectKey: z.string().min(1),
  audioContentHash: hashSchema,
  audioMetadata: audioMetadataSchema,
  beatmapSource: z.literal("import"),
  beatmapInline: z.string().min(1),
  beatmapMetadata: beatmapMetadataSchema,
  beatmapContentHash: hashSchema,
});

export const canonicalSelectionSchema = z.union([
  poolPoolCanonicalSchema,
  poolImportCanonicalSchema,
  uploadPoolCanonicalSchema,
  uploadImportCanonicalSchema,
]);

/** The upload audio's Supabase object path (T6's persistSelection writes it
 *  from the DO's own audio_intents row — never a client string, P2-4 R26). */
export function audioObjectKey(a: {
  roomId: string;
  matchId: string;
  roundId: string;
  uploadId: string;
  ext: string;
}): string {
  return `temp-audio/${a.roomId}/${a.matchId}/${a.roundId}/${a.uploadId}/audio.${a.ext}`;
}

/** W5 T6 (P2-8 R24 / P2-1 R25) — the `beatmapInline` byte cap, measured in
 *  UTF-8 BYTES (TextEncoder), never the JS string `.length`: a multi-byte
 *  string whose char count is under the cap can still exceed it. The DO
 *  measures BEFORE JSON.parse or hashing — an oversized payload is rejected
 *  whole, never truncated. Throws on overflow (reject the pick). */
export function beatmapInlineUtf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** W5 T6 — the post-cap structural checks on a canonical beatmap (P2-8 R24:
 *  run AFTER the byte pre-filter). Throws when violated.
 *  P2-8 R24 — mirrors packages/beatmap-formats's osu-import MAX_NOTES /
 *  MAX_TIMING_POINTS bounds. This is the SINGLE source of the structural
 *  check (the DO's pre-parse structural stage; the byte cap above is the
 *  pre-filter). */
const MAX_NOTES = 10_000;
const MAX_TIMING_POINTS = 10_000;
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

export { MAX_BEATMAP_INLINE_BYTES };
