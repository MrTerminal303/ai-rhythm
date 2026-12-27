# PLAN-4week-fast-v5.md — duelbeat V1 (supersedes v1–v4)

> Baseline Mon 2026-11-23. Deadline **Sun 2026-12-20**. Pace ~2 tasks/day → **56 tasks (T1–T56)**, 28 days.
> v5 resolves the 2026-11-24 review: **four scheduled UI tasks** now own production screen work; the demo's Sci-Fi UI and visual asset families remain in V1; prototype-generated textures are correctly classified as `owned`; D55 layout and automated gaze test are repaired; energy gains are reduced and simulated in T17; missing operational states are specified. `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` is the detailed implementation guide.
> The HTML remains a visual/interaction reference, not production architecture or authoritative gameplay data. Each task: Do · Accept · Evidence. One review/fix pass per task. Skipped test ≠ pass. D21/C7 budgets never widened. No new product features after Dec 14.
> **Current-source reconciliation (2026-12-21):** the runtime registry in `game/packages/shared/src/skills.ts` and `skills-parity.test.ts` currently define **12 `v1` skills and 0 `v1.1` skills** after the W8 T58–T61 promotions. Earlier baseline-4 and V1.1 statements below are historical planning snapshots; §S row release labels are updated here to reflect the current checked-in registry.
> **Skill system is data-driven (§S).** One registry table is the single source of truth for which skills ship, their numbers, icons, and per-skill HUD/effect behaviour. To add or swap a skill: edit one row in §S (or add one), set `release=v1`; no task number, HUD, dock, bot, energy, or loadout gate changes — they all read from §S. See §S and T56.

---

## A. REDUCTIONS — what to cut in which file

Rule: **nothing deleted, everything moved** to `archive/` (git keeps history). Live docs shrink so the agent reads less and contradicts itself less. All of A is executed in **T2** (≈1 day).

### A1. Files: new shape

| File | Now | After | Action |
|---|---|---|---|
| `PLAN.md` (original 12-week, 1151 lines) | live? | frozen | Move to `archive/PLAN-original-12w.md`. Stop reading it. |
| `PLAN-revised-after-W5-findings.md` (1274 lines) | live | **`PLAN.md` ≈ 600–650 lines** | Rename to `PLAN.md`, apply A2. Tasks/schedule = this v5 file (`TASKS.md`). |
| `PLAN-4week-fast*.md` v1–v4 | live | archive | `archive/`; only v5 is live. |
| `DECISIONS.md` (111 lines) | live | live + status column | A3. Do not rewrite old entries. |
| `EVIDENCE.md` (650 lines) | live monolith | index + split | A4. New evidence goes to `evidence/v4/*.md`, never appended to the monolith. |
| `ASSETS.csv` (1741 rows) | live | live | A5. |
| `ARCHIVE.md` (new) | — | holds moved text | Moved sections with old line ranges. |
| `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` (new live version) | v1 | live | Production screen layouts, all V1 operational states, shared Sci-Fi asset language, motion, responsive behaviour and acceptance criteria. Supersedes the first design spec. |
| `docs/design/reference/DUELBEAT-PIXI-v8.17-MAIN-MENU.html` | demo | reference only | Keep the full demo as a visual asset reference; never bundle its debug harness or fake data into production. |

### A2. PLAN-revised → PLAN.md: section by section

| § (current lines) | Cut / change | Why |
|---|---|---|
| §5.2 free-tier table (82–96) | Remove Supabase, Render, YouTube rows. Keep Cloudflare Worker/DO + Vercel only. | D53; no YouTube/Render in V1. |
| §5.5 account setup (110–125) | Cloudflare + Vercel secrets only. | Supabase demoted. |
| §6.2 diagram (146–171) | **Fix inconsistency:** top bar lists "You" left, but your highway is on the right. Mirror top bar: Opp left, You right. Replace diagram with E2 below. | HUD consistency (E1 rule R3). |
| §6.4 screens (186–200) | Hide **Auth (2)**, **Home/Library server browser (3)**, **Scoreboard (11)**, **Profile (12)**. Song pick: **remove** the disabled "YouTube – coming in V1.1" row entirely. | D47/D53. |
| §6.5.1 inventory (206–222) | Keep the selected **Kenney UI Pack – Sci-Fi** as the V1 frame family; keep the existing Kenney Particle Pack and Pattern Pack 2; retain every demo-generated frame/VFX/grid/cover asset as `owned`, plus Lucide icons and the two demo fonts. Do not add separate Light Masks or OpenGameArt flare packs for visual families already drawn by the demo. Record each actual source and generated output separately in `ASSETS.csv`; see E9/D63. Do not import demo `ASSETS_CSV_ROWS`. | User-approved Sci-Fi direction without adding redundant art packs; provenance remains accurate. |
| §6.6.2 (250–258) | Keep pooled sprite/VFX use and `ParticleContainer`; no per-hit sprite construction/destruction, no full-screen flash and no continuous decorative particle loops. | Reuse the demo’s VFX language without copying its allocation/per-frame redraw bugs. |
| §6.6.1 | Keep (song-time driver rule is core). | C-invariant. |
| §7.3 (332–345) | **Check D2** (DECISIONS: Good weight 0.5 vs PLAN 0.40). Pick the value in code, fix PLAN, HUD accuracy uses it. | Stale conflict. |
| §7.6 browser checklist (354–421, ~68 lines) | Reduce to ~15 lines: AudioContext resume gesture, visibility/blur rules, preload, memory. | Generic checklist, already implemented and tested. |
| §8.6 Window Collide (479–482) | Delete section; keep one line in §3 non-goals. | Deferred. |
| §9.2 (490–552) | Keep state table + deadlines; compress forfeit prose to 10 lines. | Implemented and tested in W5. |
| §9.4 audio transfer (576–598) | Keep; mark *uploaded-audio multiplayer = best-effort (D53)*. | Supabase storage. |
| §9.5 picker (599–609) | Remove `Server beatmaps` mode. Modes: Pool, Upload audio (+ generate), Upload beatmap. | No server library. |
| §10 YouTube (610–643) | Move 10.1–10.4 to ARCHIVE.md. **Keep §10.5 random-final pool** → renumber into §9. | V1.1. |
| §11.3 editor scope (659–679) | Keep only what T32–T38 implement (waveform, snap, tap/hold/erase/select/move, undo/redo, autosave, test-play, save/export). Everything else → "V1.1 list". | Editor-lite. |
| §12.2 adapters (727–744) | Keep osu!mania + canonical `.dbm.json`. Move StepMania/Malody/Quaver to V1.1. | D47. |
| §13.1–13.3 CRNN/ONNX contract (752–805) | Move to ARCHIVE.md (V1.1). **Write new §13: flux-v1/flux-v2 spec** (from v3 T29–T30) + fallback rules. | D54. |
| §13.4 acceptance (806–831) | Keep only the flux suite rows. | D54. |
| §14 server DB (832–866), §15 scoreboard (867–874), §16 profile/cosmetics (875–882) | Move whole block to ARCHIVE.md as "V1.1". §14.3 → one line: *guest-only*. | D47/D53. |
| §17.1 baseline (887–910) | Keep as one 12-row table "Starting state". | Needed. |
| §17.2–17.4 (911–997) | Delete; replaced by v4 task list + slip rules in this file. | Single schedule. |
| §17.5 historical (998–1152, ~155 lines): W3 carry-over C1–C14 table, W3 Track A, W5 frontend overhaul, original cut order, W4 deferred records | **Move all to ARCHIVE.md.** Biggest single saving. | History lives in git/EVIDENCE. |
| §18 settings (1153–1163) | Keep; drop "Account" row. Add settings from E8 (hit sound default, early/late, approach time). | Guest-only. |
| §19 testing (1164–1182) | Reduce to release gates in section G; remove RLS/scoreboard/Supabase CI rows. | D53. |
| §20 rules for AI (1183–1198) | Keep; add: "one review pass per task; core files (clock, judge, cast resolution) max two." | Process (A6). |
| §21 open decisions (1199–1236) | Delete resolved rows; leave only open ones (expect 0–3). | Noise. |
| §22 DoD (1237–1271) | Replace by section G. | One truth. |

Expected: 1274 → ~620 lines (−50%), all removed text preserved in `ARCHIVE.md`.

### A3. DECISIONS.md

- Add **status** suffix to rows, do not edit old text:
  - D20 (Supabase keep-alive cron) → `superseded by D53`.
  - D29 (auth + RLS + settings-sync channel) → `frozen V1.1 (code stays, not wired, not gated)`.
  - D7 stays (already "no Supabase wiring").
  - D2 (Good = 0.5) → `check vs PLAN §7.3 in T2; one wins`.
  - Any W5-T* line about scoreboard / library / auth / RLS → `frozen V1.1`.
- Append **D47–D70** (section B).

### A4. EVIDENCE.md (650 lines)

- Keep header + "status declaration" (602–650) + pool gate (301–358) in place.
- Move to `evidence/archive/`: T20b tag triage (178–300, ~120 lines), §8.5 token audit (444–534, ~90), T22.3b audio smoke (535–601, ~65), pre-Pixi perf (104–127).
- Add a 20-line index table at top: claim → file → date.
- From now on: `evidence/v4/<task>.md`, one file per task.

### A5. ASSETS.csv

- 1741 rows; ~1700 are Kenney source files in `assets/src` that never ship. **Add column `ships` (y/n)**; only rows with `ships=y` are CI-checked for license/attribution. Saves per-task churn in T48.
- Add rows (T10): selected Kenney Sci-Fi source frames (CC0), Lucide icons (ISC) ×4, generated demo art (`license=owned`), synthesized SFX (`owned`), and any new pool songs (H3). Mark source archives `ships=n` and selected optimized/generated runtime outputs `ships=y`.
- `apps/web/public/spike/*` (ONNX spike, expected_logits, `ort/*.wasm`) → `ships=n`; remove from public bundle for V1 (CRNN is V1.1). **Saves bundle size and an asset-audit surface.**

### A6. Time-saving changes (my recommendations, all optional but each saves ≥½ day)

| # | Change | Saves | Risk |
|---|---|---|---|
| R1 | **Menus stay DOM/CSS (React + shared Sci-Fi design language).** Use React/native controls with the same chamfered geometry, frame detailing, tokens and selected Kenney Sci-Fi/generated art assets as the Pixi HUD. No canvas-only buttons or inputs; DOM remains keyboard/accessibility authority. | ~1 day | none |
| R2 | **Opponent highway = "lite":** same notes, no judgement text, no combo, no particles; only lane flash on hit + red tick on miss. | ~½ day + C7 headroom | less spectacle |
| R3 | **No Pixi results screen:** ROUND_RESULT/MATCH_RESULT stay DOM (Motion). No stars, no rank art. | ~1 day | none |
| R4 | **One highway skin, one layout.** No custom geometry/lane cover/HUD toggles (already deferred §18). | — | — |
| R5 | **Review rounds:** D21-style 5–10 review rounds → 1 pass (core files 2). | ~2–3 days overall | miss a bug; mitigated by Week 4 regression |
| R6 | **Fixture route `/play?hud=<state>&gaze=1&gray=1`** freezes named HUD states and exposes the 150/300 px gaze rings plus grayscale view (E10). One screenshot test replaces repeated manual setups. | ~1 day in W4 | dev-only flag |
| R7 | Opponent energy/skill-ready display = V1.1 unless the authoritative state frame already carries energy; if it does, show three small castable-skill pips under the opponent highway. | ½ day | slight counterplay-info reduction otherwise |
| R8 | T39 solo HUD layout folds into T24; T40 editor e2e folds into T38; T42 regression + osu!mania round-trip folds into T47. T41 pool chart refresh is replaced by UI3. | 1 task-equivalent | keep regression coverage |
| R9 | `spike/` + ONNX out of the bundle (A5). | startup bytes | none |
| R10 | **No CDN at runtime.** Self-host Space Grotesk/IBM Plex Mono; bundle CSS/assets locally to satisfy CSP `default-src 'self'`. | security/availability | no remote fallback |

