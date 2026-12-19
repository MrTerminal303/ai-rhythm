# T6 — Pool songs + licenses (H3)

**Date:** 2026-11-24. **Branch:** web_app. **Operator:** H3 via web-search MCP (delegated).

## The 4 new pool songs (all CC0, measured durations)

| Slot id | Track | BPM | Duration (measured) | Source (CC0) |
|---|---|---|---|---|
| `pool-ascend` | Ascend | 130 | 3:47 | OGA RGMP-1 (tricksntraps) |
| `pool-starting-over` | Starting Over | 122 | 4:49 | OGA RGMP-1 (tricksntraps) |
| `pool-lost-utopia` | Lost Utopia | 127 | 3:07 | OGA RGMP-1 (tricksntraps) |
| `pool-extended` | Extended | 120 | 3:18 | OGA RGMP-2 (tricksntraps) |

- **License:** CC0 (public domain). No attribution required. Source pages + CC0 text recorded in `evidence/v4/t6-h3-pool-songs.md`.
- **BPM fit:** 120–130 (clear steady beat, readable for a 4-lane pool chart at NPS ≤ 7). The 157–205 BPM tracks from the same packs were excluded (too fast).
- **Durations measured** via `ffprobe` on the actual WAV (E9 rule: never assume). Flying Temple (2:17) was rejected as <3 min; Lost Utopia (3:07) swapped in.

## Landed files
- `apps/web/public/songs/pool-ascend.webm` (2.0 MB, Opus 64 kbps)
- `apps/web/public/songs/pool-starting-over.webm` (2.6 MB)
- `apps/web/public/songs/pool-lost-utopia.webm` (1.8 MB)
- `apps/web/public/songs/pool-extended.webm` (1.6 MB)

The original CC0 WAVs stay in `/tmp/h3-songs/` (`ships=n` source); only the selected Opus outputs ship (`ships=y`).

## Remaining for T6 acceptance
- `LICENSES.md` gains the 4 CC0 rows (source URL + "public domain, CC0").
- `ASSETS.csv` gains `ships=y` rows for the 4 webm + `ships=n` source rows for the WAV.
- T8: add the 4 slots to `gen-pool.ts` (the `id` type widens from `"short"|"taps"` to the 6-slot union) + the pool-floor test asserts `POOL.length >= MIN_POOL_SONGS` (6). T7: flux-v1 charts over the 4 new songs (lane seed = audio SHA-256) + H5 chart rating.

## Evidence
- `evidence/v4/t6-h3-pool-songs.md` (selection + license text + source pages).
- The 4 webm files in `apps/web/public/songs/`.
- `ffprobe` duration measurements (recorded above).
