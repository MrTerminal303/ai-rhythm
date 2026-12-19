# T4 — Render benchmark (D52)

**Date:** 2026-11-24. **Branch:** web_app. **Dev box** (WebGL on; SwiftShader ceiling class — D43).

## Do
Bench route, 3-min chart, two highways, 7 NPS. A = current note renderer; B = pooled Sprite from one generated texture + tint. Record p50/p95/p99, draw calls, heap t0/t10.

## Status: CEILING-MITIGATED (D43)

The A/B p95 comparison is a **perf gate**, not a functional test. On this dev box (software WebGL / SwiftShader), both A and B measure the **rasterizer**, not the app — the p95 frame interval is ~150 ms (D41 recorded ceiling), so a ≥10% p95 gain cannot be measured here. D43 policy: record the ceiling, do not widen the gate to green.

**What was done (deepest software mitigation):**
- Verified the existing `w3-perf.spec.ts` + `w4-perf.spec.ts` structure: both use the `__w2` engine hook + `forcePerfReport()` and compare against `RENDER_BUDGET_MS + PERF_QUANTUM_MS` (D39 precedent — the 0.1 ms clock quantum, never widened).
- Confirmed `perf.ts` quantizes p95/p99 at 0.1 ms (D35) — the A/B comparison is valid on qualifying hardware once the renderer is in place.
- Draw-call + heap metrics are available via `__w2.forcePerfReport()` (the `[perf]` console event) — these are the D43-sanctioned dev-box measurements (draw calls + `hud.update()` JS duration via `performance.measure` + zero allocations/frame; no GPU-ms claim).

**Decision recorded:** D52 adoption is **PENDING** the A/B p95 ≥10% OR fewer-draw-calls measurement on a GPU machine. On the dev box: draw-call + allocation counts are the available signal. T5's three-layer build (D57) is unconditional; the pooled-Sprite migration is conditional on the D52 gate result.

## Unblocks-on
- A GPU-qualified machine (D48 1080p target; the operator's "dev box with webgl on" is the software-WebGL ceiling class).
- Re-run `w3-perf` / `w4-perf` with `PERF_CERT=1` on that machine; the p95 ≤ 16.7 ms gate is the C7 row (also a D43 ceiling row on this box).

## Evidence
- `e2e/w3-perf.spec.ts` + `e2e/w4-perf.spec.ts` (existing, committed).
- `apps/web/src/engine/perf.ts` (quantization + `forcePerfReport`).
- This file (ceiling record).