---

## B. DECISIONS (append to DECISIONS.md on day 1)

| ID | Decision |
|---|---|
| D47 | 4-week rebaseline. V1 = BO3 + `count(§S release=v1)` skills (baseline flip/blur/shield/cleanse; 2 if W2 slip rule fires) + browser chart generation (flux-v1/v2) + editor-lite (local). V1.1: server library/publish/scoreboard/RLS, metadata matching, BO5, YouTube, Window Collide, other formats, PWA, cosmetics, CRNN. |
| **D48** | **P-4K** amended: display-resolution target **4K → 1080p** for V1. C10 remains the accessibility invariant; “4-lane” always means chart key count, never display resolution. Needs approval (H4). |
| D49 | A1 clock-pair: 1 GPU day; if >5 ms still, pair-age cap + re-sample (D43). 5 ms never widened. |
| **D50** | `design-uiux-review` gate → eight-screen screenshot checklist (landing, picker, lobby, solo play, versus play, results, editor, settings) at 1920×1080 and 1366×768, plus E10 matrix. |
| D51 | zStudio for **static HUD layout only** (frames, slots, bars, pips). Dynamic values in code. `zimporter-pixi8` exact pin; license verified; go/no-go at T11; failure → code-built HUD from the same atlas. |
| D52 | Notes/holds = pooled Sprites, one atlas, tint; static decor cached; hit particles in `ParticleContainer`. Adopt only if T4 shows ≥10% p95 gain or fewer draw calls. |
| D53 | Supabase demoted (workflows off, guest-only, pool BO3 works with env unset). |
| D54 | Generator policy: flux-v1 default; flux-v2 promoted only after suite + blind A/B ≥2/3 + speed budget; CRNN V1.1; no silent switching. |
| **D55** | **HUD gaze rule:** everything the player must react to during play sits within **~300 px (at 1080p) of their own hit line**; everything else may sit in the center column/top bar. |
| **D56** | **HUD states use brightness/shape/position first, hue second** (peripheral-vision rule + C10). No state is distinguishable by color alone. |
| **D57** | **Layering contract:** `highwayLayer` (lanes+notes, may be filtered by Blur/Flip) < `contactLayer` (hit line, receptors, judgement, early/late — never filtered) < `hudLayer` (render group; bars, dock, panels). Blur can never touch contact or HUD (§8.5 rule 6). |
| **D58** | **Hit sound default OFF** in multiplayer (keeps telegraph/cast sounds unmasked); toggle in Settings. Solo default ON at 35%. |
| **D59** | **Dynamic text = `BitmapText`** (two installed, self-hosted fonts: numbers IBM Plex Mono, words Space Grotesk SemiBold, both OFL-1.1), updated only when the value changes or ≤30 Hz while easing. No `Text` in gameplay. |
| **D60** | **Skill icons = one Lucide SVG per §S row** (ISC) rasterized to the atlas (white, tinted at runtime). Baseline V1 = 4 icons (rows 1–4); each added row adds one icon. Kenney UI pack has no skill icons. |
| **D61** | **Superseded by D63.** Do not use `whiten.mjs` as the default path for the new chamfer/Sci-Fi frames. |
| **D62** | **Opponent highway lite (R2)** is the V1 behavior; full opponent decorations are V1.1. |
| **D63** | **Retain the demo’s Sci-Fi visual asset system in V1.** Use the real Kenney UI Pack – Sci-Fi (CC0) as the selected sourced UI frame pack; keep the existing Kenney Particle Pack and Pattern Pack 2; retain the demo’s generated chamfer/receptor/bar/slot/light/flare/spark/ring/grid textures, logo, seeded cover art, orbit/tick motif, key beams, beat ring, waveform and Web Audio synth cues. Generated textures are project-owned (`license=owned`), not Kenney/OGA assets. Keep Space Grotesk + IBM Plex Mono (OFL-1.1), Lucide SVGs (ISC), and selected Kenney Interface/Sci-fi/Digital Audio sounds (CC0; at most 8 clips). Full source archives stay `ships=n`; only selected, optimized, verified files ship. This replaces the prior standard UI pack choice with Sci-Fi UI and supersedes D61; it does **not** expand the two-art-pack limit (Kenney Sci-Fi UI + the existing Particle Pack), with Pattern Pack 2 remaining the existing background-pattern exception. Do not add a separate Kenney Light Masks or OpenGameArt Lens-Flares pack just to source textures already procedurally drawn in the demo; any later substitution requires a measured visual/performance benefit and a separate asset decision. |
| **D64** | **Energy is a scarce resource:** start hit gains at 0.2× the previous values: Perfect +0.3, Great +0.2, Good +0.1; retain Miss +4 and received-attack +6, with the existing ≤20/10 s and ≤80/round caps. T17 must simulate and tune against the target first cast ≈20–30 s; T27 validates ≥1 attack per ~30 s/player and energy not at 100% for >10 s. Do not tune by feel or bypass caps. |

---

## S. SKILL REGISTRY — single source of truth

One row per skill. **No other plan section hard-codes a skill's identity, cost, duration, cooldown, icon, render effect, or HUD state.** T19/T20 (task per in-v1 skill PAIR), E3 (#28/29/33/37), E4, E6, T25, T27, T42, and G all read from this table. To add a skill in V1.1: add one row, set `release=v1.1`; to add a skill in V1: add one row, set `release=v1` — and update the parity test. The §S table is the human-readable spec view of the runtime registry `packages/shared/src/skills.ts`; `skills-parity.test.ts` keeps them in lockstep (W6 spec §2.1b).

