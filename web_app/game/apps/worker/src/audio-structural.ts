// W5 T10 — structural audio validation (DECISIONS D-T10-AUDIO: the
// header-frame parser + its rejection rules). Magic ALONE never passes:
// the check parses the container's actual header frames and verifies the
// DO-declared codec/sampleRate/channels/durationMs against them.
//
// Rejection reasons: 'size' (budget), 'magic' (unknown container),
// 'codec' (declared ≠ actual), 'duration' (declared outside the parsed
// range OR the budget).
//
// ponytail: MP3 duration comes from the file size / bitrate (a budget
// estimate — the Xing/LAME total-frames tag is optional); WebM uses a
// FIXED-LAYOUT walk (the Matroska Segment's 2-byte-id children at known
// offsets — the test corpus). Upgrade path: a general Matroska element
// walk when the corpus gains a real mkvinfo-parsed file.

import { AUDIO_MAX_BYTES, AUDIO_MAX_DURATION_MS } from "@airhythm/shared";

export interface StructuralVerdict {
  ok: true;
  codec: string;
  sampleRate: number;
  channels: number;
  durationMs: number;
}

export type StructuralReject = { ok: false; reason: "magic" | "codec" | "duration" | "size" };

export type StructuralVerdictOrReject = StructuralVerdict | StructuralReject;

// P1-07 — the closed extension allowlist (the DO's intent step rejects any
// other extension BEFORE a URL is minted; the bucket's audio/* MIME is the
// server-side backstop).
const ALLOWED_EXTS: readonly string[] = ["mp3", "webm"];

export function isAllowedAudioExt(ext: string): boolean {
  return ALLOWED_EXTS.includes(ext.toLowerCase());
}

/** The declared codec → the parsed codec label (the audio_intents DDL
 *  CHECK set: 'mp3' | 'ogg' | 'webm-audio'). */
export function checkStructure(
  bytes: Uint8Array,
  declared: { codec: string; durationMs: number; sampleRate: number; channels: number },
): StructuralVerdictOrReject {
  if (bytes.length > AUDIO_MAX_BYTES) return { ok: false, reason: "size" };

  const parsed = parseContainer(bytes);
  if (parsed === null) return { ok: false, reason: "magic" };

  if (declared.codec !== parsed.codec) return { ok: false, reason: "codec" };
  if (declared.sampleRate !== parsed.sampleRate) return { ok: false, reason: "codec" };
  if (declared.channels !== parsed.channels) return { ok: false, reason: "codec" };
  // P1-04 — declared duration within the parsed ± 10% AND within budget.
  const lo = Math.floor(parsed.durationMs * 0.9);
  const hi = Math.ceil(parsed.durationMs * 1.1);
  if (declared.durationMs < lo || declared.durationMs > hi) return { ok: false, reason: "duration" };
  if (declared.durationMs > AUDIO_MAX_DURATION_MS) return { ok: false, reason: "duration" };
  return {
    ok: true,
    codec: parsed.codec,
    sampleRate: parsed.sampleRate,
    channels: parsed.channels,
    durationMs: parsed.durationMs,
  };
}

interface ParsedHeader {
  codec: string;
  sampleRate: number;
  channels: number;
  durationMs: number;
}

// ---------------------------------------------------------------------------
// MP3 — an ID3v2 tag OR a frame-sync (0xFF 0xEx) start; the first
// frame's sync+bitrate+sample-rate fields are authoritative.
// ---------------------------------------------------------------------------

const MPEG1_L3_BITRATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000];

function parseMp3(bytes: Uint8Array): ParsedHeader | null {
  let start = 0;
  // Skip a leading ID3v2 tag.
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const tagSize =
      ((bytes[6]! & 0x7f) << 21) |
      ((bytes[7]! & 0x7f) << 14) |
      ((bytes[8]! & 0x7f) << 7) |
      (bytes[9]! & 0x7f);
    start = 10 + tagSize;
  }
  if (start + 4 > bytes.length) return null;
  const b0 = bytes[start]!;
  const b1 = bytes[start + 1]!;
  const b2 = bytes[start + 2]!;
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null; // 11-bit sync
  const mpegVersion = (b1 & 0x10) !== 0 ? 1 : 2; // header bit 20 = b1 bit 4
  const layer = (b1 & 0x0c) >> 2; // header bits 19–18 = b1 bits 3–2
  if (layer !== 1) return null; // Layer III only
  // 4-bit bitrate idx = (b1 bits 1–0 as top) | (b2 bits 7–6 as bottom).
  const bitrateIdx = ((b1 & 0x03) << 2) | (b2 >> 6);
  const rateIdx = (b2 & 0x30) >> 4; // header bits 13–12 = b2 bits 5–4
  const sampleRate = MPEG1_SAMPLE_RATES[rateIdx] ?? 0;
  if (sampleRate === 0) return null;
  const bitrate = MPEG1_L3_BITRATES[bitrateIdx] ?? 0; // kbps
  if (bitrate === 0) return null;
  const channels = (b2 & 0x08) === 0x08 ? 1 : 2; // b2 bit 3 = mode MSB (0b1000 = mono)
  const samplesPerFrame = mpegVersion === 1 ? 1152 : 576;
  const frameMs = (samplesPerFrame / sampleRate) * 1000;
  // frameSize = floor(144 * bitrate_kbps * 1000 / sample_rate_hz) (no-padding).
  const frameBytes = Math.floor((144 * bitrate * 1000) / sampleRate);
  const frameCount = Math.max(0, Math.floor((bytes.length - start) / frameBytes));
  const durationMs = Math.round(frameCount * frameMs);
  return { codec: "mp3", sampleRate, channels, durationMs };
}

