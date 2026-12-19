# T57 V1.1 Track Foundation — Extension-Point Map (Step 0 Inspection)

Date: 2026-12-19

## 1. Registry Shape (packages/shared/src/skills.ts)

- **Current shape (W7 placeholder):** flat `SKILLS` const with 12 rows:
  - `release: "v1" | "v1.1"` (4 v1, 8 v1.1 placeholder rows: flare/spark/frost/heal/ward/swift/reflect/barrier)
  - `kind: "buff" | "debuff" | "obscure"` (skill-level, to be retired → `type: "attack" | "buff"`)
  - `gameplayEffect?: {kind: "obscure", obstruction: ...}` (only for obscure rows)
  - `renderEffect?: {kind: "mirror"|"blur"|"none", maxPx?}`
  - `durationMs`, `cost`, `cooldownMs`
  - `"static-equiv": string` (optional, only on v1 rows)
- **Restored W6 SkillDefBase shape (to implement):**
  - `release: "v1" | "v1.1"`
  - `type: "attack" | "buff"` (skill-level; replaces `kind`)
  - `target: "self" | "opp"`
  - `gameplayEffect: {kind, ...params}` (discriminated union: `mirror`, `blur`, `shield`, `cleanse`, `displace`, `noise`, `invert`, `noteFade`, `speedWobble`, `scoreBoost`, `wideTiming`, `collide`)
  - `renderEffect: {kind, ...params}` (discriminated union)
  - `staticEquiv: string` (camelCase, mandatory on every row)
  - `icon: string` (Lucide name, mandatory on every row)
  - `durationMs`, `cost`, `cooldownMs`
- **`V1_SKILL_IDS`** (line 202): derived as `Object.keys(SKILLS)` filtered to `release === "v1"`. After reshape, the 8 v1.1 rows replace the placeholder rows (flare→shake, spark→fog, etc).
- **`skillRecordSchema`** (line 210): zod schema covering the flat record shape. Must be updated to match the new shape.

### 1a. Consumers of SKILLS const
- `apps/worker/src/room-do.ts` — `handleCast` (line 1084–1247): branchy `skill.kind === "obscure"` / `skillId === "shield"` checks
- `packages/shared/src/bots.ts` — `SHARE_IDS` = `V1_SKILL_IDS`; `cast()` at line 160
- `packages/shared/src/protocol.ts` — `castSchema.skillId` derived from `Object.keys(SKILLS)` (no-change-if-derived)
- `packages/shared/src/skill-dock-state-machine.ts` — `skillId: "flip"|"blur"|"shield"|"cleanse"` literal type (hard-coded)
- `apps/web/src/engine/accessibility-matrix.test.ts` — imports `SKILLS`, `V1_SKILL_IDS`
- `apps/web/src/engine/skills-effects/*.ts` — per-skill effect files

## 2. DO Cast Dispatch (apps/worker/src/room-do.ts:1084–1247)

### 2a. Reusable as-is
- Frame shape check: `castSchema.safeParse` → `bad_batch` rejection
- M4 slot verification: `loadoutSlot !== att.slot` → `bad_batch`
- Replay guard: `seq <= me.last_cast_seq` → no-op
- Precedence 1 (phase): `room.phase !== "PLAYING"` → `fx_rejected("wrong_phase")`
- Precedence 2 (cooldown): `now - me.last_cast_ms < skill.cooldownMs` → `fx_rejected("cooldown")`
- Precedence 3 (energy): `me.energy < skill.cost` → `fx_rejected("insufficient_energy")`
- Precedence 6 (v1.1 gate): `skill.release !== "v1"` → `fx_rejected("unsupported_in_v1")`

### 2b. Branchy checks to replace with dispatch-on-kind
- `if (skill.kind === "obscure")` (line 1154) — should dispatch on `skill.gameplayEffect.kind`
- `if (skillId === "shield")` (line 1220) — should dispatch on `skill.gameplayEffect.kind === "shield"`
- `else` (cleanse, line 1223) — should dispatch on `skill.gameplayEffect.kind === "cleanse"`
- `const expiryMs = skillId === "shield" ? skill.durationMs : 4000` (line 1237) — same dispatch

### 2c. Slot-occupancy model
- Obscuring slot occupants: `blur`, `fog`, `invert`, `fade`, `flip`, `collide`, `shake`
- Non-occupants: `speed`, self buffs (`score`, `wide`, `shield`, `cleanse`)
- The `obscureActive` / `pendingLandAt` maps track the obscuring slot; `speed` and self-buffs never register there

## 3. Skill Effects (apps/web/src/engine/skills-effects/)

### 3a. Existing per-skill files
- `flip.ts` — `mirrorLaneLane`, `applyFlipToHighway`, `removeFlipFromHighway`
- `blur.ts` — `applyBlurToHighway`, `removeBlurFromHighway`, `BLUR_STRENGTH_PX`
- `cleanse.ts` — (cleanse has no render effect: `renderEffect.kind === "none"`)
- `shield.ts` — (shield has no render effect: `renderEffect.kind === "none"`)
- `skills-effects.test.ts` — tests flip + blur with a synthetic `Container` mock

