// @vitest-environment jsdom
// W2 visual upgrade (Task 2) — the global PixiAmbientStage + the shared-pixi
// registry. The contract under test:
//   1. the component renders the single WebGL canvas
//      `data-testid="ambient-stage"` with the e2e-observable surface
//      (`data-active-scene` / `data-ambient-paused` on the ambient-only
//      routes),
//   2. §8.5 static-equivalent: a stubbed `prefers-reduced-motion: reduce`
//      (or the rule's own `motion: false`) leaves the module-exposed
//      `driftActive` flag false — the 48 s orbit is not started,
//   3. the app registers via `getSharedPixi() !== null` while mounted and is
//      null after unmount; `whenSharedPixiReady()` resolves to the live
//      instance and rejects on unmount while pending.
//
// jsdom has no WebGL: the fake `Application` mirrors the sibling
// renderer-pixi.test.ts pattern (a stubbed `init` that settles instantly, an
// inert `stage` / `renderer.render`), so the test exercises the MOUNT /
// REGISTRY / DESTRUCTION shape, not the GPU.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { getSharedPixi, setSharedPixi as setSpy, whenSharedPixiReady } from "../engine/shared-pixi.js";
import { effectiveReduceMotion } from "../../../../packages/shared/src/skills.js";

vi.mock("pixi.js", () => ({
  ...(() => {
    class FakeContainer {
      children: unknown[] = [];
      visible = true;
      anchor = { x: 0, y: 0, set(_x: number, _y: number) {} };
      position = { x: 0, y: 0, set(_x: number, _y: number) {} };
      addChild(...c: unknown[]) {
        this.children.push(...c);
      }
      removeChildren() {
        this.children = [];
      }
      destroy() {}
    }
    class FakeTilingSprite extends FakeContainer {
      tilePosition = { x: 0, y: 0 };
      width = 0;
      height = 0;
      constructor(tex: unknown, w: number, h: number) {
        super();
        this.width = w;
        this.height = h;
        void tex;
      }
    }
    class FakeSprite extends FakeContainer {
      alpha = 1;
      tint = 0xffffff;
      width = 0;
      height = 0;
      constructor(tex: unknown, opts?: unknown) {
        super();
        this.width = (tex as { width?: number })?.width ?? 0;
        void opts;
      }
    }
    class FakeGraphics extends FakeContainer {
      clear() {
        return this;
      }
      rect(): this {
        return this;
      }
      fill(): this {
        return this;
      }
      moveTo(): this {
        return this;
      }
      lineTo(): this {
        return this;
      }
      stroke(): this {
        return this;
      }
    }
    class FakeApplication {
      stage = new FakeContainer();
      renderer = { render: (_o?: unknown) => {}, resize: () => {} };
      ticker = { running: false };
      static initCalls: unknown[] = [];
      constructor() {
        // jsdom: no WebGL. The fake `init` settles instantly; a real app
        // would create one GL context here.
      }
      async init(opts: unknown) {
        FakeApplication.initCalls.push(opts);
      }
      destroy(_o?: unknown) {}
    }
    return {
      Application: FakeApplication,
      Container: FakeContainer,
      TilingSprite: FakeTilingSprite,
      Sprite: FakeSprite,
      Graphics: FakeGraphics,
    };
  })(),
}));

import { PixiAmbientStage, __ambientTestHooks } from "./pixi-ambient-stage.js";

/** jsdom has no matchMedia — stub the reduce verdict the component reads
 *  (the background.test.tsx `matchMediaMock` pattern). */
function matchMediaMock(reduce: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduce && query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  cleanup();
});

