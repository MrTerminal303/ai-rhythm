// T57 — web release-gate validation (T56 Case B, renderer side).
//
// Validates the WEB app's two renderer maps against the shared gate:
// every v1 row must resolve in IMPLEMENTED_RENDERERS; no v1 row may
// appear in RESERVED_RENDERERS; all 8 v1.1 rows must appear in
// RESERVED_RENDERERS (fail-closed stubs).
//
// I1 red-build: the flip tests below simulate promoting any v1.1 row to
// release='v1' WITHOUT adding a real renderer to IMPLEMENTED_RENDERERS.
// They assert the gate FAILS — if they ever pass, the gate is broken.
import { describe, expect, it } from "vitest";
import {
  SKILLS,
  V1_SKILL_IDS,
  ALL_SKILL_IDS,
  validateReleaseGates,
  type SkillId,
  type ImplementedRenderers,
  type ReservedRenderers,
  type ImplementedGameplayHandlers,
  type ReservedGameplayHandlers,
} from "@airhythm/shared";
import {
  IMPLEMENTED_RENDERERS,
  RESERVED_RENDERERS,
} from "./skills-effects/index.js";

describe("T57 web release gate (T56 Case B, renderer side)", () => {
  it("all 9 v1 rows have a real entry in IMPLEMENTED_RENDERERS (T59: fade + speed promoted)", () => {
    for (const id of V1_SKILL_IDS) {
      expect(IMPLEMENTED_RENDERERS[id], `v1 row '${id}' missing implemented renderer`).toBeDefined();
    }
  });

  it("no v1 row appears in RESERVED_RENDERERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(RESERVED_RENDERERS[id], `v1 row '${id}' must not point at a reserved renderer stub`).toBeUndefined();
    }
  });

  it("all 3 remaining v1.1 rows appear in RESERVED_RENDERERS (T59: fade + speed left)", () => {
    for (const id of ALL_SKILL_IDS) {
      if (SKILLS[id].release === "v1.1") {
        expect(RESERVED_RENDERERS[id], `v1.1 row '${id}' missing reserved renderer stub`).toBeDefined();
      }
    }
  });

  it("validateReleaseGates() reports no violation for the web renderer maps", () => {
    const all = validateReleaseGates(
      V1_SKILL_IDS,
      {} as ImplementedGameplayHandlers,
      IMPLEMENTED_RENDERERS,
      {} as ReservedGameplayHandlers,
      RESERVED_RENDERERS,
    );
    expect(all.filter((v) => v.includes("renderer") || !v.includes("gameplay handler"))).toEqual([]);
  });

  // ── I1: Red-build flip tests (renderer side) ───────────────────────
  it("I1 red-build: flipping 'score' to v1 without a real renderer FAILS the gate", () => {
    const syntheticV1Ids = [...V1_SKILL_IDS, "score" as SkillId];
    const violations = validateReleaseGates(
      syntheticV1Ids,
      {} as ImplementedGameplayHandlers,
      IMPLEMENTED_RENDERERS,
      {} as ReservedGameplayHandlers,
      RESERVED_RENDERERS,
    );
    // 'score' is in RESERVED but NOT in IMPLEMENTED → violation expected
    expect(violations.some((v) => v.includes("score"))).toBe(true);
  });

  it("I1 red-build: flipping 'collide' to v1 without a real renderer FAILS the gate", () => {
    const syntheticV1Ids = [...V1_SKILL_IDS, "collide" as SkillId];
    const violations = validateReleaseGates(
      syntheticV1Ids,
      {} as ImplementedGameplayHandlers,
      IMPLEMENTED_RENDERERS,
      {} as ReservedGameplayHandlers,
      RESERVED_RENDERERS,
    );
    expect(violations.some((v) => v.includes("collide"))).toBe(true);
  });

  it("I1 control: all 9 real v1 rows pass the gate with no renderer violations", () => {
    const violations = validateReleaseGates(
      V1_SKILL_IDS,
      {} as ImplementedGameplayHandlers,
      IMPLEMENTED_RENDERERS,
      {} as ReservedGameplayHandlers,
      RESERVED_RENDERERS,
    );
    // Filter to renderer-only violations (worker-side handler violations
    // are expected to appear when we pass empty worker maps)
    expect(violations.filter((v) => v.includes("renderer"))).toEqual([]);
  });
});
