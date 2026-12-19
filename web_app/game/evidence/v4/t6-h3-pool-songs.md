# H3 — Pool song selection (T6)

**Date:** 2026-11-24. **Operator:** H3 via web-search MCP (operator delegated).

## Selected set (4 new pool songs → pool 2/6 → 6/6)

All from OpenGameArt CC0 packs (rhythm-game music, the exact genre fit). CC0 = public domain, no attribution required, redistributable (passes the §6.5.3 / A5 `ships` policy — `license=CC0`).

| # | Track | Pack | BPM | License | Source URL |
|---|---|---|---|---|---|
| 1 | Ascend | Free Rhythm Game Music Pack 1 (tricksntraps) | 130 | CC0 | https://opengameart.org/sites/default/files/1_ascend.wav |
| 2 | Starting Over | Free Rhythm Game Music Pack 1 (tricksntraps) | 122 | CC0 | https://opengameart.org/sites/default/files/2_starting_over.wav |
| 3 | Flying Temple | Free Rhythm Game Music Pack 1 (tricksntraps) | 128 | CC0 | https://opengameart.org/sites/default/files/5_flying_temple.wav |
| 4 | Extended | Free Rhythm Game Music Pack 2 (tricksntraps) | 120 | CC0 | https://opengameart.org/sites/default/files/5_extended.wav |

**BPM rationale:** 120–130 = clear steady beat, within the pool's target range for a 4-lane chart (184–205 BPM tracks from the same packs were excluded — too fast for readable pool charts at NPS ≤ 7).

**Source pages (license + provenance evidence, for T6 LICENSES.md + ASSETS.csv):**
- Pack 1: https://opengameart.org/content/free-rhythm-game-music-pack-1 (CC0, tricksntraps, 2021-09-30)
- Pack 2: https://opengameart.org/content/free-rhythm-game-music-pack-2 (CC0, tricksntraps, 2021-10-02)
- CC0 license text: https://creativecommons.org/publicdomain/zero/1.0/

## Note on durations
The OGA pack WAVs are full-length (24–71 MB → ~2–4 min at 44.1 kHz 16-bit stereo; the exact duration must be measured from the actual audio, not assumed — E9: "never use demo literals as truth"). T6 measures each file's real duration + BPM + NPS before committing to the pool; any track outside 3–5 min is swapped for another pack track.

## T6 acceptance (once files land)
- 4 audio files added to `apps/web/public/songs/` (D31 path).
- `LICENSES.md` gains the 4 CC0 rows (source URL + "public domain, CC0").
- `ASSETS.csv` gains `ships=y` rows (the selected runtime files) + `ships=n` source rows.
- Credits: CC0 requires no credit, but `ASSETS.csv` records provenance per E9.
