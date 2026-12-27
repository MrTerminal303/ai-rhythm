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
  const calls: { failIfMajorPerformanceCaveat?: boolean; preference?: unknown }[] = [];
  class FakeApp {
    renderer: { name: string } = { name: "canvas" };
    destroy(): void {}
    async init(opts: { failIfMajorPerformanceCaveat?: boolean; preference?: unknown }): Promise<void> {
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

  it("a FLAGGED attempt-#1 no-WebGL throw is the caveat signature under the array blocklist — retried", async () => {
    // pixi.js 8.23.0 (read from node_modules): with the ARRAY preference the
    // caveat flag flows through finalOptions into createContext — a refused
    // context returns null there and surfaces as pixi's GENERIC "does not
    // support WebGL" throw. There is no canvas-swallow left to observe, so
    // this throw IS the caveat signature: attempt #2 (unflagged) is the
    // empirical verdict → low/caveat when it lands WebGL.
    const noGl = new Error("This browser does not support WebGL. Try using the canvas renderer");
    const { ApplicationClass, calls } = makeApp([noGl, { backend: "gl" }]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toEqual({ tier: "low", reason: "caveat" });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.failIfMajorPerformanceCaveat).toBe(true);
    expect(calls[1]!.failIfMajorPerformanceCaveat).toBe(false);
  });

  it("no WebGL on BOTH attempts → unsupported/no-webgl", async () => {
    const noGl = new Error("This browser does not support WebGL. Try using the canvas renderer");
    const { ApplicationClass, calls } = makeApp([noGl, noGl]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toMatchObject({ tier: "unsupported", reason: "no-webgl" });
    expect(calls).toHaveLength(2); // retried once, then terminal
  });

  it("pixi's array-walk 'No available renderer' throw is retried unflagged (stale flag-blind memo)", async () => {
    // autoDetectRenderer (8.23.0) throws this when no `preference` entry is
    // supported — the flag-blind memo may be poisoned by an earlier no-flag
    // caller, so attempt #2 settles it empirically.
    const nar = new Error("No available renderer for the current environment");
    const { ApplicationClass, calls } = makeApp([nar, { backend: "gl" }]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toEqual({ tier: "low", reason: "caveat" });
    expect(calls).toHaveLength(2);
  });

  it("attempt #1 flag-on reaching WebGL is full, with no second attempt", async () => {
    const { ApplicationClass, calls } = makeApp([{ backend: "gl" }]);
    const d = await probeGraphicsTier({ canvas, ApplicationClass });
    expect(d).toEqual({ tier: "full" });
    expect(calls).toHaveLength(1);
  });

  it("the probe passes preference as an ARRAY ['webgl'] — webgpu/canvas excluded from the walk", async () => {
    // Firefox regression (w3-timing, 2026-12-23): the STRING "webgl" only
    // reorders pixi's autoDetect walk (webgl → webgpu → canvas). When the
    // caveat throw is swallowed, the walk detours into WebGPURenderer.init,
    // whose promise silently never settles (pixijs#11928) on FF≥141/Windows —
    // app.init never resolved OR rejected and webglReady never landed. The
    // ARRAY form is the blocklist: webgl throws for real, the cascade's
    // retry-without-flag handles it, and WebGPU is never entered.
    const { ApplicationClass, calls } = makeApp([{ backend: "gl" }]);
    await probeGraphicsTier({ canvas, ApplicationClass });
    expect(calls[0]!.preference).toEqual(["webgl"]);
  });

  it("a never-settling app.init hits the probe budget → low (never hangs the page)", async () => {
    // Firefox w3-timing (run 6, 2026-12-23): even with the array blocklist,
    // the FLAGGED attempt-#1 context creation on this box's Firefox neither
    // resolves nor rejects and logs nothing — a third-party promise that can
    // wedge forever on the /play critical path. The probe now bounds each
    // attempt: on expiry it commits tier "low" (the conservative budget —
    // bloom/rgbSplit off, 0.75× buffer) instead of hanging.
    class HangingApp {
      renderer: { name: string } = { name: "webgl" };
      destroy(): void {}
      async init(_opts: unknown): Promise<never> {
        return new Promise<never>(() => {}); // never settles
      }
    }
    const d = await probeGraphicsTier({
      canvas,
      ApplicationClass: HangingApp as never,
      probeTimeoutMs: 50, // test-only short bound
    });
    expect(d).toEqual({ tier: "low", reason: "caveat" });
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
