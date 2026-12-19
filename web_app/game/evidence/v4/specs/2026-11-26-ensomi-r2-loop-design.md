# Ensomi R2 Full Control-Loop Port — Design (Path A)

Date: 2026-11-26. Status: approved for B3 (staged faithful port).

## Intent / why

The `/crnn` Ensomi demo is a **first-pass** that only runs `beatthis` (ONNX) and
peak-picks beats into a broken lane round-robin. Two symptoms, both reported:

1. **Star makes no difference** — 2★ and 3.5★ produce identical notes. Real
   density comes from the **rows model** (`rows_encoder` + per-beat `rows_step`
   ONNX), driven by `star_request(star)` → `log(W_H/s)`. The first-pass never runs
   it, so star is ignored.
2. **Notes land only in lanes 1 & 3** — the first-pass uses a hardcoded
   `lane++`-when-`seed%4==0` sequence. Real lanes come from the **R2 arrange
   loop** (`r2_predict` → sample → `r2_release` → `r2_commit` ONNX) with the
   hand-frame feature construction, playability masks, and the kappa force.

Goal: **port the full faithful R2 loop into the Path-A browser worker** so star
changes density *and* lanes are arranged by the real model, **without importing
AGPL code** — only the MIT package files (`.onnx` graphs, `.bin` arrays,
`runtime.json`, `calibration.json`, `prior.json` as data) plus our own
reimplementation of the documented decode/control logic.

## License boundary (Path A — hard)

- **Allowed (data):** the 30 `.onnx` + `.bin` + `runtime.json` (4.9 MB) +
  `calibration.json` + `prior.json` in `public/ensomi/`. These are MIT-licensed
  package files.
- **Allowed (our code):** a TS reimplementation of the Python decode/control
  semantics in `ensomi_model/{audio_rows/rowsgen.py, system/arrange.py,
  system/controls.py, r2/features.py, r2/sampling.py, export/{r2_graph,
  rows_graph}.py}`. We read the ONNX interface contract from
  `docs/guides/onnx_runtime.md` and `runtime.json`; we do **not** import the
  AGPL `.py` or `@ensomi/runtime`.
- **Not allowed:** importing `ensomi-model` Python, the `@ensomi/runtime` npm
  package, or copying AGPL control code verbatim. Our TS is a clean-room
  re-derivation from the documented interfaces + our own logic.

## Checkpoint simplifications (confirmed in `runtime.json`)

- `r2.config.memory = "none"` → no landmark state tensors; `r2_commit` carries
  only `last`, `rows`, and 8 TCN dilation `buffer_i` ([2,2,128]…[256,2,128]).
- `r2.config.ln_level = ln_length = anchor = theta = "off"` → the `r2_predict`
  `query` is the **base 150 channels only** (60 lane-frame + 90 shared). No
  reader channels. `row_condition` is `[1,68]` FiLM frames (2 kinds × 17, kind
  0 LN-share + kind 1 difficulty) with the LN kind zero under `ln_fraction`.
- `rows.config`: `vocab=8853`, `hidden=256`, `heads=4`, `lags=64`, `key=16`,
  `copy_rests=true`. Figure = 24-bit mask over `POSITIONS` (24, in 48ths of a
  beat). `prev` init = vocab size, `hidden` init = zero, `temperature` scalar.
- `star` → `request` via `rows.record.star_map` (`np.interp(star, star, request)`),
  in `runtime.json`.
- `band = band_of(star)` (2/3/4/5); `q = system.default_q[band]`; `target_r =
  quantile(calibration.difficulty[band].values, q)`; `m =
  difficulty_multiplier(target_r, base_r, calibration.difficulty_fit.by_band[band])`
  clamped to `[domain.lo, min(domain.hi, DIFFICULTY_M_EDGE=1.2)]`.
- `KAPPA = (3,3,3)`; `target = kappa_targets(prior.predict(features, band),
  ln_fraction, m)` = `[held*ln, heads*m, busy_free*ln + quad*min(1,m)]`.
- Playability masks from `calibration.masks[band]`: `reattack_floor_ms`,
  `quad_run_cap`, `gap_tercile_edges_ms`, `jack_run_caps`.
- `R2_SEED = 954`; `r2_seed = 954 + seed`.
- Sampling: rows = single-sample multinomial; R2 = float64 Gumbel-max
  (`argmax(logp − log(−log(U)))`); orientation = fair {0,1} even when no
  releases.

## Golden reference

`public/ensomi/examples/hesitation-snow/{receipt.json, generated.osu}`:
- 897 head rows, 1214 objects, band 2, seed 0, r2_seed 954, kappa [3,3,3].
- `prior.predicted` = {held .0547, heads 1.332, busy_free .0065, quad 0, log_r .2824}.
- `difficulty` = {q .5, target_r 1.367, m_final 1.0116, achieved_r 1.3456}.
- `mask_firings_total` = {reattack 459, quad 897, jack 19}.
Use it to verify each slice: our decode must reproduce the receipt's counts
(heads_per_row ≈ 1.353, held_share ≈ .0033) and a matching object count.

## Slices (B3)

Each slice is a shippable, MCP-testable demo. Verify against `hesitation-snow`
receipt + the 4 pool songs (note count + lane distribution + star sensitivity)
before the next slice.

