# VISUAL_DESIGN — shipped visual identity (source-verified, 22/12/2026)

The reference is osu!'s **pattern** — minimal chrome over a living background —
not osu!'s appearance. duelbeat's identity is asset-led and its own: a calm
ambient field painted in the §6.1 palette, with quiet controls
floating over it.

## Color system (§6.1)

| Token | Hex | Use |
| --- | --- | --- |
| `--bg` | `#0a0c10` | the field's base; every screen's canvas |
| `--surface` | `#12151c` | panels; text always sits on this (≥ 85 % opacity) |
| `--line` | `rgba(255,255,255,.08)` | hairline borders, the 1 px grid at 4 % |
| `--text` | `#e8ecf2` | primary text |
| `--text-dim` | `rgba(232,236,242,.55)` | secondary text (never on the field alone) |
| `--you` | `#5ce1e6` | cyan — the player's own side, one gradient |
| `--opp` | `#ff5c93` | magenta — the opponent's side, one gradient |
| `--energy` | `#9b8cff` | violet — neutral accent, the third gradient |
| `--warn` | `#ffc857` | warnings, deferred-sync notices |
| `--judge-*` | white / cyan / blue / red | the four judgement grades |

The three ambient gradients are cyan / magenta / energy (`--you` / `--opp` /
`--energy`) — never an arbitrary hue. Each is capped at 8 % opacity.

## Type pair (current implementation)

The shipped CSS in `apps/web/src/app/globals.css` self-hosts these families:

- **Space Grotesk** (`--font-display`) — display/UI typeface used for headings, menus, buttons and body UI.
- **IBM Plex Mono** (`--font-mono`) — numeric/readout typeface for scores, counts, room codes and timers.

The previous Inter / JetBrains Mono description is obsolete and must not be used as evidence for the current source tree. `globals.css` declares Space Grotesk weights 500/600/700 and IBM Plex Mono weights 600/700 with `font-display: swap`.

## Motion intent

The ambient field is **slow and beat-less** — it must never read as a rhythm
cue. The drift loop is 48 s (the 30–60 s band): three large radial gradients
orbit the viewport's centre. Nothing in the field pulses.

**§8.5 static-equivalent (C10).** Reduce-motion (and the `motion:false` rule)
renders the SAME obstruction, no oscillation: the grid and the gradients are
still drawn at their opacities; only the drift stops. A player who turns motion
off loses nothing but the movement. The invariant is pinned by
`background.test.tsx` ("motion=false renders the SAME obstruction as
motion=true at t=0").

UI motion elsewhere is short (≤ 300 ms) and only ever decorative.

## Per-screen art direction

| Screen | Field | Chrome |
| --- | --- | --- |
| Landing | `grid` — the full living field | centred links, quiet |
| Library | `grid` or `art` (song-aware) | a flat list of song rows |
| Room lobby | `grid` (MY rule) | the room code in mono, two identity slots |
| Song pick | `grid` | the picker panel |
| Solo play | the gameplay field (separate, quieter) | HUD + key strip |
| Two-highway | the gameplay field (separate, quieter) | the §6.2 split HUD |
| Results | `grid` (MY rule) | the round/match tables |
| Settings | the rule being edited, live | grouped controls |

**The gameplay background is a different component** (§3.3): the playfield is
rendered by the engine's own renderer and is deliberately quieter than the
menù field — one dim gradient/art layer, never the living grid. The menù
background never draws inside a live round.

## Ownership (P1-2)

A player's background rule (`style` / `dim` / `motion`) is **their own**. It is
stored in `profiles.settings` and carried in multiplayer by the SENDER's own
`set_presentation_settings` frame — the DO writes it to the sender's
`settings_snapshot_json` row only, and each player's pane renders from their
own match-start snapshot. There is no shared room background: the host cannot
change the opponent's readability, and the opponent cannot change the host's.
The menu/library screens (single-player context) use MY rule.

## Text-on-field

Text never floats on the ambient field. The intended design rule is to place text on an opaque `--surface` panel rather than directly on the ambient field. This is a design intention, not a measured conformance claim: the archive does not contain a current contrast-audit result. Measure each rendered foreground/background pair before claiming WCAG conformance.

## Asset direction

The CC0 Kenney packs (UI + Particle + Pattern, `assets/ASSETS.csv`) supply the
chrome and the bundled backdrops; `docs/ASSET_MANIFEST.json` is the
authoritative asset list. User-uploaded art is out of scope for W5 (W11
cosmetics).


## Source verification note

This document is subordinate to the implementation. The current source of truth for fonts, CSS tokens, focus-ring behavior, breakpoints and reduced-motion rules is `apps/web/src/app/globals.css` plus `apps/web/src/tokens.css`. The product label in `apps/web/src/app/layout.tsx` currently reads `duelbeat`; the submission/report name is AIrhythm and requires an operator decision before release.
