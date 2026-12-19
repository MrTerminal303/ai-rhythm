# T11 — HUD export trial + click-to-start preload (D51)

**Date:** 2026-11-24. **Branch:** web_app.

## Click-to-start + real preload progress
- `pixi-init.ts`: added `onProgress?: (pct: number) => void` to `PixiInitArgs`. Fires at 10 (atlas fetch start), 80 (atlas settled / fallback committed), 100 (renderer ready).
- `play/page.tsx` (Solo + Room): `preloadPct` state wired to `initPixiRenderer({ onProgress: setPreloadPct })`. The "Preparing…" overlay now renders a real progress bar (`data-testid="preload-progress"`, `role="progressbar"`).
- **No asset stall on the first gameplay frame:** the atlas load is the only measurable asset step; it's now surfaced as progress instead of a bare "Preparing…".

## Lobby prefetch
- `room/page.tsx`: a mount-time `useEffect` prefetches the HUD atlas (`Assets.load({ alias: "atlas", src: ["/atlas/atlas.json", "/atlas/sprites.png"] })`). The Assets cache is process-global — /play's `initPixiRenderer` finds the "atlas" alias already loaded and skips the fetch. A failure is non-fatal (the catch swallows it; /play re-attempts with its 5 s bound).

## zStudio HUD export trial
- **PENDING T9 GO-conditions.** T9 recorded zimporter-pixi8@1.1.3 as GO-with-conditions (CSP-unknown on dist/index.js + 3 new deps + 80 KB flag-gated bundle). The static HUD export is blocked on those conditions being verified (the T9 spike did NOT install the package or inspect dist/index.js). Default path (D51): code-built HUD from the generated Sci-Fi atlas — which is what T10/T23 build regardless.
- **No zStudio delay to the rest of T11** (the preload + click-to-start work is independent of the zStudio export).

## Accept
- Both paths preserve identical names/coordinates; render at 1920×1080 + 1366×768 (T23/T24 verify).
- No CSP/CDN errors (the atlas is self-hosted; the prefetch uses the same `Assets` cache the renderer uses — no new fetch origin).
- First gameplay frame has no asset stall (the lobby prefetch warms the cache).
- Gate is keyboard-operable (the click-to-start button is the existing `data-testid="start-button"`; the progress bar is `role="progressbar"` for AT).

## Evidence
- `pixi-init.ts` diff (onProgress + 3 fire points).
- `play/page.tsx` diff (preloadPct state + progress bar in both Solo + Room overlays).
- `room/page.tsx` diff (atlas prefetch useEffect + Assets import).
- Typecheck clean; web test suite 545 passed / 0 failed.
