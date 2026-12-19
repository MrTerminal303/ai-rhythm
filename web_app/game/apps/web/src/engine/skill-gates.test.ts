// T57 — web release-gate validation (T56 Case B, renderer side).
//
// Validates the WEB app's two renderer maps against the shared gate:
// every v1 row must resolve in IMPLEMENTED_RENDERERS; no v1 row may
// appear in RESERVED_RENDERERS; all 8 v1.1 rows must appear in
// RESERVED_RENDERERS (fail-closed stubs).
import { describe, expect, it } from "vitest";
import { SKILLS, V1_SKILL_IDS, ALL_SKILL_IDS, validateReleaseGates } from "@airhythm/shared";
import {
  IMPLEMENTED_RENDERERS,
  RESERVED_RENDERERS,
} from "./skills-effects/index.js";

describe("T57 web release gate (T56 Case B, renderer side)", () => {
  it("all 4 v1 rows have a real entry in IMPLEMENTED_RENDERERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(IMPLEMENTED_RENDERERS[id], `v1 row '${id}' missing implemented renderer`).toBeDefined();
    }
  });

  it("no v1 row appears in RESERVED_RENDERERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(RESERVED_RENDERERS[id], `v1 row '${id}' must not point at a reserved renderer stub`).toBeUndefined();
    }
  });

  it("all 8 v1.1 rows appear in RESERVED_RENDERERS", () => {
    for (const id of ALL_SKILL_IDS) {
      if (SKILLS[id].release === "v1.1") {
        expect(RESERVED_RENDERERS[id], `v1.1 row '${id}' missing reserved renderer stub`).toBeDefined();
      }
    }
  });

  it("validateReleaseGates() reports no violation for the web renderer maps", () => {
    // The web side owns only the renderer maps; pass empty worker-side maps
    // and filter to renderer violations only (the full gate is enforced in
    // apps/worker/src/skill-gates.test.ts).
    const all = validateReleaseGates(
      V1_SKILL_IDS,
      {} as never,
      IMPLEMENTED_RENDERERS,
      {} as never,
      RESERVED_RENDERERS,
    );
    expect(all.filter((v) => v.includes("renderer") || !v.includes("gameplay handler"))).toEqual([]);
  });
});
