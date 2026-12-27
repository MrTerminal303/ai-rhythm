# LICENSES.md

## Generated first-party fixtures — CC0; own work, Q9-safe by construction

The §7 real-song fixtures (`apps/web/public/songs/*`) are **generated in-repo, not
retrieved from any external source**:

| File | Provenance | License |
| --- | --- | --- |
| `apps/web/public/songs/short.webm` | Generated: `apps/web/scripts/gen-audio-fixture.mjs --songs` (seeded 120 BPM PCM) + `encode-songs.mjs` (chromium `<audio>` captureStream → mono Opus MediaRecorder) | owned (CC0) |
| `apps/web/public/songs/medium.webm` | Generated: same as short.webm (seeded 120 BPM PCM) | owned (CC0) |
| `apps/web/public/songs/long.webm` | Generated: same as short.webm (seeded 120 BPM PCM, 240 s) | owned (CC0) |
| `apps/web/public/songs/short.osu` | Generated: `apps/web/scripts/gen-audio-fixture.mjs --songs` (deterministic 4K map, holds documented at t=3000 lane 1) | owned (CC0) |
| `apps/web/public/songs/long.osu` | Generated: `apps/web/scripts/gen-audio-fixture.mjs --songs` (deterministic 4K map) | owned (CC0) |

All notes/kicks/melodies are synthesized from a fixed in-file note table and a
seeded PRNG — no third-party audio, stems, or chart material is involved.
The WAV intermediates (`apps/web/public/songs/*.wav`) are gitignored build
artifacts, regenerated on demand, and carry the same owned/CC0 provenance.

Determinism contract: encoded `.webm` bytes are NOT bit-stable across runs
(MediaRecorder/Opus encoder version differences). `song-fixtures.test.ts` pins
SHA-256 per committed file; regenerating fixtures intentionally updates the pins.

## Bundled pool songs (H3/T6) — CC0; external source, public domain

The four pool songs are real third-party CC0 tracks from OpenGameArt (rhythm-game
music packs). CC0 = public domain, no attribution required, freely redistributable.

| File | Track | Source | License |
| --- | --- | --- | --- |
| `apps/web/public/songs/pool-ascend.webm` | "Ascend" (tricksntraps, OGA Free Rhythm Game Music Pack 1, 130 BPM) | https://opengameart.org/content/free-rhythm-game-music-pack-1 → https://opengameart.org/sites/default/files/1_ascend.wav | CC0 (public domain) |
| `apps/web/public/songs/pool-starting-over.webm` | "Starting Over" (tricksntraps, OGA RGMP-1, 122 BPM) | https://opengameart.org/sites/default/files/2_starting_over.wav | CC0 (public domain) |
| `apps/web/public/songs/pool-lost-utopia.webm` | "Lost Utopia" (tricksntraps, OGA RGMP-1, 127 BPM) | https://opengameart.org/sites/default/files/7_lost_utopia.wav | CC0 (public domain) |
| `apps/web/public/songs/pool-extended.webm` | "Extended" (tricksntraps, OGA Free Rhythm Game Music Pack 2, 120 BPM) | https://opengameart.org/content/free-rhythm-game-music-pack-2 → https://opengameart.org/sites/default/files/5_extended.wav | CC0 (public domain) |

CC0 license text: https://creativecommons.org/publicdomain/zero/1.0/ . The `.webm`
files are Opus re-encodes of the source WAVs (the WAVs are `ships=n` source; the
selected Opus outputs are `ships=y`). Durations measured from the actual audio
(3:07–4:49), per E9.

## Shipped visual atlas — Kenney CC0

The renderer atlas and its selected frames are generated from the Kenney UI Pack,
Particle Pack, and Pattern Pack / Pattern Pack Lines sources recorded in
`assets/ASSETS.csv`. The exact runtime atlas inputs are listed in
`docs/ASSET_MANIFEST.json`; the source packs are retained under `assets/src/`.
These Kenney assets are CC0, so attribution is not a distribution condition;
the Settings credits include a courtesy credit and the source ledger retains
per-file provenance. No Light-Masks artwork or OGA visual artwork is in the
shipped atlas. This does not mean the project contains no OGA assets: the four
CC0 OGA audio tracks above are shipped and separately credited.

