# Ensomi R2 Acceptance Gate (T30, W7) — Evidence

Date: 2026-12-10. Operator freeze: evidence gitignored, no commits.

## Gate form

| Gate | Status |
|------|--------|
| PASS_FULL (recorded-draw conformance vs Python reference) | **RECORDED — cited, not re-run** (see Conformance below) |
| **PASS_RECEIPT_VALIDATED** (static receipt/.osu + parser round-trip) | **PASS** — the ceiling this box reaches |
| PASS_RECEIPT_ONLY (standalone fallback) | superseded by VALIDATED pass |
| Live-model generation gate | **NOT_RUN** — models present, AUDIO FIXTURE ABSENT (D41/D43 ceiling note) |
| Step 10 duration sidecar | **NOT_RUN / absent** — receipt has no `durationSeconds` / `audioSha256` fields |
| Step 9 `/ensomi` demo (Playwright MCP) | **PENDING-CONTROLLER** — MCP tools absent from seat post-resume (CONNECT_TIMEOUT) |

## Which deterministic fields passed (brief Step 5 golden table vs fixture)

All 14 golden fields verified against `apps/web/public/ensomi-r2/examples/hesitation-snow/receipt.json`
and pinned by `generate-ensomi-fixture.test.ts` (15/15):

star **2.5** · band **2** · seed **0** · r2_seed **954** · setting **"P1"** ·
rows.K **897** · r2.kappa **[3,3,3]** · controls.ln.achieved_held_share
**0.0033444816053511705** · mask_firings_total **{reattack 459, quad 897, jack 19}** ·
export **{head_rows_equal true, replay_finalized true, objects 1214}**.

**Seed semantics (documented per brief):** `seed = 0` is the RUNTIME request seed;
`r2_seed = 954` is a Python-reference receipt field; passing 954 as the runtime seed does
NOT recreate the Python reference chart.

## Receipt numbers vs golden table

One-to-one match on every field (table above). The `.osu`'s object count (1214 parsed
from text) independently matches `export.objects`. Parse produced zero fatal rejections
and zero warnings.

## Lane histogram

Source `.osu` → after full round-trip (parseOsu → candidateFromParsed →
canonicalizeGeneratedChart), histogram matches source exactly:

```
lane 0: 310    lane 1: 307    lane 2: 311    lane 3: 286    total 1214
composition: 1207 taps + 7 holds
holds: [2,44533,223] [1,125422,556] [2,125422,445] [3,126311,445]
       [2,139200,444] [3,143200,889] [3,147644,445]   (lane, t, durationMs)
timing: single point t=978, bpm=135, meter=4
metadata retained: "Hesitation Snow -version 2024- (Cut Ver.)" / fripSide / Ensomi / "Ensomi P1 s0"
candidate durationMs (derived): 153868
```

## Star / seed / setting used (fixture as published)

star **2.5**, seed **0** (runtime request seed), setting **"P1"**. Model revision
**r2-1.0.1** (pin from `public/ensomi-r2/README.md`). Runtime **@ensomi/runtime@0.4.0**.
Input audio SHA-256: **ABSENT** (no audio file under `public/ensomi-r2`; the receipt
names `audio.ogg` but the file was never shipped). Fixture identities:
`receipt.json` sha256 `1988a4cb16bc68880f5dd1278f73aeb2144a5de3b5595b4b1e1cfa498c80f4f0`,
`generated.osu` sha256 `c5138bafe7bc13d4cb74688f83d2908fd96c77a7713a1853da2602a7493a08c6`.

## Star-sensitivity pair

**Not run.** A star-sensitivity pair (same audio, two star settings) needs the live
generation gate, which is NOT_RUN for want of an audio fixture (see below).

## Conformance (PASS_FULL evidence — RECORDED, not a live claim)

- Bundle: `runtime/conformance/generate/wasm-parity.json` — hesitation-snow ALL stages
  passed (stage1–5 + prng: mulberry32-u53-v1, seed 0). stage3 heads 897 = recorded 897;
  stage4 draws_consumed 2172 = recorded 2172, prior_max_error 0; stage5
  `hitobjects_identical=true`, `objects=1214`, `timing_points=1`,
  `timing_max_abs_ms=0`, `rest_identical=true`, `osu_identical_except_generator=true`,
  `osz_bytes=5891`. Backend onnxruntime-web 1.23.2 wasm (threads 1).