### Slice 1 — Rows decode (fixes star-difference)
Port `audio_rows/rowsgen.py::decode` to TS:
- rows mel front-end (24000 Hz, n_fft 960, hop 240, 128 mel, power=2, natural
  log, slaney_area norm already baked in the `.bin` filter) — **real FFT** for
  960 (Bluestein / Rader, not the O(n²) naive DFT).
- `star_request(star)` → `request` from `rows.record.star_map`.
- Build `pos_frames` [1,B,24], `beat_frames` [1,B,2], `extra` [1,B,9],
  `valid` [1,B] from the grid (`rows_model` beat grid — re-derived from beatthis
  beat beats + downbeat, or the `grid_fitter` if we wire it).
- `rows_encoder` once → `pos/context/query/key`.
- Per-beat `rows_step`: carried `hidden` [1,1,256], `prev` (init vocab),
  `back_keys` [1,64,4,16], `eq` [1,64,2], `back_ok` [1,64] (copy_rests policy),
  `temperature=1`. Mix generator `logp` + copy heads, apply
  `available_positions` mask + section tilt, sample figure (Gumbel/multinomial,
  seeded), accumulate `head_ms` from `record.vocab[id]` figure masks.
- **Skip R2**: keep the first-pass lane allocator but feed it the rows `head_ms`
  (real density) instead of beatthis peaks. Star now changes density.
- Verify: `hesitation-snow` head_ms count ≈ 897; pool songs' note counts shift
  with the star input.

### Slice 2 — R2 predict/commit (real lanes)
Port `system/arrange.py::arrange` + `export/r2_graph.py::R2Stepper`:
- `r2_predict` per head row: `last` [2,128] (from commit state), `query`
  [1,2,150] via `query_features` (lane_query 4×15 + shared 90), `row_condition`
  [1,68]. → `hands` [1,2,128], `action_logits` [1,625].
- Apply legal support + playability masks (`reattack`/`quad`/`jack` from
  `calibration.masks[band]`) + kappa force over last 64 rows; Gumbel-max sample
  an action (625 → 16 patterns × hand-arrangement); draw orientation {0,1}.
- `r2_commit`: build `history_token` [2,100] via `history_tokens`, carry
  `last`/`rows`/8 `buffer_i`.
- Replace the lane allocator with the R2 sampled heads. Lanes now come from the
  56M model.
- Verify: `hesitation-snow` object count ≈ 1214; lanes distributed across all 4
  (no 1&3-only bias).

### Slice 3 — R2 release + difficulty m (full fidelity)
- `r2_release` per gap-release lane in the orientation's order: `hands`,
  `orientation`, `codes` [1,4], `slot` [1], `lane_features` [1,15],
  `relations` [C,28], `candidates` [C,34], `pair_condition` [C,68] → pick
  `release_scores` argmax for each held lane → LN end times.
- `difficulty_passes`: `q` → `target_r` → `m` → `kappa_targets` → re-run arrange
  at `m` (up to 2 passes, `seed_sd` correction).
- `whole_ms_releases` rounding + the `.osu` export with real timing points from
  the grid (replace the hardcoded 120 BPM).
- Verify: `hesitation-snow` held_share ≈ .0033, mask_firings ≈ {459,897,19}.

## File layout (all Path-A, no new deps)

- `apps/web/src/ensomi/rows-decode.ts` — slice 1 (pure, unit-testable: star_map,
  pos/beat/extra build, rows_step state carry, figure sampling). No ORT.
- `apps/web/src/ensomi/r2-arrange.ts` — slice 2 (pure: query_features,
  playability masks, kappa force, Gumbel, history_token build). No ORT.
- `apps/web/src/ensomi/ensomi.worker.ts` — ORT sessions + the two decode loops +
  slice 3 release; the `ensomi-done` message carries the real `.osu`.
- `apps/web/src/ensomi/ensomi.worker.test.ts` — stub-ORT parity tests against
  the `hesitation-snow` receipt numbers (heads/object counts, lane histogram).
- `apps/web/public/ensomi/` — add `calibration.json` + `prior.json` (data,
  already in the package) to the fetch list; keep the 6 `.onnx` + 22 `.bin` +
  `runtime.json`.

## Non-goals

- No grid-fitter rewrite (slice 1 re-derives the beat grid from beatthis beats
  + downbeat; a full `grid_fitter` port is a later slice only if head_ms is
  off-beat).
- No stream/jack section requests (`--stream/--jack`) — whole-song `q` only.
- No copy path (`CopyBias`) — `copy` is off by default in the release.
- No `ensomi-package.json` / reference-recordings — we run the live graphs, not
  replay recordings.

## What's left to the builder

- Exact `available_positions`, `quiet_rank`, `section tilt` thresholds (in
  `runtime.json::decode_literals.rows` + `rowsgen.py` constants `QUIET_RESTS`,
  `SECTION_GAIN`, `TILT_MAX`, `LABEL_FLOOR`).
- The `rows_encoder` `extra` 9-channel construction (from `beatdata.EXTRA_DIM`).
- Seeded RNG: implement the same variates Python's `torch.multinomial`/Gumbel
  consume (or document a seeded xorshift + Gumbel that reproduces the receipt
  counts within tolerance).
