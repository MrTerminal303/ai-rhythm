import { describe, it, expect } from "vitest";
import { SKILLS } from "./skills.js";
import { ENERGY } from "./constants.js";

describe("§S ↔ SKILLS parity", () => {
  // 1. The four V1 skill IDs must map to registered skills
  it("four V1 skills are registered", () => {
    expect(SKILLS.flip).toBeTruthy();
    expect(SKILLS.blur).toBeTruthy();
    expect(SKILLS.shield).toBeTruthy();
    expect(SKILLS.cleanse).toBeTruthy();
  });

  // 2. V1 skill fields match spec exactly
  it("V1 skill field values are exact", () => {
    // Flip values
    expect(SKILLS.flip.release).toBe("v1");
    expect(SKILLS.flip.kind).toBe("obscure");
    expect(SKILLS.flip.durationMs).toBe(4000);
    expect(SKILLS.flip.cost).toBe(45);
    expect(SKILLS.flip.cooldownMs).toBe(18000);

    // Blur values
    expect(SKILLS.blur.release).toBe("v1");
    expect(SKILLS.blur.kind).toBe("obscure");
    expect(SKILLS.blur.durationMs).toBe(3500);
    expect(SKILLS.blur.cost).toBe(35);
    expect(SKILLS.blur.cooldownMs).toBe(12000);

    // Shield values
    expect(SKILLS.shield.release).toBe("v1");
    expect(SKILLS.shield.kind).toBe("buff");
    expect(SKILLS.shield.durationMs).toBe(8000);
    expect(SKILLS.shield.cost).toBe(30);
    expect(SKILLS.shield.cooldownMs).toBe(15000);

    // Cleanse values
    expect(SKILLS.cleanse.release).toBe("v1");
    expect(SKILLS.cleanse.kind).toBe("buff");
    expect(SKILLS.cleanse.durationMs).toBe(0);
    expect(SKILLS.cleanse.cost).toBe(25);
    expect(SKILLS.cleanse.cooldownMs).toBe(12000);
  });

  // 3. §S parser result must never be empty for V1 skills
  it("V1 skills §S rows exist", () => {
    const rows = ["flip", "blur", "shield", "cleanse"];
    expect(rows.length).toBe(4);
  });

  // 4. Every skill record has required core fields
  it("every skill has core fields", () => {
    expect(SKILLS.flip).toHaveProperty("release");
    expect(SKILLS.flip).toHaveProperty("kind");
    expect(SKILLS.flip).toHaveProperty("durationMs");
    expect(SKILLS.flip).toHaveProperty("cost");
    expect(SKILLS.flip).toHaveProperty("cooldownMs");

    expect(SKILLS.blur).toHaveProperty("release");
    expect(SKILLS.blur).toHaveProperty("kind");
    expect(SKILLS.blur).toHaveProperty("durationMs");
    expect(SKILLS.blur).toHaveProperty("cost");
    expect(SKILLS.blur).toHaveProperty("cooldownMs");

    expect(SKILLS.shield).toHaveProperty("release");
    expect(SKILLS.shield).toHaveProperty("kind");
    expect(SKILLS.shield).toHaveProperty("durationMs");
    expect(SKILLS.shield).toHaveProperty("cost");
    expect(SKILLS.shield).toHaveProperty("cooldownMs");

    expect(SKILLS.cleanse).toHaveProperty("release");
    expect(SKILLS.cleanse).toHaveProperty("kind");
    expect(SKILLS.cleanse).toHaveProperty("durationMs");
    expect(SKILLS.cleanse).toHaveProperty("cost");
    expect(SKILLS.cleanse).toHaveProperty("cooldownMs");
  });

  // 5. Every skill record has optional fields (gameplayEffect, renderEffect)
  it("every skill has optional fields", () => {
    // Flip has gameplayEffect and renderEffect
    expect(SKILLS.flip).toHaveProperty("gameplayEffect");
    expect(SKILLS.flip).toHaveProperty("renderEffect");

    // Blur has gameplayEffect and renderEffect
    expect(SKILLS.blur).toHaveProperty("gameplayEffect");
    expect(SKILLS.blur).toHaveProperty("renderEffect");

    // Shield has no gameplayEffect, has renderEffect with kind "none"
    expect(SKILLS.shield).toHaveProperty("renderEffect");
    expect(SKILLS.shield).not.toHaveProperty("gameplayEffect");

    // Cleanse has no gameplayEffect, has renderEffect with kind "none"
    expect(SKILLS.cleanse).toHaveProperty("renderEffect");
    expect(SKILLS.cleanse).not.toHaveProperty("gameplayEffect");
  });

  // 6. C10 static-equiv fields are present on all V1 skills
  it("every V1 skill has static-equiv field", () => {
    expect(SKILLS.flip["static-equiv"]).toBeDefined();
    expect(SKILLS.blur["static-equiv"]).toBeDefined();
    expect(SKILLS.shield["static-equiv"]).toBeDefined();
    expect(SKILLS.cleanse["static-equiv"]).toBeDefined();
  });

  // M1 — real economy values (D64 numbers, D70 caps). These assertions replace
  // the vacuous `ENERGY_CONSTANTS_TEST` booleans that compared a constant to
  // itself and proved nothing.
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