### 3b. Patterns to follow for T58–T61
- Filter creation: `new BlurFilter(...)` + push to `highwayLayer.filters`
- Cleanup: filter out by `instanceof` or `.name`
- Shared renderer ownership: `highwayLayer` is the sole target (D57 layer law)
- `filterArea` behavior in `renderer-pixi.ts` — check pane-scoping seam exists

## 4. Renderer (apps/web/src/engine/renderer-pixi.ts)

- Three-layer D57 stack: `highwayLayer` < `contactLayer` < `hudLayer`
- `filterArea` — pane-scoping seam for highwayLayer filters
- `highwayLayer` is owned by the renderer, passed to skill-effect functions

## 5. Protocol (packages/shared/src/protocol.ts)

- `castSchema.skillId` = `z.enum(Object.keys(SKILLS) as [SkillId, ...SkillId[]])` — **derived** from the registry. No hard-coded skill names. No-change-if-derived applies: editing `skills.ts` keys will update the schema automatically.
- `CastRejectionCode` = union of rejection code strings (line 520). Check for hard-coded codes.

## 6. W6 §2.4 — Promotion Maps

- The four maps (`IMPLEMENTED_GAMEPLAY_HANDLERS`, `IMPLEMENTED_RENDERERS`, `RESERVED_GAMEPLAY_HANDLERS`, `RESERVED_RENDERERS`) are **runtime implementation maps** (not type-level manifests): they import actual handler functions and renderer functions.
- `packages/shared` ships the TYPE definitions + the release-validation helper (no app imports).
- `apps/worker` owns the gameplay handler maps (in `room-do.ts` or sibling `skill-handlers.ts`).
- `apps/web` owns the renderer maps (in `skills-effects/index.ts`).

## 7. A11y Matrix (apps/web/src/engine/accessibility-matrix.test.ts)

- 8 existing test blocks: E10 (grayscale), C10 (obstruction invariance), WCAG 2.3.1, D55, etc.
- Tier semantics: Off / Reduce-Motion / Low / Full — each tier must pass the C10 invariant
- T57 adds 8 placeholder rows (one per new skill × 6 combinations = 48 rows), marked pending their promotion task
- `effectiveReduceMotion = prefersReducedMotion ∨ inGameReduceMotion` — the 4-case truth table is testable in isolation

## 8. Energy Sim (packages/shared/src/energy-sim.test.ts)

- Currently: first-cast benchmark for 4 V1 skills (N=4)
- T57 extends to 12 rows:
  - W6 accounting contract (a)–(h): two pools, +6 at fx_start, idempotency, C(12,3)=220 K-of-N
  - All 12 rows force-enabled behind a test fixture
  - Retained W6 first-cast + per-cost benchmarks for the original 4

## 9. Bots (packages/shared/src/bots.ts)

- `SHARE_IDS` = `V1_SKILL_IDS.filter(id => SKILLS[id].release === "v1")` — derived, no hard-coding
- `cast()` function at line 160 uses `skill.kind === "obscure"` — needs to change to `skill.type === "attack"` after reshape
- `id === "shield"` check at line 186 — hard-coded, needs to use `skill.gameplayEffect.kind === "shield"`

## 10. Skill Dock (packages/shared/src/skill-dock-state-machine.ts)

- `skillId: "flip" | "blur" | "shield" | "cleanse"` — hard-coded literal type. Must become `SkillId` (the registry-derived type).
- `SKILLS[skillId].kind === "buff"` — needs to become `SKILLS[skillId].type === "buff"` after reshape

## 11. T57 Implementation Summary (Step 4 Complete)

### 11a. Registry Reshape (Step 3)
- `skills.ts`: 12 rows (4 v1 + 8 v1.1), W6 SkillDefBase contract:
  - `release`, `type: "attack"|"buff"`, `target: "self"|"opp"`,
    `gameplayEffect` (discriminated union on `.kind`),
    `renderEffect` (discriminated union),
    `staticEquiv` (camelCase, mandatory), `icon` (mandatory),
    `durationMs`, `cost`, `cooldownMs`
- `V1_SKILL_IDS` = derived `(Object.keys(SKILLS) as SkillId[]).filter(id => SKILLS[id].release === "v1")` → 4
- `ALL_SKILL_IDS` = all 12 ids
- `C10_FROZEN` const: shake.displaceMagPx=12 + 9 offsets; fog.opacityMax=0.6; invert.full=true; fade.alphaFloor=0.35 + alphaLevels=[1.0,0.7,0.5,0.35]; speed.wobblePct=25 + STATIC_SPEED_LEVELS=[1.25,1.0,0.75,1.0] + staticStepMs=500; collide.magnPct=20
- `SLOT_OCCUPANT_KINDS` Set: mirror, blur, noise, invert, noteFade, displace, collide
- `effectiveReduceMotion(prefersReducedMotion, inGameReduceMotion)` = OR (F9 ruling, 4-case truth table tested in a11y matrix)
- `skillRecordSchema` (zod): discriminatedUnion on gameplayEffect.kind + renderEffect.kind

