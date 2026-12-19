# H10 — Kenney CC0 pack acquisition (T10)

**Date:** 2026-11-24. **Operator:** H10 via web-search MCP (delegated).

## Packs to download (all Kenney CC0, per D63/E9)

| Pack | Source page | Direct ZIP (verified mirror) | Use |
|---|---|---|---|
| **UI Pack – Sci-Fi** (130×, CC0) | https://kenney.nl/assets/ui-pack-sci-fi | https://opengameart.org/sites/default/files/kenney_ui-pack-scifi.zip (768.5 KB) | V1 frame family (D63) |
| **Particle Pack** (80×, CC0) | https://kenney.nl/assets/particle-pack | kenney.nl all-in-1 bundle (existing `assets/src/particle-pack.zip` already in repo) | hit particles |
| **Pattern Pack 2** (80×, CC0) | https://kenney.nl/assets/pattern-pack | kenney.nl all-in-1 bundle | background pattern |
| **Interface Sounds** (100×, CC0) | https://kenney.nl/assets/interface-sounds | https://kenney.nl/media/pages/assets/interface-sounds/fa43c1dd4d-1677589452/kenney_interface-sounds.zip | menu SFX (E8) |
| **Sci-fi Sounds** (70×, CC0) | https://kenney.nl/assets/sci-fi-sounds | https://kenney.nl/media/pages/assets/sci-fi-sounds/6b296f9ecf-1677589334/kenney_sci-fi-sounds.zip OR https://opengameart.org/sites/default/files/sci-fi_sounds.zip (5.9 MB) | telegraph/cast SFX (E8) |
| **Digital Audio** (60×, CC0) | https://kenney.nl/assets/digital-audio | https://kenney.nl/media/pages/assets/digital-audio/216eac4753-1677590265/kenney_digital-audio.zip | optional digital accent (E8) |

**License:** all CC0 (public domain). No attribution required; `ASSETS.csv` records provenance (E9/A5). `ships=n` for the source ZIPs; `ships=y` for the selected/optimized runtime outputs (T10 picks ≤12 particle frames + ≤8 SFX clips).

## Note on the Kenney download flow
The kenney.nl "Download" button shows a donate interstitial; the actual ZIP is at the `media/pages/...` direct URL (the open-game-sfx-index mirror verified these 2026-09-21). For the two UI/pattern packs, the OGA mirror (`opengameart.org/sites/default/files/kenney_ui-pack-scifi.zip`) is a clean direct download.

## T10 acceptance (once packs land in `assets/src/`)
1. `assets/scripts/bake-frames.mjs` ports the demo's `bakeSpriteAtlas()` chamfered frames → `assets/build/demo-art/` (`license=owned`).
2. Selected Kenney Sci-Fi source frames → contact sheet → ≤12 particle frames chosen.
3. Rasterize 4 Lucide SVGs (white, 96+48 px) → atlas.
4. Build `hud.json/png` atlas (≤400 KB).
5. Audition ≤8 real SFX clips across Interface/Sci-fi/Digital Audio.
6. `ASSETS.csv` rows: `ships=n` source + `ships=y` outputs; Ogg playback check.

## H10 download result (2026-11-24, via curl + OGA/kenney mirrors)
Landed in `assets/src/kenney/`:
- `kenney-ui-sci-fi.zip` (752 KB, 742 PNG/JPG incl. nine-slice frame sets) — OGA mirror, valid ZIP
- `kenney-interface-sounds.zip` (816 KB, 100 OGG) — OGA mirror (kenney_interfaceSounds.zip), valid ZIP
- `kenney-sci-fi-sounds.zip` (5.7 MB, 70 OGG) — OGA mirror, valid ZIP
- Digital Audio — REMOVED (the kenney.nl media URL returned HTML; the pack is optional per E8 "only if it fills a specific missing cue; total ≤8 clips" — the Interface + Sci-fi packs already cover the SFX need)
- Particle Pack — already in the repo at `assets/src/particle-pack.zip` (W2, D19)

All CC0, no attribution required. Source rows added to `ASSETS.csv` (`ships=n`). T10 acceptance: run `bake-frames.mjs`, pick ≤12 particle frames + ≤8 SFX, build the `hud.json/png` atlas (≤400 KB), record `ships=y` output rows.
