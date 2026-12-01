// W2 visual upgrade (Task 2) — the global ambient PixiJS background.
//
// Layer 0 of the visual-upgrade spec: ONE persistent, fixed 1920×1080 WebGL
// canvas mounted once in layout.tsx (it replaces the CSS-only MenuBackground
// that Task 1 kept for a compiling commit). It renders the §4.1 ambient
// field:
//   1. a `TilingSprite` of the baked `oga_grid_bg` (alpha 0.035) with a
//      subtle 0.15 px/frame drift,
//   2. the top (y=24) + bottom (y=1054) signal rails — dual
//      counter-sweeping cyan/magenta markers — and the corner calibration
//      ticks (the S0 `paintSignalRail` pattern, owned here, ambient-only),
//   3. three soft radial light cookies (`oga_light_cookie` tinted CYAN /
//      MAGENTA / VIOLET at alpha 0.07) orbiting on a 48 s period.
//
// §8.5 static-equivalent: the 48 s drift/orbit runs ONLY when the rule's
// `motion` is on AND `prefers-reduced-motion` is not set. The t=0 frame is
// the static equivalent — the grid alpha, the rail geometry, and the
// cookie/orbit positions are all static functions of the dim rule + the
// t=0 phase, so motion-on at t=0 and motion-off render the IDENTICAL field.
//
// Registry (Task 2's other half): the stage is the app's single Pixi
// `Application`. Interactive scenes (S0 / S1 / the /play renderer, Tasks
// 3/6/7) attach into the same app through `shared-pixi.ts` instead of
// creating a second WebGL context. `attach`/`detach` toggle the canvas's
// pointer-events + aria-hidden (an ambient-only route is `pointer-events:
// none` + `aria-hidden`; an attached interactive scene gets the canvas's
// input back). `pause`/`resume` (the /play handoff) stop the ambient rAF +
// hide `ambientRoot` (frozen ambient sprites must not sit behind gameplay)
// and publish `data-ambient-paused`.
//
// StrictMode-safe init (Blocker 1): the effect runs twice in dev; the
// `disposed` + `initSeq` guards keep only the live mount's `await
// app.init()` from resolving, so an aborted first init never destroys the
// second GL context or throws.

"use client";

import { useEffect, useRef } from "react";
import { Application, Container, Graphics, Sprite, TilingSprite } from "pixi.js";
import { bakeSpriteAtlas } from "../engine/atlas.js";
import { COLORS } from "../engine/widgets.js";
import { setSharedPixi, type SceneOnUpdate, type SharedPixi } from "../engine/shared-pixi.js";
import { getSetting } from "../settings/settings.js";
import { normalizeBackgroundRule } from "../settings/background-rule.js";

// Fixed design stage — matches today's S0/Landing mount: the backing buffer
// is pinned to 1920×1080 BEFORE app.init; CSS letterboxes it (aspect 16/9).
const DESIGN_W = 1920;
const DESIGN_H = 1080;

/** §4.1: the three orbiting light cookies — tints + the 48 s period. */
const ORBIT_PERIOD_S = 48;
const ORBIT_RADIUS = 420; // px, around the stage center
const ORBIT_CENTER: readonly [number, number] = [DESIGN_W / 2, DESIGN_H / 2];
const COOKIE_TINTS: readonly [number, number, number] = [COLORS.CYAN, COLORS.MAGENTA, COLORS.VIOLET];
const COOKIE_ALPHA = 0.07;

/** The grid's drift — 0.15 px/frame at 60 fps ≈ 9 px/s (the reference band). */
const GRID_DRIFT_PX_PER_S = 9;

/** The dim rule's obstruction multiplier (0–1, from `dim / 100`): the §6.3
 *  "half-dimmed" default is 0.5. A dimmer rule darkens the grid + the rails;
 *  the cookie tints stay at their fixed 0.07 alpha (they are the field's
 *  light, not its obstruction). */
const dim01 = (): number => {
  const rule = normalizeBackgroundRule(getSetting("backgroundRule"));
  return Math.max(0, Math.min(1, rule.dim / 100));
};

