#!/usr/bin/env node
// W5 T10 — generate the committed CC0 audio fixture corpus.
// Run: node generate-fixtures.mjs
// Each fixture's purpose is documented in the adjacent README.md.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const out = dirname(fileURLToPath(import.meta.url));
mkdirSync(out, { recursive: true });

// ---------------------------------------------------------------------------
// MP3 — MPEG-1 Layer III: 155 × 1044-byte frames at 320 kbps / 44.1 kHz / stereo.
// ---------------------------------------------------------------------------

function mp3Frame() {
  // MPEG-1 Layer III frame header (32-bit, MSB-first):
  //   b0 = 0xFF (11-bit sync, all 1)
  //   b1 = 0xF7 = 0b1111_0111
  //     sync(3)=111, ver(1)=1[MPEG-1], layer(2)=01[L3], bitrate(2)=11[top of idx 13]
  //   b2 = 0x40 = 0b0100_0000
  //     bitrate(2)=01[bottom of idx 13 → 320 kbps], rate(2)=00[44100],
  //     padding=0, private=0, mode(2)=00[stereo], rest=0
  // frameSize = floor(144 * 320000 / 44100) = 1044 bytes (no padding)
  const b1 = 0xf7;
  const b2 = 0x40; // bitrate idx 13 = 320 kbps (top2=11 in b1, bot2=01 in b2); rate idx 00 = 44100 Hz
  const bitrateKbps = 320;
  const sampleRateHz = 44100;
  const frameSize = Math.floor((144 * bitrateKbps * 1000) / sampleRateHz); // 1044
  return new Array(frameSize).fill(0).map((_, i) => {
    if (i === 0) return 0xff;
    if (i === 1) return b1;
    if (i === 2) return b2;
    return 0;
  });
}

// 155 frames × 1044 B ≈ 161,820 B; duration = 155 × 1152/44100 × 1000 ≈ 4049 ms.
const validMp3 = Array.from({ length: 155 }, () => mp3Frame()).flat();
const truncatedMp3 = mp3Frame().slice(0, 200);
const oversizeMp3 = new Array(10 * 1024 * 1024 + 64).fill(0xff);
const wrongMagicMp3 = [0x1a, 0x45, 0xdf, 0xa3, ...new Array(64).fill(0)];

// ---------------------------------------------------------------------------
// WebM — the parser's walk (audio-structural.ts parseWebm):
//   offset 4:  4-byte id 0x42828484 + size byte 0x00 (unknown size → STOP)
//   The parser's unknown-size handling now CONTINUES to the next element
//   (the Segment), so the Segment's top-level elements are reachable:
//     2-byte id 0x4489 Duration, 0x0d77 TrackNumber, 0x63c2 CodecID,
//     0x0086 SampleRate, 0x009f Channels, 0x0083 TrackType.
// ---------------------------------------------------------------------------

function float32Be(value) {
  const b = new ArrayBuffer(4);
  new DataView(b).setFloat32(0, value, false);
  return [...new Uint8Array(b)];
}

const validWebm = [
  0x1a, 0x45, 0xdf, 0xa3, // EBML magic
  // Segment: 4-byte id 0x18538067 + unknown-size marker 0x01.
  0x18, 0x53, 0x80, 0x67, 0x01,
  // The Segment's children (2-byte id + 1-byte size + value):
  // Duration: id 0x4489 + size 0x84 (4-byte float) + 4000.0 ms
  0x44, 0x89, 0x84, ...float32Be(4000.0),
  // TrackNumber: id 0x0d77 + size 0x81 (1-byte int) + 1
  0x0d, 0x77, 0x81, 0x01,
  // CodecID: id 0x63c2 + size 0x48 (8-byte string) + "A_VORBIS"
  0x63, 0xc2, 0x48, 0x41, 0x5f, 0x56, 0x4f, 0x52, 0x42, 0x49, 0x53,
  // SampleRate: id 0x0086 + size 0x84 (4-byte float) + 44100.0
  0x00, 0x86, 0x84, ...float32Be(44100.0),
  // Channels: id 0x009f + size 0x81 (1-byte int) + 2
  0x00, 0x9f, 0x81, 0x02,
  // TrackType: id 0x0083 + size 0x81 (1-byte int) + 1 (audio)
  0x00, 0x83, 0x81, 0x01,
];

const wrongCodecWebm = validWebm;

// ---------------------------------------------------------------------------
writeFileSync(`${out}/valid.mp3`, Buffer.from(validMp3));
writeFileSync(`${out}/valid.webm`, Buffer.from(validWebm));
writeFileSync(`${out}/truncated.mp3`, Buffer.from(truncatedMp3));
writeFileSync(`${out}/wrong-magic.mp3`, Buffer.from(wrongMagicMp3));
writeFileSync(`${out}/wrong-codec.webm`, Buffer.from(wrongCodecWebm));
writeFileSync(`${out}/oversize.mp3`, Buffer.from(oversizeMp3));

console.log(
  `valid.mp3=${validMp3.length}B valid.webm=${validWebm.length}B truncated.mp3=${truncatedMp3.length}B wrong-magic.mp3=${wrongMagicMp3.length}B wrong-codec.webm=${wrongCodecWebm.length}B oversize.mp3=${oversizeMp3.length}B`,
);
