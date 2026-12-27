# W9 T44 — source-only accessibility / photosensitivity audit — 2026-12-27

Status: **SOURCE REVIEW ONLY / NOT RUN / NOT A CONFORMANCE RESULT**. No tests, browser rendering, screenshots, pixel analysis, luminance measurement, photodiode measurement, or accessibility keyboard run were performed. This report records source-observable behavior and explicitly names missing evidence. Selected criterion: WCAG 2.2 SC 2.3.1 (Level A), as chosen in the W9 plan.

## First-launch notice and motion preference source changes

- `src/components/photosensitivity-notice.tsx` mounts a native `<dialog>`, labels/describes it, places initial focus on an explicit acknowledgement button, prevents Escape dismissal until acknowledgement, persists a versioned localStorage acknowledgement, and shows again when the notice version changes. This is a code observation; keyboard focus containment, screen-reader announcement, storage-denied behavior, and real browser dialog behavior are NOT RUN.
- `src/components/motion-preference-sync.tsx` mirrors OS + in-game reduce-motion preference to `html[data-reduce-motion]`; it listens to same-tab settings events, cross-tab `storage`, and `MediaQueryList.change`, and removes listeners on unmount. Renderer/menu/background paths were wired to the same effective preference. Test coverage is authored but NOT RUN.
- Reduce Motion and Effects Off are intended to affect decorative animation only. Judgement timing and gameplay constraints have not been measured in an actual play session here.

## Source-observable repeating DOM animation rates

Nominal cycle frequency is `1000 / duration_ms`. These are source-derived periods only; they do not prove WCAG flash classification, luminance, area, or output cadence.

| Animation / source | Period | Nominal cycles/s | Notes |
|---|---:|---:|---|
| `.db-pulse-ring` / `db-pulse-ring` | 500 ms | 2.000 | opacity cycles 0.15 → 0.9 → 0; highest-frequency DOM loop found in the reviewed global CSS.
| `.db-wave` / `db-wave` | 1,200 ms | 0.833 | continuous scaleY oscillation 0.3 → 1.
| `.db-eq-bar` / `db-pulse-rail` | 1,100 ms | 0.909 | opacity 1 → 0.45; nth child periods 1,280 / 1,460 / 1,640 ms (0.781 / 0.685 / 0.610 Hz).
| `.db-pulse-rail` utility | 1,400 ms | 0.714 | opacity 1 → 0.45.
| `.db-ready-pulse` | 2,000 ms | 0.500 | box-shadow intensity changes; not a solid-field flash by source intent.
| `.db-radar-sweep` | 2,000 ms | 0.500 | continuous rotation/opacity transition.
| `.db-shockwave` | 1,600 ms | 0.625 | expanding ring with opacity fade; full-viewport-positioned visual, extent and luminance need browser measurement.
| ambient drift | 48,000 ms | 0.021 | gradient drift, not a flash by source intent.

### Game-rendered event effects / shader sources

| Source | Duration / cadence | Observed parameters | Assessment needed |
|---|---|---|---|
| `packages/shared/src/engine-flash.ts` hit / miss windows | 200 / 400 ms per target | Gameplay event windows; repeated chart events can overlap or arrive densely. | Chart-dependent flash-onset frequency and visible area; NOT MEASURED.
| `renderer-pixi.ts` miss tick | 300 ms | red `#ff5555`, alpha 0.8, receptor width `laneW - 8`, height 6 px. | Candidate red-flash content; apply the SC 2.3.1 red-flash threshold test and dense-chart cadence analysis; NOT MEASURED.
| `renderer-pixi.ts` opponent miss pane | 400 ms cull window | red `#ff5555`, alpha 0.5, rectangle `laneW - 4` × `NOTE_H`. | Candidate red-flash content; area / chromaticity / luminance / overlap NOT MEASURED.
| `renderer-pixi.ts` hit flare + spark | hit visible when target is within 220 ms; sprite pool 0 / 4 / 10 by Effects Off / Low / Full; spark alpha 0.9. | Spatially tied to receptor hit line; atlas sprite is reused. | Actual sprite dimensions, pixel area, luminance transitions and dense-note cadence need rendered capture; NOT MEASURED.
| `renderer-pixi.ts` bloom | `sin(chartTime * 0.001)` → approx 6,283 ms period (0.159 Hz) | bloom scale capped at 0.6 full, <=0.5 Low, disabled Off / low-graphics tier. | SceneRoot filter output can affect a broad region; area and luminance threshold NOT MEASURED.
| `renderer-pixi.ts` RGB split | `sin(chartTime * 0.002)` → approx 3,142 ms period (0.318 Hz) | red/blue offsets driven from a low-amplitude envelope. | Visual pixel changes / area NOT MEASURED.
| `shaders/scanline.ts` | `uTime * 0.002` → approx 3,142 ms period (0.318 Hz) | subtle scanline shader; shimmer amplitude is gated by effective reduced motion. | Pixel output / contrast transitions NOT MEASURED.
| `effects.ts` `scanlineShimmer` helper | 400 ms period (2.5 Hz) | Bounded deterministic helper. Current renderer uses the slower shader time path, not this helper. | Do not infer runtime output cadence from an unused helper.