- Harness **named** per plan: `runtime/js/checks/replay.mjs` —
  `node js/checks/replay.mjs --model-dir <ensomi-r2> --reference <runtime-ref> --assets <resampler> --core <wasm> --out <report.json>`
  (usage in `runtime/conformance/generate/README.md`).
- **No fresh live run was performed and none is claimed.** Live re-run prereqs re-verified
  2026-12-10: `ensomi-model/` has NO `artifacts/` (runtime-ref ABSENT) and no ensomi wasm
  core build exists outside node_modules. `runtime/assets/resampler` IS present;
  `--model-dir` would be `apps/web/public/ensomi-r2`. Two of four prereqs missing ⇒ live
  replay impossible on this box; the recorded JSON is the conformance evidence.

## Models-present / models-absent run instructions (CI ceiling noted, D41/D43)

- **Any box (models present or absent):** `npx vitest run src/app/import` — the unit
  suites (fixture gate, adapter/FakeWorker, Q10, parser, structural invariants) read text
  files and need NO models (Step 7 split).
- **Models present + audio fixture added:** drop an audio file at
  `apps/web/public/ensomi-r2/examples/hesitation-snow/audio.ogg`, run the dev server, and
  the live generation gate becomes runnable (upload through `/import` or the `/ensomi`
  demo). With audio absent the live gate records NOT_RUN — it never invents a pass.
- **CI ceiling (D41/D43):** hardware/asset ceilings are mitigated to the deepest reachable
  point (static VALIDATED gate + recorded-conformance citation) and RECORDED as
  mitigated/ceiling/unblocks-on. Gates never widened green. Unblocks-on: audio fixture
  (live generation gate); ensomi-model `artifacts/` + wasm core build (live replay).

## Step 8 hold fixture — how satisfied

No synthesis: `generated.osu` natively contains the case. Hold lane 2 span
[139200..139644]; separate-lane taps lane 1 @139311 and lane 0 @139533 land INSIDE the
span (none share lane 2). Tests assert the hold survives canonicalization (end>start,
never converted to a tap) and the overlapping taps keep their own lanes/times. The
receipt's near-zero achieved_held_share (0.0033) was misleading — the fixture DOES carry
real hold+tap overlap. Deliberately NOT an invalid same-lane overlay.

## Step 10 duration sidecar — outcome

**NOT_RUN / absent.** `receipt.json` contains no `durationSeconds` and no `audioSha256`
(verified), and no audio exists to decode. Nothing hardcoded (no 30946/324460 literals
anywhere). Where inputs exist the T29 adapter validates durationMs against the source
audio; here there was nothing to validate, recorded honestly.

## Covering tests + commands

`apps/web/src/app/import/generate-ensomi-fixture.test.ts` — 15 tests / 1 file, PASS:

```
npx vitest run src/app/import/generate-ensomi-fixture.test.ts
  Test Files  1 passed (1)
       Tests  15 passed (15)

npx vitest run src/app/import      # all import suites (incl. T29 baseline)
  Test Files  5 passed (5)
       Tests  50 passed (50)

npx tsc --noEmit                   # exit 2: 23 errors, ALL pre-existing in
                                   # src/ui/hud-pixi.ts — out of scope, noted not fixed
```

## Known blockers recorded (not repaired, per coordinator ruling)

- `/ensomi` dev returns 500: `Module not found: Can't resolve '../resampler/'` —
  `@ensomi/runtime@0.4.0` `src/models.js:113` does `new URL('../resampler/', import.meta.url)`
  (relative directory URL, unresolvable as a webpack asset). The uncommitted
  `next.config.ts` `resolve.roots` change cannot fix it (RootsPlugin in
  enhanced-resolve 5.26.0 only serves server-absolute `/...` requests). Pre-existing:
  `/ensomi` untracked (absent at HEAD), last `.next` BUILD_ID 2026-12-05.
- Step 9 demo additionally blocked by Playwright MCP absence on this seat
  (plugin:playwright:playwright CONNECT_TIMEOUT after resume).
