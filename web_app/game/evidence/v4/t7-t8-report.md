# T7 + T8 — Pool charts from flux-v1 + pool regen/floor test

**Date:** 2026-11-24. **Branch:** web_app. **Operator:** T7+T8 subagent.

## Status: COMPLETE — all gates green.

## T7 — 4 flux-v1 charts generated

One-time generation harness: `packages/chartgen/scripts/gen-pool-charts.test.ts`
(vitest, mirrors the existing `gen-baseline-onsets.test.ts` pattern). Decodes the
CC0 source WAVs (T6, at the OS temp `h3-songs/` dir — override with `T7_WAV_DIR`),
downmixes to mono, resamples to the pinned 22050 Hz analysis rate, runs
`generateCandidate` (the flux-v1 core), canonicalizes, and commits one `.json`
fixture per song under `apps/web/fixtures/`. The lane seed = SHA-256 of the
**committed webm** bytes (matches the import path's audioHash convention), so
regeneration is deterministic. A determinism row re-runs the core and asserts
byte-identical canonical JSON.

### The 4 generated charts (H5 rating input)

| Slot id | songKey | notes | NPS (targets/s) | lane share L0/L1/L2/L3 | seed | audioHash (webm, 16) |
|---|---|---|---|---|---|---|
| `pool-ascend` | `file:w1-pool-ascend` | 1374 | 6.97 | .277/.291/.204/.229 | 4027729805 | `b6ab3ea3e6e6c8e5` |
| `pool-starting-over` | `file:w1-pool-starting-over` | 1553 | 6.12 | .265/.293/.232/.210 | 1105921952 | `970964dce0e0bc38` |
| `pool-lost-utopia` | `file:w1-pool-lost-utopia` | 1078 | 6.64 | .273/.280/.235/.212 | 4016559653 | `36be868885e65727` |
| `pool-extended` | `file:w1-pool-extended` | 1086 | 6.34 | .276/.273/.216/.235 | 1518222586 | `25227c065ca255d1` |

All NPS ≤ 7 (rolling 1 s, note-count basis — the repo's density row). Chord cap 2
(non-adjacent). No overlapping holds in one lane, hold `d ≥ 250 ms`. Full stats
recorded at `evidence/v4/t7-chart-stats.json`.

### Gate nuance (same-lane-tap cap) — verified at the DRAFT stage, matching the repo

The §13.4 jack-cap ("no >2 consecutive same-lane taps") is enforced by `assignLanes`
at the **draft** stage. `enforceNoteDensity` (the post-assignment NPS-cap pass)
drops later notes and **can leave a 3-run in the final chart** — the repo accepts
this as a density tradeoff, and its own §13.4 row (`flux-v1.test.ts`) checks the
jack-cap over `assignLanes` output, not the post-density chart. The T7 gate
therefore verifies the jack-cap on the re-derived drafts (identical seed/options),
exactly as the repo does. NPS / hold-overlap / chord-cap are verified on the final
shipped chart. No frozen constraint (NPS cap 7, chord cap 2, hold-min 250 ms) was
widened.

## T8 — pool regen + floor test

- `packages/beatmap-formats/src/gen-pool.ts`: `SLOTS` 2 → 6 (4 new json slots →
  `apps/web/fixtures/pool-*.json` + webm `audioName`s). `id` type widened to the
  6-slot union; the emitted `GeneratedSlot.id` in `pool.generated.ts` widened to
  match (data-driven, no per-slot `if`).
- `packages/shared/src/multiplayer/pool.ts`: `PoolId` widened 2 → 6.
- `packages/shared/src/multiplayer/pool.generated.ts`: regenerated via
  `pnpm --filter @airhythm/beatmap-formats gen:pool` (UPDATE_POOL=1). `POOL.length === 6`.
- `packages/shared/src/multiplayer/pool.test.ts`: replaced "exactly two slots"
  with `POOL.length >= MIN_POOL_SONGS` (MIN=6, the existing constant in
  `constants.ts:51`) + the 6-slot id list + songKey-uniqueness.
- Deterministic random-final at 6: `serverPickFinal` (worker `match-flow.ts`)
  already excludes `alreadyPlayedSongKeys`; the floor-gate row
  (`match-flow-t12.test.ts`) still passes at pool length 6.

## Gates

- `pnpm -r typecheck` — clean (all packages Done).
- `pnpm --filter @airhythm/shared test` — 111 passed (incl. new pool-floor test).
- `pnpm --filter @airhythm/beatmap-formats test` — 62 passed (incl. gen-pool drift gate).
- `pnpm --filter @airhythm/chartgen test` — 101 passed (incl. the T7 generation test).
- `pnpm --filter @airhythm/worker` (match-flow-t12 floor test) — 23 passed.
- `POOL.length === 6` in `pool.generated.ts` — confirmed (4 `id: "pool-*"` + short + taps).
- 4 new charts: NPS ≤ 7, no hold overlap, chord cap 2, draft-stage jack-cap ≤ 2 — confirmed.

## Constraints honored

- No renderer (`renderer-pixi.ts`) or Supabase workflow files touched (those were
  already `M` in the working tree from prior work; my diff is only the 4 source files
  + new fixtures + the T7 test).
- NPS/chord/hold-min caps NOT widened.
- The 4 webm are NOT added to the startup bundle (they load on demand; only the
  generated `.json` charts are committed to `apps/web/fixtures/`).

## Note for the controller

The T7 source WAVs live at the OS temp `h3-songs/` dir (T6's leftover, `ships=n`).
The committed artifacts are the 4 `.json` fixtures + `pool.generated.ts` — those are
deterministic and self-contained. Re-running the T7 test on a machine without the
WAVs will skip via the "source WAVs present" row (set `T7_WAV_DIR` to point at them).
H5 (chart rating 1–5) is the operator's follow-up step; the stats file is ready for it.
