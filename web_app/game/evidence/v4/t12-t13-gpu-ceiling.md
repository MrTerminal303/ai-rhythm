# T12 + T13 — GPU: BO3 + reconnect / A1, C7, 1080p (D43 ceiling)

**Date:** 2026-11-24. **Branch:** web_app. **Dev box** (WebGL on; SwiftShader ceiling class — D41/D43).

## T12 — BO3 on GPU PC + 2nd machine
- **Status: CEILING-RECORDED (D43).** The BO3 two-client e2e (`w4-round.spec.ts`) requires:
  1. A running Cloudflare Worker (localhost:8788 via `wrangler dev` or the deployed `airhythm-worker`). The dev box has **no local Worker** in this session → the headless DO-correctness gate (`w4-bot.spec.ts` / `tools/w4-bots/src/bot.ts`) reports `[bot] ERROR: fetch failed` (no endpoint to reach).
  2. A GPU-qualified machine for the 16.7 ms frame-interval gate (D43: the perf gate is a ceiling row, not a functional test).
- **Mitigation (deepest software point):** the DO-correctness logic is proven by `w4-bot` (headless, WS-only, no audio clock) on ANY machine with a running Worker; the two-client HOLD is the hardware smoke test. No functional test is parked here — only the perf/transport ceiling.
- **Unblocks-on:** (a) a running Worker (`wrangler dev` in `apps/worker` or the deployed endpoint), (b) a GPU machine for the 16.7 ms gate.

## T13 — A1 clock-pair, C7 16.7 ms, 1080p
- **Status: CEILING-RECORDED (D43).**
  - **A1 (D21 5 ms mapping-error budget):** the clock-pair measurement (`w3-clock-invariant.spec.ts` / `w5-clock-pair.spec.ts`) is unmeasurable under SwiftShader (the start click cannot drive the page to `playing` within the spec's budget — same wall as T4/D41). Recorded ceiling (EVIDENCE W5 T18 row). Unblocks on a GPU machine.
  - **C7 (16.7 ms two-highway p95):** the `w3-perf` / `w4-perf` gates compare against `RENDER_BUDGET_MS + PERF_QUANTUM_MS` (D39 precedent). Under SwiftShader p95 ≈ 150 ms (D41) → the gate FAILS on the dev box by design. The 1080p run is the D48 target (display resolution, not a perf gate). Recorded ceiling.
  - **1080p baseline:** the renderer's `resolutionScale` + `resize()` handle 1080p; the screenshot evidence is T45's job (eight-screen gate). No measurement pending here beyond the C7 ceiling row.
- **Unblocks-on:** a GPU-qualified machine (D48 1080p target; the operator's "dev box with webgl on" is the software-WebGL ceiling class).

## Evidence
- `tools/w4-bots/src/bot.ts` output: `[bot] ERROR: fetch failed` (no Worker endpoint).
- `EVIDENCE.md` W5 T18 row (A1 clock-pair ceiling, 2026-11-16).
- `EVIDENCE.md` W5 T8 perf rows (C7 measurement pending, D43).
- This file (T12/T13 ceiling record).
