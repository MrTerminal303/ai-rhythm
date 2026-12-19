# CRNN Converter — Integration Spec (Path B)

**Date:** 2026-11-25. **Status:** demo working (browser + 3 ONNX), not yet wired into the import flow.

## The two sides

**External converter (the "outside" model):**
- AutoOsu CRNN (3 ONNX: `crnn-np.onnx` ~9 MB, `crnn-ns-step.onnx` ~4 MB, `crnn-emb.onnx` ~33 KB)
- Runs via `crnn.worker.ts` (ORT-web/WASM, the D24/D26 plumbing)
- Input: PCM mono @ 44100 Hz + 3 model byte buffers + BPM + difficulty + offset
- Output: `CrnnCandidate` — a schema-valid `Beatmap` (`chart`) + metadata

**Current app (`/import`):**
- `runFluxV1(buffer, { audioHash, timeoutMs, signal, onProgress })` → `BeatmapCandidate`
- `canonicalizeGeneratedChart(candidate.chart)` (fills `tier: "primary"`, validates, re-ids)
- `importChartWithAudio({ chart, audioBytes, audioMeta })` → `{ chartId, audioHash, ... }`
- `GENERATOR_ID = "flux-v1"` (the Q10 decision table hardcodes it; no silent switch, D54)
- `GENERATE_TIMEOUT_MS = FLUX_GENERATION_TIMEOUT_MS` (20 s)

## What the app needs to change

