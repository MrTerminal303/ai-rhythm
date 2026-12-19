# T7 + T8 — Pool charts from flux-v1 + pool regen/floor test

**Goal:** extend the bundled pool from 2 → 6 songs. The 4 new CC0 songs are already landed at
`apps/web/public/songs/pool-{ascend,starting-over,lost-utopia,extended}.webm` (T6). T7 generates
4 flux-v1 charts; T8 adds the 4 slots to `gen-pool.ts` + the pool-floor test.

## T7 — flux-v1 charts for the 4 new songs
For each of the 4 webm files, run the flux-v1 generator (the `packages/chartgen` pipeline) to
produce a canonical 4-lane `BeatmapCandidate` → `Beatmap`. Lane seed = SHA-256 of the audio file
(the `computeLaneSeed(audioHash, generationOptions)` in `lane-assign.ts`). Constraints (the §13.4
flux suite): no more than 2 consecutive same-lane taps; holds `d ≥ 250 ms`, no overlapping holds in
one lane; NPS ≤ 7 per rolling 1 s; chord cap 2; determinism (same audio + options → identical chart).
Accept: 6 valid 4-lane charts total (the existing 2 + the new 4), NPS ≤ cap, no hold overlap.
The generated charts go to `apps/web/fixtures/` (or `public/songs/*.osu`/`*.json` per the existing
slot `kind` convention) so `gen-pool.ts` can read them. H5 (chart rating 1–5) is the operator's step
AFTER generation — record the generated files + their NPS/lane-share stats for the rating.

## T8 — pool regen + floor test
1. Extend `packages/beatmap-formats/src/gen-pool.ts` `SLOTS` from 2 → 6: the `id` type widens from
   `"short"|"taps"` to the 6-slot union; the 4 new slots point at the T7-generated chart files + the
   4 new webm `audioName`s (`pool-ascend`, `pool-starting-over`, `pool-lost-utopia`, `pool-extended`).
   The `GeneratedSlot.id` in `pool.generated.ts` widens to match. The DO's `poolSlot`/`findPoolSlot`
   (apps/worker) read the union type — no per-slot `if` (the slot table is data-driven).
2. Run `pnpm --filter @airhythm/beatmap-formats gen:pool` (UPDATE_POOL=1 vitest) to regenerate
   `packages/shared/src/multiplayer/pool.generated.ts`.
3. Add/strengthen the pool-floor test: `POOL.length >= MIN_POOL_SONGS` (MIN = 6) + the deterministic
   random-final (the room's `history` excludes played songs; same final re-served after reconnect).
4. CI verifies the manifest hashes (the existing `contentHash` drift guard in `gen-pool.test.ts`).

## Gates
- `pnpm -r typecheck` clean.
- `pnpm --filter @airhythm/shared test` + `pnpm --filter @airhythm/beatmap-formats test` green
  (the gen-pool drift gate + the new floor test).
- `POOL.length === 6` in the regenerated module.
- No hold overlap / NPS ≤ 7 on the 4 new charts (the flux suite row).

## Do NOT
- Do not touch the D57 renderer layers (T5) or the Supabase workflow files (T3).
- Do not widen the NPS cap or the chord cap (the §13.4 frozen constraints).
- Do not add the 4 new webm files to the startup bundle — they load on demand (the pool gate + §7.6).
