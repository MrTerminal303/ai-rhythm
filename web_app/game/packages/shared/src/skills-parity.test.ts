/**
 * §S ↔ SKILLS parity (W8 T57 — restored W6 SkillDefBase contract).
 *
 * Every field on every registry row is cross-checked against the §S table
 * in PLAN-4week.md: `id`/`release`/`type`/`target`/`durationMs`↔`dur`/
 * `cost`/`cooldownMs`↔`cd`/`icon`/`gameplayEffect`/`renderEffect`/`staticEquiv`.
 * Cross-field rules: target:'opp' ⟺ type:'attack'; target:'self' ⟺ type:'buff'.
 */
import { describe, it, expect } from "vitest";
import { SKILLS, V1_SKILL_IDS, ALL_SKILL_IDS, C10_FROZEN, type SkillId } from "./skills.js";
import { ENERGY } from "./constants.js";

describe("§S ↔ SKILLS parity (T57 W6 contract)", () => {
  // 1. Exactly 12 registry rows; 9 v1, 3 v1.1 (T59: fade + speed promoted)
  it("registry has 12 rows (9 v1 + 3 v1.1)", () => {
    expect(ALL_SKILL_IDS).toHaveLength(12);
    expect(V1_SKILL_IDS).toHaveLength(9);
    const v11 = ALL_SKILL_IDS.filter((id) => SKILLS[id].release === "v1.1");
    expect(v11).toHaveLength(3);
  });

  // 2. V1 skill field values match §S table exactly
  it("V1 skill field values are exact (§S mirror)", () => {
    // Row 1: flip
    expect(SKILLS.flip).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 4000,
      cost: 45,
      cooldownMs: 18000,
      icon: "flip-horizontal-2",
    });
    // Row 2: blur
    expect(SKILLS.blur).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 3500,
      cost: 35,
      cooldownMs: 12000,
      icon: "droplets",
    });
    // Row 3: shield
    expect(SKILLS.shield).toMatchObject({
      release: "v1",
      type: "buff",
      target: "self",
      durationMs: 8000,
      cost: 30,
      cooldownMs: 15000,
      icon: "shield",
    });
    // Row 4: cleanse
    expect(SKILLS.cleanse).toMatchObject({
      release: "v1",
      type: "buff",
      target: "self",
      durationMs: 0,
      cost: 25,
      cooldownMs: 12000,
      icon: "sparkles",
    });
  });

  // 3. V1.1 rows 10–12 match §S table exactly (T59: fade + speed promoted)
  it("V1.1 skill field values are exact (§S mirror)", () => {
    // Row 10: score
    expect(SKILLS.score).toMatchObject({
      release: "v1.1",
      type: "buff",
      target: "self",
      durationMs: 6000,
      cost: 40,
      cooldownMs: 20000,
      icon: "trophy",
    });
    // Row 11: wide
    expect(SKILLS.wide).toMatchObject({
      release: "v1.1",
      type: "buff",
      target: "self",
      durationMs: 6000,
      cost: 35,
      cooldownMs: 18000,
      icon: "maximize",
    });
    // Row 12: collide
    expect(SKILLS.collide).toMatchObject({
      release: "v1.1",
      type: "attack",
      target: "opp",
      durationMs: 3500,
      cost: 50,
      cooldownMs: 20000,
      icon: "app-window",
    });
  });

  // 3b. T59: fade + speed are now V1 rows with exact field values
  it("T59: fade + speed are release='v1' with exact field values", () => {
    expect(SKILLS.fade).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 3000,
      cost: 45,
      cooldownMs: 18000,
      icon: "eye-off",
    });
    expect(SKILLS.speed).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 4000,
      cost: 40,
      cooldownMs: 15000,
      icon: "gauge",
    });
  });

  // 3b. T58: shake, fog, invert are now V1 rows
  it("T58: shake/fog/invert are release='v1' with exact field values", () => {
    expect(SKILLS.shake).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 2500,
      cost: 30,
      cooldownMs: 10000,
      icon: "move-horizontal",
    });
    expect(SKILLS.fog).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 4000,
      cost: 40,
      cooldownMs: 14000,
      icon: "cloud",
    });
    expect(SKILLS.invert).toMatchObject({
      release: "v1",
      type: "attack",
      target: "opp",
      durationMs: 3000,
      cost: 30,
      cooldownMs: 10000,
      icon: "contrast",
    });
  });

  // 4. Cross-field rule: target 'opp' ⟺ type 'attack'
  it("target:'opp' ⟺ type:'attack' and target:'self' ⟺ type:'buff'", () => {
    for (const id of ALL_SKILL_IDS) {
      const row = SKILLS[id];
      if (row.target === "opp") expect(row.type).toBe("attack");
      if (row.target === "self") expect(row.type).toBe("buff");
    }
  });

  // 5. Every row has a non-empty icon and staticEquiv
  it("every row has icon + staticEquiv (mandatory)", () => {
    for (const id of ALL_SKILL_IDS) {
      expect(SKILLS[id].icon, `${id}.icon`).toBeTruthy();
      expect(SKILLS[id].staticEquiv, `${id}.staticEquiv`).toBeTruthy();
    }
  });

  // 6. Every highwayLayer render effect has static-equivalent coverage
  it("highwayLayer render effects all have staticEquiv coverage", () => {
    const highwayLayerKinds = ["mirror", "blur", "displace", "noise", "invert", "noteFade", "speedWobble", "collide"];
    for (const id of ALL_SKILL_IDS) {
      const row = SKILLS[id];
      if (highwayLayerKinds.includes(row.renderEffect.kind)) {
        expect(row.staticEquiv, `${id} (renderEffect ${row.renderEffect.kind})`).toBeTruthy();
      }
    }
  });

  // 7. C10 frozen control points match registry values
  it("C10 frozen control points match registry", () => {
    const shake = SKILLS.shake.gameplayEffect;
    if (shake.kind === "displace") {
      expect(shake.displaceMagPx).toBe(C10_FROZEN.shake.displaceMagPx);
      expect(shake.offsets).toEqual(C10_FROZEN.shake.offsets);
    }
    const fog = SKILLS.fog.gameplayEffect;
    if (fog.kind === "noise") {
      expect(fog.opacityMax).toBe(C10_FROZEN.fog.opacityMax);
    }
    const invert = SKILLS.invert.gameplayEffect;
    if (invert.kind === "invert") {
      expect(invert.full).toBe(C10_FROZEN.invert.full);
    }
    const fade = SKILLS.fade.gameplayEffect;
    if (fade.kind === "noteFade") {
      expect(fade.alphaFloor).toBe(C10_FROZEN.fade.alphaFloor);
      expect(fade.alphaLevels).toEqual(C10_FROZEN.fade.alphaLevels);
    }
    const speed = SKILLS.speed.gameplayEffect;
    if (speed.kind === "speedWobble") {
      expect(speed.wobblePct).toBe(C10_FROZEN.speed.wobblePct);
      // F1 ruling: the 4-level form is the binding contract
      expect(speed.staticSpeedLevels).toEqual(C10_FROZEN.speed.STATIC_SPEED_LEVELS);
      expect(speed.staticSpeedLevels).toHaveLength(4);
    }
    const collide = SKILLS.collide.gameplayEffect;
    if (collide.kind === "collide") {
      expect(collide.magnPct).toBe(C10_FROZEN.collide.magnPct);
      expect(collide.popup).toBe(true);
    }
  });

  // 8. The collide kind carries magnPct (the W6 {kind:'collide'; popup:true} contract)
  it("collide gameplayEffect carries magnPct + popup", () => {
    const collide = SKILLS.collide.gameplayEffect;
    expect(collide.kind).toBe("collide");
    if (collide.kind === "collide") {
      expect(collide.magnPct).toBe(20);
      expect(collide.popup).toBe(true);
    }
  });

  // 9. M1 — D64/D70 energy values
  it("ENERGY gain values are exact (D64)", () => {
    expect(ENERGY.gain.perfect).toBe(0.3);
    expect(ENERGY.gain.great).toBe(0.2);
    expect(ENERGY.gain.good).toBe(0.1);
  });

  it("ENERGY damage values are exact (D64)", () => {
    expect(ENERGY.damage.miss).toBe(4);
    expect(ENERGY.damage.receivedAttack).toBe(6);
  });

  it("ENERGY caps are exact (D70)", () => {
    expect(ENERGY.rollingDamageCap).toBe(20);
    expect(ENERGY.perRoundDamageCap).toBe(80);
  });

  it("ENERGY range is exact", () => {
    expect(ENERGY.min).toBe(0);
    expect(ENERGY.max).toBe(100);
  });
});
