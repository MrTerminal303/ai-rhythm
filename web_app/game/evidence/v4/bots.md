# T27 — Bot Simulation (1000 seeded matches) — 2026-12-19

Fresh implementation under the operator freeze — work uncommitted, this file is the local evidence record (evidence/v4 is gitignored).

## Setup

- Chart: bundled pool slot `pool-extended` (file:w1-pool-extended, 522 notes, 195175 ms), real bundled-pool beatmap, canonical ids.
- 1000 seeded matches (mulberry32, seed derived from match index); pairings rotate so no archetype owns slot A: (human-like, miss-farm) → (miss-farm, skill) → (skill, human-like).
- Economy: D64 via `ENERGY` — gain Perfect +0.3 / Great +0.2 / Good +0.1, damage Miss +4 / received-attack +6, rolling cap 20/10 s (caps energy GRANTED by the damage channel; refused demand does not occupy headroom), round cap 80, 0–100 clamp, starts at 0.
- Casts: §S registry rows only (`release=v1`); costs/cooldowns/durations read from `SKILLS` by id — no hard-coded skill names in the logic. §8.5 windows enforced (no cast in first 8 s / last 5 s), 1000 ms telegraph, Shield consumes blocked attacks, Cleanse clears + cancels telegraph + 4 s immunity, one-obscure overlap rejection, rejected casts spend nothing.
- Judgement: shared `grade()` windows; round winner via shared `compareRound()` (perfect → great → good → combo → accuracy).
- Archetype behavior: human-like rotates all ready §S rows with idle gaps and 97% base hit rate (75% while obscured); miss-farm drops 85% of targets deliberately and spams the §S attack skill; skill is a specialist (one preferred §S row per match, rotating across matches so all nine ids get volume, 95% hit rate).

## Per-archetype results

| archetype | matches | wins | draws | win rate | casts/min avg | avg score | avg energy end | max time at 100% (ms) | % time at 100% |
|---|---|---|---|---|---|---|---|---|---|
| human-like | 667 | 526 | 0 | 78.9% | 2.67 | 904000.18 | 14.41 | 0 | 0.0% |
| miss-farm | 667 | 0 | 0 | 0.0% | 0.61 | 20978.88 | 18.80 | 0 | 0.0% |
| skill | 666 | 474 | 0 | 71.2% | 1.89 | 886303.27 | 24.77 | 0 | 0.0% |

## Cast share per §S `id` (every release=v1 attack row gets a share column — N=9 ruling, T59: fade + speed)

Counts are total casts across all matches for that archetype; share % is per-archetype.

| archetype | flip | blur | shield | cleanse | shake | fog | invert | fade | speed |
|---|---|---|---|---|---|---|---|---|---|
| human-like | 2 (0.0%) | 65 (1.1%) | 0 (0.0%) | 5164 (89.2%) | 419 (7.2%) | 0 (0.0%) | 139 (2.4%) | 0 (0.0%) | 0 (0.0%) |
| miss-farm | 0 (0.0%) | 569 (42.7%) | 0 (0.0%) | 0 (0.0%) | 514 (38.5%) | 11 (0.8%) | 216 (16.2%) | 19 (1.4%) | 5 (0.4%) |
| skill | 0 (0.0%) | 667 (16.3%) | 31 (0.8%) | 964 (23.5%) | 777 (18.9%) | 555 (13.5%) | 0 (0.0%) | 555 (13.5%) | 555 (13.5%) |

## Sample energy trajectory (first match per archetype, 1 s samples)

| archetype | energy at 1 s samples |
|---|---|
| human-like | t=0s:0.3 t=10s:8.899999999999999 t=20s:12.300000000000004 t=30s:2.500000000000013 t=40s:20.70000000000002 t=50s:7.700000000000028 t=55s:11.400000000000034 |
| miss-farm | t=0s:4 t=10s:20.6 t=20s:10.600000000000001 t=30s:0.6000000000000014 t=40s:20.6 t=50s:20.900000000000002 t=55s:20.900000000000002 |
| skill | t=0s:0.3 t=10s:9.000000000000002 t=20s:1.0999999999999885 t=30s:11.599999999999993 t=40s:2.4 t=50s:14.399999999999997 t=55s:25.600000000000005 |

## Head-to-head (human-like vs miss-farm, the D64 gate)

human-like wins 334 · miss-farm wins 0 · draws 0 (of the pairing matches)

## Gate results

| gate | result |
|---|---|
| missFarmWinRateAtMostHumanLike | PASS |
| headToHeadMissFarmNotAhead | PASS |
| castCadenceAtLeast1Per30s | FAIL |
| energyNotAt100For10s | PASS |
| castShareCompleteAllNineV1 | PASS |