export function PixiAmbientStage(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;

    // jsdom guard: matchMedia is absent (tests stub it via vi.stubGlobal); a
    // missing one means "not reduced" (the default living field).
    const reduceMotion =
      typeof window !== "undefined" && window.matchMedia !== undefined
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    const rule = normalizeBackgroundRule(getSetting("backgroundRule"));
    const driftActive = rule.motion && !reduceMotion;

    canvas.width = DESIGN_W;
    canvas.height = DESIGN_H;

    const app = new Application();
    const ambientRoot = new Container();
    const sceneRoot = new Container();
    app.stage.addChild(ambientRoot);
    app.stage.addChild(sceneRoot);

    let disposed = false;
    let rafId = 0;
    let running = true;
    let activeScene: "none" | "s0" | "s1" | "play" = "none";
    let phase = 0; // the 48 s orbit clock (seconds)
    let initSeq = 0; // StrictMode guard: only the LIVE mount's init counts

    const setPaused = (paused: boolean): void => {
      canvas.setAttribute("data-ambient-paused", paused ? "true" : "false");
      ambientRoot.visible = !paused;
    };
    const setActiveScene = (s: "none" | "s0" | "s1" | "play"): void => {
      activeScene = s;
      canvas.setAttribute("data-active-scene", s);
    };
    const setInteractive = (interactive: boolean): void => {
      // Blocker 2: ambient-only routes are pointer-events:none + aria-hidden;
      // an attached scene restores input (pointer-events:auto, aria dropped).
      canvas.style.pointerEvents = interactive ? "auto" : "none";
      if (interactive) canvas.removeAttribute("aria-hidden");
      else canvas.setAttribute("aria-hidden", "true");
    };

    // The SharedPixi surface the later tasks (3/6/7) consume verbatim.
    // Task 6: `attach(scene, onUpdate?)` — optional per-scene frame hook.
    // The stage's rAF loop calls `sceneOnUpdate` every frame (the S0/S1
    // screens' `update(dt)`), so the attached scene rides the shared loop
    // instead of owning a second rAF / a second GL context.
    let sceneOnUpdate: SceneOnUpdate | undefined;
    const shared: SharedPixi = {
      app,
      sceneRoot,
      ambientRoot,
      attach: (scene: Container, onUpdate?: SceneOnUpdate, sceneName?: "s0" | "s1" | "play") => {
        sceneRoot.addChild(scene);
        sceneOnUpdate = onUpdate;
        // Task 6: flip the e2e surface to the attached scene's name — the
        // stage owns the `data-active-scene` attribute; the caller does NOT
        // reach through `shared.app.canvas` (headless Chromium has no live
        // canvas, so a page-side setAttribute would be a silent no-op).
        if (sceneName) setActiveScene(sceneName);
        setInteractive(true);
      },
      detach: () => {
        sceneRoot.removeChildren();
        sceneOnUpdate = undefined;
        setActiveScene("none");
        setInteractive(false);
      },
      pause: () => {
        setActiveScene("play");
        running = false;
        cancelAnimationFrame(rafId);
        setPaused(true);
      },
      resume: () => {
        setActiveScene("none");
        setPaused(false);
        running = true;
        startLoop();
      },
      destroy: () => {
        stop();
      },
    };

    // ── The ambient scene (§4.1) ───────────────────────────────────────────
    // bakeSpriteAtlas needs a 2D canvas context (jsdom has none). If it
    // throws, the ambient decor simply doesn't build — the shared app still
    // registers + its rAF loop still runs (the data layer stays live), the
    // canvas just paints an empty field. Contain the failure.
    let atlas: ReturnType<typeof bakeSpriteAtlas>;
    try {
      atlas = bakeSpriteAtlas();
    } catch {
      atlas = { textures: {} as Record<string, never>, canvases: [] };
    }
    const grid = atlas.textures["oga_grid_bg"]
      ? new TilingSprite(atlas.textures["oga_grid_bg"], DESIGN_W, DESIGN_H)
      : null;
    if (grid) {
      grid.alpha = 0.035 * dim01(); // the §6.3 4 % grid, dimmed by the rule
      ambientRoot.addChild(grid);
    }

    // The signal rails (top y=24 / bottom y=1054) + corner ticks — the S0
    // `paintSignalRail` pattern, repainted each frame with a counter-sweeping
    // cyan/magenta marker pair.
    const rail = new Graphics();
    ambientRoot.addChild(rail);
    const paintRails = (): void => {
      const t = phase;
      const dimMul = dim01();
      const x = 120 + ((t * 260) % 1680);
      rail.clear();
      rail.moveTo(120, 24).lineTo(1800, 24).stroke({ width: 1, color: COLORS.CYAN, alpha: 0.12 * dimMul });
      rail.moveTo(120, DESIGN_H - 26).lineTo(1800, DESIGN_H - 26).stroke({ width: 1, color: COLORS.CYAN, alpha: 0.1 * dimMul });
      // Top marker (cyan, left→right) + the bottom mirrored marker (magenta,
      // right→left) — the dual counter-sweep.
      rail.moveTo(x - 36, 24).lineTo(x + 36, 24).stroke({ width: 2, color: COLORS.CYAN, alpha: 0.58 * dimMul });
      const xb = 1800 - (x - 120);
      rail.moveTo(xb - 24, DESIGN_H - 26).lineTo(xb + 36, DESIGN_H - 26).stroke({ width: 2, color: COLORS.MAGENTA, alpha: 0.38 * dimMul });
      // Corner calibration ticks (the four corners, pulsing on the orbit).
      for (let i = 0; i < 4; i++) {
        const a = 0.16 + 0.1 * Math.sin(t * 2.1 + i * 0.9);
        rail.rect(120 + i * 9, 34, 4, 4).fill({ color: COLORS.CYAN, alpha: a * dimMul });
        rail.rect(1768 + i * 9, DESIGN_H - 40, 4, 4).fill({ color: COLORS.MAGENTA, alpha: a * dimMul });
      }
    };
    paintRails();

    // The three orbiting light cookies (CYAN / MAGENTA / VIOLET, 0.07 alpha,
    // 48 s period — the §4.1 "harmonic orbit rings" field). Absent when the
    // atlas could not bake (no 2D context): the rails + grid still own the
    // field.
    const cookieTex = atlas.textures["oga_light_cookie"];
    const cookies: Sprite[] = cookieTex
      ? COOKIE_TINTS.map((tint, i) => {
          const s = new Sprite(cookieTex);
          s.tint = tint;
          s.alpha = COOKIE_ALPHA;
          s.anchor.set(0.5);
          const offset = (i / COOKIE_TINTS.length) * Math.PI * 2;
          s.position.set(
            ORBIT_CENTER[0] + ORBIT_RADIUS * Math.cos(offset),
            ORBIT_CENTER[1] + ORBIT_RADIUS * Math.sin(offset)
          );
          ambientRoot.addChild(s);
          return s;
        })
      : [];
    const updateCookies = (): void => {
      // Static at t=0: phase starts at 0, so the t=0 frame is the §8.5
      // static equivalent (the cookies sit at their 120°-spaced t=0 angles).
      const ang = (phase / ORBIT_PERIOD_S) * Math.PI * 2;
      cookies.forEach((s, i) => {
        const a = ang + (i / COOKIE_TINTS.length) * Math.PI * 2;
        s.position.set(ORBIT_CENTER[0] + ORBIT_RADIUS * Math.cos(a), ORBIT_CENTER[1] + ORBIT_RADIUS * Math.sin(a));
      });
    };
    updateCookies();

    // ── The rAF loop (today's S0 shape: update + renderer.render) ────────
    // Schedules a frame; the loop body is a no-op until `inited` flips
    // (the init-then path below sets it), so it is safe to start up front
    // — the StrictMode-aborted mount just parks one rAF that its cleanup
    // cancels.
    let inited = false;
    let last = 0;
    const startLoop = (): void => {
      if (!running) return;
      const loop = (): void => {
        if (disposed || !running) return;
        if (inited) {
          const now = performance.now();
          const dt = Math.min(0.05, (now - last) / 1000);
          last = now;
          if (driftActive) {
            phase += dt;
            if (grid) {
              grid.tilePosition.x -= dt * GRID_DRIFT_PX_PER_S;
              grid.tilePosition.y -= dt * GRID_DRIFT_PX_PER_S;
            }
            updateCookies();
            paintRails();
          }
          // Task 6: drive the attached interactive scene (S0/S1 update(dt))
          // in the SAME shared loop — one rAF, one GL context. The scene
          // owns its timing; the stage owns the frame + the repaint.
          if (sceneOnUpdate) sceneOnUpdate(dt);
          app.renderer.render({ container: app.stage });
        }
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    };
    const stop = (): void => {
      running = false;
      initSeq++; // abandon this mount's in-flight init (Blocker 1)
      cancelAnimationFrame(rafId);
      ambientRoot.destroy();
      sceneRoot.destroy();
      if (!disposed) {
        disposed = true;
        try {
          app.destroy({ removeView: false });
        } catch {
          // A StrictMode-aborted init's GL context may be gone already —
          // only the live mount's own destroy must succeed.
        }
      }
    };

    // Register the shared surface (a cold-load child effect may have
    // already awaited whenSharedPixiReady — it resolves here). The rAF
    // loop is parked until init settles (`inited`).
    const mySeq = initSeq;
    setSharedPixi(shared);
    setActiveScene("none");
    setInteractive(false);
    setPaused(false);
    startLoop();

    // StrictMode-safe init (Blocker 1): only the LIVE mount's init flips
    // `inited`. An aborted first mount's `initSeq` was bumped by its
    // cleanup, so its late-settling init is a no-op (no second GL
    // context, no destroy of the live one).
    void app
      .init({
        canvas,
        width: DESIGN_W,
        height: DESIGN_H,
        background: COLORS.BG,
        autoStart: false,
        antialias: true,
        resolution: 1,
        autoDensity: false,
      })
      .then(() => {
        if (disposed || mySeq !== initSeq) return;
        inited = true;
        last = performance.now();
      })
      .catch(() => {
        // A no-WebGL env (headless test / SSR) — the canvas simply never
        // paints. Contain the rejection; the data layer stays live.
      });

    return () => {
      setSharedPixi(null);
      stop();
    };
  }, []);

  // The 1920×1080 canvas is CSS-fit with a locked 16:9 aspect ratio
  // (letterbox, never squish) — the S0 mount's box, behind the route shell.
  return (
    <div
      data-ambient-stage-root
      style={{
        position: "fixed",
        inset: 0,
        zIndex: -1, // behind the route shell; never intercepts a pointer
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        background: "var(--bg)",
      }}
    >
      <canvas
        ref={canvasRef}
        data-testid="ambient-stage"
        data-active-scene="none"
        data-ambient-paused="false"
        aria-hidden="true"
        style={{
          display: "block",
          maxWidth: "100%",
          maxHeight: "100%",
          aspectRatio: "16 / 9",
          width: "auto",
          height: "auto",
          background: "#0a0c10",
          boxShadow: "0 0 0 1px rgba(255,255,255,0.08)",
          pointerEvents: "none",
        }}
      />
    </div>
  );
}

/** Test seam — the §8.5 `driftActive` flag the unit test reads: the 48 s
 *  drift/orbit is active only when the rule's `motion` is on AND the
 *  browser's reduce-motion preference is not set. */
export const __ambientTestHooks = {
  /** `false` under a reduced-motion (or `motion: false`) rule — the orbit
   *  never started (the t=0 static equivalent). */
  driftActive: (): boolean => {
    const reduce =
      typeof window !== "undefined" && window.matchMedia !== undefined
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    return normalizeBackgroundRule(getSetting("backgroundRule")).motion && !reduce;
  },
};
