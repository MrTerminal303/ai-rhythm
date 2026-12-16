// Ensomi R2 Worker — runs @ensomi/runtime's Wasm core + ORT-web in a dedicated Worker
// so the UI thread stays responsive. The model package (onnx/ dir from Hugging Face's
// sed-i/ensomi-r2) is fetched from /ensomi-r2/ on the same origin; the Wasm core is
// served from /ensomi/ (copied by scripts/copy-ensomi-wasm.mjs).
//
// The worker's lifecycle is managed by the page: it is terminated after each run, and
// the audio ArrayBuffer is transferred (not copied) into it.
//
// ORT: loadModels() defaults to the runtime's own onnxruntime-web (1.23.2, a dep of
// @ensomi/runtime). That module's default fetch of its wasm files (ort-wasm-simd-threaded.*)
// resolves relative to node_modules → 404 under the prod CSP (connect-src 'self'). To
// work around this we pre-load the app's onnxruntime-web (1.30.0), re-point its
// `env.wasm.wasmPaths` at /ort/ (the same files copy-ort-wasm.mjs already stages), and
// inject it via loadModels({ ort }).
// ponytail: version skew (1.23.2 API vs 1.30.0 module) — upgrade path: pin @ensomi/runtime
// to a release that takes 1.30.0 (or adds a `ort` option that accepts a path override),
// then drop this injection.
import { loadModels, generateChart, type Chart, type GenerationReceipt, type AudioPCM } from "@ensomi/runtime";
import { zipSync, strToU8 } from "fflate";
// W7 M6 (T31-B Step 4): the bundle integrity gate — every model file is
// SHA-256-verified against the runtime manifest before loadModels may use it.
import { verifyModelBundle, type ModelBundle } from "./ensomi-verify.js";

const MODEL_BASE = "/ensomi-r2/onnx/";
const CORE_WASM = "/ensomi/ensomi_generate_wasm_bg.wasm";
const RESAMPLER_DIR = "/ensomi/";

export interface GenerateRequest {
  kind: "generate";
  audioBytes: ArrayBuffer;
  // PCM pre-decoded on the main thread via @ensomi/runtime's decodeAudio (WebAudio),
  // which handles Opus/MP3 that the worker's Wasm Symphonia decoder cannot. The page
  // sends the Mel/BeatThis streams; the worker skips decoding and goes straight to
  // generateChart. sampleRate is the Mel rate (24000).
  pcm: AudioPCM;
  sampleRate: number;
  star: number;
  seed: number;
  title?: string;
  artist?: string;
}

export interface GenerateResult {
  ok: boolean;
  chart?: Chart;
  osu?: string;
  osz?: Uint8Array;
  receipt?: GenerationReceipt;
  error?: string;
}

/**
 * Strip ensomi's `//` provenance comment lines, shift the whole osu! timeline so the
 * earliest timestamp (timing points, hit-object times, hold ends) is 0, and zero out
 * the hitSample payload fields that the import page's parser would warn on. Ensomi emits
 * a negative lead-in timing point (e.g. -529ms) that the app's beatmap schema rejects
 * (timing t must be >= 0); shifting every time by the same amount keeps the chart's
 * internal timing identical while satisfying the >= 0 constraint. Ensomi also writes
 * non-zero hitSample values in the extended payload format
 * (`x,y,t,type,sound,hs1:hs2:hs3:extra`) that the app's `parseOsu` drops with a
 * per-note "hitSample data at N ms dropped" warning — zeroing those fields eliminates
 * the flood.
 *
 * Only `[TimingPoints]` and `[HitObjects]` carry times: timing rows are
 * time,beatLength,... and hit objects are x,y,time,type,...[,holdEnd:...].
 */
