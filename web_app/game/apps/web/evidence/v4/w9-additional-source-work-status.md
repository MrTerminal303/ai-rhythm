# W9 additional source-work status — 2026-12-27

**Working mode:** inspect docs/source and make bounded implementation/documentation changes without installing packages. The operator runs all verification. No test, typecheck, build, browser, screenshot, performance, deployment or production command was run for this work.

## Source work completed in this continuation

### T39 — S0 navigation

- Added a Playwright navigation regression spec for all five landing actions: solo play, duel, library, import, settings.
- It checks menu activation, destination readiness, direct navigation, refresh, browser back and forward.
- The spec is authored only. Selector/behavior acceptance remains NOT RUN by the operator.

### Mobile product thread / library

- Rendered the existing `MobileLibrary` DOM component on `/library`, rather than leaving the component unreachable.
- Loaded IndexedDB chart metadata independently of Pixi initialization, so a WebGL initialization failure does not prevent the mobile list from rendering.
- The desktop Pixi library still awaits the same chart metadata promise.
- Mobile e2e, touch, layout, and actual-device tests remain NOT RUN.

### T41 — Settings

- Removed a duplicate `keyIndicators` setting control.
- Added a real gesture-triggered synthesized hit-sound preview using the current master/SFX mix, with unsupported-browser and playback-error handling.
- Clarified that visual offset changes appearance only and Reduce Motion suppresses decorative motion without changing judgement/scoring or gameplay restrictions.
- Added credits for CC0 OGA music, Kenney CC0 atlas assets, OFL typefaces, and relevant runtime/generator components, linked to the repository notice files.
- Added source-level settings regression assertions. NOT RUN.

### T44 — accessibility source honesty

- Selected WCAG 2.2 SC 2.3.1 Level A as the W9 minimum criterion and recorded it in the plan/evidence.
- Source audit lists the visible DOM/game effects and candidate red-flash effects, and explicitly separates source-derived cycle estimates from WCAG measurements.
- Replaced tautological visual assertions with explicit skipped measurements; enumerated 220 possible three-skill combinations, all unmeasured.
- No pixel/luminance/area test or keyboard/browser check was performed. T44 is OPEN.

### T48 — shipped asset/credits manifest

- Corrected the source ledger from 43 existing shipped rows to 55 after adding 12 generated/copied files missing from `ASSETS.csv`.
- Added the missing `/spike/long.webm` prebuild copy step.
- Added ORT JSEP and Ensomi runtime/resampler artifact rows and SPDX allowlist entries.
- Reconciled credits against source asset provenance and current licenses.
- Recorded the 16 generated assets as build-only, not present in the repository before prebuild.
- No production build or `check:assets` execution was performed. T48 is OPEN.

### T51 documentation / source-level security review

- Corrected the Supabase migration path in `SECURITY_OPERATIONS.md` and clarified that the SQL migration does not manage `storage.objects` RLS policies.
- Expanded `DEPLOYMENT.md` with account-level edge rate-limit prerequisites, Worker URL/alias inventory, live pool-BO3 smoke distinction, deployed headers verification and rollback's private/capped bucket invariant.
- Added a repository-only security audit covering missing application-level IP limits, explicit Wrangler URL flags, absence of a custom-domain route in source, bucket/RLS limits and live-only verification items.
- No cloud account was accessed. T51 is OPEN.

## Important outstanding source implementation blockers

1. **T42/T18 is not implemented.** The shared protocol still accepts a client-provided `skillId` and p1/p2 player slot. Worker `handleCast()` resolves the client-supplied skill directly; there is no persistent match-bound three-skill loadout. `/select` still redirects to `/library`, the player has no real cast-frame sender, and the HUD cost ticks remain hard-coded to four legacy skills. This is a gameplay-authority defect and release blocker, not just a missing screen. `w9-t42-loadout-protocol-gap.md` records the complete source findings and target contract. No partial protocol migration was attempted because that would break existing clients/tests without closing the server-authority hole.
2. **Uploaded/imported multiplayer selection is incomplete.** The existing picker can prepare some source combinations, but readiness and activation remain pool-centric; the worker's snapshot currently serializes `selection: null`. `w9-upload-audio-activation-gap.md` records the incomplete four-variant activation and reconnect path. This must be resolved before claiming the full T40 multiplayer selection contract.
3. **Rate limiting is not implemented in Worker application source.** It must be configured and verified at Cloudflare edge/account level before public exposure. Exact values must be approved against actual plan capability; this report does not guess values.
4. **T43 H9 human play, T45 visual capture, T46 qualified GPU measurement, T47 test matrix, T51 cloud deployment/security/rollback and T52 tag/sign-off remain operator-owned.** T50 depends on actual T43/T45/T47 findings.

## Test ownership and status

All automated regression tests mentioned above are **NOT RUN**. No packages were installed and no test/build/typecheck command was executed. The operator runs every test and returns output for a bounded source fix pass.
