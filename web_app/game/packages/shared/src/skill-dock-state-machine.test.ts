import { describe, it, expect } from "vitest";
import { updateDockSlotState, DockSlotDeps } from "./skill-dock-state-machine.js";
import { SKILLS } from "./skills.js";

/** Minimal in-phase deps; override what the case needs. */
function deps(overrides: Partial<DockSlotDeps> = {}): DockSlotDeps {
  return {
    energy: 100,
    cooldownRemainingMs: 0,
    activeBuffRemainingMs: undefined,
    first8s: false,
    last5s: false,
    inPlaying: true,
    skillId: "flip",
    ...overrides,
  };
}

describe("skill dock state machine — registry-driven (§S)", () => {
  // (a) A buff row (shield, kind from the registry) reports "active" while a
  // buff duration remains, and "cooling" once it is in cooldown.
  it("buff row (shield) is active while buff time remains", () => {
    expect(SKILLS.shield.kind).toBe("buff"); // sanity: registry says buff
    expect(
      updateDockSlotState(deps({ skillId: "shield", activeBuffRemainingMs: 5000 }))
    ).toBe("active");
  });

  it("buff row falls back to cooling after the buff expires", () => {
    expect(
      updateDockSlotState(
        deps({ skillId: "shield", activeBuffRemainingMs: 0, cooldownRemainingMs: 3000 })
      )
    ).toBe("cooling");
  });

  // (b) A non-buff row (flip, kind "obscure") does NOT take the active branch
  // even when a buff-remaining value is present — data-driven off kind.
  it("non-buff row (flip) ignores activeBuffRemainingMs", () => {
    expect(SKILLS.flip.kind).toBe("obscure"); // sanity: registry says obscure
    expect(
      updateDockSlotState(deps({ skillId: "flip", activeBuffRemainingMs: 5000 }))
    ).toBe("ready");
  });

  // (c) Low-energy triggers off the registry cost (flip = 45), not a copy.
  it("low-energy uses the registry cost (flip=45)", () => {
    expect(SKILLS.flip.cost).toBe(45); // sanity: registry value
    expect(updateDockSlotState(deps({ skillId: "flip", energy: 44 }))).toBe("low-energy");
    expect(updateDockSlotState(deps({ skillId: "flip", energy: 45 }))).toBe("ready");
  });
});