function shiftTimeline(osu: string): { osu: string } {
  const lines = osu.split("\n").filter((l) => !l.trim().startsWith("//"));
  // First pass: find the minimum time across timing points and hit objects.
  let minT = Infinity;
  let section = "";
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("[") && t.endsWith("]")) { section = t.slice(1, -1); continue; }
    if (!t) continue;
    const f = t.split(",");
    if (section === "TimingPoints") {
      const time = Number(f[0]);
      if (Number.isFinite(time)) minT = Math.min(minT, time);
    } else if (section === "HitObjects") {
      const time = Number(f[2]);
      if (Number.isFinite(time)) minT = Math.min(minT, time);
      // hold end lives in field 5 as "endTime:..."
      const hold = f[5];
      if (hold) {
        const end = Number(hold.split(":")[0]);
        if (Number.isFinite(end)) minT = Math.min(minT, end);
      }
    }
  }
  const needsShift = Number.isFinite(minT) && minT < 0;
  const shift = needsShift ? -Math.floor(minT) : 0;
  // Second pass: rewrite times and zero out hitSample payload fields.
  section = "";
  const out = lines.map((line) => {
    const t = line.trim();
    if (t.startsWith("[") && t.endsWith("]")) { section = t.slice(1, -1); return line; }
    if (!t) return line;
    if (section === "TimingPoints") {
      const f = line.split(",");
      const time = Number(f[0]);
      if (Number.isFinite(time) && needsShift) f[0] = String(Math.round(time) + shift);
      return f.join(",");
    }
    if (section === "HitObjects") {
      const f = line.split(",");
      const time = Number(f[2]);
      if (Number.isFinite(time) && needsShift) f[2] = String(Math.round(time) + shift);
      // Payload is field 5. For holds it is "endTime:hs1:hs2:hs3:extra"; for taps
      // "hs1:hs2:hs3:extra". Zero the hitSample values so parseOsu's
      // "hitSample data at N ms dropped" warning never fires.
      if (f[5] !== undefined) {
        const parts = f[5].split(":");
        const isHold = (Number(f[3]) & 128) !== 0;
        let hitSampleStart = 0;
        if (isHold && parts.length > 1) {
          // Shift the hold end time (first element).
          const end = Number(parts[0]);
          if (Number.isFinite(end) && needsShift) parts[0] = String(Math.round(end) + shift);
          hitSampleStart = 1; // hitSample values start after endTime
        }
        // Zero out hs1, hs2, hs3 (the first 3 hitSample fields after any endTime).
        for (let i = hitSampleStart; i < hitSampleStart + 3 && i < parts.length; i++) {
          parts[i] = "0";
        }
        f[5] = parts.join(":");
      }
      return f.join(",");
    }
    return line;
  });
  return { osu: out.join("\n") };
}

// The Wasm core's default resampler source reads resample-* tables from beside its own
// module (node_modules) — unreachable under the prod CSP. Point it at the resampler
// files staged in /ensomi/ (copied by scripts/copy-ensomi-wasm.mjs).
//
// IMPORTANT: this must be an ABSOLUTE URL — the `defaultRuntimeSource` fallback inside
// @ensomi/runtime calls `new URL('../resampler/', import.meta.url)` which throws
// "Invalid base URL" inside a bundled Worker context. Providing an absolute URL here
// short-circuits that code path entirely.
const resamplerBase = new URL(RESAMPLER_DIR, self.location.href).toString();
const resamplerSource = (name: string) =>
  fetch(resamplerBase + encodeURIComponent(name)).then((r) => {
    if (!r.ok) throw new Error(`resampler file missing: ${name} (${r.status})`);
    return r.arrayBuffer().then((b) => new Uint8Array(b));
  });

// The model files, fetched ONCE and SHA-256-verified against the manifest
// (M6) BEFORE loadModels. modelSource then only ever serves VERIFIED bytes.
const modelBase = new URL(MODEL_BASE, self.location.href).toString();
const manifestUrl = modelBase + "ensomi-package.json";
// Absolute URL seam so the verify pass can fetch every file with the same
// base the loadModels source closure uses.
const fetchResponse = (url: string): Promise<Response> => fetch(url);
let verifiedPromise: Promise<import("./ensomi-verify.js").VerifiedBundle> | null = null;
function getVerifiedBundle() {
  verifiedPromise ??= verifyModelBundle({ manifestUrl, fetchFile: fetchResponse } satisfies ModelBundle);
  return verifiedPromise;
}
const modelSource = (path: string) =>
  getVerifiedBundle().then((bundle) => {
    const entry = bundle.files.find((f) => f.path === path);
    if (entry === undefined) {
      const err = new Error(`Missing model file: ${path}`) as Error & { code?: string };
      err.code = "ENOENT";
      throw err;
    }
    return entry.bytes;
  });

let models: Awaited<ReturnType<typeof loadModels>> | null = null;

// Pre-load the app's onnxruntime-web and point it at /ort/.
let ortModule: any = null;
async function getOrt() {
  if (!ortModule) {
    ortModule = await import("onnxruntime-web");
    (ortModule.env as { wasm: Record<string, unknown> }).wasm.wasmPaths = "/ort/";
  }
  return ortModule;
}