| # | Item | Current | Needed | Where |
|---|---|---|---|---|
| 1 | **Generator ID** | `"flux-v1"` (hardcoded) | accept `"crnn-v1"` as a valid generator; the Q10 `decideGenerateUi` table must not reject it | `generate-q10.ts` `GENERATOR_ID` → a union `"flux-v1" \| "crnn-v1"` (or make it data-driven per run) |
| 2 | **Timeout budget** | `FLUX_GENERATION_TIMEOUT_MS` = 20 s | CRNN on WASM is ~30–60 s for a 4-min song. A 20 s budget is too short. Either raise it to a CRNN-specific value (e.g. 90 s) or make it per-generator | `generate-q10.ts` `GENERATE_TIMEOUT_MS` → per-generator, or a new `CRNN_GENERATION_TIMEOUT_MS` |
| 3 | **Model bytes** | none (flux-v1 needs no model download) | the 3 ONNX files (~13 MB) must be present. Either: (a) commit to `public/crnn-models/` and `fetch` same-origin (CSP-clean), or (b) user-supplied URL (the `/crnn` demo's current path) | `crnn.worker.ts` — the page fetches and posts the bytes; `public/crnn-models/` must exist |
| 4 | **BPM + offset** | the import page has no BPM field; flux-v1 detects it internally | CRNN needs explicit `bpm` + `offsetMs` (its beat grid is BPM-driven). The app must either (a) detect BPM from the audio (a zero-crossing/autocorr pass), (b) read it from the user, or (c) use the flux pool `.osu` TimingPoints for known songs | `crnn.page.tsx` (demo) hardcodes per-song BPM; the real `/import` needs a BPM source |
| 5 | **PCM @ 44100 Hz** | the import path decodes at `AudioContext` rate (usually 44100/48000) and `toAnalysisPcm` resamples to 22050 (flux's rate) | CRNN needs 44100 Hz mono. The app must decode at 44100 (a dedicated `AudioContext({sampleRate:44100})`) or resample to 44100 | the CRNN worker path (the demo's `decodeToAnalysis` does this; the import page's `runGenerate` does NOT) |
| 6 | **Candidate shape** | `BeatmapCandidate` (flux-v1's shape: `chart`, `generatorId`, `generatorVersion`, `audioHash`, `seed`, `targetNps`, `density`, `timingSource`) | `CrnnCandidate` has an extra `crnnActions` field and `timingSource: "imported"` always. The `canonicalizeGeneratedChart` + `importChartWithAudio` path accepts any `Beatmap` (the `chart` field), so the candidate shape is fine — only the `generatorId` string differs | `generate-boundary.ts` (no change), `db.ts` (no change) |
| 7 | **D54 (no silent switch)** | flux-v1 is the ONLY generator; the UI says "Generate with flux-v1" | a second "Generate with CRNN" button (the demo's pattern), or a generator picker. flux-v1 stays the default; CRNN is opt-in | `import/page.tsx` UI + `runFluxV1` → a `runCrnnV1` sibling |

## The call chain (what to wire)

```
/import page (audio picked + CRNN button)
  │  1. decode audio at 44100 Hz (AudioContext({sampleRate:44100}))
  │  2. downmix to mono
  │  3. detect/read BPM + offset (per-song .osu TimingPoints, or user input, or auto-detect)
  │  4. fetch the 3 ONNX bytes (public/crnn-models/ or user URL)
  │  5. run the CRNN worker
  ▼
crnn.worker.ts  (CrnnRequest: pcm, npBytes, nsStepBytes, embBytes, bpm, offsetMs, difficulty, targetNps, audioHash, seed)
  │  6. 3 ORT sessions (np / ns-step / emb)
  │  7. runCrnnV1(models, pcm, opts)  — np head → ns autoregressive loop → base-4 decode → §13.4 caps
  │  8. reply CrnnCandidate (chart: Beatmap, generatorId: "crnn-v1", ...)
  ▼
import/page.tsx
  │  9. canonicalizeGeneratedChart(candidate.chart)
  │ 10. importChartWithAudio({ chart, audioBytes, audioMeta })
  ▼
IDB library  →  /play?libraryChartId=…
```

## Inputs the app provides

| Input | Source | Notes |
|---|---|---|
| `pcm` (mono Float32Array @ 44100 Hz) | decode the picked audio file at 44100 | the demo's `decodeToAnalysis`; the import page must add this path |
| `npBytes` / `nsStepBytes` / `embBytes` (Uint8Array) | `fetch('/crnn-models/crnn-*.onnx')` | ~13 MB total; CSP `connect-src 'self'` OK (same-origin) |
| `bpm` (number) | per-song `.osu` `[TimingPoints]` (the flux pool charts carry it), or user input, or auto-detect | AutoOsu's default 117 is wrong for most songs |
| `offsetMs` (number) | the `.osu` `[TimingPoints]` `offset` field, or 0 | currently hardcoded 0 in the demo |
| `difficulty` (number) | AutoOsu star rating; the demo uses 2.7 | the user can set it |
| `targetNps` (number) | the §13.2 density cap; the demo uses 4.5 (the pool's tuned value) | flux-v1's default is 7 |
| `audioHash` (string) | `sha256Hex(audioBytes)` — the SAME hash `importChartWithAudio` computes | keeps the songKey consistent |
| `seed` (number) | the lane seed (carried for the candidate contract; the CRNN is deterministic, so seed is advisory) | `computeLaneSeed(audioHash, { targetNps, density })` or a fixed value |

## Open decisions

1. **BPM source** — auto-detect (a zero-crossing/autocorr pass on 44.1 kHz mono, ~1 s) vs user-input vs per-song `.osu` lookup. The demo uses per-song lookup; the real import needs auto-detect or a user field.
2. **Model hosting** — commit `public/crnn-models/` (13 MB, CSP-clean, but the checkpoint license is unverified → `ships=n` per D71) vs user-supplied URL. The research doc's position: keep the `.pt` off-repo; the `.onnx` is a derived artifact.
3. **D54 flip** — if CRNN rates ≥3/5 on the pool songs, make it the default (flux-v1 → fallback) and amend D54. The UI gets a "Generate (CRNN)" button alongside "Generate (flux-v1)".
4. **The `/crnn` demo page** — keep as internal (unlink from nav) or delete after the import wiring. The demo is the A/B rating tool; the import button is the production path.
5. **Timeout** — CRNN on WASM is ~30–60 s. The Q10 budget (20 s) must be raised or made per-generator, or the user gets a false `timeout` error.

## Files that exist (committed, untracked per the "no commit" rule)

- `packages/chartgen/src/crnn-v1.ts` — the pure inference core (mel, beat grid, np+ns loop, base-4 decode, §13.4 caps, `CrnnCandidate`)
- `packages/chartgen/src/crnn-v1.test.ts` — 15 unit tests (no WASM, no model bytes)
- `apps/web/src/crnn/crnn.worker.ts` — the ORT-web/WASM worker wrapper (3 sessions, int64 inputs, cancel + progress)
- `apps/web/src/app/crnn/page.tsx` — the `/crnn` demo page (load models, decode 44.1 kHz, run 4 pool songs, download `.osu`)
- `models/autoosu/export_autoosu_onnx.py` — the operator-side export (`.pt` → 3 `.onnx`)
- `apps/web/public/crnn-models/crnn-{np,ns-step,emb}.onnx` — the exported models (~13 MB, NOT committed)
- `airhythm/model_autoosu/AutoOsu/` — the AutoOsu clone (shipped `models.py`)

## What's still broken / to verify

- The CRNN notes are sparse/off-beat on the 4 pool songs (the user reported "groups of notes, each group far from other group"). The mel bank + digit mapping + width fixes are in; the remaining suspect is the **BPM/offset** (the demo uses doubled-flux BPMs + offset 0) and possibly the **spectrogram fidelity** (my torchaudio-mel reimplementation vs the model's exact training feature). The A/B rating (H5-style, ≥3/5 keep) is still open.
- The `/import` page does NOT yet call the CRNN — only the `/crnn` demo does. The wiring above (items 1–7) is the work to make CRNN a first-class generator in the import flow.
