# CRNN Path B — code path implemented (model export pending)

**Date:** 2026-11-24. **Decision:** D71. **Approved by:** the operator ("B").

## What was built (committed)

| File | Role |
|---|---|
| `packages/chartgen/src/crnn-v1.ts` | Pure inference core: torchaudio-parity 3-scale log-mel (n_fft 1024/2048/4096, hop 441, 80 mels, f_max 11000, power=2→log), 1/48 beat grid (`buildBeatGrid`), the np-head + ns autoregressive loop over injected ONNX bytes (`runCrnnV1`), base-4 action decode (`decodeActions`), §13.4 cap enforcement (chord cap 2, non-adjacent, hold ≥250 ms, no overlapping holds, rolling NPS window), → schema-valid `Beatmap`. `CrnnModels` doubles let the worker (or a test) supply the ORT sessions. |
| `packages/chartgen/src/crnn-v1.test.ts` | 15 unit tests — beat-grid rounding, argmax/tie-break, base-4 decode, every §13.4 cap, the hold floor, the NPS window, `computeCrnnMel` shape, and `runCrnnV1` with stub ORT doubles (abort + full-loop). No WASM, no model bytes. |
| `apps/web/src/crnn/crnn.worker.ts` | The worker wrapper: D24/D26 `onnxruntime-web/wasm` plumbing (`/ort/` same-origin, single-thread + SIMD), 3 ORT sessions (np / ns-step / emb), PCM transfer contract, cancel + progress. |
| `packages/chartgen/src/index.ts` | re-exports the crnn-v1 surface. |

No new registry deps (D8 satisfied): `onnxruntime-web@1.30.0` was already pinned in
`apps/web` (D24). The chartgen package gains no dependency (the ORT types come
from the web app's existing pin via the worker's dynamic import).

## Gates (controller-verified 2026-11-24)

- web `tsc --noEmit` → 0 errors
- chartgen: **116 passed** (101 prior + 15 new)
- shared: **111 passed**
- beatmap-formats: **66 passed**
- worker: **492 passed**

## The AutoOsu model — the three ONNX exports (OPERATOR-SIDE)

The `crnn-v1.ts` module is pure inference over injected model bytes. The bytes
come from the AutoOsu PyTorch checkpoint (`/tmp/autoosu.pt`, 40 MB, staged —
NOT committed; license terms UNVERIFIED → `ASSETS.csv ships=n`). No Python in
the repo, so the export is an operator-side step:

1. **`crnn-np.onnx`** — the note-PLACEMENT head, a static graph
   (`OsuModelNpPred.np_forward`): inputs `specs [1,3,T,80]` (float32, dynamic T),
   `beat_phase [T]` (int64), `beat_num [T]` (int64), `difficulties [1,1]`
   (float32); outputs `np_pred [T]` (sigmoid onset prob) + `np_conv [T,320]`
   (the per-frame conv features the ns loop consumes).
2. **`crnn-ns-step.onnx`** — ONE frame of the autoregressive note-SELECT head
   (a single `ns_gru` step): inputs `conv_outs [320]`, `np_pred_f [1]`,
   `beat_phase [1]` (int64), `beat_num [1]` (int64), `difficulty [1]`,
   `action_emb [32]` (the previous frame's token embedding), `h [2,1,256]`
   (the GRU hidden state); outputs `ns_logit [256]` + `h_out [2,1,256]`.
   The loop runs on the JS side (T steps) — the `infer.py` `for i in range(T)`
   Python loop, re-issued through the exported single-step graph.
3. **`crnn-emb.onnx`** — the `action_emb` table (`nn.Embedding(256, 32)`):
   input `action [1]` (int64) → output `action_emb [32]`.

**Export recipe** (torch, opset 14, CPU):
```python
import torch
from models import OsuModelNpPred  # or a thin wrapper exposing np_forward + one ns step
m = <load OsuModelNpPred from osu_model_v2.pt, .eval(), .to('cpu')>
# np head: torch.onnx.export(np_forward wrapped, (specs, bp, bn, diff), 'crnn-np.onnx',
#                            opset_version=14, dynamic_axes={'specs': {3: 'T'}, ...})
# ns step: export ONE step (frame i) with h as an input/output, opset 14
# emb:    export m.action_emb (or a gather op) → 'crnn-emb.onnx'
```
Key correctness notes for the export (the JS side's contract, mirrored in
`crnn-v1.ts` + `crnn.worker.ts`):
- int64 tensor inputs (`beat_phase`, `beat_num`, `action`) — ORT-web
  materializes int64 as int32; the export's explicit `int64` casts keep the
  graph honest. The JS side posts int32 tensors (`crnn.worker.ts` uses
  `new Tensor("int32", ...)`); the graph casts to int64.
- `np_conv` shape `[T, 320]` = 64 conv channels × 5 output frames
  (stride-2, 4 conv layers over 80 mels → 5 temporal positions).
- `h` / `h_out` shape `[2, 1, 256]` = 2 GRU layers × 1 batch × 256 hidden.
- The ns loop's first-frame `action_emb` = the token-0 (none) embedding.

## Open (operator)

1. Run the export → 3 `.onnx` files (commit or not — license TBD; if the
   checkpoint is non-redistributable, the files stay on the operator's machine
   and the page fetches them from a user-supplied URL).
2. A live CRNN run on the dev box (decode a pool webm at 44100 Hz, post the PCM
   + model bytes to `crnn.worker.ts`) — expected ~30–60 s for a 4-min song in
   ORT-web WASM (the D26 spike was 18 s for a comparable conv+GRU conv model;
   the CRNN's 2×256 GRU is heavier). MEASURE, don't estimate (D43).
3. H5-style rating of a CRNN pool chart (≥3/5 keep, swap if ≤2) — the D54 gate:
   CRNN stays OPTIONAL behind a "Generate (CRNN)" button; flux-v1 remains the
   default (no silent switch).

## Why the two-head split

`AutoOsu/models.py` `OsuModel.infer()` runs the note-placement head (conv +
BiGRU — a clean static graph) ONCE over the whole track, then the note-SELECT
head is an autoregressive GRU loop (`for i in range(specs.shape[2])`) that
feeds the previous action back in — NOT exportable as a single ONNX graph.
Splitting it: the np head is one graph; the ns head is a single-step graph run
T times from JS; the embedding table is a third tiny graph. The loop is ~2400
steps (4-min song @ 10 ms hop) — fine on ORT-web (the step is a small GRU +
2 linears).