### 11b. Consumer Migrations (Step 3)
- `bots.ts`: `skill.type === "attack"`, `skill.gameplayEffect.kind === "shield"`, `SKILLS[id].type`
- `skill-dock-state-machine.ts`: `skillId` field type = `SkillId` (registry-derived); `SKILLS[skillId].type === "buff"`
- `protocol.ts`: no-change-if-derived (`castSchema.skillId` = `z.enum(Object.keys(SKILLS)...)`)
- `energy-sim.test.ts`: extended to 12 rows; C(12,3)=220 combinations; 12-skill first-cast finiteness; v1.1 cost 30–50 range; cooldowns ≥8000
- `skills-parity.test.ts`: 12-row count, V1 exact field values, V1.1 exact field values, cross-field invariant, icon+staticEquiv coverage, C10 frozen control points, ENERGY D70 values
- `room-do.ts` handleCast: dispatch on `gameplayEffect.kind` + per-row `isSlotOccupant(kind)`; slot-occupant branch (mirror/blur/noise/invert/noteFade/displace/collide); self-buff branch (shield/cleanse) with `switch(gkind)`; reservation gate `skill.release !== "v1"` → `fxRejected("unsupported_in_v1")` before energy/cooldown consumption
- `accessibility-matrix.test.ts`: `.kind` → `.type`; added `effectiveReduceMotion` 4-case truth table; 8 v1.1 placeholder a11y rows (48 its = 8 skills × 3 intensities × 2 reduce-motion flags)

### 11c. Gate Machinery (Step 4)
- `packages/shared/src/skill-gates.ts`: type contracts `GameplayHandler`, `Renderer`, `ImplementedGameplayHandlers`, `ReservedGameplayHandlers`, `ImplementedRenderers`, `ReservedRenderers` + `validateReleaseGates()` + `isReservationAcceptable()`
- `packages/shared/src/index.ts`: `export * from "./skill-gates.js"`
- `apps/worker/src/skill-handlers.ts`: `IMPLEMENTED_GAMEPLAY_HANDLERS` (4 v1 rows, thin wrappers) + `RESERVED_GAMEPLAY_HANDLERS` (8 v1.1 fail-closed stubs with console.warn) + `checkReleaseGate()` (filters to gameplay-only violations)
- `apps/worker/src/skill-gates.test.ts`: 5 its — count(v1)=4, count(ALL)=12, all v1 in IMPLEMENTED, no v1 in RESERVED, all v1.1 in RESERVED, checkReleaseGate()=[]
- `apps/web/src/engine/skills-effects/index.ts`: `IMPLEMENTED_RENDERERS` (4 v1) + `RESERVED_RENDERERS` (8 v1.1 fail-closed stubs)
- `apps/web/src/engine/skill-gates.test.ts`: 4 its — all v1 in IMPLEMENTED_RENDERERS, no v1 in RESERVED_RENDERERS, all v1.1 in RESERVED_RENDERERS, validateReleaseGates() = [] (renderer-filtered)

### 11d. Icons (Step 4)
- `atlas.ts`: 8 new `bakeLucide()` blocks inserted after sparkles block:
  `move-horizontal`, `cloud`, `contrast`, `eye-off`, `gauge`, `trophy`, `maximize`, `app-window`
  All 48×48 white-stroke, `strokeWidth=3`, `lineCap/lineJoin="round"`
  Distinct from existing 4: flip-horizontal-2, droplets, shield, sparkles

### 11e. Test Results
- `packages/shared`: 139 passed (16 files)
- `apps/worker`: 519 passed (52 files)
- `apps/web`: 730 passed, 1 flake (auth zero-touch test: 5s timeout under full parallel load; passes in isolation in 5.8s)
- `packages/chartgen`: 1 pre-existing failure (`snapOnsetsToBeat is not a function` in gen-pool-charts.test.ts; last touched by W7 T18, not T57)
- `count(release=v1)` = 4 ✓ (flip, blur, shield, cleanse)

### 11f. PLAN-4week.md §S Update
- V1.1 slots table: rows 5–12 replaced with the 8 real registry rows (shake/fog/invert/fade/speed/score/wide/collide with frozen C10 values)
- Field semantics: `type`/`target` cross-field invariant, `gameplayEffect` discriminated union on `.kind` with slot-occupant vs non-occupant classes, `renderEffect` D57 layer law
- Task-gate rule: T56 Case B promotion discipline added (T58 N=6, T59 N=8, T60 N=10, T61 N=12)
- `release` terminology: `v1` = 4 rows; `v1.1` = 8 rows; `count(release=v1)` stays 4 through T57
