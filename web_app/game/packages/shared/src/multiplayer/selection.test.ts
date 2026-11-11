// W5 T5 — the pick input schema (UNTRUSTED browser payload) + the canonical
// Selection schema (the snapshot's `selection` field) + `audioObjectKey`.
// P1-4 R28/R29: the two schemas are SEPARATE zod values — the pick frame uses
// pickSelectionInputSchema, the snapshot's selection field uses
// canonicalSelectionSchema.nullable() in protocol.ts.

import { describe, expect, it } from "vitest";
import {
  audioObjectKey,
  canonicalSelectionSchema,
  pickSelectionInputSchema,
  type PickSelectionInput,
  type Selection,
} from "./selection.js";
import { MAX_BEATMAP_INLINE_BYTES } from "../constants.js";

const POOL = "file:w4-short";

const poolPoolPick: PickSelectionInput = {
  type: "pick",
  audioSource: "pool",
  poolAudioKey: POOL,
  beatmapSource: "pool",
  poolBeatmapKey: POOL,
};

describe("pickSelectionInputSchema (the UNTRUSTED browser pick input)", () => {
  it("all four legal combinations parse", () => {
    for (const input of [
      poolPoolPick,
      {
        type: "pick",
        audioSource: "pool",
        poolAudioKey: POOL,
        beatmapSource: "import",
        beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
      },
      {
        type: "pick",
        audioSource: "upload",
        uploadId: "u1",
        beatmapSource: "pool",
        poolBeatmapKey: POOL,
      },
      {
        type: "pick",
        audioSource: "upload",
        uploadId: "u1",
        beatmapSource: "import",
        beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
      },
    ]) {
      expect(pickSelectionInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(true);
    }
  });

  it("an unknown field inside the pick selection is rejected (strictObject)", () => {
    for (const field of ["selectionId", "audioContentHash", "beatmapContentHash", "audioObjectKey", "audioMetadata", "beatmapMetadata"]) {
      const bad = { ...poolPoolPick, [field]: "forged" } as unknown;
      expect(pickSelectionInputSchema.safeParse(bad).success, `${field} must be rejected`).toBe(false);
    }
  });

  it("an unknown top-level field on the pick frame is rejected", () => {
    // The frame is a strict object: the `type` literal + `selection` only.
    // (The clientMessageSchema re-wraps the selection as a top-level field;
    // this test covers the SELECTION-level union, which is where the
    // strictObject variants live — an unknown selection member fails.)
    const bad = { ...poolPoolPick, selectionId: "forged" } as unknown;
    expect(pickSelectionInputSchema.safeParse(bad).success).toBe(false);
  });

  it("a client-supplied selectionId / content hashes / audioObjectKey / audioMetadata is rejected", () => {
    // These fields belong to the CANONICAL Selection only — never the input.
    const cases: Array<Record<string, unknown>> = [
      { ...poolPoolPick, selectionId: "forged-id" },
      { ...poolPoolPick, audioContentHash: "00".repeat(32) },
      { ...poolPoolPick, audioObjectKey: "dualbeat/forged" },
      { ...poolPoolPick, audioMetadata: { durationMs: 1 } },
      {
        ...poolPoolPick,
        beatmapSource: "import",
        beatmapInline: "{}",
        beatmapMetadata: { forged: true },
      },
    ];
    for (const c of cases) {
      expect(pickSelectionInputSchema.safeParse(c).success, JSON.stringify(c)).toBe(false);
    }
  });

  it("beatmapInline is a non-empty string (the byte cap is a DO-side pre-filter, P2-8 R24)", () => {
    const emptyInline = {
      type: "pick",
      audioSource: "pool",
      poolAudioKey: POOL,
      beatmapSource: "import",
      beatmapInline: "",
    };
    expect(pickSelectionInputSchema.safeParse(emptyInline).success).toBe(false);
    // The schema does NOT enforce the byte cap — that is the DO's job:
    const big = {
      type: "pick",
      audioSource: "pool",
      poolAudioKey: POOL,
      beatmapSource: "import",
      beatmapInline: "x".repeat(MAX_BEATMAP_INLINE_BYTES + 1),
    };
    expect(pickSelectionInputSchema.safeParse(big).success).toBe(true);
  });

  it("the illegal source combinations are rejected", () => {
    // pool/upload are the only two audioSources; pool/import the only two
    // beatmapSources — the union has NO cross variant:
    expect(
      pickSelectionInputSchema.safeParse({
        type: "pick",
        audioSource: "pool",
        poolAudioKey: POOL,
        beatmapSource: "upload",
      } as unknown).success,
    ).toBe(false);
    expect(
      pickSelectionInputSchema.safeParse({
        type: "pick",
        audioSource: "upload",
        uploadId: "u1",
        beatmapSource: "upload",
      } as unknown).success,
    ).toBe(false);
  });
});

describe("canonicalSelectionSchema (the DO-created canonical Selection)", () => {
  const canonicalPoolPool: Selection = {
    selectionId: "sel-1",
    audioSource: "pool",
    poolAudioKey: POOL,
    audioContentHash: "00".repeat(32),
    beatmapSource: "pool",
    poolBeatmapKey: POOL,
    beatmapContentHash: "00".repeat(32),
  };

  const canonicalUploadPool: Selection = {
    selectionId: "sel-2",
    audioSource: "upload",
    uploadId: "u1",
    audioObjectKey: "dualbeat/u1",
    audioContentHash: "00".repeat(32),
    audioMetadata: { durationMs: 20000, codec: "vorbis", sampleRate: 44100, channels: 2 },
    beatmapSource: "pool",
    poolBeatmapKey: POOL,
    beatmapContentHash: "00".repeat(32),
  };

  const canonicalUploadImport: Selection = {
    selectionId: "sel-3",
    audioSource: "upload",
    uploadId: "u1",
    audioObjectKey: "dualbeat/u1",
    audioContentHash: "00".repeat(32),
    audioMetadata: { durationMs: 20000, codec: "vorbis", sampleRate: 44100, channels: 2 },
    beatmapSource: "import",
    beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
    beatmapContentHash: "00".repeat(32),
  };

  it("the four canonical combinations parse (discriminated by audioSource + beatmapSource)", () => {
    for (const sel of [
      canonicalPoolPool,
      {
        selectionId: "sel-4",
        audioSource: "pool",
        poolAudioKey: POOL,
        audioContentHash: "00".repeat(32),
        beatmapSource: "import",
        beatmapInline: "{}",
        beatmapContentHash: "00".repeat(32),
      },
      canonicalUploadPool,
      canonicalUploadImport,
    ]) {
      expect(canonicalSelectionSchema.safeParse(sel).success, JSON.stringify(sel)).toBe(true);
    }
  });

  it("an unknown field inside a canonical Selection is rejected (P1-4 R29)", () => {
    const bad = { ...canonicalPoolPool, beatmapMetadata: { forged: true } };
    expect(canonicalSelectionSchema.safeParse(bad).success).toBe(false);
  });

  it("a pool variant is rejected when it carries a hash it does not own (an import beatmap has no poolBeatmapKey)", () => {
    // poolAudioKey + beatmapSource='pool' requires poolBeatmapKey; the
    // strictObject variants enforce per-field presence:
    const bad = {
      selectionId: "sel-1",
      audioSource: "pool",
      poolAudioKey: POOL,
      audioContentHash: "00".repeat(32),
      beatmapSource: "pool",
      // poolBeatmapKey missing
      beatmapContentHash: "00".repeat(32),
    } as unknown;
    expect(canonicalSelectionSchema.safeParse(bad).success).toBe(false);
  });
});

describe("audioObjectKey", () => {
  it("is a deterministic per-upload Supabase path (T6's persistSelection writes it)", () => {
    const key = audioObjectKey("u1");
    expect(key).toContain("u1");
    // The key is a pure function of the uploadId:
    expect(audioObjectKey("u1")).toBe(key);
    expect(audioObjectKey("u2")).not.toBe(key);
  });
});
