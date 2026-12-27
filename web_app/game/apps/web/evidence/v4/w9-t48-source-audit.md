# W9 T48 — source-level license and asset audit

**Date:** 2026-12-27  
**Status:** SOURCE REVIEW ONLY · NOT RUN · NOT A RELEASE PASS  
**Scope:** Repository documentation, `assets/ASSETS.csv`, web `prebuild`, generated-asset scripts, Settings credits, and the static asset checker.  
**Build artifact:** NONE — no production build was run and no build hash exists.

## Source-of-truth inventory

- `assets/ASSETS.csv` has **1,771 rows** and **55 `ships=y` rows** after the 2026-12-27 reconciliation.
- The prior ledger had 43 `ships=y` rows. Twelve missing manifest entries were added for files already generated/copied by the web prebuild but not represented in the ledger: two ONNX Runtime JSEP files and ten Ensomi runtime/resampler files.
- The 55 rows are grouped as: 21 `owned`, 13 `CC0`, 10 `Apache-2.0`, 7 `OFL`, and 4 `MIT`.
- A path inspection finds 39 of the 55 shipped files present in the source workspace. The other 16 are intentional prebuild artifacts and are absent until their generators/copy steps run. That is not a build result.

## Build-generated files now covered

| Source/prebuild step | Expected output | Ledger disposition |
|---|---|---|
| `gen-audio-fixture.mjs` | `public/audio/click-track.wav` | Existing `owned` row retained |
| `copy-ort-wasm.mjs` | Base SIMD `.mjs` + `.wasm`, and JSEP `.mjs` + `.wasm` | Existing two MIT rows retained; two missing MIT rows added |
| `copy-ensomi-wasm.mjs` | `ensomi_generate_wasm_bg.wasm` plus nine 44.1/48/96 kHz resampler tables | Ten new `Apache-2.0` rows added; bundled Symphonia MPL-2.0 component is separately named in `LICENSES.md` |
| `copy-spike-benchmark.mjs` (new prebuild step) | `public/spike/long.webm`, copied from committed `public/songs/long.webm` | Existing shipped row updated to identify the actual deterministic copy step |

The new copy step is wired into `apps/web/package.json` `prebuild`, so `/spike` no longer relies on an undocumented manual copy. The asset-checker's SPDX allow-list now includes `Apache-2.0` and `MPL-2.0` in addition to its existing entries.

## License/credits reconciliation

- Renderer atlas sources: Kenney UI Pack, Particle Pack and Pattern Pack sources, CC0. The exact selected atlas inputs remain in `docs/ASSET_MANIFEST.json`; a courtesy credit is now present in Settings.
- Music: four bundled OpenGameArt tracks are CC0. They are not CC-BY tracks and the project does not claim that no OGA assets exist.
- No Lucide package/import/dependency was found in the workspace source or package manifests; no Lucide ISC credit is claimed.
- No OGA or Light-Masks visual artwork is identified in the shipped atlas source manifest. This is distinct from the bundled OGA audio.
- Space Grotesk and IBM Plex Mono each have shipped OFL 1.1 notices.
- Runtime package/component licensing is recorded in `LICENSES.md`; the generated Ensomi public files are now separately listed in the asset ledger.

## Source defects corrected

1. The `/spike` route fetches `/spike/long.webm`, but no script in the existing `prebuild` copied that file from `public/songs/long.webm`. Added `scripts/copy-spike-benchmark.mjs` and wired it into `prebuild`.
2. The asset ledger omitted the two JSEP ONNX Runtime files that `copy-ort-wasm.mjs` already copies.
3. The asset ledger omitted all ten files copied by `copy-ensomi-wasm.mjs`.
4. The asset checker did not accept the Apache-2.0 runtime artifact license, and did not list MPL-2.0 among recognized shipped component licenses.
5. `SECURITY_OPERATIONS.md` previously cited `supabase/migrations/...` as though the migration were under `web_app/game`; corrected it to the actual workspace-relative `../supabase/migrations/...` path.

## Operator verification still required

- Run the web production build so the 16 ignored assets are generated from the pinned packages and committed source fixture.
- Run `pnpm check:assets` after the build and confirm all 55 `ships=y` paths are present and licensed.
- Inspect the actual production output and record its build ID/hash + commit SHA.
- Confirm the generated Ensomi runtime's distributed third-party notices/source obligations from the exact installed `@ensomi/runtime@0.4.0` package; this workspace-only audit did not have `node_modules` and does not claim to have inspected package contents.
- Re-run the asset/credits audit if T50 changes assets, credits, build inclusion or asset-generation code.

No package install, build, asset-check command, unit test, browser test or visual verification was run for this audit. T48 remains **OPEN / NOT RUN** until the operator performs the build-bound verification above.
