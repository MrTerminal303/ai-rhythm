# DUELBEAT — Frontend Visual & Architectural Upgrade Specification

> **Provenance:** This file is the verbatim `UI-UPGRADE-SPEC.md` pasted into the session
> (2026‑12‑01), committed to the tree as the reference spec for the Duelbeat visual
> upgrade. It is the source of truth for the G3/G4 bug details referenced by
> `docs/superpowers/specs/2026‑12‑01‑duelbeat‑visual‑upgrade‑design.md` and
> `docs/superpowers/plans/2026‑12‑01‑duelbeat‑visual‑upgrade.md`.
>
> **Not production architecture or a data source.** Per `DUELBEAT‑SCREEN‑DESIGN‑SPEC‑v2.md`
> §E11: the reference demo is a visual/interaction reference only. Hard‑coded numbers,
> player profiles, room state, and synthetic histograms are placeholders — never
> production truth. This spec describes the *look*; it does not override the game's
> judgement/sweep/freeze engine, AudioClock, ClockPairKeeper, or Durable‑Object wire
> contract.

---

## 1. Architectural Mandate & Layering Model

### 1.1 Hybrid Layer Separation (PixiJS Visuals + React DOM Controls)

To preserve all existing Playwright E2E selectors (`data-testid`), keyboard
traps (`Dialog`), WebAudio synchronization (`AudioClock`, `ClockPairKeeper`),
and Durable Object WebSocket contracts while upgrading every page to the
futuristic chamfered aesthetic of `DUELBEAT‑PIXI‑v8.17‑MAIN‑MENU.html`:

* **Layer 0 — Global Ambient PixiJS Stage (`<PixiAmbientStage/>`):**
  Replaces the CSS‑only `MenuBackground` in `src/app/layout.tsx` with a
  persistent, fixed `1920×1080` (CSS `aspect-ratio: 16 / 9`,
  `pointer-events: none` when ambient‑only, `aria-hidden` when no interactive
  scene is attached) WebGL canvas. Renders the `oga_grid_bg` tiling grid
  (`alpha: 0.035`), sweeping registration signal rails (`top: 24px`,
  `bottom: 1054px`), corner calibration ticks, subtle harmonic orbit rings,
  and three reactive radial light cookies. **Rule:** PixiJS on non‑gameplay
  routes (`/`, `/library`, `/room`, `/import`, `/settings`, `/calibrate`,
  `/auth`) is strictly **visual/atmospheric**; interactive forms, file
  inputs, sliders, and modals remain in React DOM directly above the Pixi
  stage. **Gameplay Exception (`/play`):** unmounts or pauses the ambient
  stage while `PixiRenderer` owns the active WebGL context.

* **Layer 1 — Interactive Pixi scenes on `/` and `/library`:** `screens.ts`
  (S0 main menu) and `screens‑songselect.ts` (S1 song select) attach their
  interactive `Container` onto the **same** `Application` (via the
  `shared‑pixi.ts` registry) instead of each creating their own. On
  `attach`, the canvas switches to `pointer-events: auto` + drops
  `aria-hidden`; on `detach` the inverse.

* **Layer 2 — DOM controls:** All forms, file inputs, sliders, and modals
  remain in React DOM directly above the Pixi stage. Every existing
  `data-testid` and accessibility attribute works without breakage.

### 1.2 Route Topology & Mode Consolidation

* **Landing Page (`/` — `src/app/page.tsx`):** Main Menu (S0). Left rail
  consolidates into two primary combat modes (`01 PLAY SOLO`, `02 DUEL`)
  alongside `03 MUSIC LIBRARY` and `04 IMPORT / EDITOR`.
* **Song Select (`/library` — `src/app/library/page.tsx` & `/select`
  redirect):** `/select` redirects permanently to `/library` (S1). Displays
  user‑imported charts and bundled tracks with live NPS histograms,
  procedural cover art, and direct SOLO or DUEL launch actions.
* **All Other Routes (`/room`, `/play`, `/import`, `/settings`,
  `/calibrate`, `/auth`):** Keep identical URLs, state machines, and DOM
  contracts, restyled with chamfered HUD geometry, `Space Grotesk` +
  `IBM Plex Mono` typography, and precision micro‑animations.

---

## 2. Design Tokens & Typography (`src/app/globals.css` & `src/app/layout.tsx`)

### 2.1 Font Unification

Replace `Inter` and `JetBrains_Mono` in `src/app/layout.tsx` with the
self‑hosted `Space Grotesk` (500, 600, 700) and `IBM Plex Mono` (600, 700)
already declared in `src/app/globals.css`.

