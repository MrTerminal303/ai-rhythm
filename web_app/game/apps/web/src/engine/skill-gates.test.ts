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
  it("all 12 v1 rows have a real entry in IMPLEMENTED_RENDERERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(IMPLEMENTED_RENDERERS[id], `v1 row '${id}' missing implemented renderer`).toBeDefined();
    }
  });

  it("no v1 row appears in RESERVED_RENDERERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(RESERVED_RENDERERS[id], `v1 row '${id}' must not point at a reserved renderer stub`).toBeUndefined();
    }
  });

  it("0 v1.1 rows appear in RESERVED_RENDERERS (T61: none remain)", () => {
    for (const id of ALL_SKILL_IDS) {
      if (SKILLS[id].release === "v1.1") {
        expect(RESERVED_RENDERERS[id], `v1.1 row '${id}' missing reserved renderer stub`).toBeDefined();
      }
    }
    expect(RESERVED_RENDERERS).toEqual({});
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

  it("I1 red-build: a v1 row LOSING its real renderer FAILS the gate (collide removed synthetically)", () => {
    // Since T61 there are no v1.1 rows left to flip, so the red-build proof
    // flips direction: remove collide's implemented entry synthetically and
    // the gate must FAIL for that row.
    const syntheticImplemented = { ...IMPLEMENTED_RENDERERS };
    delete syntheticImplemented.collide;
    const violations = validateReleaseGates(
      V1_SKILL_IDS,
      {} as ImplementedGameplayHandlers,
      syntheticImplemented,
      {} as ReservedGameplayHandlers,
      RESERVED_RENDERERS,
    );
    expect(violations.some((v) => v.includes("collide"))).toBe(true);
  });

  it("I1 control: all 12 real v1 rows pass the gate with no renderer violations", () => {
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
