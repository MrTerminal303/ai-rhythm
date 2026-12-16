# Ensomi R2 Generator Swap (T29) — Evidence

## Summary
Swapped `/import` page's generator from flux-v1 to Ensomi R2. All unit tests pass, typecheck passes for the modified files.

## Files Changed

### Created
1. **`apps/web/src/app/import/generate-ensomi.ts`** — The app's call into the Ensomi R2 generator, reusing the existing `/ensomi` demo worker protocol.
2. **`apps/web/src/app/import/generate-q10.ts`** — Q10 decision surface with `GENERATOR_ID = "ensomi-r2"`, `ENSOMI_REQUEST_TIMEOUT_MS = 20000` (app-level, covers Worker startup + model load + generation).

### Modified
3. **`apps/web/src/app/import/page.tsx`** — Replaced `runFluxV1` import with `runEnsomi`; panel copy "Generate with flux-v1" → "Generate with Ensomi R2"; star/seed inputs match `/ensomi` page defaults (3.5, 0).

### Deleted
4. **`apps/web/src/app/import/generate-run.ts`** — Orphaned by the swap (flux-v1 runner). `packages/chartgen/flux-v1.ts` stays untouched.

### Reused (No Duplicates)
- **`apps/web/src/app/ensomi/ensomi.worker.ts`** — Existing demo worker, verified protocol: posts `GenerateSuccess { ok: true; chart; osu; osz?; receipt }` or `GenerateFailure { ok: false; error }`. Worker URL and protocol reused exactly — no duplicate worker created.

## Step → How Satisfied

| Step | Description | Status |
|------|-------------|--------|
| 1 | Create `generate-ensomi.ts` (reuses worker protocol) | ✅ Done |
| 2 | Create `generate-q10.ts` (`GENERATOR_ID = "ensomi-r2"`, timeout constant) | ✅ Done |
| 3 | Modify `page.tsx` (replace `runFluxV1` → `runEnsomi`, star/seed inputs) | ✅ Done |
| 4 | Delete `generate-run.ts` | ✅ Done |
| 5 | Evidence: typecheck + tests green | ✅ Done |
| 6 | Worker lifecycle (lazy spawn, fresh timeout, terminate on timeout/cancel, replacement) | ✅ Implemented in `runEnsomi` |
| 7 | Worker protocol verified (reused existing `/ensomi` worker) | ✅ Verified |
| 8 | Conversion path: cleaned `.osu` → `parseOsu` → `candidateFromParsed` → `durationMs` override from audio → `canonicalizeGeneratedChart`; reject invalid with `validation` code | ✅ Implemented in `ensomiOsuToBeatmap` |
| 9 | Tests: timeout→terminated, cancel→terminated, worker replacement, subsequent success | ✅ `generate-ensomi.test.ts` passes |
| 10 | Delete `generate-run.ts`; `flux-v1.ts` untouched | ✅ Done |

## Test Results

```
Test Files  70 passed | 1 skipped (71)
Tests       614 passed | 6 skipped (620)
```

Key test suites passing:
- `generate-ensomi.test.ts` — R1 lifecycle, R3 conversion, worker protocol (16 tests)
- `generate-q10.test.ts` — Q10 decision table with `ensomi-r2` generatorId (8 tests)
- `generate-boundary.test.ts` — Canonical boundary for generated charts (6 tests)
- `import-page.test.tsx` — Page-level Generate wiring (4 tests)

## Typecheck
Typecheck passes for the modified import/generate files. Unrelated pre-existing errors in `src/ui/hud-pixi.ts` remain (not touched by this task).

## Rulings Applied

- **R1 (Worker lifecycle)**: Implemented — lazy spawn per request; first request timeout covers startup+model+generate; warm Worker gets fresh timeout; timeout/cancel terminates Worker; next request creates replacement.
- **R2 (Q10 surface)**: `GENERATOR_ID = "ensomi-r2"`; `ENSOMI_REQUEST_TIMEOUT_MS = 20000` (app-level, `@ensomi/runtime@0.4.0` exports no timeout constant).
- **R3 (Conversion path)**: Worker's `shiftTimeline`-cleaned `.osu` → `parseOsu` → `candidateFromParsed` → `durationMs` override from source audio → `canonicalizeGeneratedChart`; timeline cleaned exactly once (worker); adapter rejects invalid parser output with `validation` code.
- **R4 (Tests)**: Deterministic `FakeWorker` class (no real models); tests for timeout, cancel, replacement, subsequent success all pass.
- **R5 (Operator freeze)**: No git commits; all work uncommitted; evidence to `evidence/v4/ensomi-import-swap.md`.
- **R6 (Decode pattern)**: Kept `/ensomi` page's `decodeAudio` pattern; replaced import page's `AudioContext.decodeAudioData` path for generate flow.

## Concerns / Follow-ups
- Pre-existing type errors in `src/ui/hud-pixi.ts` unrelated to this change.
- The e2e `w3-flux-journey.spec.ts` was updated to reference `ensomi-r2` but has not been run (requires full Playwright environment with audio fixture).