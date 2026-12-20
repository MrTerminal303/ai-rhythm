# v11-collide.md — W8 T61: collide promotion (count(release=v1) 11 → 12)

Date: 2026-12-20. Task: T61 from the week-8 plan (`docs/superpowers/plans/2026-12-19-web-app-week-8-design.md`, §T61).
This completes Track 1: **all 12 §S registry rows are now `release: "v1"`**; both RESERVED maps are empty.

## Summary of changes

Registry flip (same-commit law): `packages/shared/src/skills.ts` collide row `release: "v1.1" → "v1"`,
`popup: true → false` (T61 operator ruling: in-page displacement — **no real browser popups**, no DOM ghost div;
real §8.6 popups stay optional W9/future). `staticEquiv` updated: "same 20 % displacement, no popup, no drift".

### Implementation (green side)

- `apps/web/src/engine/skills-effects/collide.ts` (NEW): the renderer arm. `COLLIDE_MAGN_PCT` (= `C10_FROZEN.collide.magnPct` = 20),
  `collideDisplacePx(paneWidth)` = 20 % of target pane width, `collideOffsets(paneWidth, staticMode)` = 2-point center-merge
  pair `[{x: px/2, y:0}, {x: -px/2, y:0}]`, **full ≡ static** (no drift — the C10 static equivalent is the same displacement).
  `applyCollideToHighway` rides `applyShakeToHighway` via a new optional `offsets` override parameter on the shared path —
  ONE displacement path, no second implementation; shake's seeded 12 px scatter never applies to collide (pinned by test).
- `apps/web/src/engine/skills-effects/shake.ts`: shared-path seam only — `applyShakeToHighway` gained an optional trailing
  `offsets?: ReadonlyArray<{x,y}>` parameter. Default behavior unchanged (seeded 9-offset list when no override given).
- `apps/web/src/engine/skills-effects/index.ts`: `IMPLEMENTED_RENDERERS.collide` arm (thunk: highwayLayer + seed +
  `paneRect.width` + paneRect + staticMode); `RESERVED_RENDERERS` is now `{}`. Barrel re-exports collide functions.
