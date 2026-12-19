# T5 — Renderer architecture + D57 three layers

**Date:** 2026-11-24. **Branch:** web_app.

## Do
(a) ALWAYS: establish D57 three layers (`highwayLayer` / `contactLayer` / `hudLayer`) + filter boundaries.
(b) ONLY if D52 T4 benchmark passes: adopt pooled-Sprite migration.

## Status: (a) PENDING, (b) BLOCKED on T4 D52

### (a) D57 three layers — PENDING
The current `renderer-pixi.ts` has a single `sceneRoot` container with filters `[bloom, rgbSplit, blur, invert, scanline]` on it, plus `lanes` + `notes` child containers. The D57 split requires:
- `highwayLayer` (lanes + notes) — may be filtered by Blur/Flip
- `contactLayer` (hit line, receptors, judgement, early/late) — NEVER filtered
- `hudLayer` (render group; bars, dock, panels) — NEVER filtered
- Filter re-targeting: `blurFilter` + `invertFilter` move from `sceneRoot` to `highwayLayer` only; `bloomFilter` + `rgbSplit` + `scanlineFilter` stay on `sceneRoot` (or move to `hudLayer` as appropriate).
- `renderDual` + `layoutNotesInPane` must place note/receptor Graphics into the correct layer.
- Test: blur/invert never affect contactLayer/hudLayer (pixel-diff region check, E10 row).

This is a 200–400 line refactor of `renderer-pixi.ts` + `renderer-pixi.test.ts`. Not started this session (T2/T3/T4 consumed the available time; the refactor needs a focused pass + test pass).

### (b) Pooled-Sprite migration — BLOCKED on D52
T4 recorded the A/B p95 comparison as ceiling-mitigated (D43, software WebGL). The D52 gate (≥10% p95 gain OR fewer draw calls) is PENDING on a GPU machine. Until D52 is decided, T5(a) builds the three layers with the existing code-drawn notes; the Sprite pooling is the conditional add-on.

## Unblocks-on
- D52 decision (GPU machine measurement).
- A focused T5(a) implementation pass (the layer split + filter re-targeting + test).