### 2.2 Chamfered CSS Utilities

Add hardware‑chamfered clip‑paths and precision borders so React DOM panels
match `drawCutShape()` in `src/engine/widgets.ts` pixel‑for‑pixel without
blurry upscaled bitmaps:

```css
:root {
  --bg: #0a0c10;
  --surface: #12151c;
  --surface-alt: #181c26;
  --line: rgba(255, 255, 255, 0.08);
  --line-bright: rgba(232, 236, 242, 0.28);
  --text: #e8ecf2;
  --text-soft: #b8c0cc;
  --text-dim: #8e96a4;
  --you: #5ce1e6;
  --opp: #ff5c93;
  --warn: #ffc857;
  --energy: #9b8cff;
  --green: #4ade80;
}

/* Chamfered 14px oct‑frame matching Pixi drawCutShape */
.db-chamfer {
  clip-path: polygon(
    14px 0%, calc(100% - 14px) 0%,
    100% 14px, 100% calc(100% - 14px),
    calc(100% - 14px) 100%, 14px 100%,
    0% calc(100% - 14px), 0% 14px
  );
}

.db-chamfer-sm {
  clip-path: polygon(
    8px 0%, calc(100% - 8px) 0%,
    100% 8px, 100% calc(100% - 8px),
    calc(100% - 8px) 100%, 8px 100%,
    0% calc(100% - 8px), 0% 8px
  );
}

/* Hardware corner ticks & subtle scanline sheen */
.db-hud-panel {
  position: relative;
  background: linear-gradient(180deg, rgba(24, 28, 38, 0.92) 0%, rgba(18, 21, 28, 0.96) 100%);
  border: 1px solid var(--line-bright);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

@keyframes db-pulse-rail {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}
```

---

## 3. Visual Overlap & Glitch Fixes (Audit Findings)

| Bug ID | Location | Current Glitch / Overlap | Exact Fix |
|---|---|---|---|
| **G1** | `src/engine/screens.ts` (S0 Main Menu) | `orbit` center is `(670, 438)` while `coverSprite` center is `(660, 427)` — a `10px, 11px` offset causes asymmetric ring clipping against `coverFrame`. | Align `orbit.position.set(660, 427)` to match `coverSprite` and `coverFrame` center `(660, 427)`. |
| **G2** | `src/engine/screens.ts` (S0 Recent Cards) | Three `272px` cards at `x = 438 + i * 292` span `438..1294`, leaving `496px` of dead empty space on the right (`1294..1790`) under `profilePanel`. | Widen 3 cards to `w = 434`, `gap = 20` (`x = 430 + i * 454`), spanning `430..1780` to align flush with `featurePanel` (`x: 430`) and `profilePanel` (`right: 1780`). |
| **G3** | `src/engine/screens-songselect.ts` (S1 Showcase) | `previewEl` is added directly to `container` at `(1420, 792)` and collides with `keyHint` (`x: 800, y: 792`); `coverSprite` `(980, 480)` overlaps the bottom of `showArtist` `(1102, 252)` on long titles. | Anchor `previewEl` inside a dedicated status badge at `(1480, 122)` (right side of the `TRACK SHOWCASE` header rule) and clamp `showTitle` with `wordWrap: true, wordWrapWidth: 620` + max 2 lines. |
| **G4** | `src/app/play/page.tsx` & `src/ui/hud.tsx` | In Solo mode, `<Hud/>` renders centered `score / accuracy / combo` at `top-0`; in Duel mode, `opp-hud` and `own-hud` sit at `top-0 left-4 / right-4` **AND** `<Hud/>` also mounts, causing overlapping text at the top center. | Conditionally suppress `<Hud/>`'s top score/combo header in Duel mode (keeping only `judge-popup` and `KEYS` strip centered below the top rail) so `opp-hud` (left, `#FF5C93`) and `own-hud` (right, `#5CE1E6`) never collide. |
| **G5** | `src/app/settings/page.tsx` | Two separate `<section aria-label="Playfield">` blocks exist (lines ~125 and ~223), fragmenting scroll speed/downscroll from dividers/key indicators. | Merge into a single unified **Playfield & Visuals** HUD card (`grid-cols-1 md:grid-cols-2`), eliminating duplicate section headings and vertical bloat. |
| **G6** | `src/components/pick-panel.tsx` | `maxWidth: 340` cramps the 4 tabs (`Upload audio`, `Upload beatmap`, `Pool`, `YouTube (W10)`), causing awkward button text wrapping. | Widen `PickPanel` container to `maxWidth: 540` with chamfered tab pills (`.db-chamfer-sm`), clear active cyan rail, and animated progress bar. |
| **G7** | `src/engine/widgets.ts` (`makeMenuButton`) | `pointerover` calls `paint(true)` which resets `focused` to `false`, erasing keyboard focus styling when the mouse grazes a button; `pressTween` uses unmanaged `requestAnimationFrame` that leaks if destroyed mid‑press. | Track `let isHovered = false; let isFocused = false;` independently inside `makeMenuButton`, repainting from the combined state, and cancel `pressTween` in a `destroy()` hook. |

