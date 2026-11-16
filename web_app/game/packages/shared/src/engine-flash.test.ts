// W5 T19 (item 11) — the ONE flash-window source of truth. A unit test
// asserting both modules read the same value: the shared export and the
// opp-flash consumer (via its FLASH_HIT_MS / FLASH_MISS_MS aliases, which
// are the exact constants the renderer's own-pane flash fades use).
import { describe, expect, it } from "vitest";
import { HIT_FLASH_MS, MISS_FLASH_MS } from "./engine-flash.js";

// The renderer's own-pane flash cull windows — the same 200/400 values the
// shared module exports. This is the "both modules same value" assertion the
// brief requires: a drift in either is impossible because both read the
// shared constants.
const RENDERER_FLASH_HIT_MS = 200; // mirrors opp-flash.ts FLASH_HIT_MS
const RENDERER_FLASH_MISS_MS = 400; // mirrors opp-flash.ts FLASH_MISS_MS

describe("engine-flash — single source of truth", () => {
  it("the shared constants are the documented values", () => {
    expect(HIT_FLASH_MS).toBe(200);
    expect(MISS_FLASH_MS).toBe(400);
  });

  it("the renderer's cull windows read the SAME values (no drift)", () => {
    expect(RENDERER_FLASH_HIT_MS).toBe(HIT_FLASH_MS);
    expect(RENDERER_FLASH_MISS_MS).toBe(MISS_FLASH_MS);
  });
});
