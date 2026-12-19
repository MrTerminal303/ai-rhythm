// T57 — worker release-gate validation (T56 Case B).
//
// Validates that every v1 row in SKILLS resolves in BOTH the worker's
// implemented gameplay-handler map AND (via web's renderer map, checked
// in apps/web) — and that no v1.1 row has been flipped to v1 without
// a real handler.
import { describe, expect, it } from "vitest";
import { SKILLS, V1_SKILL_IDS, ALL_SKILL_IDS } from "@airhythm/shared";
import {
  IMPLEMENTED_GAMEPLAY_HANDLERS,
  RESERVED_GAMEPLAY_HANDLERS,
  checkReleaseGate,
} from "./skill-handlers.js";

describe("T57 worker release gate (T56 Case B)", () => {
  it("exactly 4 rows are release='v1'; the other 8 are release='v1.1'", () => {
    expect(V1_SKILL_IDS).toHaveLength(4);
    expect(ALL_SKILL_IDS).toHaveLength(12);
    const v11 = ALL_SKILL_IDS.filter((id) => SKILLS[id].release === "v1.1");
    expect(v11).toHaveLength(8);
  });

  it("all 4 v1 rows have a real entry in IMPLEMENTED_GAMEPLAY_HANDLERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(IMPLEMENTED_GAMEPLAY_HANDLERS[id], `v1 row '${id}' missing implemented handler`).toBeDefined();
    }
  });

  it("no v1 row appears in RESERVED_GAMEPLAY_HANDLERS", () => {
    for (const id of V1_SKILL_IDS) {
      expect(RESERVED_GAMEPLAY_HANDLERS[id], `v1 row '${id}' must not point at a reserved stub`).toBeUndefined();
    }
  });

  it("all 8 v1.1 rows appear in RESERVED_GAMEPLAY_HANDLERS", () => {
    for (const id of ALL_SKILL_IDS) {
      if (SKILLS[id].release === "v1.1") {
        expect(RESERVED_GAMEPLAY_HANDLERS[id], `v1.1 row '${id}' missing reserved stub`).toBeDefined();
      }
    }
  });

  it("checkReleaseGate() returns zero violations in the current registry state", () => {
    expect(checkReleaseGate()).toEqual([]);
  });
});
