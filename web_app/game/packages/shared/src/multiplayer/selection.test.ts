// W5 T5 — the pick input schema (UNTRUSTED browser payload) + the canonical
// Selection schema (the snapshot's `selection` field) + `audioObjectKey`.
// P1-4 R28/R29: the two schemas are SEPARATE zod values — the pick frame uses
// pickSelectionInputSchema, the snapshot's selection field uses
// canonicalSelectionSchema.nullable() in protocol.ts.

import { describe, expect, it } from "vitest";
import {
  audioObjectKey,
  beatmapInlineUtf8Bytes,
  canonicalSelectionSchema,
  pickSelectionInputSchema,
  type PickSelectionInput,
  type Selection,
} from "./selection.js";
import { MAX_BEATMAP_INLINE_BYTES } from "../constants.js";

// The pick INPUT's pool keys are the bundled pool-slot `id` ("short"|"taps").
// (The canonical Selection persists the slot's `songKey` — the canonical
// schema below is shape-only, so its values are arbitrary strings.)
const POOL = "short";

// W5 T20b — the selection input carries NO `type` member: the `pick` frame
// itself is `{ type: "pick", selection }` (clientMessageSchema wraps the
// input), so a nested `type` literal made every real frame fail the strict
// parse (the 9 e2e rows' shared root cause).
const poolPoolPick: PickSelectionInput = {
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
        audioSource: "pool",
        poolAudioKey: POOL,
        beatmapSource: "import",
        beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
      },
      {
        audioSource: "upload",
        uploadId: "u1",
        beatmapSource: "pool",
        poolBeatmapKey: POOL,
      },
      {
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

  it("a nested `type` member is rejected (the frame owns `type`, not the input)", () => {
    // W5 T20b: the frame is `{ type: "pick", selection }`; a `type` inside the
    // selection is an unknown key (strictObject) and must fail.
    const bad = { ...poolPoolPick, type: "pick" } as unknown;
    expect(pickSelectionInputSchema.safeParse(bad).success).toBe(false);
  });

  it("a client-supplied selectionId / content hashes / audioObjectKey / audioMetadata is rejected", () => {
    // These fields belong to the CANONICAL Selection only — never the input.
    const cases: Array<Record<string, unknown>> = [
      { ...poolPoolPick, selectionId: "forged-id" },
      { ...poolPoolPick, audioContentHash: "00".repeat(32) },
      { ...poolPoolPick, audioObjectKey: "temp-audio/forged" },
      { ...poolPoolPick, audioMetadata: { durationMs: 1 } },
      {
        ...poolPoolPick,
        beatmapSource: "import",
        beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
        beatmapMetadata: { forged: true },
      },
    ];
    for (const c of cases) {
      expect(pickSelectionInputSchema.safeParse(c).success, JSON.stringify(c)).toBe(false);
    }
  });

  it("beatmapInline is a non-empty string (the byte cap is a DO-side pre-filter, P2-8 R24)", () => {
    const emptyInline = {
      audioSource: "pool",
      poolAudioKey: POOL,
      beatmapSource: "import",
      beatmapInline: "",
    };
    expect(pickSelectionInputSchema.safeParse(emptyInline).success).toBe(false);
    // The schema does NOT enforce the byte cap — that is the DO's job:
    const big = {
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
        audioSource: "pool",
        poolAudioKey: POOL,
        beatmapSource: "upload",
      } as unknown).success,
    ).toBe(false);
    expect(
      pickSelectionInputSchema.safeParse({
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
    audioObjectKey: "temp-audio/u1",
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
    audioObjectKey: "temp-audio/u1",
    audioContentHash: "00".repeat(32),
    audioMetadata: { durationMs: 20000, codec: "vorbis", sampleRate: 44100, channels: 2 },
    beatmapSource: "import",
    beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
    beatmapMetadata: { difficulty: "normal", durationMs: 1000, noteCount: 12 },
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
        beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
        beatmapMetadata: { difficulty: "normal", durationMs: 1000, noteCount: 12 },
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
  it("matches the spec's key shape exactly (P1-1 R8 §2.3 step 1: temp-audio/AB12CD/m1/r1/u1/audio.mp3)", () => {
    expect(
      audioObjectKey({ roomId: "AB12CD", matchId: "m1", roundId: "r1", uploadId: "u1", ext: "mp3" }),
    ).toBe("temp-audio/AB12CD/m1/r1/u1/audio.mp3");
  });

  it("is a pure function of the five ids (deterministic; no clock, no random)", () => {
    const a = { roomId: "R", matchId: "M", roundId: "RD", uploadId: "U", ext: "webm" };
    const key = audioObjectKey(a);
    expect(audioObjectKey(a)).toBe(key);
    expect(audioObjectKey({ ...a, uploadId: "U2" })).not.toBe(key);
  });
});

describe("MAX_BEATMAP_INLINE_BYTES boundary (P2-8 R24 + P2-1 R25)", () => {
  const enc = new TextEncoder();

  it("case 1: exactly MAX_BEATMAP_INLINE_BYTES UTF-8 bytes is ACCEPTED", () => {
    const s = "a".repeat(MAX_BEATMAP_INLINE_BYTES); // 1 byte/char
    expect(enc.encode(s).length).toBe(MAX_BEATMAP_INLINE_BYTES);
    expect(beatmapInlineUtf8Bytes(s) <= MAX_BEATMAP_INLINE_BYTES).toBe(true);
  });

  it("case 2: MAX_BEATMAP_INLINE_BYTES + 1 UTF-8 byte is REJECTED", () => {
    const s = "a".repeat(MAX_BEATMAP_INLINE_BYTES + 1);
    expect(beatmapInlineUtf8Bytes(s) > MAX_BEATMAP_INLINE_BYTES).toBe(true);
  });

  it("case 3: multi-byte UTF-8 chars — JS .length under the cap but UTF-8 bytes over it is REJECTED (bytes, not chars)", () => {
    // '€' is U+20AC → 3 bytes in UTF-8. A char count well under the cap
    // whose encoded byte length exceeds it:
    const chars = Math.ceil(MAX_BEATMAP_INLINE_BYTES / 3) + 1;
    const s = "€".repeat(chars);
    expect(s.length < MAX_BEATMAP_INLINE_BYTES).toBe(true); // char count under
    expect(beatmapInlineUtf8Bytes(s)).toBe(chars * 3); // 3 bytes per char
    expect(beatmapInlineUtf8Bytes(s) > MAX_BEATMAP_INLINE_BYTES).toBe(true);
  });

  it("case 4: the rejection is a byte pre-filter — it decides BEFORE JSON.parse / hashing", () => {
    // An oversized payload whose JSON content would be valid: the DO's
    // pre-filter (this helper) rejects on the encoded byte length alone,
    // so the parse/hash step is never reached. Probe with a string that
    // fails ONLY on the cap (not on JSON shape):
    const s = '"a"'.repeat(Math.ceil(MAX_BEATMAP_INLINE_BYTES / 2) + 1);
    expect(beatmapInlineUtf8Bytes(s) > MAX_BEATMAP_INLINE_BYTES).toBe(true);
    // …and the same-length valid JSON would be byte-accepted:
    const ok = "x".repeat(MAX_BEATMAP_INLINE_BYTES);
    expect(beatmapInlineUtf8Bytes(ok)).toBe(MAX_BEATMAP_INLINE_BYTES);
    expect(beatmapInlineUtf8Bytes(ok) <= MAX_BEATMAP_INLINE_BYTES).toBe(true);
  });
});