- `apps/web/src/engine/skills-effects/frame-handler.ts`: `REMOVERS.collide = removeCollideFromHighway` (fx_end cleanup).
- `apps/worker/src/skill-handlers.ts`: `IMPLEMENTED_GAMEPLAY_HANDLERS.collide = asShared(() => {})` (slot occupant — real
  work in handleCast's SLOT_OCCUPANT_KINDS branch); `RESERVED_GAMEPLAY_HANDLERS` is now `{}`; the orphaned `reservedStub`
  helper + `SKILLS`/`SkillId` imports removed; header comments updated (12 handlers).
- `apps/worker/src/room-do.ts`: NO code change — collide kind was already in `SLOT_OCCUPANT_KINDS`, and the
  `skill.release !== "v1"` gate at the cast path auto-passes after the registry flip (proven by cast-economy tests below).

### Tests (red-first, then green)

The collide test blocks (skills-effects, C4 cases, frame-handler lifecycle, gate counts, cast-economy collide-resolves,
a11y row + costs array, parity counts) were written BEFORE the implementation/wiring landed in this session; the
registry-dependent assertions were red against the still-`v1.1` registry (collide cast still refused, counts 11, a11y
costs array 11 entries). The flip + implementation turned them green. Expectations were never rewritten to force
green — the two mid-task fixes were real harness bugs, fixed at the harness: (1) the new C4 collide case referenced an
out-of-scope `rect` variable → the shared `assertTargetHasEffect` callback now receives `targetRect`; (2) after the
last v1.1 row vanished, the V1.1 placeholder describe block in the a11y file became empty (vitest rejects an empty
suite) → removed, with a comment recording why. One spec change is documented, not forced: `popup` flipped `true →
false` per the operator ruling (see Concerns).

- `apps/web/src/engine/skills-effects/skills-effects.test.ts` — new "T61: collide renderer arm" block:
  frozen 20 control point; `collideDisplacePx` 20 % math; center-merge offsets with full ≡ static; **C10 quantitative
  static-equivalent probe** (offsets sampled at 0/875/1750/2625/3499 ms across the 3500 ms activation — identical, no
  drift); shared-path state-slot assertions (`_shakePositions` carries collide's 2-point pair, never shake's 9-offset
  scatter); bounded-region (no filter instances created; nothing reached beyond the passed-in highwayLayer); lane-input
  invariance.
- `apps/web/src/engine/skills-effects/c4-pixel-isolation.test.ts` — C4_CASES extended 3 → 6 (shake, fog, invert, fade,
  speed, collide); collide case asserts the 2-point center-merge pair at 20 % of the pane rect width +
  `filterArea === targetRect`; caster-mirror pane pixel-identical; "all six rows pass the C4 harness" check updated.
  (fade/speed cases were T59's rows the harness had not yet gained — the exit gate requires all six.)
- `apps/web/src/engine/skills-effects/frame-handler.test.ts` — collide fx_start (arm invoked with own-pane rect,
  ±24 px pair at the 240 px pane) + fx_end (state cleared, full-canvas filterArea restored).
- `packages/shared/src/skills-parity.test.ts` — 12 v1 + 0 v1.1; collide row release v1; popup=false assertions.
- `apps/web/src/engine/accessibility-matrix.test.ts` — collide joins `V1_A11Y_SKILL_IDS` with a `magnPct === 20` block
  (six combinations); C10 costs array 11 → 12 entries (append 50); empty V1.1 placeholder describe removed.
- `apps/worker/src/skill-gates.test.ts` — counts 12/0; RESERVED empty; **I1 red-build rework**: with no v1.1 rows left
  to flip, the proof flips direction — a synthetic removal of collide's implemented entry must FAIL the gate.
- `apps/web/src/engine/skill-gates.test.ts` — same I1 rework on the renderer side; counts 12/0.
- `apps/worker/src/room/cast-economy.test.ts` — collide cast RESOLVES (fx_start + fx_telegraph + energy 100−50,
  last_cast_seq anchored); the former `unsupported_in_v1` test repurposed: asserts NO rejection and a resolved cast
  (no live v1.1 row remains to exercise the refusal slot end-to-end; the slot itself stays documented in room-do).
- `packages/shared/src/bots.ts` + `bots.test.ts` — gate 4 rename `castShareCompleteAllElevenV1` → `castShareCompleteAllTwelveV1`
  (report field + test), comment N=11 → N=12. The 1000-match sim PASSES with collide castable
  (cost 50, cd 20 s — the sim's bank-and-cast policy funds it; no relaxation needed).

## Deliberately NOT added (scope rulings)

- **Overlap test (shake-then-collide → second rejected, no energy):** the DO's SLOT_OCCUPANT_KINDS branch handles
  collide vs any occupant generically; the existing flip-then-blur overlap test plus collide's membership in
  SLOT_OCCUPANT_KINDS (registry-level) cover the path. Adding a third overlap test would duplicate the generic branch.
- **fx_end-after-duration for collide:** shake's T58 test already proves the shared slot-occupant timer path; collide
  shares it (registry durationMs 3500).
- **Dock changes:** `skill-dock-state-machine.ts` is fully registry-driven — renders any 12 rows without edits.
- **PLAN-4week.md §S table:** stale by T58–T60 precedent (promotion tasks never update it); week-8 plan governs.
- **`hud-pixi.ts` 4 cost ticks:** pre-existing hard-code, out of scope per the surgical rule.

## Exit gate results (run 2026-12-20)

- `packages/shared`: **142/142 green** (16 files) — incl. skills-parity (12 v1 + 0 v1.1), bots 1000-match sim with
  gate 4 N=12 PASS.
- `apps/worker`: **565/565 green** (53 files) — incl. skill-gates 8/8, cast-economy 18/18 (both T61 collide tests).
- `apps/web`: **832 passed / 6 skipped** (80 files passed, 1 skipped) — the 6 skips are the documented b6-rls suite
  requiring Supabase env vars ("operator runs this suite"). Full suite ran 3×: run 1 had 1 non-reproducing failure
  (name not captured — output truncated), runs 2 and 3 fully green.
- Workspace-root `pnpm test` additionally runs `packages/chartgen`, whose `scripts/gen-pool-charts.test.ts` fails with
  `TypeError: snapOnsetsToBeat is not a function` — **pre-existing at HEAD**, unrelated to T61: the export has never
  existed in `src/flux-v1.ts` (verified at the W7 commit `5f12213` that added the test, and `git status` shows zero
  T61 modifications under `packages/chartgen/`). All three T61-relevant packages verified green individually.
- count(release=v1) = **12**; both RESERVED maps empty; C4 harness runs all six attack effects.

## Concerns / notes for the controller

1. **popup semantic change, flagged:** the registry's `popup` flag flipped `true → false` alongside the release flip.
   The brief said "assert gameplayEffect carries magnPct, not popup", and the operator ruling (in-page, no popups)
   requires it. The W6 contract text (`{kind:'collide'; popup:true}`) is superseded — documented here and in the
   registry comment. If the controller wants `popup` kept `true` (meaning "§8.6 popup allowed later"), revert the
   flag; tests currently pin `false`.
2. **shake.ts gained a 6-line optional-parameter seam.** This is the minimal way to share the displacement path
   without a second implementation. Default behavior is byte-identical (seeded list when no override).
3. The I1 red-build rework (synthetic removal instead of a v1.1 flip) is the T61-specific pattern for a registry with
   zero remaining v1.1 rows; T57's original flip-direction proof is preserved in spirit.
4. The one-time web full-suite failure (run 1) is an unidentified flake — two consecutive clean full runs after.
5. `packages/chartgen` pre-existing failure blocks a fully green workspace-root `pnpm -r test`; needs its own fix task
   (the `snapOnsetsToBeat` helper was never exported from flux-v1.ts).
