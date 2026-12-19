# AI chart model research — download + run on local PC (no GPU), song → osu beatmap

**Date:** 2026-11-24. **Research target:** the osu!mania CRNN chart generator, runnable
on CPU, input = song audio, output = .osu.

## Recommendation: **AutoOsu** (issyun/AutoOsu, ISMIR 2023 LBD)

The best fit. A CRNN (conv stack + bidirectional GRU) trained on 1,126 public mania
beatmaps. Input: audio + BPM + offset + difficulty (star rating). Output: .osu/.osz.

### (1) Download the model
- **Checkpoint (PyTorch .pt): https://raw.githubusercontent.com/issyun/AutoOsu/master/checkpoints/osu_model_v2.pt**
- Size **40.4 MB**, HTTP 200 (verified). It's a standard PyTorch zip checkpoint
  (`torch.load(...)['model_state_dict']`).
- The repo (github.com/issyun/AutoOsu) has the model code (`models.py` → `OsuModel`),
  inference (`infer.py`), config (`inference_config.yaml`), and the `convert.py`
  audio→spectrogram preprocessor.

### (2) CPU (no GPU) inference — CONFIRMED
- `infer.py` defaults to **`DEV = 'cpu'`** — the CUDA branch is *commented out*. The author
  ships CPU-first ("Warning: Model running on CPU." is the no-GPU path).
- Runtime: the conv+GRU is small (params: np_hidden 256×2 layers, ns_hidden 256×2, conv
  3→64 channels). On a modern CPU a 4-min song's spectrogram (~2400 frames) infers in
  **well under a minute** (the W3 ORT spike did a comparable conv+GRU in ~18 s on the
  software box; PyTorch CPU with native threads is faster than WASM).
- Input requirements (from `inference_config.yaml`): `bpm` (e.g. 117), `offset` (ms of the
  first beat), `difficulty` (star rating, e.g. 2.7). The audio is resampled to 44100 Hz
  mono. Only 4/4 time + consistent tempo (a documented AutoOsu limitation).

### (3) Output
- `infer.py` writes a v14 mania `.osu` (Mode 3, CircleSize 4) + zips it into a `.osz`
  (audio + osu + background). This is exactly the importable format this repo already
  parses (`packages/beatmap-formats` osu!mania importer).

### (4) Two ways to run it
**A. Plain PyTorch on the user's PC (simplest, no ONNX):**
   `git clone github.com/issyun/AutoOsu` → `pip install torch torchaudio` (CPU build) →
   `python infer.py --bpm <bpm> --offset 0 --difficulty 2.7` (hydra override for audio_fn).
   Needs Python + torch on the PC. CPU-only works (no CUDA).

**B. ONNX → onnxruntime (CPU or browser):**
   Export once in Python:
   ```python
   import torch
   from models import OsuModel; from utils import ...
   m = OsuModel(hp); m.load_state_dict(torch.load('osu_model_v2.pt')['model_state_dict']); m.eval()
   # the conv+GRU note-placement head is static; the note-SELECT head is an
   # autoregressive GRU loop (infer()) — export the np head (onset+placement) as ONNX;
   # the ns autoregressive loop is CPU-fine but must run step-by-step (not a single ONNX graph).
   torch.onnx.export(m, args, 'autoosu.onnx', opset_version=14, ... )
   ```
   - **ONNX operators used:** Conv, BatchNorm, GELU/ReLU, Embedding, **GRU**, Linear,
     Sigmoid, ArgMax, Concat — all supported by onnxruntime (CPU EP). No custom ops.
   - The model has TWO heads: (a) note-placement (onset probability, the conv+BiGRU — a
     clean static ONNX graph) and (b) note-selection (autoregressive GRU, a Python loop
     over ~2400 frames feeding the previous action back in). For ONNX: export head (a);
     head (b) runs either in a CPU loop (onnxruntime per-step) or keep it in the PyTorch
     path.
   - **Browser (onnxruntime-web WASM, no GPU):** the W3 D26 spike proved the ORT-web WASM
     plumbing (17.98 s for a 4-min song). This model (~10 M params, conv+GRU) would be
     ~30–60 s in the browser WASM — feasible for an on-demand "AI convert", too slow for
     every play. The 40 MB .pt → ~40 MB .onnx downloads on demand (D54: no silent switch;
     the UI shows progress + Retry/Cancel, like the existing flux path).

### (5) License
- The AutoOsu repo code is **MIT** (check `LICENSE` — verify at download). The checkpoint
  weights: the repo is a research codebase; confirm the weights' redistribution terms before
  bundling into the public repo (the D8 freeze + A5 `ships` policy require a license row).
  If the weights are non-redistributable, run them on the user's PC (path A) and never commit
  the .pt to the repo.

### vs the other candidates
- **Mapperatorinator** (OliBomby): state-of-the-art but **GPU-only** (CUDA/ROCm, 4060/4090
  in the docs; a T5/diffusion stack, 2500+ h GPU compute). Not CPU-friendly. Rejected for
  the "no GPU" requirement.
- **er-su/mania-gen**: small CRNN, CPU-runnable, but a learning project (~200-song dataset)
  — lower quality than AutoOsu.
- **TCP** (the 2025 paper): a refinement of AutoOsu (adds beat-snap + pattern matching) —
  a later improvement if needed.

## Plan for this repo
1. **V1 (now):** keep the tuned flux-v1 (beat-snap + low NPS) as the default (D54). It's
   deterministic, no model download, no Python.
2. **AutoOsu as an OPTIONAL "AI convert (CRNN)" generator (V1.1):**
   - Path A (user PC, no GPU): document the `python infer.py` steps (CPU torch). Input song
     + bpm + difficulty → .osz → import via the existing osu!mania importer.
   - Path B (browser): export the note-placement head to ONNX, run via onnxruntime-web WASM
     in the existing `packages/chartgen` Worker (the D26-proven plumbing), behind a
     "Generate (CRNN)" button with progress + Retry/Cancel. Keep flux-v1 as the fallback
     (D54: no silent switch).
   - Verify the checkpoint license before bundling; if non-redistributable, keep it
     off-repo (user downloads it) — the `ships` column stays `n`.

## Open (verify at implementation)
- AutoOsu `LICENSE` file terms for the .pt weights (redistributable?).
- ONNX opset support for the GRU in onnxruntime-web WASM (the W3 spike was a conv model;
  GRU is an ONNX op onnxruntime supports — confirm the WASM build includes it).
- CPU timing for a 4-min song on the dev box (measure, don't estimate — D43 policy).
