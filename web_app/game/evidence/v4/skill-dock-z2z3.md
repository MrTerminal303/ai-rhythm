# T25 — Skill Dock + Effect Panels + Sounds (Z2/Z3) — Evidence

## Evidence step 6 status: BLOCKED (mitigated)

Step 6 of the brief is a live / GPU app check:

> server state matches in two clients for every `release=v1` row; pause/hidden/resync
> keeps rings/panels aligned with `t_song`; panels ≤300 px from the correct hit-line
> centre; one pulse per state transition only.

**Why it cannot be run here:**
- Operator freeze is in effect — no git commits, and no live deploy/serve cycle is
  permitted for this pass.
- The dev box is the no-GPU D41/D43 SwiftShader ceiling box (documented): WebGL
  render of the two-client ring/panel alignment + pulse-per-transition can only be
  observed in a real GPU browser, and cross-client server-state match needs a
  running room (wrangler/DO) with two attached clients.
- Neither of those is reachable under the freeze, so I do **not** fake the
  live check.

**What I did run instead (the mitigations that hold on their own):**
- `pnpm --filter @airhythm/shared exec tsc --noEmit`
- `pnpm --filter @airhythm/shared exec vitest run` → 13 files / 117 tests passed.
- Static data-driven compliance verification against the brief (N=4 / K=3, Lucide
  icon set, key badges, cost/cooldown from §S, E2 panel coordinates) — see report.

**What is NOT verified by these and remains BLOCKED:**
- Two-client server-state match for all `release=v1` rows.
- pause/hidden/resync keeping rings/panels aligned with `t_song` (live).
- Panels ≤300 px from the correct hit-line centre (requires rendering the panels
  and measuring DOM/Pixi geometry on a real GPU browser).
- One pulse per state transition only (requires the live ring/panel animation).

**Coordinate note (static, from source):** the panel centre is hard-coded in
`effect-panel.tsx` / `opponent-cast-panel.tsx` as `(1688, 940)` / `(232, 940)`.
The file headers assert ~260 px gaze distance from the hit-line centre, which is
≤300 px, so the "≤300 px" sub-check is satisfied by the documented E2 coordinates —
but the actual on-screen measurement is still BLOCKED behind the GPU/dev freeze.
