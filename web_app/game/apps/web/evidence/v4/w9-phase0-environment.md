# P0-1 — Phase 0 Environment Gate (W9)

Recorded 2026-12-26, controller-inline (R6: env gate + operator-approval batches run inline).

## Versions

| Item | Value |
|---|---|
| Node | v24.22.1 (engine `>=22` satisfied) |
| pnpm | 12.8.1 (corepack pin from `web_app/game/package.json` `packageManager`; activated via `corepack prepare pnpm@12.8.1 --activate`) |
| Shell | Git Bash for battery commands (POSIX env-var prefixes); PowerShell available for wrangler restart |

## Step 1 — Install

Command (from `web_app/game`): `corepack pnpm install --frozen-lockfile`
Result: **PASS** — "Lockfile passes supply-chain policies (verified 3d ago)… Done in 685ms using pnpm v12.8.1". 8 workspace projects in scope.

## Step 2 — Verification battery (run on the current ~137-file tree; expected: infra green, threads red)

| # | Command (from `web_app/game` unless noted) | Result |
|---|---|---|
| 2a | `corepack pnpm typecheck` (root script = `pnpm -r typecheck`; `apps/web` adds the e2e tsconfig) | **GREEN** — all 8 projects typecheck Done |
| 2b | `corepack pnpm test` (root cross-app release gate: worker + web + shared in one run) | **RED (2 rows)** — see below |
| 2b-i | packages: `assets`, `shared`, `beatmap-formats` tests | PASS (Done) |
| 2b-ii | `packages/chartgen` `scripts/gen-pool-charts.test.ts` > "generates + commits the 4 canonical .json fixtures and records stats" | **FAIL** — `TypeError: snapOnsetsToBeat is not a function` (gen-pool-charts.test.ts:166). 1 failed / 100 passed in package. Chartgen pool-gen helper regression in the working tree — routes to the owning Phase 0 thread (P0-4/P0-6 triage). |
| 2b-iii | `apps/worker` alone (`corepack pnpm --filter @airhythm/worker test`) | **PASS** — 54 files / 606 tests green |
| 2b-iv | `apps/web` alone (`corepack pnpm --filter @airhythm/web test`) | 91 files / 953 tests pass; **2 FAIL in `src/auth/auth.test.ts`** (5000ms timeouts, full-suite run); 6 self-skipped RLS rows (`evidence/b6-rls.md` gate — skip ≠ pass, recorded as un-run, not a pass) |
| 2b-v | flake check: `corepack pnpm --filter @airhythm/web test auth` (targeted re-run) | **22 passed / 6 skipped — the 2 auth timeouts did NOT reproduce** → recorded as FLAKY (full-suite resource contention), red state = flaky, not a durable failure |
| 2c | Playwright targeted sequential Chromium: `NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8787 corepack pnpm --filter @airhythm/web exec playwright test --project=chromium` (local Worker on port 8787 — 8788 was in use; same-origin contract holds for the e2e, worker port is free for P0-2/P0-5 work; P0-2's storage row consumes the 8787/8788 difference only if it asserts a specific port, which it does not) | **STALLED 10+ min, output empty** — task `byjd1twk9` still running with zero bytes written; suspected wedged page (documented page-wedge failure mode; w4-round environmental ceiling memory). Disposition: RE-RUN after a fresh wrangler restart (rule: restart wrangler fresh + wipe state before gates). The first run is recorded as NOT COMPLETED, not as a pass. |

**Battery verdict: BLOCKED (infra gate)** — not because install failed (it didn't), but because one battery item (2c) has no completed run yet and its stall matches a known tool failure mode. Per the plan's "BLOCKED ≠ exit" + "infrastructure failure hands back to the operator" rule, the controller restarts the wrangler service and re-runs 2c before P0-2's "one fix pass" rule can apply. The other rows are recorded above as they stand.

## Step 3 — Verdict

**P0-1 verdict: BLOCKED on Playwright battery row (2c stall) — re-running.** Node/pnpm versions + install recorded above. No BLOCKED on the repair thread's own code: worker + typecheck are green; the reds are (a) chartgen pool-gen helper (thread-owned), (b) flaky auth timeouts (flake), (c) the un-run RLS self-skip rows (recorded as un-run).

## Skipped/optional vs required

- `auth.test.ts` 6 self-skips (RLS `check` rows): OPTIONAL skip — requires live Supabase RLS evidence in `evidence/b6-rls.md`; recorded as un-run, not a pass.
- `w8-two-bots.spec.ts`, `w9-landing-navigation.spec.ts` (in tree, untracked): REQUIRED release-acceptance tests that did not run in 2c (stall) — RED rows until they run or the operator waives.
- `w9-full-flow` (T40): not in tree yet — expected.
