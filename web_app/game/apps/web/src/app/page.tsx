// Landing page — the Duelbeat main menu (S0).
// Task 6: the S0 interactive scene now rides the GLOBAL PixiAmbientStage
// (layout.tsx) — one shared PixiJS Application, one 1920×1080 canvas, one
// WebGL context app-wide. This page no longer owns a local `new
// Application()`: it awaits `whenSharedPixiReady()`, builds the S0 screen
// into the shared `sceneRoot` via `attach(scene, onUpdate)`, and the
// stage's shared rAF loop drives S0's `update(dt)` + `renderer.render`.
// The 1920×1080 letterbox is owned by the stage. All navigation (PLAY SOLO
// / DUEL / BEATMAP IMPORT / MUSIC LIBRARY) still happens through the Pixi
// buttons → router.push.
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Container } from "pixi.js";
import { bakeSpriteAtlas } from "../engine/atlas.js";
import { buildMainMenuScreen, type Screen0Dependencies } from "../engine/screens.js";
import { getSharedPixi, whenSharedPixiReady, type SharedPixi } from "../engine/shared-pixi.js";
import { MobileHomeMenu } from "../components/mobile-home-menu.js";

export default function LandingPage() {
  const router = useRouter();

  useEffect(() => {
    let disposed = false;
    let scene: Container | null = null;
    let screen: ReturnType<typeof buildMainMenuScreen> | null = null;
    let sharedRef: { detach: () => void } | null = null;

    void (async () => {
      // Task 6: await the SHARED stage's readiness (NOT a synchronous
      // getSharedPixi() — a cold-load child effect fires before the
      // layout's app.init() settles, so the sync read would be null).
      let shared: SharedPixi | null = null;
      try {
        shared = await whenSharedPixiReady();
      } catch {
        // Mid-flight unmount: the ambient stage's init settled into a
        // rejection while we were awaiting — cancel the attach cleanly
        // instead of an unhandled rejection.
        return;
      }
      if (disposed || !shared) return;
      sharedRef = shared;

      const atlas = bakeSpriteAtlas();

      const deps: Screen0Dependencies = {
        onPlaySolo: (poolId) => router.push(`/play?song=${poolId}`),
        onDuel: () => router.push("/room"),
        // The menu item is an import entry point. /editor is a preview route
        // that requires ?chart=<id>, supplied only after a successful import.
        onImport: () => router.push("/import"),
        onLibrary: () => router.push("/library"),
        onSelect: () => router.push("/library"),
        openRecords: () => router.push("/library"),
        onSettings: () => router.push("/settings"),
      };

      // The S0 screen builds into the shared sceneRoot: `scene` is the
      // Container the stage's rAF loop renders; `screen` is the controller
      // whose update(dt) the shared loop drives + whose destroy() cleans
      // up on unmount.
      scene = new Container();
      screen = buildMainMenuScreen(scene, deps, atlas);
      shared.attach(scene, (dt) => screen!.update(dt), "s0");
      // Task 6 e2e surface: the stage's attach() flipped `data-active-scene`
      // to "s0" (the w5-ambient spec polls for this + asserts the session's
      // ONE WebGL context — no second GL context from a second `Application`).
    })();

    return () => {
      // Unmount guard: destroy the S0 scene Container + the screen
      // controller (Graphics/Text/buttons) and detach from the shared
      // stage (drops the canvas back to pointer-events:none + aria-hidden
      // for ambient-only routes). `detach()` also flips data-active-scene
      // to "none" — the stage owns that surface.
      disposed = true;
      scene?.destroy();
      screen?.destroy();
      (getSharedPixi() ?? sharedRef)?.detach();
    };
  }, [router]);

  // No local canvas: the stage's 1920×1080 canvas (zIndex -1, behind the
  // route shell) is the shared WebGL surface. The page body is an empty
  // transparent letterbox box so the route shell's layout is unchanged.
  return (
    <>
      <MobileHomeMenu />
      <main
        className="fixed inset-0 flex items-center justify-center desktop-pixi-menu"
        style={{ background: "transparent", pointerEvents: "none" }}
      />
    </>
  );
}