---

## 4. Page‑by‑Page Upgrade Blueprint

### 4.1 Global Ambient PixiJS Background (`src/components/pixi-ambient-stage.tsx`)

Create a shared PixiJS v8 ambient canvas component mounted once in
`src/app/layout.tsx`:

* **Renders:**
  1. `TilingSprite` of `oga_grid_bg` (`alpha: 0.035`, subtle slow drift
     `0.15px/frame` when `motion: true` and `prefers-reduced-motion` is
     false).
  2. Top (`y = 24`) and bottom (`y = 1054`) signal rails with dual
     counter‑sweeping cyan/magenta markers and corner calibration ticks.
  3. Three soft radial light cookies (`oga_light_cookie`) tinted `CYAN`
     (`0x5CE1E6`), `MAGENTA` (`0xFF5C93`), and `VIOLET` (`0x9B8CFF`) at
     `0.07` alpha orbiting slowly on a 48 s period.
* **Route Awareness:** Automatically hides (`display: none`) when
  `pathname === "/play"` so `/play` holds exclusive WebGL context ownership.

### 4.2 Shared Chrome Shell (`src/components/route-shell.tsx`)

Upgrade `RouteShell` from a narrow plain column (`max-w-3xl`) into a pro
tactical HUD workspace:

* **Top Command Header (`max-w-6xl`):**
  * Left: Four‑bar animated Duelbeat equalizer mark + `DUELBEAT //
    <SCREEN_CODE>` mono badge + `Space Grotesk` 32 px uppercase title.
  * Right: Chamfered `← RETURN TO ARENA` (`backHref`) button with cyan left
    accent rail and hover slide transition.
* **Entrance Motion:** Uses `motion` (`motion/react`) for a crisp `180 ms`
  cubic‑bezier (`[0.22, 1, 0.36, 1]`) staggered fade‑and‑rise
  (`opacity: 0 → 1, y: 10 → 0`) on panels, respecting
  `prefers-reduced-motion`.

### 4.3 Landing Page — Main Menu (`/` — `src/app/page.tsx` &
`src/engine/screens.ts`)

Upgrade `buildMainMenuScreen` to match and surpass the reference demo:

* **Two‑Mode Focus on Left Rail:**
  * `01 PLAY SOLO` (`COLORS.CYAN`, primary `h: 84`) — instant launch into
    featured track (`/play?song=pool-ascend`).
  * `02 DUEL` (`COLORS.MAGENTA`, primary `h: 84`) — enter 1v1 multiplayer
    lobby (`/room`).
  * `03 MUSIC LIBRARY` (`COLORS.VIOLET`, `h: 68`) — opens `/library` (S1).
  * `04 BEATMAP IMPORT` (`COLORS.AMBER`, `h: 68`) — opens `/import` (and
    wires `onEditor` / `openRecords` to `/import` and `/library` instead of
    no‑op `() => {}`).
* **Upgraded Center Featured Stage:**
  * Dual counter‑rotating telemetry rings (`orbitInner` rotating `+0.04
    rad/s`, `orbitOuter` dashed arc rotating `‑0.025 rad/s`) centered
    cleanly at `(660, 427)`.
  * Interactive track switcher pills (`01`, `02`, `03`) above the cover
    art allowing users to cycle featured tracks right on the landing page
    with smooth cross‑fade and live BPM/difficulty morphing.
  * 64‑bar symmetric spectrum visualizer under `MUSIC SIGNAL` with
    peak‑hold ticks in `COLORS.MAGENTA`.
* **Upgraded Right Player Signal Panel:**
  * Reads real local stats from `lastRunStore` (`src/ui/last-run.ts`) and
    `getAuthSnapshot()` (`src/auth/auth.ts`) when available, falling back
    to formatted placeholder telemetry (`985,420` / `98.54%`) **only when
    no real data exists**. No fabricated play history or PB (spec E11).

