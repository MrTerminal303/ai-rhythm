// T17 Step 6 — energy-sim evidence, closed post-hoc under the W7 operator freeze
// (the original T17 run never wrote evidence/v4/energy-sim.md; this test
// reproduces the per-cost sim output against the CURRENT registry + D64
// constants so the evidence file is real, not transcribed).
//
// Fixed reference inputs (ruling, recorded in the evidence file):
//   Scenario A — isolated player: no incoming attacks. Pure gain channel.
//     Note stream: 4.0 notes/s, all Perfect (+0.3 each) → +1.2 energy/s.
//   Scenario B — two-player interaction: A as above PLUS one received attack
//     (+6 energy) every 10 s, subject to the rolling damage cap (≤20/10 s).
// Cheapest equipped attack = blur (cost 35, V1_SKILL_IDS registry order).
import { describe, it, expect } from "vitest";
import { SKILLS, V1_SKILL_IDS, type SkillId } from "./skills.js";
import { ENERGY } from "./constants.js";

interface SimResult {
  skillId: SkillId;
  cost: number;
  /** ms until the first cast of this skill in Scenario A. */
  firstCastMs: number;
  /** ms until the first cast of this skill in Scenario B (damage channel open). */
  firstCastMsB: number;
}

/**
 * First-cast time for a skill at `cost` given gain/s and an optional
 * periodic damage grant (granted amount is capped like addDamage in bots.ts:
 * rolling window ≤ ENERGY.rollingDamageCap per 10 s, per-round cap ignored
 * (single round, far from the 80 cap)).
 */
function firstCastMs(cost: number, gainPerSec: number, damageEvery: { amount: number; periodMs: number } | null): number {
  let energy = 0;
  const dtMs = 100;
  let t = 0;
  for (; t < 3_600_000; t += dtMs) {
    energy += (gainPerSec * dtMs) / 1000;
    if (damageEvery !== null && t > 0 && t % damageEvery.periodMs === 0) {
      // granted amount = full amount (rolling window only holds this one grant
      // before t resets; per-grant amount 6 ≤ rolling cap 20, so always full)
      energy += Math.min(damageEvery.amount, ENERGY.rollingDamageCap);
    }
    if (energy >= cost) return t;
  }
  return -1;
}

describe("T17 energy sim (D64 constants, current registry)", () => {
  it("computes first-cast times per cost for all V1 skills", () => {
    const GAIN_PER_SEC = ENERGY.gain.perfect * 4.0; // 4.0 notes/s, all Perfect
    const results: SimResult[] = V1_SKILL_IDS.map((id) => ({
      skillId: id,
      cost: SKILLS[id].cost,
      firstCastMs: firstCastMs(SKILLS[id].cost, GAIN_PER_SEC, null),
      firstCastMsB: firstCastMs(SKILLS[id].cost, GAIN_PER_SEC, { amount: ENERGY.damage.receivedAttack, periodMs: 10_000 }),
    }));
    // Reproduce the table in the evidence file.
    for (const r of results) {
      console.log(
        `[energy-sim] ${r.skillId} cost=${r.cost} → A: ${(r.firstCastMs / 1000).toFixed(1)} s | B: ${(r.firstCastMsB / 1000).toFixed(1)} s`,
      );
    }
    // The 20–30 s benchmark binds only the cheapest equipped ATTACK in Scenario A
    // (attack = obscure/debuff kind — the two that carry damage to the opponent;
    // shield/cleanse are buffs and are not "equipped attacks").
    const attackCosts = results.filter((r) => ["obscure", "debuff"].includes(SKILLS[r.skillId].kind)).map((r) => r.cost);
    const cheapest = results.find((r) => r.skillId === "blur")!;
    expect(cheapest.cost).toBe(Math.min(...attackCosts));
    expect(cheapest.firstCastMs).toBeGreaterThanOrEqual(20_000 - 100); // 100 ms tick
    expect(cheapest.firstCastMs).toBeLessThanOrEqual(30_000);
    // Higher-cost skills are documented, not forced: every first-cast is finite.
    for (const r of results) {
      expect(r.firstCastMs).toBeGreaterThan(0);
      expect(r.firstCastMsB).toBeLessThanOrEqual(r.firstCastMs);
    }
  });
});
