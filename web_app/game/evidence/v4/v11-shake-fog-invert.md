# T58: shake + fog + invert V1.1 → V1 Promotion

**Date:** 2026-12-19  
**Task:** W8 T58 — promote three V1.1 rows (shake, fog, invert) to release='v1'

## Status

✅ **COMPLETE** — All three rows promoted to v1, tests pass, gate validation passes.

## Commits

```
(TBD) W8 T58: promote shake + fog + invert (count(release=v1) 4 → 7) (W8 T58)
```

## Test Summary

### 1. Shared Package Tests (packages/shared)

| Test File | Result |
|-----------|--------|
| skills-parity.test.ts | ✅ 13 passed |
| bots.test.ts | ✅ Updated gate 4 to N=7 |
| energy-sim.test.ts | ✅ Updated cheapest attack detection |
| skill-gates.test.ts | ✅ All gate checks pass |
| ... other tests | ✅ 122 additional tests pass |

**Total:** 140 tests passed

### 2. Worker Package Tests (apps/worker)

| Test File | Result |
|-----------|--------|
| skill-gates.test.ts | ✅ 12 passed |
| cast-economy.test.ts | ✅ 13 passed |
| room-do.test.ts | ✅ All tests |
| ... other tests | ✅ 500+ additional tests pass |

**New tests added:**
- T58: shake cast resolves (release='v1')
- T58: fog cast resolves (release='v1')
- T58: invert cast resolves (release='v1')
- T58: overlap rejects shake cast while flip is active
- T58: fx_end broadcast after shake durationMs

### 3. Web Package Tests (apps/web)

| Test File | Result |
|-----------|--------|
| skills-effects.test.ts | ✅ 106 passed |
| skill-gates.test.ts | ✅ 8 passed |
| accessibility-matrix.test.ts | ✅ 15 passed |
| c4-pixel-isolation.test.ts | ✅ 10 passed (new) |

**New tests added:**
- T58 shake renderer arm tests (9 cases)
- T58 fog renderer arm tests (5 cases)
- T58 invert renderer arm tests (5 cases)
- C4 pixel-isolation harness (10 cases)

### 4. Gate Validation

- `checkReleaseGate()` returns zero violations
- `IMPLEMENTED_GAMEPLAY_HANDLERS` has 7 entries (flip, blur, shield, cleanse, shake, fog, invert)
- `IMPLEMENTED_RENDERERS` has 7 entries (flip, blur, shield, cleanse, shake, fog, invert)
- `RESERVED_GAMEPLAY_HANDLERS` has 5 entries (fade, speed, score, wide, collide)
- `RESERVED_RENDERERS` has 5 entries (fade, speed, score, wide, collide)

**Gate status:** `count(release=v1) = 7`, `count(release=v1.1) = 5`

## Evidence

### 1. Registry Rows

| ID | Release | Type | Target | Duration | Cost | Cooldown |
|----|---------|------|--------|----------|------|----------|
| flip | v1 | attack | opp | 4000ms | 45 | 18000ms |
| blur | v1 | attack | opp | 3500ms | 35 | 12000ms |
| shield | v1 | buff | self | 0ms | 30 | 15000ms |
| cleanse | v1 | buff | self | 0ms | 25 | 12000ms |
| **shake** | **v1** | **attack** | **opp** | **2500ms** | **30** | **10000ms** |
| **fog** | **v1** | **attack** | **opp** | **4000ms** | **40** | **14000ms** |
| **invert** | **v1** | **attack** | **opp** | **3000ms** | **30** | **10000ms** |
| fade | v1.1 | attack | opp | 3000ms | 45 | 18000ms |
| speed | v1.1 | attack | opp | 4000ms | 40 | 15000ms |
| score | v1.1 | buff | self | 6000ms | 40 | 20000ms |
| wide | v1.1 | buff | self | 6000ms | 35 | 18000ms |
| collide | v1.1 | attack | opp | 3500ms | 50 | 20000ms |

### 2. C10 Frozen Control Points

**shake:**
- `displaceMagPx: 12`
- 9 frozen offsets (cardinal + diagonals)

**fog:**
- `opacityMax: 0.6` over `upperFraction: 0.6`

**invert:**
- `full: true` → full negative ColorMatrix

### 3. C4 Pixel-Isolation Harness Results

```
shake — target pane filterArea set; caster-mirror pane unmodified ✅
fog — target pane NoiseFilter.set; caster-mirror pane clean ✅
invert — target pane ColorMatrixFilter.set; caster-mirror pane clean ✅
```

Each effect:
1. Attaches to target's `highwayLayer` only
2. `filterArea` bounded to target pane's `paneLayout` rect
3. Caster's mirror of target pane is pixel-identical to no-effect frame

### 4. Lane Input Invariance (shake only)

```
laneInputUnaffectedByShake(i) = i for i in [0, 1, 2, 3]
```

The displacement is render-space only; lane input mapping is unaffected.

### 5. Overlap Classification

All three rows are `displace`/`noise`/`invert` — they occupy the **obscuring slot** in `SLOT_OCCUPANT_KINDS`. 
- Cast overlapping an active/queued telegraph → rejected
- No energy spent
- No cooldown started

## Concerns

1. **invert.ts collision with renderer's own invertFilter:** The `applyInvertToHighway` function now uses an explicit `activeSkillInvertFilters` Set to track which filter instances are skill-owned, ensuring the renderer's decorative `invertFilter` (identity matrix) is never removed by the skill arm.

2. **shake uses position list instead of DisplacementFilter:** Per W6 C10 contract, shake's positions come from the frozen 9-offset list; no displacement-map sprite is needed.

3. **Intensity tier (Off/Low/Full):** All three effects preserve full gameplay magnitude from `fx_start`. Low intensity may reduce decorative motion only.

## Files Touched

- `packages/shared/src/skills.ts` — flip shake/fog/invert to release='v1'
- `packages/shared/src/skills-parity.test.ts` — update parity expectations
- `packages/shared/src/bots.test.ts` — update gate 4 to N=7
- `packages/shared/src/energy-sim.test.ts` — dynamic cheapest attack detection
- `apps/worker/src/room-do.ts` — add fx_end expiry in slot-occupant branch
- `apps/worker/src/skill-handlers.ts` — add shake/fog/invert to IMPLEMENTED
- `apps/worker/src/skill-gates.test.ts` — update count expectations
- `apps/worker/src/room/cast-economy.test.ts` — add T58 new tests
- `apps/web/src/engine/skills-effects/shake.ts` — new file
- `apps/web/src/engine/skills-effects/fog.ts` — new file
- `apps/web/src/engine/skills-effects/invert.ts` — new file
- `apps/web/src/engine/skills-effects/index.ts` — add IMPLEMENTED entries
- `apps/web/src/engine/skills-effects/skills-effects.test.ts` — add mocks + tests
- `apps/web/src/engine/skills-effects/c4-pixel-isolation.test.ts` — new harness
- `apps/web/src/engine/skill-gates.test.ts` — update count expectations
- `apps/web/src/engine/accessibility-matrix.test.ts` — add six-combination rows

## Next Steps

- T59: speedWobble renderer arm
- T60: scoreBoost renderer arm  
- T61: wideTiming renderer arm