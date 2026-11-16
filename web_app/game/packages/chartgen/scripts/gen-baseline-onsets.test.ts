import { canonicalJson, parseBeatmap, type Beatmap } from "@airhythm/shared";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectOnsets, PINNED_PREPROC } from "../src/flux-v1.js";

const SR = PINNED_PREPROC.sr;
// Resolve from the repo root (web_app/game/) — `import.meta.url` is the test
// file in packages/chartgen/scripts/, so three levels up is the root.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const INPUT_WAV = path.join(ROOT, "models/spike/testvectors/input.wav");
const OUT_PATH = path.join(ROOT, "packages/beatmap-formats/fixtures/baseline_onsets.json");

// Minimal RIFF walker: 22050 Hz mono 16-bit → Float32Array in [-1, 1).
function decodeWavMono(buf: Uint8Array): Float32Array {
  const ascii = (start: number, end: number): string =>
    new TextDecoder("ascii").decode(buf.subarray(start, end));
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (ascii(0, 4) !== "RIFF" || ascii(8, 12) !== "WAVE") throw new Error("not a RIFF/WAVE file");
  let pos = 12;
  let fmt: { channels: number; sampleRate: number; bits: number } | null = null;
  let data: Uint8Array | null = null;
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
  if (fmt.sampleRate !== SR) throw new Error(`wav sampleRate ${fmt.sampleRate} != pinned ${SR}`);
  if (fmt.channels !== 1) throw new Error(`wav channels ${fmt.channels} != 1`);
  if (fmt.bits !== 16) throw new Error(`wav bits ${fmt.bits} != 16`);
  const n = data.length / 2;
  const out = new Float32Array(n);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
  return out;
}

describe("C9 reference generation (W5 T19 Step 10)", () => {
  it(
    "generates the committed baseline_onsets.json from the TS detectOnsets",
    () => {
      // This row ACTS as the generation script: it runs the TS detectOnsets
      // on the committed spike vector and writes the output to the committed
      // fixture path. The cloud notebook (tools/c9-kaggle-notebook.ipynb)
      // regenerates the SAME file via the Python mirror on Kaggle/Colab.
      const mono = decodeWavMono(readFileSync(INPUT_WAV));
      const onsets = detectOnsets(mono, SR);
      const payload =
        JSON.stringify(
          onsets.map((o) => ({ tMs: o.tMs, confidence: o.confidence })),
          null,
          2,
        ) + "\n";
      writeFileSync(OUT_PATH, payload, "utf8");
      // The fixture is a non-empty array of {tMs, confidence} objects in
      // ascending tMs order — the shape the parity row expects.
      const written = JSON.parse(readFileSync(OUT_PATH, "utf8"));
      expect(Array.isArray(written)).toBe(true);
      expect(written.length).toBeGreaterThan(0);
      for (let i = 1; i < written.length; i++) {
        expect(written[i].tMs).toBeGreaterThan(written[i - 1].tMs);
      }
      console.log(`[C9 gen] wrote ${written.length} onsets → ${OUT_PATH}`);
    },
    30_000,
  );
});
