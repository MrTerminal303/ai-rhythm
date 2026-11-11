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
 *  `beatmapInline` is a non-empty UTF-8 string; the MAX_BEATMAP_INLINE_BYTES
 *  byte cap is a DO-side pre-filter measured BEFORE parse (P2-8 R24 / P2-1
 *  R25 — the schema only proves non-empty, never the byte count). */
const poolPoolPickInputSchema = z.strictObject({
  type: z.literal("pick"),
  audioSource: z.literal("pool"),
  poolAudioKey: z.string().min(1),
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string().min(1),
});

const poolImportPickInputSchema = z.strictObject({
  type: z.literal("pick"),
  audioSource: z.literal("pool"),
  poolAudioKey: z.string().min(1),
  beatmapSource: z.literal("import"),
  beatmapInline: z.string().min(1),
});

const uploadPoolPickInputSchema = z.strictObject({
  type: z.literal("pick"),
  audioSource: z.literal("upload"),
  uploadId: z.string().min(1),
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string().min(1),
});

const uploadImportPickInputSchema = z.strictObject({
  type: z.literal("pick"),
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
// The canonical Selection — DO-constructed, persisted as `selection_json`
// (round_selections, T6), re-served inside the snapshot. Four combinations:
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

const poolPoolCanonicalSchema = z.strictObject({
  selectionId: z.string(),
  audioSource: z.literal("pool"),
  poolAudioKey: z.string(),
  audioContentHash: z.string(),
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string(),
  beatmapContentHash: z.string(),
});

const poolImportCanonicalSchema = z.strictObject({
  selectionId: z.string(),
  audioSource: z.literal("pool"),
  poolAudioKey: z.string(),
  audioContentHash: z.string(),
  beatmapSource: z.literal("import"),
  beatmapInline: z.string(),
  beatmapContentHash: z.string(),
});

const uploadPoolCanonicalSchema = z.strictObject({
  selectionId: z.string(),
  audioSource: z.literal("upload"),
  uploadId: z.string(),
  audioObjectKey: z.string(),
  audioContentHash: z.string(),
  audioMetadata: audioMetadataSchema,
  beatmapSource: z.literal("pool"),
  poolBeatmapKey: z.string(),
  beatmapContentHash: z.string(),
});

const uploadImportCanonicalSchema = z.strictObject({
  selectionId: z.string(),
  audioSource: z.literal("upload"),
  uploadId: z.string(),
  audioObjectKey: z.string(),
  audioContentHash: z.string(),
  audioMetadata: audioMetadataSchema,
  beatmapSource: z.literal("import"),
  beatmapInline: z.string(),
  beatmapContentHash: z.string(),
});

export const canonicalSelectionSchema = z.discriminatedUnion("beatmapSource", [
  z.discriminatedUnion("audioSource", [poolPoolCanonicalSchema, uploadPoolCanonicalSchema]),
  z.discriminatedUnion("audioSource", [poolImportCanonicalSchema, uploadImportCanonicalSchema]),
]);

/** The upload audio's Supabase object path (T6's persistSelection writes it
 *  from the DO's own audio_intents row — never a client string, P2-4 R26).
 *  T6 fills the upload-facing helpers; this task defines the shape only. */
export const audioObjectKey = (uploadId: string): string => `dualbeat/${uploadId}`;

export { MAX_BEATMAP_INLINE_BYTES };