### 4.4 Music Library / Song Select (`/library` — `src/app/library/page.tsx`
& `src/engine/screens-songselect.ts`)

`/select` redirects to `/library`, making `/library` the unified Song
Select screen:

* **Bundled + Imported Hybrid Track List:**
  * Display bundled `POOL` tracks at the top with a `BUNDLED` cyan badge,
    followed by user‑imported IndexedDB charts with a `LOCAL` violet badge.
  * Preserves empty‑state `NO SONGS YET` + `IMPORT A SONG` CTA when no
    imported charts exist, or provides an `IMPORT +` header button at all
    times.
* **Dual‑Mode Launch Buttons on Showcase:**
  * **`PREVIEW` (`[P]`):** Plays audio preview and animates the 48‑bin NPS
    histogram bars in real time with a sweeping playback cursor line across
    the histogram.
  * **`PLAY SOLO` (`[ENTER]`):** Routes to `/play?song=<id>` or
    `/play?libraryChartId=<id>`.
  * **`DUEL WITH TRACK` (`[D]`):** Routes to `/room?preselect=<id>` so
    players can challenge a rival directly from the library.
* **Smooth Row Scrolling & Focus Ring:** Add mouse‑wheel scrolling and a
  glowing cyan chamfered selection bracket when >8 tracks are present so
  rows never shrink below `64px` height.

### 4.5 Room Lobby (`/room` — `src/app/room/page.tsx`,
`src/components/pick-panel.tsx`, `src/components/match-score.tsx`)

Keep all WebSocket, `AudioContext` unlock, and `PickPanel` test IDs intact
while upgrading the visual presentation:

* **Create / Join Split Stage (`!inLobby`):**
  * Two side‑by‑side chamfered cards (`grid-cols-1 md:grid-cols-2
    max-w-3xl`):
    * **Card 01 (`CREATE ARENA`):** Cyan top bar, tactical description,
      full‑width chamfered `Create a room` button
      (`data-testid="room-create"`).
    * **Card 02 (`JOIN BY CODE`):** Magenta top bar, oversized uppercase
      monospace 6‑char code input (`tracking-[0.25em] text-center
      text-2xl`, `data-testid="room-join-input"`), and `Join` button
      (`data-testid="room-join"`).
* **In‑Lobby Dual‑Slot Faceoff (`inLobby`):**
  * **Room Code Banner:** Chamfered pill displaying `ROOM CODE //
    {roomCode}` with one‑click copy‑to‑clipboard feedback.
  * **VS Faceoff Cards (slot 1 Cyan vs slot 2 Magenta):** Chamfered player
    cards with octagonal status emblems, animated `READY` lock‑in border
    pulse (`border-[#4ADE80] shadow-[0_0_24px_rgba(74,222,128,0.2)]`), and
    `WAITING FOR CHALLENGER...` radar sweep when a slot is empty.
  * **Series Scoreboard (`MatchScore`):** Render segmented diamond pips
    (`rotate-45`) instead of plain `rounded-full` dots.
  * **Countdown (`room-countdown`):** Full‑viewport radial shockwave ring
    behind the `5xl` monospace countdown number (`3 · 2 · 1`).

### 4.6 Gameplay Arena (`/play` — `src/app/play/page.tsx`,
`src/engine/renderer-pixi.ts`, `src/ui/hud.tsx`)

Keep `SoloPlayPage` and `RoomPlayPage` mechanics 100 % deterministic while
elevating visual polish:

* **PixiJS Highway Enhancements (`src/engine/renderer-pixi.ts`):**
  * Add anamorphic hit‑flare sprites (`oga_hit_flare`) and 4‑point spark
    bursts (`kenney_spark_03`) at receptor impact points (capped strictly
    by `PARTICLE_CAP[tier]` from `src/engine/effects.ts`: `off: 0, low: 4,
    full: 10`).
  * Add subtle beat‑synchronized side‑rail pulse ticks along the highway
    outer edges driven by `beatPulse()` in `effects.ts`.
  * In Duel mode (`renderDual`), render a central vertical telemetry
    divider at `x = width / 2` with a live score‑differential tug‑of‑war
    bar (Cyan vs Magenta).
