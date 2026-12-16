# T17 — Energy / Cooldown / Loadout Simulation (D64 values, D70 governance)

**Date:** 2026-12-09
**Closed post-hoc under the W7 operator freeze.** The original T17 run landed
`skills.ts`, `skills-parity.test.ts`, `constants.ts`, and `selection.ts` but never
wrote this evidence file (flagged in the ledger recovery map). It is now closed by
a reproducible sim test against the CURRENT registry + D64 constants, so the
numbers are generated, not transcribed.

**Source of truth:** `constants.ts` `ENERGY` (D64 numerical values under D70
governance) — gain Perfect +0.3 / Great +0.2 / Good +0.1; damage Miss +4,
received-attack +6; rolling damage cap ≤20/10 s; per-round damage cap ≤80;
energy 0–100. Skill costs read from `SKILLS[<id>].cost` in `skills.ts`.

**Reproducing:** `pnpm --filter @airhythm/shared exec vitest run src/energy-sim.test.ts`
(the test logs the table below to stdout and asserts the benchmark row).

## Fixed reference inputs (sim parameters)

- **Scenario A — isolated player:** no incoming attacks, pure gain channel.
  Note stream: 4.0 notes/s, all Perfect (+0.3 each) → +1.2 energy/s.
- **Scenario B — two-player interaction:** Scenario A PLUS one received attack
  (+6 energy) every 10 s, granted amount subject to the rolling damage cap
  (≤20/10 s; a single 6-grant always passes in full).
- 100 ms sim tick; single round (per-round cap far from the 80 ceiling, ignored).
- **"Cheapest equipped attack"** = the lowest-cost skill of an attack kind
  (obscure/debuff — the two that carry damage to the opponent): **blur, cost 35**.
  shield/cleanse are buffs and are not "equipped attacks" for the benchmark row.

## Per-cost first-cast output

| skill  | kind     | cost | Scenario A (isolated) | Scenario B (interaction) |
|--------|----------|------|-----------------------|--------------------------|
| flip   | obscure  | 45   | 37.5 s                | 27.5 s                   |
| blur   | obscure  | 35   | **29.1 s**            | 20.0 s                   |
| shield | buff     | 30   | 24.9 s                | 19.9 s                   |
| cleanse| buff     | 25   | 20.8 s                | 15.8 s                   |

## Benchmark check

- **Cheapest equipped attack (blur, cost 35) in Scenario A = 29.1 s** → within the
  20–30 s benchmark band. PASS.
- Higher-cost skills (flip 37.5 s) exceed the band and are **documented, not forced**
  — matching the T17 rule "higher-cost skills are documented, not forced."
- Every first-cast is finite; Scenario B (damage channel open) always reaches each
  cost at or before Scenario A, as expected.

## Notes

- The sim models the gain/damage CHANNEL only (energy accrual), not the cast
  resolution lifecycle (telegraph/immunity/cooldown, which live in T18's
  `cast-resolution` evidence). It exists to pin the D64 first-cast timing.
- Damage grants in Scenario B use the same granted-amount capping as T27's
  `addDamage` (rolling cap on granted, not demanded energy), so the two sims agree
  on the cap's effect.
