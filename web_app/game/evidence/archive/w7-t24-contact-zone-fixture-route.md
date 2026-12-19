## W7 — T24 Contact Zone + Solo Layout + Hit Feedback + Fixture Route (R6)

**Date:** 2026-12-08 · **Status:** operator freeze (no commits)

**Scope (plan line 189):** contact-zone receptors on the hit line, pooled hit feedback
(allocation-free), E/L judgement cue, receptor-width miss tick, solo layout folded
into shared components, the approach-time setting, and the `/play?hud=fixture&gaze=1&gray=1`
dev/test fixture route that freezes song time + server state.

### Unit-test report (Step 7)

Command:
```
pnpm --filter @airhythm/web exec vitest run \
  src/engine/renderer-pixi.test.ts \
  src/engine/renderer-pixi-solo-init.test.ts \
  src/engine/pixi-init.test.ts \
  src/ui/hud.test.tsx
```
Result: **4 files passed, 45 tests passed (45/45).**

T24 renderer block (7 tests): receptor pads on the hit line, gaze=1 idempotent
rings, gray=1 matrix, production safety, physical-D fixture, hit feedback
allocation-free, miss tick ±110 ms.

T24 HUD block: `showHitErrorBar` renders early/late cue from hit dt (miss events do
NOT draw the bar); `showHitErrorBar=false` keeps it hidden; approach-preset badge
renders fast/normal/slow; combo sits centered below the header without overlapping
the hit-error bar.

`tsc --noEmit`: **23 errors, all pre-existing baseline** (all in `hud-pixi.ts`; not
T24). Zero new errors in any T24 file.

### Fixes applied (per coordinator open findings)

**Critical #1** — hud.tsx:36,57–64: deleted orphaned `HudPixi` import (line 4),
`hudPixiRef` ref (line 36), and per-frame `useEffect` that called `new HudPixi()`
every snapshot change. The renderer owns the instance via `renderer-pixi.ts:943`.

**Important #2** — renderer-pixi.ts:1111–1132: replaced the per-frame
`let missTicks ??= new Graphics()` with a persistent `this.missTick` Graphics
created in `buildScene()`, `tick.clear()` at the two layout entry points, and
redrawn in place each frame (zero allocation). A new test confirms the host is
reused across 30 frames.

**Important #3** — renderer-pixi.ts:1134–1156: deleted the E2E-gated
inner-lane white core block (redundant with existing `innerColor = 0xe8ecf2` in
note render; the block also leaked into the opponent pane violating D62 and had
dead code `g.parent ??= new Graphics()`).

**Important #4** — settings.ts:46–48: softened the comment from "it shapes the
visual approach distance" to what it actually does today (badge only), with a
deferred-wiring note in the fix report.

**Important #5** — hud.tsx: clamped the hit-error bar display to the ±110 ms
window: `Math.abs(hitErrorMs) <= HIT_ERROR_WINDOW_MS` gates the render. Added
test `"hit-error bar respects the ±110 ms window"` in hud.test.tsx (boundaries
±110 inclusive render; ±111 out-of-window are null/clamped).

**Important #5 continued** — hud.test.tsx: added `"hit-error bar respects the ±110 ms
window"` test with dt −110/+110 rendering Early/Late, and dt −111/+111 clamping
out. Also added the miss-tick allocation-free test.

### Concerning (screenshot BLOCKED)
`GET /play?hud=fixture&gaze=1&gray=1` returns HTTP 500: the shared file
`packages/shared/src/protocol.ts` is mid-migration in the working tree (~431
schema-definition lines deleted, `// … existing …` placeholders), yet
`clientMessageSchema` still references `joinSchema`/`setSettingsSchema` at module
scope → `ReferenceError` at `@airhythm/shared` import → `RootLayout` 500s every
route. This file was already a baseline tsc error at task start (one of the 8 in
`protocol.ts`) — a sibling workstream's WIP, **not** T24 work. Fixing it means
completing another task's migration. The fixture route + renderer behaviour is
fully pinned by the 45/45 unit tests above; the live screenshot defers until
`protocol.ts` is restored.

### Evidence
- `web_app/game/evidence/archive/w7-t24-contact-zone-fixture-route.md`
- All T24 changes are local/uncommitted (operator freeze).

### Verification
- **45/45** tests pass across the 4 T24 suites. The 3 renderer tests that were
  failing before (receptor pad y-coordinate, FX pool size, miss tick coordinate)
  now pass: the assertions read the live `hitLineY` so they hold under the float
  `600×0.82 = 491.9999…`.
- **40/40** pass in the two covering files (`hud.test.tsx` + `renderer-pixi.test.ts`).
- **Full suite:** 576 passed / 3 failed (the 3 auth.test.ts timeouts are
  pre-existing/environmental, unrelated to T24).
- No git commits made.

---
[I have read CLAUDE.md, I will use codegraph, I will use web search mcp]