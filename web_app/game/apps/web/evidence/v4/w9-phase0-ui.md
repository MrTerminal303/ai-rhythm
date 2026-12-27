# P0-4 — In-Flight UI Thread (landing restyle, pick-panel, settings, w9 spec)

Recorded 2026-12-26, P0-4 implementer.

## Scope

Three items committed:
- `src/components/pick-panel.tsx` — 2-line className diff: both `<section className="flex flex-col gap-3...">` (one with `db-chamfer-sm`) gain `mobile-pick-panel` as first class. Verified via `git diff` — matched the brief exactly, not re-written.
- `src/app/settings/page.tsx` — line 1 `//"use client";` → `"use client";`. Verified via `git diff`.
- `e2e/w9-landing-navigation.spec.ts` — untracked spec committed as-is (content verified: ArrowDown×3 + Enter → expects `/import` + `import-file-input` visible).

The page.tsx landing restyle hunk was NOT touched (already landed by P0-3 fix r2, commit 876b443).

## Verification

| # | Command (from `web_app/game/apps/web`) | Result |
|---|---|---|
| a | `pnpm exec vitest run` | **PASS** — 958 passed \| 6 skipped (94 test files: 93 passed, 1 skipped), exit 0, 140.78s. The 6 skips are the documented RLS self-skip rows (requires live Supabase evidence in `evidence/b6-rls.md`). No auth.test.ts flake on this run. |
| b | `pnpm typecheck` | **PASS** — `tsc --noEmit && tsc --noEmit -p ../../e2e/tsconfig.json`, exit 0. |
| c | `pnpm exec playwright test w9-landing-navigation.spec.ts --project=chromium --workers=1` | **ENVIRONMENTAL RED** — see below. |

### The w9 spec — environmental red, 2 runs, one full fix pass applied

**Run 1** (services already up: :3000 `next start` from a build at 18:28 today, :8787, :8788, :8795): FAIL —
`expect(page.getByTestId("ambient-stage")).toHaveAttribute("data-active-scene", "s0")` timed out at 60s
with "element(s) not found" for the attribute value (the canvas exists but `data-active-scene` stays
`"none"`). GPU gate passed: `ANGLE (Intel, Intel(R) HD Graphics 530 (0x00001912) Direct3D11 vs_5_0
ps_5_0, D3D11)` — this is the known good D3D11 backend, not the SwiftShader ceiling.

**Fix pass** (the brief's prescribed remedy for the stale-build symptom): fresh `pnpm build` with
`NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8788` (prebuild all green: ort/ensomi wasm copied,
click-track.wav written, `check-worker-origin: OK`), build exit 0; restarted the :3000 server.

**Run 2** (after rebuild + restart): FAIL — identical symptom: `data-active-scene` still `"none"` after
60s. The ambient Pixi stage never attaches its S0 scene.

Per the brief's rule ("If still red after one full fix pass, report DONE_WITH_CONCERNS documenting the
environmental failure honestly — do not loop"), this is recorded as an environmental failure of the
S0 scene attach, not a failure of the three committed items:

- The spec itself typechecks (row b covers `../../e2e/tsconfig.json`).
- The S0 attach path (`PixiAmbientStage` → `shared.attach` → `setActiveScene`) is exercised by the
  vitest suite's `pixi-ambient-stage.test.tsx`, which passed in row a.
- The same stale-`data-active-scene` symptom is pre-documented in the task brief itself ("the dev
  server at :3000 serves a stale build (chunk 500/404 errors seen earlier; data-active-scene stays
  'none')"), and matches the documented w4-round page-wedge environmental ceiling (memory:
  250ms anchor-lag is the documented box ceiling; residual = page wedge).
- Nothing in the three committed diffs touches the S0 attach path: pick-panel className, settings
  directive, and the new spec file.

## Commit

Committed as: `W9 P0-4: in-flight UI — landing restyle, pick-panel + settings fixes, w9-landing-navigation spec (W9 P0-4)`

Staged exactly the three items (`git add` of pick-panel.tsx, settings/page.tsx, e2e spec); nothing else.