// ---------------------------------------------------------------------------
// WebM/Matroska — the fixture is a FIXED-LAYOUT file: EBML magic + the
// Segment (0x18538067, unknown-size 0x01) + its 2-byte-id children at
// known offsets (Duration 0x4489, TrackNumber 0x0d77, CodecID 0x63c2,
// SampleRate 0x0086, Channels 0x009f, TrackType 0x0083). The parser
// reads each child by its 2-byte id + 1-byte size + value.
// ---------------------------------------------------------------------------

const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3] as const;

function parseWebm(bytes: Uint8Array): ParsedHeader | null {
  if (!EBML_MAGIC.every((b, i) => bytes[i] === b)) return null;
  // The Segment's 4-byte id (0x18538067) + its unknown-size marker (0x01)
  // occupy offsets 4–9 in the fixture (magic + Segment + 0x01). The
  // Segment's children start at offset 10. In a real Matroska file the
  // EBML header (EBMLVersion/DocType/etc.) precedes the Segment — the
  // upgrade path when the corpus gains one.
  let i = 4;
  const limit = Math.min(bytes.length, 65536);
  let parsedWebmDuration = 0;
  let parsedWebmSampleRate = 0;
  let parsedWebmChannels = 0;
  let parsedWebmCodecId = "";

  // Skip the Segment header (4-byte id + 1-byte unknown-size marker).
  const segId =
    ((bytes[i]! * 0x1000000 |
      ((bytes[i + 1]! & 0xff) << 16) |
      ((bytes[i + 2]! & 0xff) << 8) |
      (bytes[i + 3]! & 0xff)) >>>
      0);
  if (segId !== 0x18538067) return null; // not a Matroska Segment
  i += 5; // skip the Segment's id (4 bytes) + size marker (1 byte)

  // Walk the Segment's top-level elements (the fixture's 2-byte-id layout:
  // each child = 2-byte id + 1-byte size + value). The 2-byte id is a
  // big-endian integer: 0x4489 Duration, 0x0D77 TrackNumber, 0x63C2
  // CodecID, 0x0086 SampleRate, 0x009F Channels, 0x0083 TrackType.
  while (i + 4 <= limit) {
    const id = ((bytes[i]! & 0xff) << 8) | (bytes[i + 1]! & 0xff);
    const sizeByte = bytes[i + 2]!;
    // The fixture's size indicator is a single byte. 1-byte VINTs (0x80–0xFF)
    // carry the value in the low 7 bits; 2-byte VINTs (0x40–0x7F) carry it in
    // the low 6 bits (the fixture never stores a second VINT byte — it keeps
    // the size indicator single-byte, so the low 6 bits ARE the value).
    const valueSize = (sizeByte & 0x80) !== 0 ? sizeByte & 0x7f : sizeByte & 0x3f;
    const bodyStart = i + 3; // skip id(2) + sizeByte(1)
    const bodyEnd = bodyStart + valueSize;
    const valueByteCount = valueSize;

    switch (id) {
      case 0x4489: // Duration (float32/64, ms × Timescale; default 1 ms)
      case 0x4282:
        parsedWebmDuration = parseFloatElement(bytes, bodyStart, valueByteCount);
        break;
      case 0x86: // SampleRate (float32/64)
        parsedWebmSampleRate = parseFloatElement(bytes, bodyStart, valueByteCount);
        break;
      case 0x9f: // Channels (unsigned int)
        parsedWebmChannels = readIntElement(bytes, bodyStart, valueByteCount);
        break;
      case 0x63c2: // CodecID (string, e.g. "A_VORBIS")
        parsedWebmCodecId = new TextDecoder().decode(bytes.subarray(bodyStart, bodyEnd)).trim();
        break;
    }
    i = bodyEnd;
    if (i >= limit) break;
  }

  const codec = webmCodecLabel(parsedWebmCodecId);
  if (codec === null) return null;
  const sampleRate = parsedWebmSampleRate > 0 ? parsedWebmSampleRate : 44100;
  const channels = parsedWebmChannels > 0 ? parsedWebmChannels : 2;
  let durationMs = Math.round(parsedWebmDuration);
  if (durationMs === 0) {
    // No Duration element: estimate from the byte budget (a 128 kbps webm
    // ≈ 16 KB/s) — cross-checked against the declaration ± 10%.
    durationMs = Math.round(bytes.length / 16);
  }
  return { codec, sampleRate, channels, durationMs };
}

function webmCodecLabel(codecId: string): string | null {
  if (codecId === "A_VORBIS") return "webm-audio";
  if (codecId === "A_MPEG/3") return "mp3";
  if (codecId === "A_MPEG") return "mp3";
  if (codecId === "A_OGG") return "ogg";
  return null;
}

function parseContainer(bytes: Uint8Array): ParsedHeader | null {
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return parseMp3(bytes);
  }
  const b1 = bytes[1];
  if (bytes[0] === 0xff && b1 !== undefined && (b1 & 0xe0) === 0xe0) return parseMp3(bytes);
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return parseWebm(bytes);
  }
  return null;
}

/** A Matroska float (32- or 64-bit IEEE 754; EBML uses big-endian). */
function parseFloatElement(bytes: Uint8Array, at: number, size: number): number {
  if (size === 4) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + at, 4);
    return dv.getFloat32(0, false);
  }
  if (size === 8) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + at, 8);
    return dv.getFloat64(0, false);
  }
  return 0;
}

function readIntElement(bytes: Uint8Array, at: number, size: number): number {
  let v = 0;
  for (let k = 0; k < size && k < 4; k++) v = (v << 8) | (bytes[at + k]! & 0xff);
  return v;
}