| # | id | type | target | dur | cost | cd | icon (Lucide, D60) | gameplayEffect | render-effect (D57 layer) | static-equiv (C10) | release |
|---|----|------|--------|-----|------|----|---------------------|----------------|---------------------------|---------------------|---------|
| 1 | `flip` | attack | opp | 4 s | 45 | 18 s | `flip-horizontal-2` | `obscure:mirror` | lane mirror `i→3−i` on `highwayLayer`; keys map to displayed columns; mapping authoritative from `fx_start` (300 ms swap is display-only, Option-A C10); judgement untouched | static: same mapping, no swap animation | **v1** |
| 2 | `blur` | attack | opp | 3.5 s | 35 | 12 s | `droplets` | `obscure:blur` | `BlurFilter` ≤6 px on `highwayLayer` only (D57), full obstruction from `fx_start` (any 300 ms ease is decorative, Option-A C10); never touches `contactLayer`/`hudLayer` | static: same 6 px obstruction, no ease | **v1** |
| 3 | `shield` | buff | self | up to 8 s | 30 | 15 s | `shield` | `shield` | blocks next valid incoming attack (consumed); steady aura outline on `scifi_panel_chamfer` family (E3 #43); blocked cast still costs attacker | static: same block, no aura pulse | **v1** |
| 4 | `cleanse` | buff | self | instant | 25 | 12 s | `sparkles` | `cleanse` | ends current negative effect on self, cancels queued telegraph, grants 4 s immunity; one-shot panel clear (E6) | static: same cancel, no flash | **v1** |

**V1 rows 5–12 (promoted in W8 T58–T61):**

| # | id | type | target | dur | cost | cd | icon | gameplayEffect | render-effect | static-equiv | release |
|---|----|------|--------|-----|------|----|------|----------------|---------------|---------------|---------|
| 5 | `shake` | attack | opp | 2.5 s | 30 | 10 s | `move-horizontal` | `displace` | highway displacement 12 px, seeded 9-offset schedule synced to beat | stepped static offset, ≤3 fixed positions, ≤2 Hz (C10) | **v1** |
| 6 | `fog` | attack | opp | 4 s | 40 | 14 s | `cloud` | `noise` | noise overlay, upper 60% of highway, opacity ≤0.6, drifting | same noise, same opacity, no drift (C10) | **v1** |
| 7 | `invert` | attack | opp | 3 s | 30 | 10 s | `contrast` | `invert` | `ColorMatrixFilter` full negative on `highwayLayer` only | same inversion, no animation (C10) | **v1** |
| 8 | `fade` | attack | opp | 3 s | 45 | 18 s | `eye-off` | `noteFade` | note alpha floors at 0.35 over effect, level [1.0, 0.7, 0.5, 0.35] | discrete alpha steps: 1.0 → 0.7 → 0.5 → 0.35 at hit line (C10) | **v1** |
| 9 | `speed` | attack | opp | 4 s | 40 | 15 s | `gauge` | `speedWobble` | scroll speed wobble ±25 % (transient; coexists with other effects); static 4-level schedule [1.25, 1.0, 0.75, 1.0] step 500 ms | fixed 4-level schedule [1.25, 1.0, 0.75, 1.0], 500 ms step (C10) | **v1** |
| 10 | `score` | buff | self | 6 s | 40 | 20 s | `trophy` | `scoreBoost` | ×1.25 points earned during effect (self buff, no layer filter) | no visual restriction (n/a) | **v1** |
| 11 | `wide` | buff | self | 6 s | 35 | 18 s | `maximize` | `wideTiming` | judgement windows +20 % (self buff, no layer filter) | no visual restriction (n/a) | **v1** |
| 12 | `collide` | attack | opp | 3.5 s | 50 | 20 s | `app-window` | `collide` | in-page pane displacement 20 % of pane width, center-merge; `popup: false` | same 20 % displacement, no popup, no drift (C10) | **v1** |

**Field semantics:**
- `type` ∈ `attack` | `buff` (replaces the W7 placeholder `kind`). `target` ∈ `self` | `opp`. Cross-field invariant: `target === 'opp' ⟺ type === 'attack'`; `target === 'self' ⟺ type === 'buff'`.
- `dur` / `cost` / `cd` are `durationMs` / `cost` / `cooldownMs` (registry field names); tuning knobs under D64.
- `icon`: one Lucide SVG name per skill (D60). T57 adds all 12 icons; T10 rasterized the 4 V1 rows.
- `gameplayEffect`: the discriminated union on `.kind` used by DO dispatch (T57 F5). Slot occupants (`mirror`/`blur`/`noise`/`invert`/`noteFade`/`displace`/`collide`) are mutually exclusive; non-occupants (`speedWobble`, self buffs `scoreBoost`/`wideTiming`) coexist.
- `render-effect`: which Pixi filter/transform is applied, and to which layer (D57: `highwayLayer` < `contactLayer` < `hudLayer`; `blur`/`flip`/`invert`/`fog`/`fade`/`speed`/`collide`/`shake` = `highwayLayer` only; `shield`/`cleanse`/`score`/`wide` = no layer filter, UI state only).
- `static-equiv`: what is drawn when Reduce-motion / Effects-Off is active (C10 invariant, frozen control points in `C10_FROZEN`). Must impose the **same** gameplay restriction; only decorative motion is removed.
- `release`: `v1` = ships in the current registry (12 rows: flip, blur, shield, cleanse, shake, fog, invert, fade, speed, score, wide, collide); no `v1.1` rows remain in the current registry. T56 Case B promotion gate: a row flips `v1.1 → v1` only in the same commit as its DO handler + renderer arm + static equivalent + icon + a11y row.
- The §S table is the human-readable view of `packages/shared/src/skills.ts`; `skills-parity.test.ts` enforces exact field correspondence.

**Task-gate reading rule (binding for sub-agents):**
- T19/T20 = one task per in-v1 skill PAIR, in registry order (T19=flip+blur, T20=shield+cleanse).
- T25 dock state machine (E4) and E3 #28/29/33/37 cover every row where `release=v1`; icon, key badge, cost, and cooldown ring are generated from the registry, not re-spelled per skill.
- T27 bot sim: `SkillBot` casts every `release=v1` attack row in a round-robin; win-rate/energy/cast-share are reported per registry `id`, not per hard-coded name.
- T42 loadout: choose K = min(3, N) of N where N = `count(release=v1)`; match-locked, no between-round swap in V1; card grid and lock logic are data-driven.
- G done criteria: "N skills" = `count(release=v1)` at the time of the Dec 14 freeze.
- T56 Case B promotion gate (`validateReleaseGates`): a row's `release` may only flip to `v1` in the same commit as its real `IMPLEMENTED_GAMEPLAY_HANDLERS` entry AND its real `IMPLEMENTED_RENDERERS` entry. T58 (shake+fog; registry also includes invert per current test contract) → N=6, T59 (invert+fade; release count recorded by the registry test) → N=8, T60 (speed+score) → N=10, T61 (wide+collide) → N=12.

---

## C. HUMAN ACTIONS (you)

| # | Action | When | Blocks |
|---|---|---|---|
| H1 | Book GPU-qualified PC + 2nd machine, 3 half-days | Nov 23 | T12, T13, T28, T46 |
| H2 | Install zStudio; Help → Connect AI (MCP); paste snippet; verify Claude lists scene | Nov 24 | T9, T11 |
| H3 | Pick 4 pool songs (CC0/CC-BY, 3–5 min, clear beat) or approve generated stopgap; send URLs + license text | Nov 24 | T6 |
| H4 | Approve D48 and D53 | Nov 23 | T2, T3, T13 |
| H5 | Chart rating of pool charts (1–5) | Dec 1, Dec 9 | T7, T30 |
| H6 | Blind A/B flux-v1 vs v2, 3 songs | Dec 8 | T30 |
| **H8** | **HUD taste check (10 min):** look at the E10 fixture screenshots at the end of T24 and T26; say "keep / change X". | Dec 4, Dec 5 | T25, T26 |
| **H9** | **Play 3 real rounds vs a friend, HUD only feedback:** can you tell without looking where you stand (score), whether you can cast, and when an attack is coming? | Dec 15 | T43 |
| H7 | Final sign-off on checklist + release tag | Dec 17, Dec 20 | T45, T52 |
| **H10** | Download/source the selected Kenney UI Pack – Sci-Fi and Kenney Interface/Sci-fi/Digital Audio CC0 packs; retain source-page/licence evidence. The existing Kenney Particle Pack and Pattern Pack 2 remain the only other art packs; demo-generated flare/light/ring/grid textures remain `owned` and do not trigger new external packs. Choose only the specific runtime files in E9. | Nov 24–25 | T10, T48 |

---

## D. RESEARCH → HUD RULES

### D1. What the sources say (and how much to trust them)

| Source | Finding used | Trust |
|---|---|---|
| [Rock Band 3 HUD analysis](https://gamedeveloper.com/design/rock-band-3-hud-analysis) (Game Developer, 2013) | Put key info **at the contact line** (overdrive/multiplier next to hit line); avoid cross-screen glances; make teammate/shared state visible at a glance; **color-code the notes themselves**, not only the lane; **don't rely on color alone** (use position too); don't shrink the chart until details are unreadable; background is less important than playable detail. | One critic's analysis of one game — treat as heuristics, not research. |
| [Perceiving without looking: HUDs for peripheral vision](https://gamedeveloper.com/design/perceiving-without-looking-designing-huds-for-peripheral-vision) (Game Developer) | Peripheral vision: low acuity → **big, bold, high-contrast** elements; **brightness** reads better than hue (e.g. a bar that brightens as it charges); avoid crowding and **similar neighbors**; **avoid character strings** (one large character OK); prefer **bars** for tracked values; **motion/brief pulses** attract attention — tune so they don't pull the eyes off the notes; peripheral reading is for experienced players, new players first learn by looking. | Practitioner article; consistent with vision science basics. |
| Established genre conventions (osu!mania, Rock Band, FNF, DJMax style) — **not sourced here, my judgement** | Judgement text appears *once* near the line and **replaces** the previous one (no stacking); combo is a big number that is glanceable; early/late is a tiny secondary cue; hit effects are short (≤150 ms); health/score tug-of-war bar at top. | Convention; validate in H9. |

Search note: I could not open a third rhythm-UI source (login wall); the two articles above are the evidence base. Everything else is flagged "convention".

### D2. Rules distilled for duelbeat

| ID | Rule | Origin |
|---|---|---|
| R1 | Gaze sits on your hit line. **Event-reactive** info (judgement, telegraph/effect panel, skill-ready pulse) ≤ ~300 px from it. The vertical energy bar is a continuous peripheral gauge (brightness only), not an event-reactive cue; slot readiness is communicated beside the hit line in the dock. | RB3 + D55 |
| R2 | One reading per element: bar = continuous value; digit = count; icon = event type. No element needs more than **4 characters** read peripherally. | peripheral article |
| R3 | **Spatial consistency:** you = right, cyan; opponent = left, magenta, everywhere (highways, top bar, share bar fill direction, panels). | plan §6.1 + RB3 "no cross-glance" |
| R4 | State = **brightness + shape + position** first; hue is an extra. | peripheral article + C10 |
| R5 | Transient changes (ready, hit, hit-by-attack) = one short pulse (≤200 ms, ≤2/s); no loops; nothing flashes >3/s (photosensitivity §6.6.3). | peripheral article + plan |
| R6 | Similar neighbors are separated: the 3 skill slots differ by **icon shape + big key digit**; energy bar (vertical) ≠ share bar (horizontal) ≠ cooldown (ring). | peripheral article |
| R7 | The playfield always wins space. HUD does not overlap lanes. Telegraph/effect panels sit **outside** the highway edges. | RB3 |
| R8 | Attack cues are **redundant**: glyph panel + highway border brightness + sound (+ cast confirmation for the attacker). | R4 |
| R9 | Opponent info = what you need to decide, not what is pretty: score share, lane hit/miss flashes, active effect. | versus design |
| R10 | HUD is song-time driven where it represents gameplay (cooldown ring, telegraph countdown, effect remaining); UI-time (Motion) only for DOM screens. | plan §6.6.1 |

---

## E. HUD DESIGN SPEC

### E1. Zones (1920×1080 stage; `ResolutionScale` to any size; min tested 1366×768)

| Zone | Contents | Distance from own hit line |
|---|---|---|
| **Z0 Playfield** | Highways: lanes, notes, holds, background pulses | — |
| **Z1 Contact** | Hit line, 4 receptors with key labels, judgement text, early/late arrow, miss tick | 0–100 px |
| **Z2 Dock** | 3 skill slots (icon, key, cost, ring) | ~120–210 px below |
| **Z3 Side panels** | Incoming-effect panel (right of your highway); cast-effect panel (left of opponent highway) | ≤300 px |
| **Z4 Energy** | Vertical energy bar on the inner edge of your highway, with cost ticks | ~300 px (adjacent) |
| **Z5 Center column** | Combo, accuracy, round pips | glanceable, big digits |
| **Z6 Top bar** | Names, scores, share bar | look-only |
| **Z7 Overlay** | Countdown 3-2-1, rejection hint, pause (solo) | event-driven |

### E2. Coordinates (reference px, top-left origin)

```
x:   184        760   1090 1160                1736        1920
     ┌───────────┬─────┬────┬───────────────────┐
y=0  │ TOP BAR: [Opp name · score] ║ share bar 660–1260 ║ [score · You name] │ h 56
y=72 │ OPP HIGHWAY│ CENTER   │E│ YOUR HIGHWAY    │
     │ 184–760    │ COMBO*   │n│ 1160–1736       │
     │ (lite)     │ ACC      │e│ lane w=144      │
     │            │ ROUND ●○○│r│                 │
     │            │          │g│                 │
y=840│ ──opp hit line────────── ──── your hit line ────
     │ receptors y 824–888 (64 high, 136 wide, 4 per highway)
y=896│ JUDGEMENT / E-L row (solo uses hit-error bar)
y=964│ DOCK: slots 88×88 at x=1292,1404,1516
y=892│ OPP cast panel x=184–280, y=892–988; YOUR effect panel x=1640–1736, y=892–988
```

- Scroll area y 72–840 (768 px). Own lanes x = 1160 + 144·i. Opp lanes x = 184 + 144·i. Own center x = 1448; opp center x = 472.
- Center column x 760–1090 (text right-aligned at x=1090). **Energy bar** x 1124–1148, y 120–840 (fills from bottom). It is a peripheral continuous gauge (`reactive:false` in the D55 registry); the slot-ready pulse is the actionable cue near the hit line.
- **Your effect panel:** x 1640–1736, y 892–988; center (1688,940), ≈260 px from your hit-line center (1448,840). **Opponent cast panel:** x 184–280, y 892–988; center (232,940), ≈260 px from opponent hit-line center (472,840). These sit below the hit line and do not cover notes or lanes.
- Rejection hint: x 1270, y 1008, right-aligned; keep it ≤300 px from own hit-line center or place the reason in the dock state.
- **Combo placement A/B (H8):** A = contact row centered at (1448,920), 80 px from gaze origin; B = behind the note stream at (1448,560), alpha 0.55–0.65, 280 px from gaze origin. Capture both fixtures and choose the clearer layout. Default if no preference/evidence = A. Do not put combo in the far center column at x≈1090,y=330. Keep judgement/E-L/error cues from crowding the same row.
- Solo variant (E7): one highway centered (x 672–1248); shared contact/judgement/combo components are reused; score and accuracy sit near the playfield; no opponent, energy, dock or effect panels. Solo hit-error bar replaces E/L arrows.
- At 1366×768, keep DOM labels ≥12 CSS px, body ≥14 px, controls ≥16 px; Pixi labels remain ≥20 reference px (≈14 px after 0.711 scaling). Never shrink essential text below these minima.

### E3. Element table — every element mapped to existing assets

Atlas sources: selected real Kenney UI Pack – Sci-Fi files under `assets/src/kenney-ui-sci-fi/`; existing selected Kenney Particle Pack and Pattern Pack 2 files. The demo-generated light-cookie, flare, spark, light-mask-ring and grid art is project-owned; do not add external Kenney Light Masks or OGA flare packs solely to reproduce it. The demo’s `scifi_*`, `oga_*`, `kenney_*` textures that are drawn by `bakeSpriteAtlas()` are project-owned outputs under `assets/build/demo-art/` (`license=owned`) and must not inherit the source pack attribution. Build the chamfered nine-slice frames with `assets/scripts/bake-frames.mjs`; no `whiten.mjs` dependency. `ASSETS.csv` records every source and output distinctly.

| # | Element | Purpose | Asset(s) | Tint / blend | Driver | Update rule |
|---|---|---|---|---|---|---|
| 1 | Highway panel (×2) | Lane background | 1×1 white sprite (generated) | `--surface`; border = 4 hairline sprites `--line` | static | cached once; **beat pulse** = border alpha +12% for 90 ms on `pulses[]` |
| 2 | Lane dividers (3/highway) | Lane separation | 1×1 white sprite | `--line` | static | cached |
| 3 | Notes | Tap | Sci-Fi UI Pack frame or project-owned `scifi_panel_chamfer` 9-slice, whichever matches the chosen atlas frame | own `--you`, opp `--opp` at **alpha 0.7, no glow** (R9) | song time | pooled; inner-lane white core + outer-lane player tint; no glow |
| 4 | Hold body / tail | Hold | same Sci-Fi 9-slice, body alpha 0.35 + thin white rail | same | song time | height = scale of 9-slice; white rail remains visible in grayscale |
| 5 | Hit line (×2) | Judgement line | 1×1 white sprite, 2 px | white 80% (+ soft glow sprite `particle light_01` additive, low alpha, one per highway) | static | none |
| 6 | Receptors (4 per highway) | Show key presses | project-owned `scifi_receptor` bevel texture + selected Kenney Sci-Fi nine-slice detail, 136×64 | idle `--surface`+`--line`; pressed brightness 1.0 + scale 0.96; **hit flash** by grade | input / judge event | state set on event only; one cached key beam per lane, additive α≤0.24, shown only while physically held |
| 7 | Key labels D F J K | Show keys | BitmapText `hud-word` 28 px | `--text-dim`; pressed `--text` | static | rebuild on rebind |
| 8 | Judgement text | Verdict | BitmapText `hud-word` 40/34/30 px | Perfect `#fff`, Great `--you`, Good `#8AA0FF`, Miss `#FF5C5C` | judge event | **one** pooled object; replaced, not stacked; pop scale 1→1.12→1 in 80 ms; hold 350 ms; fade 150 ms |
| 9 | Early/late cue | Timing hint | BitmapText `E` / `L` (versus); do not use ambiguous north/south arrow glyphs | `--text-dim` | judge event | shown only for Great/Good; Perfect none; solo/calibration uses the hit-error bar instead; versus cue is a single character and can be disabled |
| 10 | Miss mark | Not color-only miss | `Blue/Default/icon_cross` | `#FF5C5C` | judge event | next to "MISS" text; plus red tick: receptor sprite flash `#FF5C5C` 100 ms |
| 11 | Hit bloom | Feedback | existing Kenney Particle Pack `light_*` plus project-owned `oga_light_cookie` / `oga_hit_flare` masks | grade color, additive | judge event | **≤120 ms**, 1 pooled sprite per hit; cap each bloom ≤96 px at 1080p and alpha ≤0.6 |
| 12 | Hit sparks | Feedback (Full only) | project-owned crisp `kenney_spark_03` visual + selected real Kenney Particle Pack spark frames | grade color, additive | judge event | pooled `ParticleContainer`; cap 10 Full / 4 Low / 0 Off & Reduce motion; no per-hit Sprite allocation/destruction |
| 13 | Combo number | Streak | BitmapText `hud-num` 96 px | `--text`; ≥50 `--you` | judge event | set text only when value changes; use H8 A/B positions (contact row or behind-note alpha 0.55–0.65), never far center x≈1090,y=330 |
| 14 | Combo label | Label | BitmapText `hud-word` 20 px | `--text-dim` | static | "COMBO" |
| 15 | Combo milestone | Reward | selected small Sci-Fi spark / `star_04` only if present in atlas + RGBSplit ≤4 px (§6.3) | `--you`, additive | combo 50/100/200 | anchored to the selected H8 combo position; ≤200 ms; no full-screen flash |
| 16 | Combo break | Feedback | none (number drops to 0 + alpha 0.5 for 200 ms) | — | miss | no shake (R5) |
| 17 | Accuracy | Weighted accuracy | BitmapText `hud-num` 48 px "98.42%" | `--text` | judge event | ≤30 Hz; formula = §7.3 weights (see T2 D2 check) |
| 18 | Round pips (3) | BO3 state | `Blue/Default/icon_circle` (won, tinted you/opp by who won) and `icon_outline_circle` (undecided) | token colors | server round result | 28 px; label "ROUND n" `hud-word` 24 px |
| 19 | Energy track | Energy bar | project-owned `scifi_bar_frame` chamfered segmented track | `--surface`/`--line` | static | — |
| 20 | Energy fill | Energy bar | project-owned `scifi_bar_fill` segmented fill | `--energy`, **alpha = 0.55 + 0.45·fill** (brightens as it charges, R4) | server energy (eased ≤150 ms) | height set on change; glance-only gauge, never a flashing threshold cue |
| 21 | Energy cost ticks | See when each skill is affordable | 1×1 white sprites + BitmapText `hud-word` digit (1/2/3) | `--text-dim`; at/above tick: tick `--text` | equipped loadout | y = 840 − cost/100·720 (e.g. Flip 45 → y 516; Blur 35 → 588; Shield 30 → 624; Cleanse 25 → 660) |
| 22 | Energy-ready pulse | Peripheral cue "you can cast X" | reuse slot frame (see 25) | — | server energy | on crossing a tick upward: slot does **one** 200 ms pulse; throttled ≥2 s per slot |
| 23 | Share bar track | Score tug-of-war | `Blue/slide_horizontal_grey_section_wide` (9-slice; already in atlas) | `--surface` | static | x 660–1260, y 22–34 |
| 24 | Share bar fills (2) | Score share | `Blue/slide_horizontal_color_section_wide` ×2 | magenta grows from **left**, cyan from **right** | scores | ratio eased 250 ms; no flashing |
| 25 | Share marker | Split point | `Blue/slide_hangle` | `--text` | scores | follows ratio |
| 26 | Scores | Numeric score | BitmapText `hud-num` 28 px (7 digits) | `--text` (own) / `--text-dim` (opp) | judge / `opp_judge` | count-up ease ≤30 Hz |
| 27 | Names + avatars | Identity | code-drawn circle (Graphics, created once → `generateTexture`), BitmapText `hud-word` 24 px | `--you`/`--opp` | static | — |
| 28 | Skill slot frame (×3) | Skill button | project-owned `scifi_slot_frame` + `scifi_slot_border`, aligned with selected Kenney Sci-Fi frame family, 88×88 | `--surface`; border tinted by state (see E4) | state machine | — |
| 29 | Skill icon (×N) | Identify skill | **Lucide SVG → atlas** (D60): one icon per §S row, read from the row's `icon` field; baseline V1 = `flip`/`blur`/`shield`/`cleanse` → `flip-horizontal-2` / `droplets` / `shield` / `sparkles`. Names to confirm when rasterizing | `--text` | static | 48 px; **shapes differ** (R6) |
| 30 | Key badge | Slot key | BitmapText `hud-num` 28 px "1/2/3" (top-left) | `--text` | static | — |
| 31 | Cost | Energy cost | BitmapText `hud-word` 20 px (bottom-right) | `--text-dim`; `--warn` when short of energy | energy | — |
| 32 | Cooldown ring (×3) | Cooldown remaining | `Graphics.arc` stroke 4 px around slot | `--text` 60% | **song time** | redraw only while cooling, ≤30 Hz, only if arc changed ≥1°; 3 objects → bounded batch breaks; fallback = vertical wipe sprite |
| 33 | Effect panel (yours) | Telegraph + active effect | project-owned `scifi_panel_chamfer` frame 96×96 + attack icon (29) + `kenney_light_mask_ring` / ring (32-style) + remaining bar 96×8 | `--warn` | **song time** from `fx_start{startSongMs,durMs}` | positioned x=1640–1736,y=892–988 (≈260 px gaze distance); telegraph 1000 ms ring shrinks; then remaining bar shrinks; hidden when none |
| 34 | Immunity cue | "Can't be hit now" | same panel, outline only (`icon_outline_circle`-style frame) | `--energy` 50% | song time | 4 s after effect ends |
| 35 | Cast panel (opponent side, mirrored) | Attacker sees result | same component, `side: opp` | `--warn` | song time | x=184–280,y=892–988 (≈260 px from opponent hit line); shows what you cast on them + remaining |
| 36 | Highway border alert | Redundant telegraph | border sprites (1) | alpha +40% brightness for 1000 ms, **one** pulse at start and one at effect start | song time | not looping (R5) |
| 37 | Rejection hint | Why cast failed | BitmapText `hud-word` 24 px | `--warn` | `fx_rejected` | "Not enough energy" / "Effect active" / "Target immune"; 600 ms; position left of dock |
| 38 | Countdown | 3-2-1-GO | BitmapText `hud-num` 160 px | `--text` | server time | scale 1.2→1.0 per number; no flash |
| 39 | Background pattern | Calm atmosphere | project-owned demo `oga_grid_bg` plus selected Kenney Pattern Pack thin line tile (keep only one visible pattern layer) as one `TilingSprite` | `--text` at alpha 0.04–0.08 | **song time** | `tilePosition.y = t_song·k mod 256`; no second visible grid |
| 40 | Beat ring / mask accent | Musical atmosphere | project-owned demo `kenney_light_mask_ring` geometry; no external Light Masks dependency required | `--energy` or grade tint, additive | song time | beat pulse only from authoritative `pulses[]`; cache static dust; no idle random particles; ≤12 pooled particles at Full, 0 at Low/Off |
| 41 | Pause overlay (solo) | Pause | DOM (R1) | — | UI time | no sprites |
| 42 | Beat/measure guides | Rhythm structure | pooled thin sprite rails; every fourth measure brighter | `--line` / `--text-dim` | song time | cached; update from chart/song time, not per-frame Graphics redraw |
| 43 | Shield aura | Defensive state | project-owned `scifi_panel_chamfer`-family outline + selected light-mask texture | `--energy` at steady low alpha | song time | steady outline while Shield is active; no sine-wave pulse |
| 44 | Key beams | Physical key feedback | one cached gradient sprite per receptor lane | own `--you` / opponent `--opp`, additive α≤0.24 | physical keydown/up | highlight the physical receptor pressed; hide on keyup; do not remap visual label on Flip |
| 45 | Solo hit-error bar | Timing consistency | cached Graphics line + pooled recent-hit ticks | early/late direction via position + text | judge event | solo/calibration only, ±110 ms range, redraw only on hit; replaces E/L cue |

Not drawn in Pixi (DOM/CSS, R1/R3): menus, lobby, song pick, results, settings, pause controls and non-gameplay toasts. Use the same chamfered Sci-Fi shape language in React (CutButton/PanelFrame); selected Kenney Sci-Fi frame images may be used as nine-slice backgrounds where appropriate. The DOM control itself remains semantic and keyboard-operable.

### E4. Skill dock state machine (per slot, data-driven from §S)

One state machine, applied uniformly to every §S row where `release=v1`. Per-skill visual differences (icon shape, cost digit, aura vs ring) are read from the row, not re-specified here.

| State | Condition | Visual (brightness/shape first, R4) | Sound |
|---|---|---|---|
| **Ready** | energy ≥ row.cost and off row.cd and not blocked | alpha 1.0; border tinted `--you` | once on becoming ready (`tap-a`, 25% vol, ≥2 s throttle) |
| **Low energy** | energy < row.cost | alpha 0.45; cost digits `--warn` | — |
| **Cooling** | row.cd remaining > 0 | alpha 0.6; ring shows remaining | — |
| **Active** (buff rows, e.g. `shield` up to 8 s) | server says buff active | border `--energy` steady; ring = remaining of row.dur | — |
| **Cast confirmed** | server accepted | 150 ms scale 1.0→1.06→1.0 + energy bar eases down | `click-b` |
| **Blocked by phase** | first 8 s / last 5 s / not PLAYING | alpha 0.3 (no digits change) | — |
| **Rejected** | `fx_rejected` | border `--warn` 120 ms once; hint text (E3 #37) | `click-a` at 30% |

- Client predicts ready/low from the same shared constants; **server wins on every `judge_ack`/`state`**; the slot never shows Ready while the server says otherwise for more than one frame.
- Slot order = equipped loadout order (subset of §S rows, chosen in T42) → keys 1/2/3 (rebindable); labels follow rebinds.

### E5. Judgement & hit feedback tiers

| Grade | Window (§7.3) | Text | Receptor | Bloom (`light_01`) | Sparks (Full) | Sound (hit sound ON) |
|---|---|---|---|---|---|---|
| Perfect | ±35 | "PERFECT" white 40 px | flash 100% | 120 ms, scale 1.0 | 6 | synthesized tick 1.0× |
| Great | ±70 | "GREAT" `--you` 34 px | flash 80% | 100 ms, 0.8 | 3 | tick 0.9× |
| Good | ±110 | "GOOD" `#8AA0FF` 34 px | flash 60% | none | 0 | tick 0.8× |
| Miss | >110/unhit | "MISS" + ✕ `#FF5C5C` 30 px | red tick 100 ms | none | 0 | none (combo-break dim only) |

- Caps (plan §6.6.2): ≈10 particles per hit Full, 4 Low, 0 Off/Reduce motion; bloom may stay at Low, off at Off.
- Hold: head judged as tap; held body glows (alpha 0.35 → 0.55) while key down; tail release gets the same grade text; early release = "MISS" on tail only.
- **Opponent highway (lite, D62):** only the 4 receptors + hit line + a 100 ms lane flash on `opp_judge` hit (brightness) and a red tick on miss. No text, no particles, no combo.

### E6. Telegraph & effect UX (ties to §8.5 timing; per §S row)

Timeline for an incoming attack (all times are song/server-stamped, never client-sent). The row's `render-effect` and `static-equiv` fields determine what is drawn; this timeline is generic.

| t (from server cast stamp) | Victim sees | Attacker sees |
|---|---|---|
| 0 ms | Effect panel appears with the row's icon; ring starts shrinking over 1000 ms; highway border brightness +40% (one pulse); soft `switch-b` (pitch 0.8) | Slot cast-confirm; energy bar drops; **cast panel** (left) shows the row's icon + ring |
| 1000 ms | Effect starts: the row's `render-effect` is applied (e.g. `flip` = lanes mirror, 300 ms swap; `blur` = ramp to ≤6 px, 300 ms; `shield` = no-op, block consumed; `cleanse` = effect cancelled, immunity granted). Panel switches ring → remaining bar. Border pulse once. | Opponent highway shows the same cosmetic mirror of the victim's view; panel shows remaining |
| +row.dur | Effect ends; panel shows immunity outline 4 s | Cast panel clears; slot returns to cooling |
| Cleanse (row `cleanse`) | Effect ends immediately, queued telegraph cancels; `switch-a`; immunity 4 s | Panel clears |
| Shield consumed (row `shield`) | Panel: `shield` icon pops once; `tap-b` | Panel: "BLOCKED" 600 ms |

- **Per row:** `render-effect` is the authoritative animation; `static-equiv` is what is drawn at Reduce-motion / Effects-Off (C10). The row's `icon` is the panel glyph. The row's `cost`/`cd` drive the dock ring and the rejection hint text.
- **Blur** (row `blur`): applied to `highwayLayer` container filter only (D57). Hit line, receptors, judgement text, combo, energy, dock stay sharp. Cap 6 px.
- **Flip** (row `flip`): receptor key labels do not move; notes mirror; keys map to displayed columns (§8.4). Panel icon = the row's `icon` value.
- **Reduce motion / Effects Off (C10):** panel, border pulse, sounds, and the *same* obstruction/mapping still apply; only decorative transitions (swap/ramp, bloom, sparks, aberration) become static. Gameplay restriction never weakened.
- Rejection reasons come from the server (`fx_rejected{reason}`); no energy/cooldown change.

### E7. Screen states using the HUD

| State | HUD shown |
|---|---|
| Countdown (SYNC_START) | Everything dim 60% except countdown; panels hidden; highway empty |
| PLAYING | Full HUD |
| First 8 s / last 5 s | Dock alpha 0.3 (cast blocked); no other change |
| Paused (solo/editor test-play) | DOM overlay; HUD frozen (song-time) |
| Tab hidden / reconnect | Existing rules; on resume HUD recomputed from song time and server state (no stale panels) |
| ROUND_RESULT / MATCH_RESULT | Pixi HUD hidden; DOM results (Motion) |
| Solo / editor test-play | **Solo variant** (E2): one centered highway, score top-left, combo in the H8-selected position, accuracy top-right, judgement + E/L or solo hit-error row; no opponent, energy, dock or effect panels. Same components (`Judgement`, `Combo`, `Accuracy`, `Receptors`) are implemented once and mounted in both layouts (T24). |

### E8. Sound map (V1 selected audio set)

Keep the demo's synthesized audio cues and add a small selected source pack palette; no whole-pack runtime import.

| Use | Sound source | Rule |
|---|---|---|
| Menu hover / select / confirm | Kenney Interface Sounds (CC0), selected files | choose 2–3 distinct clips; keep at low volume; no repeated hover noise |
| Ready / room transition | Kenney Interface Sounds or Kenney Sci-fi Sounds (CC0) | one shot per server state change |
| Telegraph / cast / shield / cleanse | Kenney Sci-fi Sounds (CC0), selected files | choose distinct, non-masking cues; telegraph always intelligible over music |
| Small hit tick / countdown / combo milestone | Demo Web Audio synthesis (`OscillatorNode`) | project-owned; scheduled on `AudioContext` time; hit sound OFF by default in versus and ON at 35% in solo |
| Optional digital accent | Kenney Digital Audio (CC0), selected files | only if it fills a specific missing cue; total downloaded runtime SFX ≤8 clips |

- H10 acquires the source packs; T10 auditions and selects a maximum of 8 real SFX clips across Interface/Sci-fi/Digital Audio. Keep selected raw source files in `assets/src` (`ships=n`) and optimized outputs in `assets/build` (`ships=y`).
- The demo's oscillator sounds are generated by code and remain `owned`; do not attribute them to Kenney.
- Ogg support check remains in T10. If Safari target needs a fallback, transcode via the asset pipeline; SFX target ≤50 KB each, preload selected SFX, load music on demand.
- SFX never touch the judgement clock; gameplay audio uses the same `AudioContext` timeline. Do not let hit ticks mask telegraph/cast cues.

### E9. Asset inventory vs need — V1 retained Sci-Fi set

| Need / demo asset family | Real source / provenance | V1 use and shipping rule |
|---|---|---|
| Sci-Fi UI panels, buttons, slots and details | **Kenney UI Pack – Sci-Fi, CC0** (real source files; H10) + the demo’s code-baked chamfer frames (`owned`) | Selected Kenney pieces supply Sci-Fi interface detail; code-baked chamfer nine-slices keep the shared DOM/Pixi geometry consistent. Use as one designed family, not as two competing skins. |
| `scifi_panel_chamfer`, `scifi_receptor`, `scifi_bar_frame`, `scifi_bar_fill`, `scifi_slot_frame`, `scifi_slot_border` | Drawn procedurally by the demo's `bakeSpriteAtlas()` code | **Project-owned (`license=owned`)**. Keep and rebuild through `assets/scripts/bake-frames.mjs`; do not credit these generated pixels to Kenney. |
| `oga_light_cookie`, `oga_hit_flare` | Drawn procedurally by demo code; names describe visual roles, not actual source files | **Project-owned** outputs; use as compact neutral masks. No external OGA pack is required for the V1 demo look. |
| `kenney_spark_03` and `kenney_light_mask_ring` | Drawn procedurally by demo code; names are not source provenance | **Project-owned** output. Keep the existing real Kenney Particle Pack separately; do not add a Light Masks pack solely for this generated ring. |
| `oga_grid_bg` | Drawn procedurally by demo code | **Project-owned** output. Retain the demo grid aesthetic; keep only one visible pattern layer and do not add a new external grid pack for V1. |
| Kenney Particle Pack (light/spark/star) | Kenney Particle Pack, CC0 | T10 contact sheet; select ≤12 source particles; process/pack as needed. `ships=y` only for selected outputs. |
| Project-owned flare/light/ring outputs | Drawn by the demo code; no OpenGameArt download is used for these exact textures | Keep as `license=owned`; do not list Kenney/OGA as creator based on internal texture names. |
| `oga_grid_bg`, covers, orbit/tick ring, waveform, logo mark, key beams, beat ring | Procedural demo artwork | Keep all these visual families as project-owned procedural art. Seed procedural covers by stable track ID; never generate random cover noise at every render. |
| Skill icons | Lucide SVGs, ISC | Four icons rasterized to atlas: Flip=`flip-horizontal-2`, Blur=`droplets`, Shield=`shield`, Cleanse=`sparkles`. |
| Fonts | Space Grotesk + IBM Plex Mono, SIL OFL-1.1 | Keep the demo pair; self-host/subset for supported Latin/Vietnamese glyphs. Do not load Google Fonts or CDN in production. |
| SFX | Kenney Interface/Sci-fi/Digital Audio CC0 + demo Web Audio synthesis (`owned`) | Maximum 8 selected source clips plus small synthesized cues. No false source rows for oscillator sounds. |
| Pool songs | 2/6 current baseline; demo `TRACK_POOL` contains placeholders | Add/audition tracks under H3/T6. Every BPM, duration, difficulty, NPS and chart statistic must be measured from the actual audio/chart; never use demo literals as truth. |

**Asset policy and provenance:** `ASSETS.csv` is authoritative. Do **not** copy the demo's embedded `ASSETS_CSV_ROWS` or its invented Kenney/OGA attribution text. For each source file, record the actual creator, source URL, exact licence, local path and `ships` status. For the procedural output, record `license=owned`, `modified=y` if applicable, and the generating source/script. Raw source archives are `ships=n`; selected, optimized runtime assets are `ships=y`. The public repository may redistribute only assets permitted by the plan's source-repository policy. Do not add NC/SA/GPL/unknown-licence files.

**Atlas/runtime budget:** maintain the existing ≤400 KB HUD atlas target and ≤2 MB startup bundle target. The full source packs stay outside the runtime bundle. Downscale/crop/trim the selected VFX, use one atlas, compress cover art and load track audio on demand. If the retained selected visual files exceed budget, optimize/reduce duplicate resolutions before removing a named demo visual family; record the decision and evidence.

### E10. Verification — HUD fixture route + screenshot matrix

`/play?hud=<state>&gaze=1&gray=1` (dev/test only) freezes song time and server state at a named fixture. `gaze=1` draws 150 px and 300 px rings around each hit-line gaze origin; `gray=1` applies grayscale to the HUD canvas. States include `idle`, `combo50`, `miss-break`, `perfect`, `great-early`, `good-late`, `energy-low`, `energy-35`, `energy-full`, `cooldown`, `telegraph-flip`, `telegraph-blur`, `flip-active`, `blur-active`, `flip-active-press-d`, `shield-held`, `shield-blocked`, `cleanse`, `immune`, `reject-energy`, `countdown-2`, `solo`, `combo-contact`, `combo-behind-notes`, `solo-hit-error`, `host-left`, and `disconnect-countdown`.

| Check | How | Gate |
|---|---|---|
| Layout at 1920×1080 and 1366×768 | screenshots of each state | no overlap of HUD on lanes; min text 20 ref px |
| Token audit | existing §6.1 token test + checklist | every color = token |
| Not-color-only | grayscale (luminance-only) render of 6 key states | Ready/Low/Cooling/Active distinguishable; own vs opp distinguishable |
| Contrast | text vs `--bg`/`--surface` | AA for text, 3:1 for bars |
| C10 accessibility invariant | Off/Low/Full/Reduce-motion for Flip/Blur states | same obstruction mask + lane mapping |
| Blur never hits HUD | pixel diff of contact/HUD region between `blur-active` and `idle` at same song time | diff = 0 outside highway |
| Photosensitivity | frame-sampled flash counter on `telegraph-*`, milestone | no region >3 flashes/s; no full-screen flash |
| C7 | **GPU PC only**, 3-min two-highway, full HUD, Effects Full | p95 ≤16.7 ms; **HUD ≤1.0 ms/frame p95**; extra draw calls ≤8; no per-frame allocations. Dev-box/software-WebGL gate is draw calls + `hud.update()` JS duration via `performance.measure` + zero allocations/frame; no GPU-ms claim. |
| Song-time purity | pause/resume, tab hidden, resync | ring/panel/pattern positions match `t_song` |
| **D55 registry** | Pure unit test over layout boxes tagged `reactive:true` | Every reactive element centre is ≤300 px from its own hit-line centre; energy bar is tagged `reactive:false` (glance-only) |
| **Flip physical-key mapping** | `flip-active-press-d` fixture: activate Flip, press physical D | D key label stays D; the physical receptor/beam for D lights; no label mirroring or opposite-lane highlight |
| **Judgement boundaries** | grade tests around ±35, ±70, ±110 ms (e.g. 35/35.001; 70/70.001; 110/110.001) | exact inclusive/exclusive boundaries match §7.3 |
| **Combo placement** | compare `combo-contact` vs `combo-behind-notes` with real note density | H8 selects one; selected position passes D55 and does not obscure readable notes |
| **WCAG 2.2 SC 2.3.1** | sample relative luminance and saturated-red transitions for simultaneous `perfect` chord blooms, `milestone`, `telegraph-*` and `miss` ticks | ≤3 general/red flashes in any 1 s OR combined concurrent flash area below the standard threshold; bloom ≤96 px or alpha ≤0.6; miss tick receptor-sized |


### E11. Cross-screen design spec — demo → production

The detailed, implementation-ready brief is **`DUELBEAT-SCREEN-DESIGN-SPEC-v2.md`**. It defines screen layouts, all V1 operational states, component behaviour, motion, accessibility, responsive rules and the retained Sci-Fi asset catalogue. The earlier `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` is superseded.

Binding interpretation:
- The HTML is a **visual/interaction reference**, not an application architecture or data source. Its hard-coded player profile, room state, results, song metrics and synthetic histogram are placeholders.
- Follow **A6/R1 and R3**: main menu, song pick, lobby, settings and results are React DOM/CSS (results via Motion); gameplay remains PixiJS. Editor chrome is DOM; the note grid/playback surface may use the shared drawing/gameplay renderer where T32–T38 require it.
- Use the §6.1 tokens, **Space Grotesk + IBM Plex Mono** (D59), Lucide icons (D60), the retained Sci-Fi asset set (D63), and accurate `ASSETS.csv` provenance. Do not delete the demo’s generated visual families because they were misattributed in its embedded catalogue; re-record them as `owned`.
- The DOM and Pixi sides must use one shared chamfered/beveled Sci-Fi design language. DOM controls remain React/native semantic elements; CSS/SVG or nine-slice art may reproduce the same frame geometry. Pixi uses the same frame family and generated atlas textures.
- V1 navigation exposes only approved routes: solo, duel/room, editor, bundled track pool, settings. No account/profile/level/global scoreboard/server library/YouTube/BO5/window-effects routes.
- Replace prototype literals with real state. No fake BPM/duration/difficulty/NPS, player signal/records, room/ready state, opponent bot, results or histogram. Featured track defaults to last played pool track if local history already exists; otherwise first pool track. Recent rail is local-history if already implemented; otherwise curated pool entries, never fabricated play history.
- The main menu’s player signal and recent frequency blocks are not V1 requirements unless the exact local PB/history data already exists. Omit the player panel rather than inventing profile data; keep the asymmetric featured stage, track rail, custom mark, seeded cover artwork, waveform and orbit motifs.
- Production uses self-hosted CSS/fonts/assets only; no Tailwind CDN, Google Fonts CDN or runtime external dependency (CSP `default-src self`).
- Use DOM transition duration **180–260 ms**; the prototype’s 380 ms/16 px scene entrance is not binding. One slow ambient motion element per idle screen maximum; Reduce Motion disables decorative loops.
- The demo’s generated `scifi_*`, `oga_*` and `kenney_*` names are output identifiers, not proof of source. Record generated output as `owned`; only source files actually downloaded from Kenney/OGA receive those creator/licence credits. Never import the demo’s embedded `ASSETS_CSV_ROWS`.

**T2** adds this plan’s E11, D63–D64 and `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md`, and stores the HTML under `docs/design/reference/`. **T36/UI1, T39/UI2, T41/UI3 and T42/UI4** own the new design work before the Dec 14 freeze. **T43** is polish only. **T45** is the release gate: eight screens × two desktop sizes, with 0 Critical / 0 Important findings. See the v2 spec for S0–S6 plus operational state coverage.

---

### E12. Prototype implementation traps (must not be copied)

- Do not use `Graphics.clear()` and redraw whole highways, error bars, oscilloscope, beat ring or tug-of-war every frame. Use pooled sprites/one atlas and cache static decor; dynamic updates only when state changes or on bounded animation paths.
- Do not create and destroy a new Sprite for each hit. Use preallocated pooled sprites and `ParticleContainer` within the caps.
- Gameplay cooldowns, effect countdowns, telegraph rings, Shield state and editor playhead are driven by `t_song`/authoritative song time. Never use `performance.now()` to decide gameplay state. DOM transitions may use UI time.
- Demo Flip bug is explicitly rejected: key labels never swap. With Flip active, the physical D key remains labelled D and highlights the receptor/beam for the physical D input; note-to-displayed-column mapping is handled separately by the judge/input contract.
- Remove the demo fake opponent auto-hit bot, random note simulation, 92-second song loop, hard-coded BPM/duration/difficulty/NPS, sample player/profile/results and embedded source credits. They are fixtures only and never production truth.
- Keep the demo visual motifs (Sci-Fi chamfer frames, segmented bar, receptor/slot details, ring, light cookies, flare, sparks, grid, covers, orbit, waveform, key beams, Shield aura and synthesized tones) as specified in D63/E9. This is a visual-preservation rule, not permission to reuse incorrect timings, grade colours or gameplay numbers.

## F0. DELIVERY REALISM, TASK OWNERSHIP AND CUT LADDER

The plan still tracks T1–T55 and keeps the Dec 20 deadline; the UI work is **reassigned into existing slots**, not added as new scope. The four required screen tasks are T36/UI1, T39/UI2, T41/UI3 and T42/UI4. The solo HUD variant is folded into T24; editor E2E is folded into T38; T42's former regression/OSU work is folded into T47. Autosave is deferred before dropping the unsaved-changes guard.

The schedule assumes close to 2 task units/day. If actual pace is nearer 1.5 tasks/day, use the following cut ladder **in order**; aim to remove at least 13 task-equivalents before sacrificing core gates. Do not silently stretch the deadline or remove the P0s.

| Order | Cut / fold | Approx. saving | Trigger |
|---|---|---:|---|
| 1 | Optional pool chart refresh (old T41); charts stay valid and 6/6 pool stays required | 1 | always optional |
| 2 | Old T42 OSU regression task merged into T47; no duplicate execution | 1 | W3 start |
| 3 | Solo HUD layout folded into T24; no separate component path | 1 | W2 |
| 4 | Autosave every 30 s deferred; retain unsaved-changes guard and explicit save/export | 1 | Dec 11 / T36 slot |
| 5 | Flux-v2 cut; flux-v1 only if its gate is green | 1–2 | Dec 8 if v1 not green |
| 6 | Bot matrix reduced to MissFarm vs HumanLike; keep energy/cast metrics | 0.5 | Dec 5 |
| 7 | Merge T26/T44 into one automated accessibility/flash gate plus manual keyboard review | 1 | Dec 6 |
| 8 | Editor E2E folded into T38; no separate T40 execution | 1 | W3 |
| 9 | Docs reduced to README/setup/rollback/known limits | 0.5 | Dec 17 |
| 10 | UI4 song-pick/lobby polish is first design tier cut; keep the required functional states and four-of-three loadout logic | 1–2 | Dec 11 |
| 11 | Cleanse + Shield slip rule; keep Flip + Blur | 3–4 | Dec 6 |
| 12 | Editor placement polish; keep import/fix-notes/test-play/save/export | 1–2 | Dec 11 |
| 13 | UI decorative extras (player signal/recent-history panel, procedural cover complexity, waveform ornament) cut before core UI states | 1 | Dec 11 |

Never cut: J4/J6, cast resolution, every §S row where `release=v1` (baseline flip/blur; or the pair that survives the slip rule), C7/A1 GPU measurements, D55/D56/D57 tests, WCAG flash gate, energy simulation, pool 6/6, V1 upload/generation retry/cancel, deploy + rollback, or the four UI task owners. UI2 may omit local PB/history panels when the underlying data does not exist; this is not a reason to create account/profile features.

### zStudio time-box (D51)

T9 must produce a licence/CSP/Pixi-compatibility go/no-go by 12:00. Any unknown at noon = **NO-GO** and code-built HUD is the default. T11 may spend at most one task-sized block on a static export; no dynamic text, motion, song-time effects or task slips are permitted for zStudio.

---

## F. SCHEDULE — 55 tasks

### WEEK 1 — Nov 23–29 (T1–T14): foundation, render, assets, HUD base

**Gate W1:** pool 6/6; pool BO3 works with Supabase unset; BO3 on 2 machines; C7 + A1 measured; D52 + D51 decided; HUD atlas built.

**T1 [H1] Book hardware** · Mon · Do: confirm GPU PC + 2nd machine dates; record specs. · Accept: dates for T12/T13/T28/T46. · Evidence: `evidence/v4/hardware.md`.

**T2 Decisions + reductions (A1–A6) + design reference** · Mon · Do: write/update D47–D70; apply A2 (move text to ARCHIVE.md), A3, A4, A5; resolve D2 vs §7.3; correct the P-4K/C10/4-lane terminology; repair the HUD coordinate diagram and D55 registry; stale lines (Next 16 per D15, Q14, D20); add `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` as the live design guide and keep the supplied demo at `docs/design/reference/DUELBEAT-PIXI-v8.17-MAIN-MENU.html` (reference-only, not shipped). · Accept: PLAN remains within the ≈650-line live-doc target or moved detail is indexed; no contradiction between PLAN, DECISIONS, ASSETS.csv and spec; generated texture provenance is `owned`; demo HTML/debug harness is not in the production bundle. · Evidence: diff stat + design-doc/reference paths.

**T3 Supabase demotion (D53)** · Tue · Do: disable the two workflows (keep files); unset-env path test; pool BO3 makes zero `*.supabase.co` requests; upload path shows capacity message on storage error; hide login/sync UI. · Accept: Playwright network log = 0 Supabase requests in two-context pool BO3. · Evidence: log.

**T4 Render benchmark (D52)** · Tue · Do: bench route, 3-min chart, two highways, 7 NPS; A = current notes, B = pooled Sprite from one generated texture + tint; record p50/p95/p99, draw calls, heap t0/t10 on dev box. · Accept: both measured, decision in D52. · Evidence: `evidence/v4/render-bench.md`.

**T5 Renderer architecture + conditional sprite migration** · Wed · Do: (a) ALWAYS establish the D57 three layers (`highwayLayer`/`contactLayer`/`hudLayer`) + their filter boundaries — this is unconditional and is a prerequisite for W6 skills; (b) ONLY if D52's T4 benchmark passes, adopt pooled-Sprite migration (pooled `Sprite` with `noteY()` unchanged; holds `NineSliceSprite`; static decor `cacheAsTexture`; hit particles `ParticleContainer`). If D52 is rejected, the existing note renderer stays but the three layers are still built. T5 must never be skipped entirely. · Accept: three layers always present + filter boundaries per D57; if adopted — screenshot diff vs current identical, pooled `Sprite`, holds `NineSliceSprite`, static decor `cacheAsTexture`, hit particles `ParticleContainer`, no frame-loop allocation, filters on containers only, render unit tests + `w2-*` e2e green, p95 ≤ T4 baseline. · Evidence: before/after + bench row.

**T6 Pool songs + licenses [H3]** · Wed · Do: add 4 audio files, `LICENSES.md`, `ASSETS.csv` (`ships=y`), Credits CC-BY lines. · Accept: asset CI passes. · Evidence: CI log.

**T7 Pool charts from flux [H5]** · Thu · Do: run flux-v1 over 6 songs via candidate pipeline (lane seed = audio SHA-256). · Accept: 6 valid **4-lane** charts, NPS ≤ cap, no hold overlap, you rate ≥3/5. · Evidence: `evidence/v4/pool-charts.md`.

**T8 Regenerate pool + floor test** · Thu · Do: add 4 slots in `gen-pool.ts`, run `gen-pool.mjs`; test asserts `POOL.length >= MIN_POOL_SONGS`; CI verifies manifest hashes. · Accept: POOL = 6; deterministic random-final; same final re-served after reconnect. · Evidence: unit log.

**T9 zStudio spike + license (hard time-box)** · Fri · Do: by **12:00**, verify exact package/version licence, dependency list, Pixi 8.23 compatibility, CSP (`default-src self`, no eval) and bundle impact; render one hello scene behind a flag. If any item is unknown or fails at noon, declare **NO-GO** and use code-built Pixi HUD from the same Sci-Fi atlas/frame names; this is the default, not a schedule blocker. If green, T11 may spend at most one task-sized block on the static export. · Accept: all checks documented green by noon or explicit NO-GO; no open dependency question rolls into T11. · Evidence: licence/CSP/compat note + size report + screenshot.

**T10 HUD + demo asset preparation (E9/D63)** · Fri · Do:
1. Port the demo’s `bakeSpriteAtlas()` chamfered panel/receptor/bar/slot/light/flare/spark/ring/grid drawings into deterministic `assets/scripts/bake-frames.mjs` (prefer a Node canvas implementation such as `@napi-rs/canvas`; a one-time browser export is acceptable only if the exported files are committed and repeatable); write outputs to `assets/build/demo-art/` and classify them as `owned` in `ASSETS.csv`. Preserve all named demo visual families; do not copy `ASSETS_CSV_ROWS`.
2. Add the selected real Kenney UI Pack – Sci-Fi files (H10) as the V1 frame family; keep the existing selected Kenney Particle Pack and Pattern Pack 2 files. Create a contact sheet; choose ≤12 particle frames and only the source images actually used. The demo flare/light-mask/ring/grid families remain code-generated `owned` assets; no external Light Masks or OGA pack is needed.
3. Rasterize the four Lucide SVG icons (white, 96 px + 48 px); add ISC notice and source rows. Keep the demo’s procedurally generated logo/cover/orbit/waveform/key-beam/beat-ring motifs as deterministic project-owned art.
4. Build the single `hud.json/png` atlas; target ≤400 KB. Keep the startup bundle ≤2 MB. Preserve a separate record for source files (`ships=n`) and selected optimized output (`ships=y`).
5. Audition selected Sci-Fi/Interface/Digital audio source candidates and choose no more than 8 real runtime SFX clips; synthesized demo cues remain `owned`.
· Accept: all demo visual families represented in production atlas/source; sources/licenses correct; atlas and startup budgets measured; no frame-loop allocation/redraw introduced. · Evidence: `evidence/v4/hud-assets.md` + contact sheet + asset audit.

**T11 HUD export trial + click-to-start preload (D51)** · Sat · Do: if and only if T9 is green, use at most one task-sized block to export the static HUD layout from zStudio (frames/slots/bars/pips only); dynamic values, song-time animation, Pixi effects and gameplay remain code. On NO-GO or any export problem, code-build the same Sci-Fi HUD from the generated atlas. Implement the first-launch `CLICK TO START` AudioContext gate and real preload progress (atlas, self-hosted Space Grotesk/IBM Plex Mono bitmap fonts, ≤8 selected SFX, gameplay chunk); prefetch the `/play` chunk in the lobby. · Accept: both paths preserve identical names/coordinates and render at 1920×1080 + 1366×768; no CSP/CDN errors; first gameplay frame has no asset stall; gate is keyboard-operable. zStudio must not delay the rest of T11. · Evidence: screenshots + timing + bundle report.

**T12 [H1] GPU: BO3 + reconnect** · Sat/Sun · Do: BO3 on GPU PC + 2nd machine (P1 pick, P2 pick, random final), `w4-round`, reconnect, refresh, visibility matrix; sequential only. · Accept: BO3 completes; pass/fail per spec. · Evidence: logs.

**T13 [H1] GPU: A1, C7, 1080p** · Sun · Do: clock-pair age vs error (wire `keepPair` if scaling); 3-min two-highway C7 p95; 1080p run (baseline for HUD later). · Accept: raw p50/p95/p99, spikes, heap. · Evidence: `evidence/v4/c7-a1.md`.

**T14 Fix wave / buffer** · Sun · Do: defects from T12–T13 only.

### WEEK 2 — Nov 30–Dec 6 (T15–T28): skills + HUD
**Gate W2:** J4/J6 green; every `release=v1` skill row in §S passes server + two-client tests; HUD matrix (E10) passes at 1080p; bot sim passes; a11y matrix passes. **Slip rule:** T20 not done by Dec 6 → set §S rows 3–4 (`cleanse`/`shield`) `release=v1.1`; dock shows 2 slots, panels unchanged.

**T15 J4 reconnect race** · Mon · Do: `state_self` re-arms judge sender; `resendAs` after drop cannot strand a batch; reconcile `expectedSeq`. · Accept: deterministic tests for both orderings. · Evidence: tests.

**T16 J6 escalation** · Mon · Do: `finalizePlayingRound` logs `persisted:false`, 3rd attempt drains slipped batches; never persist mismatched hash. · Accept: injected 3rd-slip test. · Evidence: tests.

**T17 Energy/cooldown/loadout + simulation (D64)** · Tue · Do: FIRST create `packages/shared/src/skills.ts` (the runtime registry) + `skills-parity.test.ts` + the energy constants in `packages/shared/src/constants.ts` + loadout validation (`K=min(3,N)`), THEN the server energy/cooldown model. Add a per-cost, two-scenario energy simulation (Scenario A isolated player / Scenario B two-player interaction) with the fixed reference inputs; report first-cast per attack cost (20–30 s is the benchmark on the cheapest equipped attack in Scenario A; higher-cost skills are documented, not forced). · Accept: registry compiles + parity test green; energy model tuned; per-cost sim output recorded in `evidence/v4/energy-sim.md`. · Evidence: tests + `evidence/v4/energy-sim.md`.

**T18 Cast protocol + resolution (D18)** · Tue · Do: `cast{loadoutSlot, seq}` (client); server resolves `skillId` from the match-locked loadout; the `fx_telegraph`/`fx_start`/`fx_blocked`/`fx_rejected`/`fx_end` lifecycle; `CastRef` identity + `effectInstanceId` only on accepted effects; rejection reasons [wrong_phase, cooldown, insufficient_energy, immune, overlap, unsupported_in_v1] with fixed precedence; 1000 ms telegraph; 4 s immunity; no-cast windows; reject = no cost; cast-replay is an atomic no-op. · Accept: same-tick tie tests (by `playerSlot` then `seq`); rejection spends nothing; `fx_blocked` ≠ `fx_start`; replayed cast is a no-op. · Evidence: tests.

**T19 in-v1 skills 1–2 (flip, blur)** · Wed · Do: implement the `obscure:mirror` (flip) + `obscure:blur` (blur) gameplay effects + their `highwayLayer`-only renderers (D57) + the Option-A C10 static equivalent (gameplay obstruction/mapping is immediate at `fx_start`; only decoration animates). · Accept: input→column test; obstruction/mapping identical at t=0 and every sample across Full/Reduce. · Evidence: test + screenshot.

**T20 in-v1 skills 3–4 (shield, cleanse)** · Wed · Do: implement `shield` (defensive state, cap = durationMs, consumed on block) + `cleanse` (cancel active/queued effect + grant IMMUNITY_MS, proactive even when nothing is active) gameplay handlers + their UI-state renderers. · Accept: deterministic tests; shield-vs-queued-telegraph + cleanse-cancel + cleanse-nothing case; DO dispatches on `gameplayEffect.kind`, no per-skill `if`. · Evidence: tests. (T19/T20 are the two skill-implementation tasks; the old single-skill T21/T22 no longer exist.)

> T19/T20 are named per skill-id, not per hard-coded slot. If the W2 slip rule drops rows 3–4, T20 is vacuous and the gate reads 2. If a V1.1 row is promoted to `release=v1` before Dec 14, add it to §S and T19 or T20 picks it up by id; no task renumbering.

**T23 HUD core (Z4–Z6)** · Fri · Do: top bar (E3 #23–27, Opp left / You right), share bar (two fills + marker, eased), combo/accuracy/round pips, segmented Sci-Fi energy bar + equipped-skill cost ticks. BitmapText only; update per E3. · Accept on dev box: state matches server in two-client test; record draw calls, `hud.update()` JS duration via `performance.measure`, and allocations/frame = 0. **Do not claim GPU frame time on software-WebGL/dev box.** HUD GPU p95 ≤1.0 ms is measured only on GPU-qualified PC at T28/T46. · Evidence: screenshots + CPU/draw-call metrics.

**T24 Contact zone + solo layout + hit feedback + fixture route (R6)** · Fri/Sat · Do: receptors, physical key labels, judgement text (single pooled/replaced), versus E/L cue, receptor-sized miss tick, pooled bloom/sparks per E5 caps, inner-lane white note core, measure guides and cached physical key beams. Fold the solo layout into the same shared components; add solo/calibration hit-error bar (±110 ms, redraw on hit only) and one approach-time setting with 3 presets. Add the physical-D fixture for Flip (after Flip, physical D highlights the left displayed receptor/beam while the key label remains D) and combo placement A/B fixtures. Opponent highway remains lite (D62). Implement `/play?hud=<state>&gaze=1&gray=1`. **H8:** choose combo A/B and flag any crowding. · Accept: label stays D when Flip active; physical D press lights the left displayed receptor/beam; all reactive HUD centres pass 300 px registry; no lane overlap/crowded contact row; windows pass exact boundary tests; no allocation per hit. · Evidence: screenshots + unit-test report.

**T25 Skill dock + effect panels + sounds (Z2/Z3)** · Sat · Do: N slots with state machine (E4), N Lucide icons from §S, key badges, N costs, song-time cooldown rings (all read from §S, one component per row, not one per hard-coded name); your effect panel and opponent cast panel at revised E2 coordinates, immunity cue, steady Shield aura (when the `shield` row is `release=v1`), one-shot highway-border alerts, in-canvas rejection hint and selected SFX map (E8). **H8:** review. · Accept: server state matches in two clients for every `release=v1` row; pause/hidden/resync keeps rings/panels aligned with `t_song`; panels ≤300 px from the correct hit-line centre; one pulse per state transition only. · Evidence: screenshots + test.

**T26 Accessibility + photosensitivity matrix** · Sun · Do: automate E10 rows for grayscale/not-color-only, C10 accessibility invariant, Blur-never-touches-HUD, WCAG 2.2 SC 2.3.1 flash limits, D55 gaze registry, contrast and reduced motion. · Accept: all rows pass; miss ticks stay receptor-sized; simultaneous blooms remain within flash-area/frequency threshold. · Evidence: tests + sampled-frame report.

**T27 Bot simulation** · Sun · Do: HumanLikeBot, MissFarmBot, SkillBot; 1000 seeded rounds; casts/min per player, win rates, energy; report cast share per §S `id` (every `release=v1` attack row gets a share column). · Accept: MissFarm ≤ HumanLike; each player casts ≥1 attack per ~30 s on average; energy is not at 100% for >10 s; if any §S `id` exceeds 70% of casts, record/tune once. Single tuning pass. · Evidence: `evidence/v4/bots.md`.

**T28 [H1] GPU: skills + HUD e2e** · Sun · Do: both machines; every §S row where `release=v1`; reconnect during effect; C7 with full HUD at Effects Full; measure HUD render p95 on GPU-qualified PC. · Accept: no desync; telegraph/effect aligned; GPU HUD p95 ≤1.0 ms; C7 ≤16.7 ms. · Evidence: logs.

### WEEK 3 — Dec 7–13 (T29–T42): flux + editor-lite
**Gate W3:** chosen generator passes its suite; create→edit→test-play→save→export works. **Slip rule:** T37 not done by Dec 11 → ship import + fix-notes + test-play only.

**T29 flux-v1 acceptance** · Mon · Do: full suite on fixture: valid 4-lane chart for 3-min song **<20 s** on dev box; ≤2 consecutive same-lane taps; holds ≥250 ms none overlapping; NPS ≤7 per rolling 1 s; chord cap 2; determinism; F-score within 1 point of baseline. · Accept: all rows pass. · Evidence: `evidence/v4/flux-v1.md`.

**T30 flux-v2 + gate (D54) [H5, H6]** · Mon–Tue · Do: multi-band onsets (low <~200 Hz / mid ~200 Hz–2 kHz / high >~2 kHz) from the same STFT, SuperFlux-style max filter over frequency, per-band peak picking, lane mapping by band (low→inner, high→outer, seeded tie-break), jack ≤2, chord ≤2, holds ≥250 ms (≤15%), section-adaptive NPS 4–7 (cap unchanged), optional soft beat snap ±20 ms **default OFF**, same candidate→validate→canonical pipeline, `gen.model="flux-v2"`. · Accept: identical suite passes; lane share 15–35% each; H6 blind A/B ≥2/3; Retry/Cancel never silently switches. Fail → v1 default, v2 hidden. · Evidence: `evidence/v4/flux-v2.md`.

**T31 AI-convert UI in picker** · Tue · Do: "Generate chart" in Worker with progress (decoding/analyzing/building), Retry/Cancel, 4:00 cap, shared progress to opponent. · Accept: never blocks UI; chart validated before confirm. · Evidence: e2e.

**T32 Editor: waveform + timeline** · Wed · Do: peaks in Worker; playfield uses gameplay renderer (Sprite path); seek/play/pause/volume. · Accept: 4-min song loads, no main-thread jank >50 ms. · Evidence: perf log.

**T33 Editor: snap + timing** · Wed · Do: snap 1/1…1/16; single BPM + offset; multi-BPM imports preserved. · Accept: snap math tests.

**T34 Editor: note tools** · Thu · Do: tap, drag hold, erase, box-select, move; validate lanes/overlaps. · Accept: illegal edits rejected with message.

**T35 Undo/redo** · Thu · Do: command stack (notes + timing). · Accept: round-trip test.

**T36 UI1 DOM design system** · Fri · Do: promote shared visual tokens to CSS variables; implement `CutButton`, `PanelFrame`, `SectionLabel`, selected Sci-Fi frame treatment and `prefers-reduced-motion` + in-game Reduce Motion hook. Clip only an inner visual span; keep the keyboard focus ring on an unclipped wrapper or inset SVG/pseudo frame so `clip-path` cannot hide it. Use Space Grotesk + IBM Plex Mono self-hosted; DOM type floor = 12 px labels, 14 px body, 16 px controls. Keep unsaved-changes guard; autosave is deferred if this task slot is needed. · Accept: Playwright keyboard screenshot covers default/hover/focus/pressed/disabled; focus ring remains visible on all clipped buttons; no CDN; token test green. · Evidence: component screenshots + tests.

**T37 Test-play** · Fri · Do: play from cursor with real renderer; no score saved. · Accept: judgement identical to normal play.

**T38 Save/export** · Sat · Do: local library save/reopen; `.dbm.json` export/import; metadata. · Accept: canonical hash identical after round-trip.

**T39 UI2 Landing + responsive reflow** · Sat · Do: build S0 landing in React using the shared Sci-Fi DOM system: left route rail, featured track stage, seeded demo cover art/orbit/tick/waveform motifs and compact track-pool shelf; at 1366×768 use the specified two-column reflow. Routes: Play Solo → solo picker; Duel → room flow (never bypass or inherit featured track); Beatmap Editor → editor-lite; Track Pool/Browse → picker. Default featured track = last played if such local state already exists, otherwise first pool track. Omit player-signal/PB/recent-history panels unless their real local data already exists; do not fabricate them. · Accept: 1920 + 1366 screenshots; correct flows; no fake stats, no CDN, no debug tabs; keyboard and focus states work. · Evidence: screenshots + route e2e.

**T40 Editor end-to-end folded into T38** · Sun · Do: no separate implementation task; run the complete audio → generate → fix notes → test-play → save → reopen → export path as part of T38. Use this freed slot for UI3 (T41) if the UI work needs the extra half-day. · Accept: full flow is still a required T38 gate; this line keeps the historical task ledger explicit.

**T41 UI3 Overlays + operational states** · Sun · Do: implement DOM/Pixi overlays in the v2 spec: click-to-start/preload, Fetching→Preparing→Sharing→Ready progress, disconnect/hidden-tab/forfeit banners, round-result `4 s` auto-advance countdown, match-result Rematch/Leave and `host_left`/forfeit variants, capacity/storage and generation Retry/Cancel, 10 s first-BO3 coach strip, first-launch photosensitivity notice, pause for solo/editor test-play, Credits, and a Settings calibration entry only where the existing calibration flow is already in scope. Pixi countdown remains server-time driven. · Accept: each state has a deterministic fixture; server deadlines/state drive multiplayer copy and timers; overlays are keyboard reachable; no invented progress/data; no lane obstruction. · Evidence: fixtures + two-client e2e + screenshots.

**T42 UI4 Song-pick + lobby restyle and loadout chooser** · Sun · Do: implement S1/S2 with the retained Sci-Fi design system. Add picker deadline (90 s), opponent “Player is choosing…” state, shared upload/generation progress, one re-pick message, bundled-pool fallback and server-driven ready state. Add N skill cards (N = `count(§S release=v1)`); choose exactly K = min(3, N), show `2/K` etc.; match-locked, no between-round swap in V1; each card shows id, icon, cost, cooldown, duration read from §S/the registry; lock after Ready; keyboard-operable. Include waiting, not-connected, capacity/storage error and host-left variants. · Accept: two-client flow unchanged; screenshots and Playwright fixtures cover each state; no fake server state. · Evidence: two-client e2e + screenshots. The old T42 regression/OSU round-trip checks fold into T47.

### WEEK 4 — Dec 14–20 (T43–T55): release only (P0/P1 + HUD polish from playtests)

**T43 Game-feel + screen design pass [H9]** · Mon · Do: play 3 BO3 rounds vs a friend; answer H9 (can you tell score, cast readiness and incoming attacks without looking away?); review landing, picker, lobby, gameplay and results against `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md`; fix hierarchy/readability/crowding/motion issues in existing V1 elements only. Specifically ask whether the contact row is crowded and choose the combo A/B fixture. No new product features. · Accept: H9 answers recorded; no fake data or V1.1 route; findings resolved or deferred explicitly. · Evidence: notes + before/after screenshots.

**T44 Accessibility/photosensitivity** · Mon · Do: first-launch notice; flash-rate check across E10 states; keyboard navigation + focus ring on all DOM screens. · Accept: automated check + keyboard run.

**T45 Eight-screen visual checklist [H7] (D50)** · Tue · Do: capture landing, song picker, lobby, solo gameplay, versus gameplay (idle/telegraph/energy fixtures), round/match results, editor and settings at 1920×1080 + 1366×768; run E10 HUD and cross-screen checks in E11 / `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md`. · Accept: 0 Critical / 0 Important; screenshots use real data or clearly labelled fixtures; if editor/settings are not visually gated, explicitly mark them functional-only and provide keyboard/reflow evidence. · Evidence: PNGs + checklist.

**T46 [H1] Final perf** · Tue/Wed · Do: production build on GPU PC; C7 p95 ≤16.7 ms with full HUD, Effects Full, 3-min two-highway; low-graphics tier ≥45 fps on dev box. · Accept: raw numbers. · Evidence: `evidence/v4/final-perf.md`.

**T47 Full regression + folded T42 checks** · Wed · Do: typecheck, unit, targeted sequential Chromium e2e (never the OOM 4-project run); run W1–W2 regression gates and osu!mania import/export round-trip fixtures previously listed in T42. · Accept: pass; every skipped row listed; no regression hidden by folding tasks. · Evidence: CI + test report.

**T48 License/asset audit** · Thu · Do: `ships=y` rows only; verify actual Kenney Sci-Fi UI / Particle Pack / Pattern Pack 2 source files and all project-owned generated art; verify selected Kenney audio files. Credits screen includes Space Grotesk + IBM Plex Mono OFL-1.1, Lucide ISC, Kenney credits where required, and CC-BY music. No external OGA/Light Masks assets are included by default. Never import demo embedded credits or asset rows. · Accept: source/output provenance matches `ASSETS.csv`; only distributable assets ship; CI green.

**T49 Docs** · Thu · Do: README setup (<15 commands), known limitations, rollback, regenerate pool. · Accept: fresh-clone dry run.

**T50 P0/P1 fixes** · Fri. **T51 Deploy** · Fri/Sat · Vercel web + Worker; live pool-BO3 smoke; rollback rehearsed. **T52 Tag v1.0 [H7]** · Sat. **T53–T55 Buffer** · Sat/Sun (no features).

**T56 Skill registry extension point** · (any day, no schedule cost) · Do: to add a skill, add one §S row with a new `id` + `release` (`v1`/`v1.1`) and fill `gameplayEffect`/`renderEffect`/`static-equiv`/`cost`/`cd`/`dur`/`icon`. Case A (reuse an existing behaviour) = one §S row + one `SKILLS` entry + parity test. Case B (new behaviour) = also a DO handler + a renderer arm + the C10 static equivalent + icon; the `satisfies` implemented-handler/renderer maps make an un-implemented promotion a red build. No task renumbering. · Accept: the row appears in `count(release=v1)` when `release=v1`; T19/T20, T25 dock, T27 bot, T42 loadout, and G all reflect the new row without task renumbering. · Evidence: updated §S diff.

---

## G. V1 DONE CRITERIA
BO3 on 2 machines with pool ≥6 · server-authoritative + J4/J6 · `count(§S release=v1)` skills (baseline 4; or 2 if the W2 slip rule fires) · HUD E3 elements present and E10 matrix 0/0 (including C10 accessibility invariant and Blur-never-touches-HUD) · HUD ≤1.0 ms/frame p95 and C7 ≤16.7 ms on GPU PC · chosen flux generator passes its suite · editor create/import/edit/test-play/save/export · eight-screen visual gate 0 Critical / 0 Important at 1920×1080 and 1366×768 per E11 / `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` · no prototype placeholder/debug content in production · A1 recorded · licenses/credits with `ships` filter · deployed + smoke + rollback.

## H. OPEN POINTS I could not verify (flag, don't block)
1. `zimporter-pixi8` license, Pixi 8.23 compat, CSP, size → T9.
2. Exact particle picks and Lucide icon names → T10 contact sheet / rasterize.
3. Whether the server state frame already carries opponent energy/skill-ready (R7) → check in T23; if yes add a 6 px opp energy strip (V1.1 otherwise).
4. Whether existing DOM screens use the 3 atlas UI frames → T10 grep.
5. D2 vs §7.3 Good weight (0.5 vs 0.40) → T2.
6. Ogg playback on target browsers → T10.
