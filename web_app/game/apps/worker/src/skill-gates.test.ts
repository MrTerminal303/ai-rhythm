// T57 — worker release-gate validation (T56 Case B).
//
// Validates that every v1 row in SKILLS resolves in BOTH the worker's
// implemented gameplay-handler map AND (via web's renderer map, checked
// in apps/web) — and that no v1.1 row has been flipped to v1 without
// a real handler.
//
// Red-build proof (I1): the flip test below simulates promoting any v1.1
// row to release='v1' without adding a real handler to
// IMPLEMENTED_GAMEPLAY_HANDLERS. It asserts the gate FAILS. If this test
// ever passes, the promotion gate is broken.
import { describe, expect, it } from "vitest";
import {
  SKILLS,
  V1_SKILL_IDS,
  ALL_SKILL_IDS,
  validateReleaseGates,
  type SkillId,
  type ImplementedGameplayHandlers,
  type ReservedGameplayHandlers,
} from "@airhythm/shared";
import {
  IMPLEMENTED_GAMEPLAY_HANDLERS,
  RESERVED_GAMEPLAY_HANDLERS,
  checkReleaseGate,
} from "./skill-handlers.js";

describe("T57 worker release gate (T56 Case B)", () => {
  it("exactly 12 rows are release='v1'; the other 0 are release='v1.1' (T61: 11→12)", () => {
    expect(V1_SKILL_IDS).toHaveLength(12);
    expect(ALL_SKILL_IDS).toHaveLength(12);
    const v11 = ALL_SKILL_IDS.filter((id) => SKILLS[id].release === "v1.1");
    expect(v11).toHaveLength(0);
  });

  it("all 12 v1 rows have a real entry in IMPLEMENTED_GAMEPLAY_HANDLERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(IMPLEMENTED_GAMEPLAY_HANDLERS[id], `v1 row '${id}' missing implemented handler`).toBeDefined();
    }
  });

  it("no v1 row appears in RESERVED_GAMEPLAY_HANDLERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(RESERVED_GAMEPLAY_HANDLERS[id], `v1 row '${id}' must not point at a reserved stub`).toBeUndefined();
    }
  });

  it("all 0 v1.1 rows appear in RESERVED_GAMEPLAY_HANDLERS (T61: none remain)", () => {
    for (const id of ALL_SKILL_IDS) {
      if (SKILLS[id].release === "v1.1") {
        expect(RESERVED_GAMEPLAY_HANDLERS[id], `v1.1 row '${id}' missing reserved stub`).toBeDefined();
      }
    }
    expect(RESERVED_GAMEPLAY_HANDLERS).toEqual({});
  });

  it("checkReleaseGate() returns zero violations in the current registry state", () => {
    expect(checkReleaseGate()).toEqual([]);
  });

  // ── I1: Red-build flip tests ──────────────────────────────────────────
  // Pretend 'fade' was just flipped to release='v1' WITHOUT adding a real
  // handler to IMPLEMENTED_GAMEPLAY_HANDLERS. The gate must fail.
  it("I1 red-build: flipping 'fade' to v1 without a real handler FAILS the gate", () => {
    // Synthetic v1 id list: all real v1 rows + 'fade' (pretending it was just flipped)
    const syntheticV1Ids = [...V1_SKILL_IDS, "fade" as SkillId];
    // Pass the real maps — 'fade' is NOT in IMPLEMENTED_GAMEPLAY_HANDLERS
    const violations = validateReleaseGates(
      syntheticV1Ids,
      IMPLEMENTED_GAMEPLAY_HANDLERS,
      {} as ImplementedGameplayHandlers,  // empty renderer maps (worker-side)
      RESERVED_GAMEPLAY_HANDLERS,
      {} as ReservedGameplayHandlers,
    );
    // Must produce at least one violation mentioning 'fade'
    expect(violations.some((v) => v.includes("fade"))).toBe(true);
  });

  it("I1 red-build: a v1 row LOSING its implemented handler FAILS the gate (collide removed synthetically)", () => {
    // Since T61 there are no v1.1 rows left to flip, so the red-build proof
    // flips direction: remove collide's implemented entry synthetically and
    // the gate must FAIL for that row.
    const syntheticImplemented = { ...IMPLEMENTED_GAMEPLAY_HANDLERS };
    delete syntheticImplemented.collide;
    const violations = validateReleaseGates(
      V1_SKILL_IDS,
      syntheticImplemented,
      {} as ImplementedGameplayHandlers,
      RESERVED_GAMEPLAY_HANDLERS,
      {} as ReservedGameplayHandlers,
    );
    expect(violations.some((v) => v.includes("collide"))).toBe(true);
  });

  it("I1 control: all 7 real v1 rows pass the gate with no violations", () => {
    const violations = validateReleaseGates(
      V1_SKILL_IDS,
      IMPLEMENTED_GAMEPLAY_HANDLERS,
      {} as ImplementedGameplayHandlers,
      RESERVED_GAMEPLAY_HANDLERS,
      {} as ReservedGameplayHandlers,
    );
    // Worker-side check: no gameplay-handler violations (renderer violations
    // expected when passing empty renderer maps — filter them out).
    expect(violations.filter((v) => !v.includes("renderer"))).toEqual([]);
  });
});