**Important:** the source-level cycles above are not a WCAG pass. SC 2.3.1 includes the general-flash and red-flash thresholds as well as the three-flashes-per-second condition. The 300 ms / 400 ms red miss visuals are event-triggered; the maximum rate depends on actual chart content, note density, hold-tail events and overlapping notes. `bloomScale <= 0.6` is not, by itself, proof of an area/luminance threshold pass.

## Accessibility matrix corrections

`src/engine/accessibility-matrix.test.ts` previously included tautological `expect(true).toBe(true)` assertions for lane grayscale, no full-screen flash, energy-bar reactivity, the Blur-Never-Touches-HUD pixel check, and the Step 7 evidence aggregator. Those did not verify the claims. The visual / behavior rows are now explicitly `it.skip(...)` with the required browser/hardware check in the test description; the aggregator has been replaced with a source-inventory manifest assertion. This is a correction to test honesty, not a T44 pass. All these test changes are NOT RUN.

## All 220 possible V1 three-skill loadouts — unmeasured

The frozen registry contains 12 skills. `C(12,3) = 220` distinct three-skill selections. This is a complete enumeration for test planning only. **0 / 220 combinations have been measured for flash behavior in this session.** Each row remains `NOT RUN`; the list is not a pass claim.

| # | Equipped skills | T44 measurement |
|---:|---|---|
| 001 | flip, blur, shield | NOT RUN |
| 002 | flip, blur, cleanse | NOT RUN |
| 003 | flip, blur, shake | NOT RUN |
| 004 | flip, blur, fog | NOT RUN |
| 005 | flip, blur, invert | NOT RUN |
| 006 | flip, blur, fade | NOT RUN |
| 007 | flip, blur, speed | NOT RUN |
| 008 | flip, blur, score | NOT RUN |
| 009 | flip, blur, wide | NOT RUN |
| 010 | flip, blur, collide | NOT RUN |
| 011 | flip, shield, cleanse | NOT RUN |
| 012 | flip, shield, shake | NOT RUN |
| 013 | flip, shield, fog | NOT RUN |
| 014 | flip, shield, invert | NOT RUN |
| 015 | flip, shield, fade | NOT RUN |
| 016 | flip, shield, speed | NOT RUN |
| 017 | flip, shield, score | NOT RUN |
| 018 | flip, shield, wide | NOT RUN |
| 019 | flip, shield, collide | NOT RUN |
| 020 | flip, cleanse, shake | NOT RUN |
| 021 | flip, cleanse, fog | NOT RUN |
| 022 | flip, cleanse, invert | NOT RUN |
| 023 | flip, cleanse, fade | NOT RUN |
| 024 | flip, cleanse, speed | NOT RUN |
| 025 | flip, cleanse, score | NOT RUN |
| 026 | flip, cleanse, wide | NOT RUN |
| 027 | flip, cleanse, collide | NOT RUN |
| 028 | flip, shake, fog | NOT RUN |
| 029 | flip, shake, invert | NOT RUN |
| 030 | flip, shake, fade | NOT RUN |
| 031 | flip, shake, speed | NOT RUN |
| 032 | flip, shake, score | NOT RUN |
| 033 | flip, shake, wide | NOT RUN |
| 034 | flip, shake, collide | NOT RUN |
| 035 | flip, fog, invert | NOT RUN |
| 036 | flip, fog, fade | NOT RUN |
| 037 | flip, fog, speed | NOT RUN |
| 038 | flip, fog, score | NOT RUN |
| 039 | flip, fog, wide | NOT RUN |
| 040 | flip, fog, collide | NOT RUN |
| 041 | flip, invert, fade | NOT RUN |
| 042 | flip, invert, speed | NOT RUN |
| 043 | flip, invert, score | NOT RUN |
| 044 | flip, invert, wide | NOT RUN |
| 045 | flip, invert, collide | NOT RUN |
| 046 | flip, fade, speed | NOT RUN |
| 047 | flip, fade, score | NOT RUN |
| 048 | flip, fade, wide | NOT RUN |
| 049 | flip, fade, collide | NOT RUN |
| 050 | flip, speed, score | NOT RUN |
| 051 | flip, speed, wide | NOT RUN |
| 052 | flip, speed, collide | NOT RUN |
| 053 | flip, score, wide | NOT RUN |
| 054 | flip, score, collide | NOT RUN |
| 055 | flip, wide, collide | NOT RUN |
| 056 | blur, shield, cleanse | NOT RUN |
| 057 | blur, shield, shake | NOT RUN |
| 058 | blur, shield, fog | NOT RUN |
| 059 | blur, shield, invert | NOT RUN |
| 060 | blur, shield, fade | NOT RUN |
| 061 | blur, shield, speed | NOT RUN |
| 062 | blur, shield, score | NOT RUN |
| 063 | blur, shield, wide | NOT RUN |
| 064 | blur, shield, collide | NOT RUN |
| 065 | blur, cleanse, shake | NOT RUN |
| 066 | blur, cleanse, fog | NOT RUN |
| 067 | blur, cleanse, invert | NOT RUN |
| 068 | blur, cleanse, fade | NOT RUN |
| 069 | blur, cleanse, speed | NOT RUN |
| 070 | blur, cleanse, score | NOT RUN |
| 071 | blur, cleanse, wide | NOT RUN |
| 072 | blur, cleanse, collide | NOT RUN |
| 073 | blur, shake, fog | NOT RUN |
| 074 | blur, shake, invert | NOT RUN |
| 075 | blur, shake, fade | NOT RUN |
| 076 | blur, shake, speed | NOT RUN |
| 077 | blur, shake, score | NOT RUN |
| 078 | blur, shake, wide | NOT RUN |
| 079 | blur, shake, collide | NOT RUN |
| 080 | blur, fog, invert | NOT RUN |
| 081 | blur, fog, fade | NOT RUN |
| 082 | blur, fog, speed | NOT RUN |
| 083 | blur, fog, score | NOT RUN |
| 084 | blur, fog, wide | NOT RUN |
| 085 | blur, fog, collide | NOT RUN |
| 086 | blur, invert, fade | NOT RUN |
| 087 | blur, invert, speed | NOT RUN |
| 088 | blur, invert, score | NOT RUN |
| 089 | blur, invert, wide | NOT RUN |
| 090 | blur, invert, collide | NOT RUN |
| 091 | blur, fade, speed | NOT RUN |
| 092 | blur, fade, score | NOT RUN |
| 093 | blur, fade, wide | NOT RUN |
| 094 | blur, fade, collide | NOT RUN |
| 095 | blur, speed, score | NOT RUN |
| 096 | blur, speed, wide | NOT RUN |
| 097 | blur, speed, collide | NOT RUN |
| 098 | blur, score, wide | NOT RUN |
| 099 | blur, score, collide | NOT RUN |
| 100 | blur, wide, collide | NOT RUN |
| 101 | shield, cleanse, shake | NOT RUN |
| 102 | shield, cleanse, fog | NOT RUN |
| 103 | shield, cleanse, invert | NOT RUN |
| 104 | shield, cleanse, fade | NOT RUN |
| 105 | shield, cleanse, speed | NOT RUN |
| 106 | shield, cleanse, score | NOT RUN |
| 107 | shield, cleanse, wide | NOT RUN |
| 108 | shield, cleanse, collide | NOT RUN |
| 109 | shield, shake, fog | NOT RUN |
| 110 | shield, shake, invert | NOT RUN |
| 111 | shield, shake, fade | NOT RUN |
| 112 | shield, shake, speed | NOT RUN |
| 113 | shield, shake, score | NOT RUN |
| 114 | shield, shake, wide | NOT RUN |
| 115 | shield, shake, collide | NOT RUN |
| 116 | shield, fog, invert | NOT RUN |
| 117 | shield, fog, fade | NOT RUN |
| 118 | shield, fog, speed | NOT RUN |
| 119 | shield, fog, score | NOT RUN |
| 120 | shield, fog, wide | NOT RUN |
| 121 | shield, fog, collide | NOT RUN |
| 122 | shield, invert, fade | NOT RUN |
| 123 | shield, invert, speed | NOT RUN |
| 124 | shield, invert, score | NOT RUN |
| 125 | shield, invert, wide | NOT RUN |
| 126 | shield, invert, collide | NOT RUN |
| 127 | shield, fade, speed | NOT RUN |
| 128 | shield, fade, score | NOT RUN |
| 129 | shield, fade, wide | NOT RUN |
| 130 | shield, fade, collide | NOT RUN |
| 131 | shield, speed, score | NOT RUN |
| 132 | shield, speed, wide | NOT RUN |
| 133 | shield, speed, collide | NOT RUN |
| 134 | shield, score, wide | NOT RUN |
| 135 | shield, score, collide | NOT RUN |
| 136 | shield, wide, collide | NOT RUN |
| 137 | cleanse, shake, fog | NOT RUN |
| 138 | cleanse, shake, invert | NOT RUN |
| 139 | cleanse, shake, fade | NOT RUN |
| 140 | cleanse, shake, speed | NOT RUN |
| 141 | cleanse, shake, score | NOT RUN |
| 142 | cleanse, shake, wide | NOT RUN |
| 143 | cleanse, shake, collide | NOT RUN |
| 144 | cleanse, fog, invert | NOT RUN |
| 145 | cleanse, fog, fade | NOT RUN |
| 146 | cleanse, fog, speed | NOT RUN |
| 147 | cleanse, fog, score | NOT RUN |
| 148 | cleanse, fog, wide | NOT RUN |
| 149 | cleanse, fog, collide | NOT RUN |
| 150 | cleanse, invert, fade | NOT RUN |
| 151 | cleanse, invert, speed | NOT RUN |
| 152 | cleanse, invert, score | NOT RUN |
| 153 | cleanse, invert, wide | NOT RUN |
| 154 | cleanse, invert, collide | NOT RUN |
| 155 | cleanse, fade, speed | NOT RUN |
| 156 | cleanse, fade, score | NOT RUN |
| 157 | cleanse, fade, wide | NOT RUN |
| 158 | cleanse, fade, collide | NOT RUN |
| 159 | cleanse, speed, score | NOT RUN |
| 160 | cleanse, speed, wide | NOT RUN |
| 161 | cleanse, speed, collide | NOT RUN |
| 162 | cleanse, score, wide | NOT RUN |
| 163 | cleanse, score, collide | NOT RUN |
| 164 | cleanse, wide, collide | NOT RUN |
| 165 | shake, fog, invert | NOT RUN |
| 166 | shake, fog, fade | NOT RUN |
| 167 | shake, fog, speed | NOT RUN |
| 168 | shake, fog, score | NOT RUN |
| 169 | shake, fog, wide | NOT RUN |
| 170 | shake, fog, collide | NOT RUN |
| 171 | shake, invert, fade | NOT RUN |
| 172 | shake, invert, speed | NOT RUN |
| 173 | shake, invert, score | NOT RUN |
| 174 | shake, invert, wide | NOT RUN |
| 175 | shake, invert, collide | NOT RUN |
| 176 | shake, fade, speed | NOT RUN |
| 177 | shake, fade, score | NOT RUN |
| 178 | shake, fade, wide | NOT RUN |
| 179 | shake, fade, collide | NOT RUN |
| 180 | shake, speed, score | NOT RUN |
| 181 | shake, speed, wide | NOT RUN |
| 182 | shake, speed, collide | NOT RUN |
| 183 | shake, score, wide | NOT RUN |
| 184 | shake, score, collide | NOT RUN |
| 185 | shake, wide, collide | NOT RUN |
| 186 | fog, invert, fade | NOT RUN |
| 187 | fog, invert, speed | NOT RUN |
| 188 | fog, invert, score | NOT RUN |
| 189 | fog, invert, wide | NOT RUN |
| 190 | fog, invert, collide | NOT RUN |
| 191 | fog, fade, speed | NOT RUN |
| 192 | fog, fade, score | NOT RUN |
| 193 | fog, fade, wide | NOT RUN |
| 194 | fog, fade, collide | NOT RUN |
| 195 | fog, speed, score | NOT RUN |
| 196 | fog, speed, wide | NOT RUN |
| 197 | fog, speed, collide | NOT RUN |
| 198 | fog, score, wide | NOT RUN |
| 199 | fog, score, collide | NOT RUN |
| 200 | fog, wide, collide | NOT RUN |
| 201 | invert, fade, speed | NOT RUN |
| 202 | invert, fade, score | NOT RUN |
| 203 | invert, fade, wide | NOT RUN |
| 204 | invert, fade, collide | NOT RUN |
| 205 | invert, speed, score | NOT RUN |
| 206 | invert, speed, wide | NOT RUN |
| 207 | invert, speed, collide | NOT RUN |
| 208 | invert, score, wide | NOT RUN |
| 209 | invert, score, collide | NOT RUN |
| 210 | invert, wide, collide | NOT RUN |
| 211 | fade, speed, score | NOT RUN |
| 212 | fade, speed, wide | NOT RUN |
| 213 | fade, speed, collide | NOT RUN |
| 214 | fade, score, wide | NOT RUN |
| 215 | fade, score, collide | NOT RUN |
| 216 | fade, wide, collide | NOT RUN |
| 217 | speed, score, wide | NOT RUN |
| 218 | speed, score, collide | NOT RUN |
| 219 | speed, wide, collide | NOT RUN |
| 220 | score, wide, collide | NOT RUN |

