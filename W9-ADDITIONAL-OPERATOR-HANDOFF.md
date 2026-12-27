# AIRhythm W9 — additional source-work overlay handoff

Date: 2026-12-27

## Apply

This ZIP is an **add-on overlay**, not a complete project archive and not a replacement for the earlier T34/T37/T38 implementation overlay. Extract it into the root of the same Git-backed AIRhythm repository (the directory containing `.git/`). Preserve your current uncommitted files; do not use a clean/reset/checkout operation to apply it.

The overlay includes source files, the latest W9 plan revision, runbook changes, and evidence/status notes. It does not include `node_modules`, package caches, the real Ensomi model bundle, secrets, or any live-service state.

## Work included

- T39: landing route/navigation regression spec for all five menu actions, direct navigation, refresh, back and forward.
- Mobile library: render the existing mobile DOM library on `/library`; load IndexedDB independently of Pixi initialization.
- T41/settings: de-duplicate Key Indicators; implement a gesture-triggered hit-sound preview; clarify visual offset and Reduce Motion semantics; add credits/licence information and regression assertions.
- T44: select WCAG 2.2 SC 2.3.1 Level A as the W9 minimum; preserve honest skipped/unmeasured visual checks and the 220-combination measurement inventory.
- T48: reconcile shipped-asset entries for prebuild-generated files, add the `/spike/long.webm` copy step, and align credits/licence records. The ledger is source-prepared, not build-verified.
- T51 docs: clarify missing Worker IP limits, edge rule/alias requirements, private bucket/RLS verification, live BO3 smoke and rollback storage invariant.
- Security source audit and a task status report that identify non-repository gates and known implementation gaps.

## Operator-run verification

Run from `web_app/game`, using the pinned pnpm version `12.8.1`. Do not count a skipped required test as a pass.

1. `pnpm typecheck`
2. `pnpm test`
3. Run the W9 targeted sequential Chromium invocation and per-test status recording exactly as specified in `docs/superpowers/plans/2026-12-26-web-app-week-9-design.md` (row 3 excludes `w8-two-bots.spec.ts`). The new `w9-landing-navigation.spec.ts` must be discovered and pass; W9 full-flow must not silently skip.
4. `pnpm --filter @airhythm/web run e2e:bots` — sole canonical run of `w8-two-bots.spec.ts`.
5. `pnpm --filter @airhythm/web run e2e:mobile` — `w10-mobile-ui.spec.ts`.
6. Install the pinned real Ensomi R2 model bundle from its approved source, then run the `w9-full-flow.spec.ts` Chromium test as stated in the earlier W9 implementation handoff.
7. Run `pnpm --filter @airhythm/web build`, then `pnpm check:assets`. The asset check must happen after prebuild materializes the 16 generated files. Preserve the build output hash/identifier and tested commit SHA for T48 evidence.
8. Complete the interactive browser/MCP, keyboard, visual 8×3 screenshots, human H9, performance, deployment, and live security checks in the W9 plan. Automated browser tests do not replace these separate evidence requirements.

## Known blockers not fixed by this overlay

- **T42/T18 authoritative skill loadout remains unimplemented.** The client can still provide `skillId` to the cast protocol; there is no persistent match-bound three-skill loadout or 1/2/3 skill-slot resolver. `/select` redirects to `/library`, no in-game cast sender exists, and HUD cost ticks remain hard-coded to four legacy skills. See `apps/web/evidence/v4/w9-t42-loadout-protocol-gap.md`.
- **Uploaded/imported multiplayer selections remain incomplete.** Readiness and activation still follow the bundled pool path, and the state snapshot does not restore a canonical selection. See `apps/web/evidence/v4/w9-upload-audio-activation-gap.md`.
- Cloudflare IP rate limiting, alternate URL/alias inventory, deployed response headers, Supabase migration/RLS verification and production rollback rehearsal require account access.
- T43 requires three real human-play rounds. T45 requires real browser screenshots. T46 requires the qualified GPU test plus the distinct dev-box fallback. T50 depends on the operator's actual T43/T45/T47 findings. T51/T52 require operator account access and final release authorization.

## Verification status

The assistant did **not** install packages or run tests, typechecking, builds, asset checks, browser automation, screenshots, performance tests, migrations, deployment, or tag commands. Regression tests in the overlay are authored but **NOT RUN**. Nothing in this ZIP constitutes a test pass, release acceptance, or authorization to expose the app publicly.
