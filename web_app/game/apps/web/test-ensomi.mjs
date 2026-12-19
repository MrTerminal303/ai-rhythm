#!/usr/bin/env node
// Test the Ensomi R2 pipeline end-to-end in Node using @ensomi/runtime.
// Verifies model files are valid and the pipeline produces a chart.
// Run: node test-ensomi.mjs
// Prereqs: public/ensomi-r2/onnx/ (35 files), public/ort/ (ort-wasm-*.wasm)
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const modelBase = path.resolve(here, "public/ensomi-r2/onnx/");
const audioPath = path.resolve(here, "public/audio/click-track.wav");
const ortWasmDir = path.resolve(here, "public/ort/");

if (!existsSync(modelBase)) {
  console.error("Model dir not found:", modelBase);
  console.error("Download it: npx @huggingface/hub download sed-i/ensomi-r2 --revision r2-1.0.1 --local-dir public/ensomi-r2");
  process.exit(1);
}

// Find @ensomi/runtime/resampler/ via walk-up (pnpm symlink layout)
const resamplerDir = (() => {
  let d = here;
  for (let i = 0; i < 5; i++) {
    const c = path.join(d, "node_modules/@ensomi/runtime/resampler");
    if (existsSync(c)) return c;
    d = path.dirname(d);
  }
  throw new Error("Cannot find @ensomi/runtime/resampler — run pnpm install first");
})();

const runtimeSource = (name) =>
  new Promise((resolve, reject) => {
    const p = path.join(resamplerDir, name);
    if (!existsSync(p)) {
      const err = new Error(`ENOENT: resampler file missing: ${name}`);
      err.code = "ENOENT";
      reject(err);
      return;
    }
    resolve(new Uint8Array(readFileSync(p)));
  });

const { loadModels, generateChart, decodeAudioBytes } = await import("@ensomi/runtime");
// Node: use CJS require for onnxruntime-web (ORT 1.30.0's Node ESM entry does
// import() of the .mjs wasm loader which fails on Windows drive-letter paths).
// No wasmPaths needed — ORT resolves .mjs + .wasm from its own dist dir.
import { createRequire } from "node:module";
const require2 = createRequire(import.meta.url);
const ort = require2("onnxruntime-web");
ort.env.wasm.numThreads = 1;

// Read the Wasm core bytes so loadCore doesn't try to resolve a file:// URL
const corePkgDir = (() => {
  let d = here;
  for (let i = 0; i < 5; i++) {
    const c = path.join(d, "node_modules/@ensomi/runtime/pkg/ensomi_generate_wasm_bg.wasm");
    if (existsSync(c)) return c;
    d = path.dirname(d);
  }
  throw new Error("Cannot find @ensomi/runtime/pkg/ensomi_generate_wasm_bg.wasm");
})();
const coreBytes = new Uint8Array(readFileSync(corePkgDir));

console.log("Loading model package…");
const models = await loadModels((rel) => {
  const p = path.join(modelBase, rel);
  if (!existsSync(p)) {
    const err = new Error(`ENOENT: model file missing: ${rel}`);
    err.code = "ENOENT";
    return Promise.reject(err);
  }
  return Promise.resolve(new Uint8Array(readFileSync(p)));
}, {
  backend: "wasm",
  ort,
  core: coreBytes,
  runtimeSource,
});
console.log("Model loaded. Capabilities:", JSON.stringify(models.capabilities));

const audioBytes = readFileSync(audioPath);
console.log(`Decoding audio (${(audioBytes.length / 1024).toFixed(0)} KB)…`);
const decoded = await decodeAudioBytes(audioBytes);
console.log(`Decoded: ${decoded.samples.length} samples @ ${decoded.sampleRate} Hz`);

console.log("Generating chart (star 3.5, seed 0)…");
const t0 = performance.now();
const result = await generateChart(
  models,
  decoded.samples,
  decoded.sampleRate,
  { star: 3.5, seed: 0, title: "click-track", artist: "test" },
);
const elapsed = ((performance.now() - t0) / 1000).toFixed(1);

console.log(`\n✓ Chart generated in ${elapsed}s`);
console.log(`  Notes: ${result.chart.objects.length}`);
console.log(`  Duration: ${(result.chart.duration_ms / 1000).toFixed(1)}s`);
console.log(`  Receipt: ${result.receipt.model_name} ${result.receipt.model_version}, star ${result.receipt.star}, seed ${result.receipt.seed}`);
console.log(`  .osu size: ${result.osu.length} bytes`);

console.log("\nFirst 5 notes:");
result.chart.objects.slice(0, 5).forEach((o, i) => {
  console.log(`  ${i + 1}. lane=${o.lane} start=${o.start_ms}ms${o.end_ms ? ` end=${o.end_ms}ms` : ""}`);
});