* **React DOM HUD Overlays (`/play`):**
  * **Start / Loading Overlay (`phase === "idle" | "loading"`):** Replace
    bare text with a chamfered mission briefing card showing track title,
    BPM, keybind badges (`[D] [F] [J] [K]`), an animated preload progress
    bar (`preloadPct%`), and a glowing cyan `START RUN` trigger.
  * **3‑2‑1 Countdown (`phase === "countdown"`):** Animated expanding
    concentric ring around the `IBM Plex Mono` `7xl` digit.
  * **Pause & Result Dialogs (`Dialog`, `RoundResult`, `MatchResult`):**
    Restyle `Dialog` (`src/components/dialog.tsx`) with
    `.db-hud-panel.db-chamfer` framing, tabular‑nums score breakdowns, and
    color‑coded judgement bars (`PERFECT` white/cyan, `GREAT` cyan, `GOOD`
    indigo, `MISS` crimson).

### 4.7 Beatmap Import & Flux‑v1 Generator (`/import` —
`src/app/import/page.tsx`)

* **Two‑Column Tactical Dropzone Layout:**
  * Left column: Chamfered dashed‑border dropzones for **Audio File**
    (`import-audio-input`) and **Chart File** (`import-file-input`) with
    file‑loaded status badges and duration/size readouts.
  * Right column: **Auto‑Chart Synthesis (`flux-v1`)** panel with animated
    waveform progress bar during generation (`generate-progress`),
    structured warning accordion (`import-warnings`), and dual‑action
    completion card (`Play` in `/play` or `View in Library`).

### 4.8 Settings, 16‑Tap Calibration & Auth (`/settings`, `/calibrate`,
`/auth`)

* **Settings (`/settings`):**
  * Arrange into a responsive 2‑column grid of chamfered cards:
    **01 Audio Mix** (custom‑styled cyan range tracks), **02 Playfield &
    Timing** (scroll speed, visual offset, downscroll toggle, dividers,
    key indicators), **03 4K Keybinds** (tactile keycap tiles for
    `D F J K` that glow cyan when awaiting a keystroke), and **04 Ambient
    Field & Cloud Sync**.
* **Calibrate (`/calibrate`):**
  * Replace the `h-8 w-8 rounded-full` dot with a large central
    **Acoustic Pulse Reactor** — concentric target rings that contract
    toward a center strike zone on every metronome beat, flashing cyan on
    beat impact, surrounded by 16 segmented progress ticks
    (`validPairs / 16`) and a live millisecond variance readout.
* **Auth (`/auth`):**
  * Frame inside the chamfered `.db-hud-panel` card with
    `PILOT IDENTITY // CLOUD SYNC` header, segmented `SIGN IN` /
    `CREATE ACCOUNT` mode switcher tabs, and clear guest‑mode status
    indicator.

---

## 5. Implementation Sequence & Verification Checklist

1. **Phase 1 — Foundation (`globals.css`, `layout.tsx`,
   `pixi-ambient-stage.tsx`, `route-shell.tsx`, `dialog.tsx`):**
   * Switch fonts to `Space Grotesk` + `IBM Plex Mono`.
   * Mount `PixiAmbientStage` in `layout.tsx` (replacing `MenuBackground`)
     and update `RouteShell` + `Dialog` with chamfered HUD geometry and
     `motion` entrance transitions.

2. **Phase 2 — PixiJS Screens (`widgets.ts`, `screens.ts`,
   `screens-songselect.ts`, `renderer-pixi.ts`):**
   * Fix hover/focus state decoupling in `makeMenuButton`.
   * Align `orbit` and card widths in `screens.ts` (Main Menu, Solo + Duel
     primary actions).
   * Add bundled+imported hybrid list, live preview cursor, and Duel launch
     trigger in `screens-songselect.ts` (`/library`).
   * Add hit‑flare/spark pooling (`PARTICLE_CAP` compliant) and center duel
     tug‑of‑war bar in `renderer-pixi.ts`.

3. **Phase 3 — Interactive DOM Routes (`/room`, `/play`, `/import`,
   `/settings`, `/calibrate`, `/auth`):**
   * Apply chamfered panels, fix Solo/Duel HUD overlap in `/play`, widen
     `PickPanel`, and upgrade `/calibrate` pulse reactor.

4. **Phase 4 — Automated Gate Verification:**
   * Run `npm run typecheck` (`tsc --noEmit`).
   * Run `npm test` (`vitest run`) to confirm zero regressions in
     `background.test.tsx`, `route-shell.test.tsx`, `dialog.test.tsx`,
     `room-screen.test.tsx` (if present), `library.test.tsx`, and
     `renderer-pixi.test.ts`.
   * Run `npm run e2e` (`playwright test`) to verify all `data-testid`
     hooks, focus traps (WCAG 2.4.7 / 2.4.11), and
     `prefers-reduced-motion` static equivalents remain intact.
