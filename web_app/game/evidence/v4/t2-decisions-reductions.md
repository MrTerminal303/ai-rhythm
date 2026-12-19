# T2 — Decisions + reductions (A1–A6) + design reference

**Date:** 2026-11-24. **Branch:** web_app.

## A1. Files: new shape
- `PLAN.md`: 1136 → 701 lines (A2 cuts applied). Frozen 12-week history moved to `ARCHIVE.md`.
- `ARCHIVE.md` (new): 328 lines — §10.1–10.4 YouTube plugin, §13.1–13.3 CRNN/ONNX, §14–16 server DB/scoreboard/profile, §17.2–17.4 W3 carry-over + W5 overhaul + cut order + W4 deferred.
- `DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` (new): 138 lines at `web_app/game/docs/design/`.
- Demo HTML: kept at `web_app/game/docs/design/reference/DUELBEAT-PIXI-v8.17-MAIN-MENU.html` (reference-only, not shipped).

## A2. PLAN.md section-by-section cuts applied
| § | Action |
|---|---|
| §5.2 | Supabase DB/Auth + Supabase Storage + Render rows → V1.1 (D53 demoted) |
| §5.5 | Cloudflare + Vercel secrets only (Supabase rows removed) |
| §6.2 | Top bar mirrored: Opp left / You right (E1 rule R3); skill slots = flip/blur/shield |
| §6.4 | Auth, Home/Library, Scoreboard, Profile hidden (V1.1); song pick = 3 tabs (no YouTube, no server beatmaps) |
| §6.5.1 | Kenney UI Pack – Sci-Fi selected; owned generated frames recorded; no Light Masks/OGA flare packs (D63) |
| §6.6.2 | Pooled sprites + ParticleContainer + no per-hit construction/destruction (D52) |
| §7.3 | Good weight 0.40 confirmed (D2 resolved: PLAN wins) |
| §7.6 | Reduced to ~15 lines (audio unlock, visibility, network, asset loading, PWA = V1.1) |
| §8.6 | Window Collide → one-line V1.1 deferral |
| §9.2 | Forfeit prose compressed to 10 lines (D37/D38 state kept) |
| §9.4 | Marked *uploaded-audio multiplayer = best-effort (D53)* |
| §9.5 | `Server beatmaps` mode removed; modes: Pool, Upload audio (+generate), Upload beatmap |
| §10 | YouTube 10.1–10.4 → ARCHIVE; random-final pool kept + renumbered to §10 (bundled-only in V1) |
| §11.3 | Editor-lite scope (T32–T38) + V1.1 list |
| §12.2 | osu!mania + `.dbm.json` = V1; StepMania/Malody/Quaver = V1.1 |
| §13 | CRNN/ONNX contract → ARCHIVE; new §13.1 flux-v1/flux-v2 spec + fallback rules; §13.4 keeps flux rows only |
| §14–16 | Whole block → ARCHIVE.md ("V1.1"); §14.3 → one line: guest-only |
| §17.1 | Kept as 12-row "Starting state" table |
| §17.2–17.4 | All → ARCHIVE.md (W3 carry-over C1–C14, W3 Track A, W5 overhaul, cut order, W4 deferred) |
| §18 | Account row dropped; E8 settings added (hit sound default, early/late, approach time) |
| §19 | Reduced to release-gate key rows (full criteria in PLAN-4week §G) |
| §20 | Added: one review pass per task; core files max two |
| §21 | Resolved rows deleted (expect 0–3 open → Q8 + Q18 remain) |
| §22 | Replaced by pointer to PLAN-4week §G |

## A3. DECISIONS.md
- D20 → `superseded by D53` (status suffix appended, old text intact)
- D29 → `frozen V1.1` (status suffix)
- D2 → `resolved in T2` (0.40 operative; D16 superseded)
- D47–D54 appended (new lines, D65–D70 already present from W6 spec)

## A4. EVIDENCE.md
- 4 sections moved to `evidence/archive/`: T20b tag triage, §8.5 token audit, T22.3b audio smoke, pre-Pixi perf
- 20-line index table added at top
- `evidence/v4/` created (one file per task from now on)

## A5. ASSETS.csv
- `ships` column added (1741 rows + header): `ships=y` = 28 (public/ + apps/web/public/), `ships=n` = 1713
- `check-assets.mjs` CI passes (1741 files OK) — the checker reads fixed positions, the new last column is ignored by the parser

## A6. Time-saving changes
All 10 R-changes (R1–R10) are documented in PLAN-4week A6 and applied as references in PLAN.md §6/§7/§11/§18 where relevant.

## H4 approvals (recorded 2026-11-24)
- D48 (4K → 1080p display target): **approved**
- D53 (Supabase demoted, guest-only, workflows off): **approved**

## H1 hardware ruling (recorded 2026-11-24)
- **Dev box with WebGL on** = the hardware-qualified box for this run. No separate GPU PC + 2nd machine.
- Perf-gate rows (C7 16.7 ms, HUD ≤1.0 ms/frame, A1 5 ms) record "ceiling: software WebGL" (D43 bucket) — functional tests still run and pass.

## Evidence
- `git diff --stat web_app/PLAN.md` → 684 lines changed (insertions + deletions net −435)
- `web_app/ARCHIVE.md` (new, 328 lines)
- `web_app/game/docs/design/DUELBEAT-SCREEN-DESIGN-SPEC-v2.md` (new, 138 lines)
- `web_app/game/DECISIONS.md` → D47–D54 appended + D2/D20/D29 status suffixes
- `web_app/game/EVIDENCE.md` → 4 sections moved + index table + `evidence/v4/` created
- `web_app/game/assets/ASSETS.csv` → `ships` column added (1741 rows)
- `web_app/game/evidence/v4/hardware.md` (new, T1)