// Fetch the Wasm core as bytes so the worker's bundler doesn't try to relocate it
// (the default URL resolution would break under prod CSP).
let corePromise: Promise<BufferSource> | null = null;
function getCore() {
  corePromise ??= fetch(CORE_WASM)
    .then((r) => {
      if (!r.ok) throw new Error(`Wasm core fetch failed: ${CORE_WASM} (${r.status})`);
      return r.arrayBuffer();
    })
    .then((b) => new Uint8Array(b));
  return corePromise;
}

async function getModels() {
  if (!models) {
    // Pass modelSource (a custom fetch function) instead of a string URL.
    // This avoids the `new URL('../resampler/', import.meta.url)` path that
    // fails inside a bundled Worker context where import.meta.url is not
    // a valid base for relative URL construction.
    //
    // The `wasm` option sets ORT's `env.wasm` flags BEFORE sessions are created.
    // We pass `wasmPaths` here so ORT knows where to find its wasm files —
    // the getOrt() approach of mutating env after import doesn't work because
    // the env is captured at import time, not at session creation time.
    const ort = await getOrt();
    const wasmOpts = {
      wasmPaths: "/ort/",
      wasmProxy: false,
    };
    models = await loadModels(modelSource, {
      core: await getCore(),
      runtimeSource: resamplerSource,
      backend: "wasm",
      ort,
      wasm: wasmOpts,
    });
  }
  return models;
}

self.addEventListener("message", async (e: MessageEvent<GenerateRequest>) => {
  const msg = e.data;
  if (msg.kind !== "generate") return;
  try {
    // Use getModels() which passes modelSource (a custom fetch function) to
    // loadModels, avoiding the `new URL('../resampler/', import.meta.url)` path
    // that fails inside a bundled Worker context.
    const m = await getModels();
    // The page pre-decodes the audio on the main thread with @ensomi/runtime's decodeAudio
    // (WebAudio — handles Opus/MP3 the worker's Wasm decoder can't) and sends the Mel/
    // BeatThis streams. generateChart takes that PCM and runs the full pipeline:
    // BeatThis ONNX → rows model → R2 arrangement → .osu/.osz output.
    const result = await generateChart(
      m,
      msg.pcm,
      msg.sampleRate,
      {
        star: msg.star,
        seed: msg.seed,
        title: msg.title ?? "Ensomi R2 Test",
        artist: msg.artist ?? "Test",
      },
      {
        // Embed the uploaded audio in the .osz so it opens directly in osu!.
        audio: { name: "audio", bytes: new Uint8Array(msg.audioBytes) },
      },
    );
    // @ensomi/runtime's exportOsz embeds a provenance comment inside [TimingPoints]
    // ("// ensomi-runtime 0.4.0 seed=N ..."). The import page's osu parser treats every
    // [TimingPoints] line as a timing row, so that comment trips "time=... must be an
    // integer". Also, ensomi emits a negative lead-in timing point (-529ms here) while
    // the app's beatmap schema requires timing t >= 0. So: (1) drop // comment lines,
    // (2) shift the whole timeline so the minimum time (timing points + note heads +
    // hold ends) is 0, keeping relative positions intact. Rebuild both the .osu string
    // and the .osz zip so the imported chart parses cleanly.
    const { osu: cleanOsu } = shiftTimeline(result.osu);
    const receiptText = result.receipt.receipt_json;
    const audioBytes = new Uint8Array(msg.audioBytes);
    // Rebuild the .osz with the cleaned .osu (same shape as @ensomi/runtime's exportOsz:
    // generated.osu + embedded audio + receipt.json). Audio is stored uncompressed.
    const osz = zipSync(
      {
        "generated.osu": strToU8(cleanOsu),
        "audio.bin": [audioBytes, { level: 0 }],
        "receipt.json": strToU8(receiptText + "\n"),
      },
      { level: 6 },
    );
    const res: GenerateResult = {
      ok: true,
      chart: result.chart,
      osu: cleanOsu,
      osz,
      receipt: result.receipt,
    };
    // Transfer the osz buffer when present — the page owns it after postMessage.
    // Worker's postMessage uses the 2-arg form: (message, transfer) — NOT the 3-arg
    // window.postMessage form (message, targetOrigin, transfer).
    const transfer: ArrayBuffer[] = res.osz ? [res.osz.buffer as ArrayBuffer] : [];
    const g = self as unknown as { postMessage(msg: unknown, transfer?: ArrayBuffer[]): void };
    g.postMessage(res, transfer);
  } catch (err) {
    self.postMessage({
      ok: false,
      error: err instanceof Error ? `${err.message}\n${err.stack}` : String(err),
    });
  }
});
