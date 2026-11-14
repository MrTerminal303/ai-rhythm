// W5 T8 — the probe cascade (spec §3.1). The four brief cases, each pinned to
// the observable it names: retry-without-flag, no-masking (app.init called
// ONCE), no-WebGL, and the LOW_GRAPHICS budget.

import { describe, expect, it } from "vitest";
import { LOW_GRAPHICS, probeGraphicsTier, resolutionScaleForTier } from "./graphics-tier.js";

const canvas = { clientWidth: 800, clientHeight: 600 } as unknown as HTMLCanvasElement;

type InitResult = { backend: "gl" | "canvas" } | Error;

/** Stubs the pixi Application: each init call consumes the next scripted
 *  outcome and records the flag it was given. `name` mirrors pixi's renderer
 *  backend name ("webgl" = WebGL, "canvas" = the silent caveat fallback). */
function makeApp(script: InitResult[]) {
  const calls: { failIfMajorPerformanceCaveat?: boolean }[] = [];
  class FakeApp {
    renderer: { name: string } = { name: "canvas" };
    destroy(): void {}
    async init(opts: { failIfMajorPerformanceCaveat?: boolean }): Promise<void> {
      calls.push(opts);
      const next = script.shift();
      if (next === undefined) throw new Error("unscripted init call");
      if (next instanceof Error) throw next;
      this.renderer = { name: next.backend === "gl" ? "webgl" : "canvas" };
    }
  }
  return { ApplicationClass: FakeApp as never, calls };
}

describe("probeGraphicsTier — the cascade", () => {
  it("a caveat rejection retries WITHOUT the flag and selects low", async () => {
    // attempt #1 resolves on the Canvas backend (pixi swallowed the caveat);
    // attempt #2 without the flag reaches WebGL.
    const { ApplicationClass, calls } = makeApp([{ backend: "canvas" }, { backend: "gl" }]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toEqual({ tier: "low", reason: "caveat" });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.failIfMajorPerformanceCaveat).toBe(true);
    expect(calls[1]!.failIfMajorPerformanceCaveat).toBe(false);
  });

  it("an UNRELATED init error is surfaced, not masked by a second attempt (spec §3.1)", async () => {
    const shaderError = new Error("shader compile failed");
    const { ApplicationClass, calls } = makeApp([shaderError]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d.tier).toBe("unsupported");
    expect(d).toMatchObject({ reason: "init-failed", cause: shaderError });
    // THE no-masking assertion: exactly ONE app.init call.
    expect(calls).toHaveLength(1);
  });

  it("no WebGL at all → unsupported/no-webgl", async () => {
    const noGl = new Error("This browser does not support WebGL. Try using the canvas renderer");
    const { ApplicationClass, calls } = makeApp([noGl]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toMatchObject({ tier: "unsupported", reason: "no-webgl" });
    expect(calls).toHaveLength(1); // a no-WebGL failure is not a caveat → no retry
  });

  it("attempt #1 flag-on reaching WebGL is full, with no second attempt", async () => {
    const { ApplicationClass, calls } = makeApp([{ backend: "gl" }]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toEqual({ tier: "full" });
    expect(calls).toHaveLength(1);
  });
});

describe("LOW_GRAPHICS — the low tier budget", () => {
  it("disables bloom and rgbSplit, lowers the drawing buffer, caps at 60 by default", () => {
    expect(LOW_GRAPHICS.bloom).toBe(false);
    expect(LOW_GRAPHICS.rgbSplit).toBe(false);
    expect(LOW_GRAPHICS.cullBeyondWindow).toBe(true);
    expect(LOW_GRAPHICS.perFrameAlloc).toBe(false);
    expect(LOW_GRAPHICS.fpsCap).toBe(60); // P1-08: 30 is opt-in, never the default
    // The drawing buffer is SCALED (0.75), not a CSS upscale of a full-res buffer.
    expect(LOW_GRAPHICS.resolutionScale).toBe(0.75);
    expect(resolutionScaleForTier("low")).toBe(0.75);
    expect(resolutionScaleForTier("full")).toBe(1);
    expect(resolutionScaleForTier("unsupported")).toBe(1);
  });
});
