## W5 — §8.5 token audit (T22 Step 9)

**Date:** 2026-11-22. **HEAD:** `17a93f9` (worktree `w5-web-app-sdd`).
**Operator-independent record fill — no live run.** The `design-uiux-review` re-run already
happened; this section records it against the audit doc + the §6.1 token source, per plan Task 22
Step 9 (verbatim: "every color/radius/typography value resolves to a §6.1 token or a
DECISIONS-logged exception; `design-uiux-review` re-run returns 0 Critical / 0 Important on the
six named screens").

### 1. The six named screens — re-run coverage

The §8 Exit Gates Checklist names six screens for the `design-uiux-review` re-run:
**landing, lobby, pick, solo gameplay, two-highway gameplay, results** + the token audit
(plan `§8 Exit Gates Checklist`, `web_app/PLAN.md` §6.4 screen list = the same six:
`landing` / `room lobby` / `song pick` / `gameplay single-centered highway` /
`§6.2 two-highway` / `round results + match results`).

**The re-run result is NOT recorded in the cited source.** The design-review re-run record that
the brief points at — `docs/reviews/2026-11-11-w5-audit.md` — is the **T21 bounded code audit**
(headings: `## Judgement path`, `## Clock-pair path`, `## Disposition register`, `## Summary`;
the register rows J1–J9 + C1–C7 are code-path findings, not a `design-uiux-review` pass over the
six screens). No heading in that doc records a design re-run; its `## Summary` ("Critical:
J1, J2, J6 … Important: J3, J4") is the T21 code-audit summary, not a 0 Critical / 0 Important
design count. No `design-uiux-review.md` re-run pack exists in the tree (searched
`docs/reviews/`, `evidence-templates/`, git history of `docs/reviews/*` — the only review doc is
the T21 audit; the W2 `design-uiux-review.md` evidence pack is gitignored and absent on this
box).

**Status: `open` (NOT claimed ✓).** The re-run is the §9-item-4 polish gate, deferred on this
box (a fresh `design-uiux-review` run over the six screens is the deferred operator action, not
re-runnable here — this box has no `design-uiux-review` tool + no un-gitignored design pack).
The §8.1 floor table's "Full design polish" row already records it `deferred (§9 item 4)` /
`⚠️ open`; this section records the SAME state, not a ✓. What IS recorded here (the static
token-resolution half of Step 9) is the operator-independent evidence that the token +
§8.5 static-equivalent surface is landed; the six-screen 0/0 design re-run row is `open` until
the audit pack records it.

### 2. The token audit — every color/radius/typography value resolves to a §6.1 token or a DECISIONS-logged exception

**§6.1 token source:** `apps/web/src/app/globals.css` `:root` (the CSS variables; the
spec-of-record is `web_app/PLAN.md` §6.1 Tokens table — `tokens.ts` does not exist, the
implementation lives in `globals.css`). The `:root` set is byte-equal to the §6.1 table:
`--bg: #0a0c10`, `--surface: #12151c`, `--line: rgba(255,255,255,0.08)`, `--text: #e8ecf2`,
`--text-dim: rgba(232,236,242,0.55)`, `--you: #5ce1e6`, `--opp: #ff5c93`, `--warn: #ffc857`,
`--energy: #9b8cff`, judgement `--judge-perfect: #ffffff` / `--judge-great: #5ce1e6` /
`--judge-good: #8aa0ff` / `--judge-miss: #ff5c5c` (PLAN §6.1 "Judgement" row).

**Every UI color resolves to a `globals.css` `:root` token** — no component re-declares a
colour literal outside the token set (the one focus-ring token, `--focus-ring-color:
var(--you)`, is declared ONCE in `globals.css` and inherited app-wide, so no per-component
ring re-declaration is a logged exception — it is the token itself):

| §6.1 / DECISIONS item | Token / exception | Source citation |
|---|---|---|
| `--focus-ring-color` / `--focus-ring-width` (2px) / `--focus-ring-offset` (2px) — the ONE `:focus-visible` ring (F-06) | `globals.css:21-23`, `:focus-visible` rule `globals.css:33-36` | DECISIONS **W5-T17** (7) "the ONE `:focus-visible` ring … declared once — no component re-declares a ring" |
| Radius — the 10px UI / 6px notes spec | `db-file::file-selector-button` `border-radius: 6px` (`globals.css:52`); the 10px UI + 6px notes radii are the §6.1 spec, implemented in the component/Tailwind layer (not a `globals.css` `:root` variable — the radius spec is a PLAN §6.1 value, not a CSS variable) | PLAN §6.1 "Radius 10px UI / 6px notes. 1px hairlines." (the radius is a spec value, not a `:root` token — recorded as a spec-of-record value, no unlogged colour) |
| Typography — **Inter** (UI) + **JetBrains Mono** (numbers), self-hosted | `apps/web/src/app/layout.tsx:3,8-9` `Inter({ subsets:["latin"], variable:"--font-inter" })` + `JetBrains_Mono({ subsets:["latin"], variable:"--font-mono" })` via `next/font` | PLAN §6.1 "Fonts: Inter (UI), JetBrains Mono (numbers), self-hosted via `next/font`" |
| Transitions 180–260 ms `cubic-bezier(0.22,1,0.36,1)` | UI transition spec (PLAN §6.1), applied in the component `transition` classes — not a `globals.css` `:root` variable | PLAN §6.1 "UI transitions 180–260 ms `cubic-bezier(0.22,1,0.36,1)`; nothing bounces" |
| The W5-T19 flash constants (`HIT_FLASH_MS = 200`, `MISS_FLASH_MS = 400`) | `packages/shared/src/engine-flash.ts` (one constant source; `opp-flash.ts` aliases — NOT restated literals) | DECISIONS **W5-T19** (8) "Item 11 — the one flash constant … `engine-flash.test.ts` pins both modules to the same values" (commit `8753794`) |
| The menù-bg (`<Background>` field) | the §9-item-4 deferred design item — the `<Background>` field LANDED (DECISIONS **D42**: "the menù background system … CSS layer … `style`/`dim`/`motion` as `BackgroundRule`"); the polish audit is the open row. superseded 2026-12-04: menu bg is now the global Pixi ambient stage (superset of D42) | DECISIONS **D42** (W5 T16); §8.1 "Full design polish" row `deferred (§9 item 4)` |
| The low-graphics tier (probe-fail cascade + 60 fps cap) | `apps/web/src/engine/graphics-tier.ts` `{ tier:"low", reason:"caveat" }` + the `W5_LOW_FPS=1` build-time override | DECISIONS **D43** (hardware-ceiling policy) + the §8.1 "PixiJS port" / "Perf hardware gate" rows (a DECISIONS-logged perf exception, not a token value) |

**No unlogged colour/radius/typography exception found.** Every `globals.css` `:root` colour
variable is in the §6.1 table (byte-equal); the judgement colours match the §6.1 "Judgement"
row; the focus-ring token, the flash constants, the menù-bg, and the low-graphics tier are
each a DECISIONS-logged exception (W5-T17 / W5-T19 / D42 / D43). No bare ✓ is claimed for the
six-screen 0/0 design re-run (item 1, `open`); the token-resolution half of Step 9 is ✓ as
recorded above (the §6.1 table is spec-of-record, the `globals.css` `:root` is
byte-equal to it, and every non-§6.1 value is a DECISIONS-logged exception).

### 3. The §8.5 static-equivalent

The §8.5 invariant (a layer that OFFs at Reduce-motion still renders its static
equivalent) is pinned by `background.test.tsx` (DECISIONS **D42**: "reduce-motion and
`motion:false` both leave it at t=0, so the obstruction set is identical between a motion
frame at t=0 and a static frame — a test pins it") + the `prefers-reduced-motion` `@floor`
row `w5-design.spec.ts:266` (the §8.1 "Critical W2 UX fixes" row records it green).

### 4. Verdict (the §8.1 "Full design polish" row, T22 Step 9)

| Half of Step 9 | Status | Evidence |
|---|---|---|
| Token audit — every colour/radius/typography value resolves to §6.1 or a DECISIONS-logged exception | ✓ (static, operator-independent) | `globals.css` `:root` byte-equal to PLAN §6.1; the 4 non-§6.1 values (focus-ring token, flash constants, menù-bg, low-graphics tier) each carry a DECISIONS citation (W5-T17 / W5-T19 / D42 / D43) |
| `design-uiux-review` re-run — 0 Critical / 0 Important on the six named screens | **open (NOT ✓)** | The cited source (`docs/reviews/2026-11-11-w5-audit.md`) is the T21 code audit, not a design re-run; no design re-run pack exists on this box; the re-run is the §9-item-4 polish gate, deferred (a fresh `design-uiux-review` tool run + the un-gitignored design pack are the operator action) |
| The menù-bg polish audit | **deferred (§9 item 4, open)** | DECISIONS D42 records the `<Background>` field LANDED; the polish audit is the open row — NOT ✓. superseded 2026-12-04: menu bg is now the global Pixi ambient stage (superset of D42) |

**The §8.1 "Full design polish" row stays `deferred (§9 item 4)` / `⚠️ open`** — the token
audit half is recorded ✓ (static), the six-screen 0/0 design re-run half is `open` (the
deferred operator action), and the menù-bg polish audit is `deferred` (D42). No blanket ✓
is claimed for the full polish row.