## Excluded / unverified evidence

| Evidence item | State | Reason / owner |
|---|---|---|
| All 220 V1 triples | NOT RUN | Requires real gameplay rendering and controlled repeatable input/chart fixtures. User/operator runs the matrix. |
| General-flash threshold | NOT RUN | Requires measurement of rendered flash size, contrast and frequency, including relevant screen/viewport combinations. |
| Red-flash threshold | NOT RUN | `#ff5555` appears in miss feedback; exact WCAG red-flash criterion must be evaluated on rendered pixels. |
| Keyboard navigation + visible focus on each DOM screen | NOT RUN | Needs the operator keyboard-driven browser audit across all in-scope screens. |
| First-launch notice keyboard/screen-reader behavior | NOT RUN | Authored source/tests only; actual browser + assistive technology check pending. |
| Effects Off / Reduce Motion gameplay equivalence | NOT RUN | Must compare judgement timing/outcomes in a live gameplay session, not merely compare code branches. |
| Blur does not affect contact/HUD | NOT RUN | Requires same-time Pixi pixel diff; test is explicitly skipped. |
| Full-screen flash absence | NOT RUN | Requires rendered output inspection; source assertion removed. |

## Operator run record

- Tested commit SHA: **fill after local run**
- Browser / OS / display: **fill**
- Viewport / DPR: **fill**
- Charts / note density / BPM: **fill**
- Effect intensity and graphics tier: **fill**
- Specific combinations actually measured: **fill exact row numbers from the 220-row table**
- Excluded combinations + reason: **fill every unmeasured row**
- General-flash threshold result: **NOT RUN**
- Red-flash threshold result: **NOT RUN**
- Keyboard / visible focus result: **NOT RUN**
- First-launch notice result: **NOT RUN**
- C10 gameplay-equivalence result: **NOT RUN**

Final status: **T44 remains OPEN.** This file is an initial source audit and exhaustive test inventory, not a flash test, accessibility test, or WCAG conformance statement.