## Ensomi R2 generator chain (W7 T31-B / D72) — dependency inventory

| Package / artifact | Relationship | License |
| --- | --- | --- |
| `@ensomi/runtime@0.4.0` | Direct app dependency (`apps/web` + workspace root, pnpm) — the named D8 exception (D72) | Apache-2.0 |
| `fflate@0.8.2` | Dependency of `@ensomi/runtime` | MIT |
| `onnxruntime-web@1.23.2` | Dependency of `@ensomi/runtime` | MIT |
| `onnxruntime-web@1.30.0` | Separate existing CRNN dependency (D71) — coexists with 1.23.2, not deduplicated | MIT |
| Symphonia | Bundled Rust/WASM decoder component inside the `@ensomi/runtime` package (not a pnpm dep) | MPL-2.0 |
| Ensomi R2 ONNX model package | HuggingFace `sed-i/ensomi-r2`, revision `r2-1.0.1` (commit `0dbff5b22cd082d4d45cfe5b50c28b229b61259c`) — operator-provided locally, gitignored except the reviewed golden fixture | MIT manifest |

Model payload verification: `public/ensomi-r2/onnx/ensomi-package.json` manifest
SHA-256 `6e05317427cc24f3d46c0e8dcdd7a44078954437129c60f8797acb80bea6a1fb`
(4,967 bytes incl. final newline; locally verified 2026-12-07 with `sha256sum`,
re-verified 2026-12-17 pre-commit). The app verifies every manifest-listed
model byte against the manifest hash before `loadModels()` consumes it
(`apps/web/src/app/ensomi/ensomi-verify.ts`); the runtime consumes that same
manifest. Transitive license closure of `onnxruntime-web@1.23.2` (both ORT
versions are MIT with their third-party notices recorded in the installed
packages' own LICENSE/NOTICE files): audit method = `pnpm why onnxruntime-web`
tree + the installed packages' LICENSE files; no additional first-party
obligations introduced.


## Shipped typefaces — SIL Open Font License 1.1

The web UI self-hosts unmodified WOFF2 files under `apps/web/public/fonts/`. The
upstream font files and license notices are recorded individually in `assets/ASSETS.csv`.
The production static directory includes the corresponding full OFL 1.1 notices:

| Family | Weights | Copyright / source | License notice |
| --- | --- | --- | --- |
| Space Grotesk | 500, 600, 700 | Copyright 2020 The Space Grotesk Project Authors; https://github.com/google/fonts/tree/main/ofl/spacegrotesk | `apps/web/public/fonts/SpaceGrotesk-OFL.txt` |
| IBM Plex Mono | 600, 700 | Copyright 2017 IBM Corp.; Reserved Font Name “Plex”; https://github.com/google/fonts/tree/main/ofl/ibmplexmono | `apps/web/public/fonts/IBMPlexMono-OFL.txt` |

The notices are shipped alongside the fonts to preserve the upstream copyright notice and
license text in the web distribution. The individual font files are also identified by
their embedded name-table version/copyright metadata.

## Source-only test and model-comparison fixtures

The T30 `hesitation-snow` golden `.osu` + receipt fixture is retained under
`apps/web/fixtures/ensomi-r2/hesitation-snow/`, not in `public/`; the test suite reads it
from disk and production routes do not require it. Its chart metadata names “Hesitation
Snow” by fripSide. The project does not assert that model output is automatically free of
third-party rights; confirm repository redistribution rights or replace the fixture with
a synthetic input before public source distribution. Historical identities remain in
`evidence/v4/ensomi-test-fixtures/README.md`.

Unused W7 comparison outputs and an Ensomi `.osz` archive are retained under
`apps/web/fixtures/model-comparison/`. Static source search found no runtime consumer for
their previous `public/songs/` paths, so they are not included in the production static
asset tree. The four canonical flux-v1 `.osu` maps remain in `public/songs/` and have
first-party provenance rows in `assets/ASSETS.csv`.
