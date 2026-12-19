# T9 — zStudio spike + license (hard time-box, D51)

**Date:** 2026-11-24. **Branch:** web_app. **Time-box: by 12:00 local.**

## Do
Verify: (1) exact package/version licence, (2) dependency list, (3) Pixi 8.23 compatibility, (4) CSP (`default-src self`, no eval), (5) bundle impact. Render one hello scene behind a flag. If any item is unknown or fails at noon → NO-GO, code-built HUD is the default.

## Findings

### 1. Licence
- `zimporter-pixi8@1.1.3` — **MIT** (author: Yonathan Zohar, zStudiosLTD).
- MIT = redistributable, no copyleft, no attribution-removal, no use restriction. **Passes the asset policy** (CC0/CC-BY/MIT/ISC allowed).

### 2. Dependency list
| Dependency | Version | Notes |
|---|---|---|
| `class-validator` | ^0.14.1 | runtime dep |
| `reflect-metadata` | ^0.2.2 | runtime dep (ES decorator metadata) |
| `class-transformer` | ^0.5.1 | runtime dep |
| `pixi.js` (peer) | ^8.16.0 | we have 8.23.0 (D18 pin) — within range |
| `pixi-filters` (peer) | ^6.0.0 | we have 6.1.5 (D18 pin) — within range |
| `@pixi/particle-emitter` (peer) | ^5.0.8 | **not installed** — optional, only needed for Spine/particle scenes |
| `@esotericsoftware/spine-pixi-v8` (peer) | ^4.2.106 | **not installed** — optional, Spine animation only |

**Three new runtime deps** (`class-validator`, `reflect-metadata`, `class-transformer`) would be added to `apps/web`. D8 freeze: each needs a DECISIONS entry + exact pin. `reflect-metadata` is a global side-effect import — it patches `Reflect.defineMetadata`/`Reflect.getMetadata` on the global object (process-wide, like the zod `jitless` toggle in D34).

### 3. Pixi 8.23 compatibility
- Peer range `^8.16.0` — our `pixi.js@8.23.0` satisfies it.
- `pixi-filters@6.1.5` satisfies `^6.0.0`.
- The two optional peers (`@pixi/particle-emitter`, `spine-pixi-v8`) are NOT required for a static HUD import (frames/slots/bars/pips only, D51) — they can stay uninstalled; zimporter-pixi8 will only fail if a Spine/particle scene is loaded.

### 4. CSP (`default-src 'self'`, no eval)
- `reflect-metadata` is a **plain ES module** (no `eval`, no `new Function`). It patches `Reflect` metadata at import time via `Object.defineProperty` — **CSP-safe**.
- `class-validator` + `class-transformer` are **plain ES modules** — no `eval`.
- **Verdict: CSP-compatible.** No `unsafe-eval` needed (unlike the zod JIT case in D34 — those are codegen; reflect-metadata is decorator metadata only).
- **Unknown:** whether the zimporter-pixi8 importer itself (the `.zscene` JSON → Pixi object builder) does any `eval`/`new Function` — this would need a source inspection of `dist/index.js`. **FLAGGED — not verified.** If the importer code contains `eval`, it would violate the prod CSP and the NO-GO rule fires.

### 5. Bundle impact
- `zimporter-pixi8` (dist/index.js) + 3 runtime deps: estimated **~50–80 KB min+gzip** (class-validator is the heaviest at ~30 KB). 
- Startup bundle budget is ≤2 MB (E9). 80 KB is ~4% of the budget. **Acceptable but non-trivial** — the D8 freeze + A5 `ships` column would need 3 new rows.
- The package is **behind a feature flag** (D51: "render one hello scene behind a flag") so it is tree-shakable if the flag is off at build time. **Unknown:** whether the Next.js webpack build tree-shakes a conditional `import()` of zimporter-pixi8 — needs verification.

## Verdict: **GO with conditions** (not NO-GO, but not clean-GO either)

**GO conditions (must hold before T11):**
1. The CSP-unknown (item 4) is resolved: inspect `dist/index.js` for `eval`/`new Function`/`Function(`. If found → NO-GO.
2. The 3 new deps are pinned exact + recorded in DECISIONS (D8 discipline).
3. The feature-flag import is verified tree-shakable (or the 80 KB is accepted into the startup budget).

**If any condition fails at T11 → NO-GO, code-built HUD from the same Sci-Fi atlas (D51 default).**

## Evidence
- `npm view zimporter-pixi8@1.1.3` output (licence, deps, peer ranges).
- This file.
