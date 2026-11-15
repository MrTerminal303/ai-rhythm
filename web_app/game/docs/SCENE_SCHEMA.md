# SCENE_SCHEMA — how the scene layers compose (W5 T16, D42)

The order is fixed, bottom to top. A layer never draws above one it is
documented under.

```
1. menù background   components/background.tsx   (menus / lobby / library / settings)
2. gameplay field    engine renderer             (solo + two-highway playfields)
3. lanes             engine renderer             (lane rails, hit line, receptors)
4. notes             engine renderer             (the note field)
5. effects           engine renderer             (hit flashes, opponent flashes)
6. HUD               ui/hud.tsx                  (score / accuracy / combo / key strip)
```

## The two background layers are DIFFERENT components

| | menù background | gameplay field |
| --- | --- | --- |
| Component | `components/background.tsx` | the engine's own renderer (`renderer-webgl.ts` / `renderer-pixi.ts`) |
| Where | `layout.tsx` (one mount behind the route shell), `/room`, `/library`, `/settings` | `/play` only |
| Character | living: 1 px grid @ 4 %, three radial gradients @ ≤ 8 %, 48 s drift | quiet: one dim gradient/art layer, never the grid |
| Rule | MY `backgroundRule` (settings) — in-match panes use their OWN | the round's presentation settings (`graphicsTier` / `effectsLevel`) |

The menù background never draws inside a live round; the gameplay field is
never the living menù field (§3.3).

## Which settings drive which layer

| Setting | Layer | Notes |
| --- | --- | --- |
| `backgroundRule.style` | menù background | `solid` \| `grid` \| `art` |
| `backgroundRule.dim` | menù background | 0–100, the field's obstruction multiplier |
| `backgroundRule.motion` | menù background | false pins the drift at t=0 |
| `songKey` | menù background (`art` only) | the bundled pool's key; unknown → no art |
| `graphicsTier` / `effectsLevel` | gameplay field | the round's presentation settings |
| `scrollSpeed` / `downscroll` / `visualOffsetMs` | notes | presentation only (C10) |

## §8.5 static-equivalent invariant

> A layer that turns OFF at reduce-motion still renders its obstruction
> equivalent.

The menù background's drift is ONE CSS custom property (`--bg-drift`, an
angle). `prefers-reduced-motion` and `motion:false` both leave it at `0deg`;
every layer's opacity is a function of the dim token alone. So a motion frame
at t=0 and a static frame render the **identical** obstruction set — the grid
and the gradients are all still drawn; only the oscillation stops. The
invariant is pinned by `background.test.tsx` and re-checked by T17's token
audit + Playwright.

The gameplay field has no drift; its reduce-motion behaviour is the
`effectsLevel` setting (the engine's own presentation path).

## Layer ownership (P1-2)

In multiplayer, each pane's background is rendered from **its own** player's
rule (the match-start `settings_snapshot_json`, §3.3). The host cannot change
the opponent's pane, and the opponent cannot change the host's — there is no
shared room background.