describe("PixiAmbientStage — the global one-canvas WebGL field", () => {
  // The stubbed `app.init` resolves on a microtask; flush before reading
  // the registry (the component's `.then` — which flips `inited` — is what
  // runs on that tick).
  const flush = (): Promise<void> => Promise.resolve().then(() => {});

  it("renders data-testid=\"ambient-stage\" + registers/clears the shared app", async () => {
    matchMediaMock(false);
    const { getByTestId, unmount } = render(<PixiAmbientStage />);
    const canvas = getByTestId("ambient-stage");
    // The e2e-observable surface on the ambient-only routes:
    expect(canvas.getAttribute("data-active-scene")).toBe("none");
    expect(getByTestId("ambient-stage").getAttribute("data-ambient-paused")).toBe("false");
    // 2026-12-23 registration-timing change: the slot fills only AFTER
    // `app.init` settles (never publish a renderer-less app — the firefox
    // w3-timing hang). The stub init resolves on a microtask, so flush first.
    await flush();
    expect(getSharedPixi(), "the mounted stage registered the shared app after init settled").not.toBeNull();
    unmount();
    expect(getSharedPixi(), "the unmounted stage cleared the shared app").toBeNull();
  });

  it("the ambient stage init() passes preference as an ARRAY ['webgl'] — webgpu excluded", async () => {
    // Firefox regression (w3-timing, 2026-12-23): the STRING "webgl" only
    // reorders pixi's autoDetect walk (webgl → webgpu → canvas); a swallowed
    // init failure detours into WebGPURenderer.init, which silently never
    // settles (pixijs#11928) on FF≥141/Windows — the shared ambient app would
    // never register and every downstream whenSharedPixiReady() would hang.
    // The ARRAY form is the blocklist.
    const { Application: FakeApplication } = (await import("pixi.js")) as unknown as {
      Application: { initCalls: unknown[] };
    };
    FakeApplication.initCalls.length = 0;
    matchMediaMock(false);
    const { unmount } = render(<PixiAmbientStage />);
    await flush();
    unmount();
    expect(FakeApplication.initCalls.length).toBeGreaterThan(0);
    for (const opts of FakeApplication.initCalls) {
      expect((opts as { preference?: unknown }).preference).toEqual(["webgl"]);
    }
  });

  it("reduced-motion leaves driftActive false — the 48 s orbit never starts (§8.5)", () => {
    matchMediaMock(true);
    const { unmount } = render(<PixiAmbientStage />);
    // The module-exposed flag: a t=0 static-equivalent — the drift / orbit
    // loop is NOT running.
    expect(__ambientTestHooks.driftActive(), "the reduced-motion field must not drift").toBe(false);
    unmount();
  });

  // T36 fix r1 (action 3): the drift/disabled flag must turn ON when EITHER
  // input is true — the stage's reduce verdict is the T57 resolver
  // effectiveReduceMotion(prefersReducedMotion, inGameReduceMotion), not a
  // raw matchMedia read. The stage's settings module already flows through
  // the (non-mocked) settings/settings.js — `getSetting("reduceMotion")` — so
  // each case stubs the system preference via matchMedia and the in-game
  // toggle via localStorage.
  describe("T57 effectiveReduceMotion truth table (ambient stage inputs)", () => {
    const CASES: Array<[boolean, boolean, boolean]> = [
      // [systemPrefersReduced, inGameReduceMotion, expected driftActive-off]
      [false, false, true], // neither → drift runs (motion rule on)
      [false, true, false], // in-game toggle only → drift off
      [true, false, false], // system preference only → drift off
      [true, true, false], // both → drift off
    ];
    it.each(CASES)(
      "system=%s inGame=%s → driftActive=%s",
      (system, inGame, expectDrift) => {
        vi.stubGlobal(
          "matchMedia",
          (query: string) =>
            ({
              matches: system && query === "(prefers-reduced-motion: reduce)",
              media: query,
              addEventListener: () => {},
              removeEventListener: () => {},
              dispatchEvent: () => false,
            }) as unknown as MediaQueryList,
        );
        localStorage.setItem(
          "duelbeat.settings",
          JSON.stringify({
            backgroundRule: { value: { style: "grid", dim: 0, motion: true }, rev: 1, deviceId: "t", writeId: "t" },
            reduceMotion: { value: inGame, rev: 1, deviceId: "t", writeId: "t" },
          }),
        );
        // The resolver contract (T57's F9 ruling): OR of the two raw inputs.
        expect(effectiveReduceMotion(system, inGame)).toBe(!expectDrift);
        const { unmount } = render(<PixiAmbientStage />);
        expect(__ambientTestHooks.driftActive()).toBe(expectDrift);
        unmount();
      },
    );
    it("cleans up stubs between cases", () => {
      vi.unstubAllGlobals();
      localStorage.removeItem("duelbeat.settings");
      // No stubs + no settings document: the default living field — motion on,
      // nothing reduced.
      const { unmount } = render(<PixiAmbientStage />);
      expect(__ambientTestHooks.driftActive()).toBe(true);
      unmount();
    });
  });

  it("whenSharedPixiReady() resolves to the live stage, and rejects after unmount", async () => {
    matchMediaMock(false);
    const { unmount } = render(<PixiAmbientStage />);
    // 2026-12-23: the slot fills only after app.init settles — flush first.
    await flush();
    // While mounted, sharedPixi is non-null — resolves immediately.
    const p = await whenSharedPixiReady();
    expect(p.app, "the readiness promise resolved to the live application").toBeTruthy();
    expect(p.sceneRoot).toBeTruthy();
    expect(p.ambientRoot).toBeTruthy();
    // pause/resume toggle the ambient root's visibility (Task 7 handoff).
    p.pause();
    expect(p.ambientRoot.visible).toBe(false);
    p.resume();
    expect(p.ambientRoot.visible).toBe(true);
    // Unmount → setSharedPixi(null) ran via the effect cleanup. A NEW
    // whenSharedPixiReady() call now creates a pending promise; pushing
    // setSharedPixi(null) again triggers its rejection (the "reject on
    // unmount while pending" contract for mid-flight consumers).
    unmount();
    const pending = whenSharedPixiReady();
    setSpy(null); // re-trigger the null-set so the new pending waiter rejects
    await expect(pending, "a pending readiness promise rejects on unmount").rejects.toThrow("unmounted");
  });
});
