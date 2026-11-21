#!/usr/bin/env node
// W5 T19 (Step 10, C9) — generate the committed baseline_onsets.json
// reference from the TS detectOnsets (the canonical reference on the machine)
// against the committed spike vector. This is the SAME output the Python
// mirror (models/spike/baseline_flux.py) produces; the cloud notebook
// (tools/c9-kaggle-notebook.ipynb) regenerates it via the Python path on
// Kaggle/Colab. The TS path here is the locally-verifiable equivalent.
//
// Usage (from packages/chartgen/):
//   pnpm exec vite-node scripts/gen-baseline-onsets.mjs
//   # or: pnpm exec vitest run scripts/gen-baseline-onsets.mjs (no — use vite-node)
// Output: packages/beatmap-formats/fixtures/baseline_onsets.json
//
// The script imports the TS module via vite-node (vitest's dev server) so
// parameter properties and other non-strip-only TS syntax work.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { detectOnsets } from "../src/flux-v1.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const inputWav = path.resolve(here, "../../../models/spike/testvectors/input.wav");
const outPath = path.resolve(here, "../../../packages/beatmap-formats/fixtures/baseline_onsets.json");

// Minimal RIFF walker: find fmt + data chunks (never assume a 44-byte header).
// 22050 Hz mono 16-bit → Float32Array in [-1, 1). Mirrors the helper in flux-v1.test.ts.
function decodeWavMono(buf) {
  const ascii = (start, end) => new TextDecoder("ascii").decode(buf.subarray(start, end));
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (ascii(0, 4) !== "RIFF" || ascii(8, 12) !== "WAVE") throw new Error("not a RIFF/WAVE file");
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = ascii(pos, pos + 4);
    const size = view.getUint32(pos + 4, true);
    const body = buf.subarray(pos + 8, pos + 8 + size);
    if (id === "fmt ") {
      fmt = {
        channels: view.getUint16(pos + 10, true),
        sampleRate: view.getUint32(pos + 12, true),
        bits: view.getUint16(pos + 22, true),
      };
    } else if (id === "data") {
      data = new Uint8Array(body);
    }
    pos += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("missing fmt/data chunk");
  if (fmt.sampleRate !== 22050) throw new Error(`wav sampleRate ${fmt.sampleRate} != pinned 22050`);
  if (fmt.channels !== 1) throw new Error(`wav channels ${fmt.channels} != 1`);
  if (fmt.bits !== 16) throw new Error(`wav bits ${fmt.bits} != 16`);
  const n = data.length / 2;
  const out = new Float32Array(n);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
  return out;
}

const mono = decodeWavMono(readFileSync(inputWav));
const onsets = detectOnsets(mono, 22050);
// The reference shape: a JSON array of {tMs, confidence}, one per detected
// onset, in ascending tMs order (the detectOnsets output is already sorted
// by frame index → tMs).
const payload = JSON.stringify(onsets.map((o) => ({ tMs: o.tMs, confidence: o.confidence })), null, 2) + "\n";
writeFileSync(outPath, payload, "utf8");
console.log(`[gen-baseline-onsets] wrote ${onsets.length} onsets → ${outPath}`);
