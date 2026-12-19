# T11 — zStudio static HUD layout reference (D51)

**Date:** 2026-11-24. **Branch:** web_app.

## What was built
A zStudio scene (`duelbeat-hud-static`, landscape 1136×640) with the D57-compatible static
HUD structure:
- `hudLayer` (asset container)
  - `topBar` → `oppName` (text, top-left), `yourName` (text, top-right)
  - `shareBar` (tug-of-war container, top-center)
  - `energyBar` (vertical energy track, inner edge)
  - `skillDock` → `slot1` + `slot1Key` (key badge "1"); slots 2/3 to be added in W2 T25

## Status: layout reference ONLY (D51 default = code-built)
- The zimporter-pixi8 GO-conditions (T9) are **not yet met** (CSP-unknown on `dist/index.js` +
  3 new deps not pinned), so the production HUD is the **code-built Pixi path** (T23–T25 build
  it from the generated Sci-Fi atlas). The zStudio scene is a **layout/coordinate reference**
  for those tasks, not a runtime import.
- No dynamic values, motion, or song-time effects in the scene (D51: zStudio is static-only).
- The CRLF fix to zStudio's `ai-skills/*.md` (23+18 files) was required to get the docs index
  to load; without it `get_zstudio_docs` returned "missing frontmatter" and no skills were
  available.

## Evidence
- zStudio scene `duelbeat-hud-static` (landscape, the structure above).
- `capture_scene` screenshot: top bar (OPPONENT left / YOU right) + skill slot key visible.
- This file.

## Next
- W2 T23 (HUD core Z4–Z6): build the top bar / share bar / energy bar / round pips in Pixi
  from the generated atlas, using this zStudio scene's coordinates as the reference.
- W2 T25 (skill dock + effect panels): add slots 2/3 + the dock state machine (E4), reading
  from the §S registry.
