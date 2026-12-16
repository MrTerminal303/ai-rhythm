# PLAN.md v2 — duelbeat (working title; the display name is the `GAME_NAME` constant in `shared/config.ts`, default `duelbeat`)

> **Audience:** an AI coding agent building this game for a solo developer (MrTerminal).
> **Read this whole file before writing code.** When this file and your instincts disagree, this file wins. When it is silent, pick the simplest option, log it in `DECISIONS.md`, and continue. Ask the human only when blocked (§20).
> **Timeline:** 12 weeks, solo. Small features may be cut (§17 gives the cut order).
> **AI chart generation:** the CRNN model is trained separately by the developer (Kaggle/Colab, own AI plan). This repo only builds the **browser-side integration** (§13): preprocessing, inference, post-processing, and beat tracking. Do not train models here.
> **Stack checked against 2026 sources on 2026-09-30** (§5). R2 was replaced by Supabase Storage because the developer has no payment card.
> **Core invariants (they override anything below that conflicts):**
>
> 1. **Server owns truth; client owns responsiveness.** Clients *predict* presentation; the Durable Object owns game state (judgement results, score, combo, energy, cooldowns, effects, round state).
> 2. **Accessibility and performance settings change presentation, never gameplay.** A skill's gameplay restriction is never removed or weakened by any setting (§8.5).
> 3. **Published beatmaps are immutable revisions;** scores reference a revision (§14.1).
> 4. **All gameplay-relevant randomness is deterministic and server-seeded** (§9.2).
> 5. **One timing model** (§7.1): four separate quantities, one formula.
> 6. **AI generation is a headline product feature, but not a prerequisite for the multiplayer architecture.** Every beatmap source (manual, imported, AI, fallback generator) produces a `BeatmapCandidate` that goes through the same normalize → validate → revision pipeline (§13).

---

## 1. Product in one paragraph

A **browser rhythm game (4-key) with 1v1 multiplayer, a beatmap editor, and a server-side beatmap library.** Players make single-player or coded multiplayer rooms, pick songs (own upload, YouTube link, or imported beatmap), and play. In multiplayer, two equal highways sit **side by side like Friday Night Funkin'**; players spend **energy on skills** to attack the opponent with disruptive effects or buff themselves. Matches are **BO3/BO5**; the final round's song is random. Beatmaps are saved to a server database (never the songs), reused across players, and have **per-beatmap scoreboards**. Look: **clean minimal, futuristic effects.** Desktop browsers only.

## 2. Hard constraints (never violate)

| #   | Constraint                                                                                                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C1  | Desktop browsers only (Chrome/Edge primary, Firefox best-effort).                                                                                                                                                                                                                                                                                |
| C2  | $0 infrastructure and **no payment card on any service**. Free tiers only (§5). If a service asks for a card, use its documented fallback.                                                                                                                                                                                                       |
| C3  | Web frontend on **Vercel Hobby** (non-commercial).                                                                                                                                                                                                                                                                                               |
| C4  | Note rendering and local judgement timing use the **Web Audio clock only**. Timers/animation frames may be used for batching, housekeeping, UI, clock-sync polling, and drift monitoring, but never as the source of song/note time. The Durable Object uses its synchronized server timeline for authoritative deadlines and round state. |
| C5  | **The server never persists user-provided audio bytes.** Persistent app data may include beatmaps/revisions, song metadata, scores, profiles, reports, temporary room state/event logs, and temporary-audio object references. User audio exists only as short-lived temp objects in a private bucket and is deleted after use (§9.4). **Developer-shipped, licensed game music** (the bundled pool and SFX, §6.5) is static game content and may persist. |
| C6  | Core game (upload → play → editor → multiplayer) must **work without YouTube**. YouTube is an optional plugin (§10).                                                                                                                                                                                                                             |
| C7  | Sustained performance on a mid-range laptop with two highways + effects: **p95 frame time ≤ 16.7 ms** over a full 3-minute round (no sustained drops).                                                                                                                                                                                           |
| C8  | Both players play the **identical beatmap** in multiplayer.                                                                                                                                                                                                                                                                                      |
| C9  | Gameplay is **4-lane (4 keys)** only (editor and importers too). "4K" always means chart key count, never display resolution (D48 amends the display target to 1080p). Other key counts are rejected with a clear message. |
| C10 | Accessibility and performance settings change **presentation only**; they must never remove or weaken a gameplay mechanic or its information restriction (§8.5).                                                                                                                                                                                 |

## 3. Non-goals (do NOT build)

Mobile/touch, gamepad, push notifications, 3D models and texture-compression pipelines (KTX2, Draco, glTF), chat, friends, ELO/ranked matchmaking, public matchmaking queue, spectators, >2 players, replays, storyboards/video backgrounds, scroll-velocity (SV) changes, per-key-count support beyond 4K, monetization, cheat-resistant scoring. The server validates multiplayer state and recomputes it from client-reported events, but modified clients can still fabricate plausible timing; full anti-cheat is out of scope.

## 4. Assumptions (from the developer's answers; do not re-ask)

1. Solo dev, desktop browser only, 12 weeks.
2. Simple auth accounts. **Guests may play**; login is required to save beatmaps, submit scores, and keep a profile.
3. YouTube support = optional plugin on a Render server with cookies; falls back to upload when it fails.
4. Beatmap import **and** export in the popular formats (§12).
5. A saved beatmap matches a song by **YouTube video ID**, else **file hash + title/artist/duration**.
6. Skill energy comes from **hits and from damage taken**, plus **per-skill cooldowns** (§8).
7. Play screen is **equal side-by-side like FNF**; the player sees attacks land on the opponent (§6.2).
8. Profile = **cosmetics only**; **all skills unlocked from the start**.
9. Look = clean minimal with futuristic effects (§6).

## 5. Tech stack (decided; checked against 2026 sources on 2026-09-30)

Legend: ✅ verified this session · ⚠️ works, with caveats the agent must handle · ❔ standard tooling, not re-verified (pin versions at install and check release notes).

### 5.1 Stack

| Layer              | Choice                                                                              | 2026 status | Notes for the agent                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language           | TypeScript (strict) everywhere; Python only in `yt-service`                         | ❔           |                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Web app            | Next.js (App Router) + Tailwind + Motion (Framer Motion)                            | ⚠️          | App Router is current; exact latest version not verified, so pin at install. Keep pages static/client-rendered; **avoid SSR and Next API routes** to save Vercel invocations (APIs live in the Worker)                                                                                                                                                                                                                       |
| Web hosting        | **Vercel Hobby**                                                                    | ✅           | Free, non-commercial only (§5.2)                                                                                                                                                                                                                                                                                                                                                                                             |
| Game/editor render | **PixiJS v8** + `pixi-filters` **v6.x**                                             | ✅           | pixi-filters v6 targets Pixi v8 (v7 is unsupported). Import from sub-paths (`pixi-filters/advanced-bloom`), use **options-object constructors** (positional constructors are deprecated). Set the renderer preference to **WebGL explicitly** (v8.1 moved the default from WebGPU to WebGL for cross-browser consistency)                                                                                                    |
| Audio              | Web Audio API                                                                       | ✅           | `getOutputTimestamp()` is baseline-available. `outputLatency` needs Chrome/Edge 102+, Firefox 70+, Safari 18.4+, so feature-detect it; **calibration (§7.4) is the source of truth** because reported latency can be 0 or inaccurate                                                                                                                                                                                         |
| Realtime           | **Cloudflare Workers + Durable Objects** (SQLite-backed, WebSocket Hibernation)     | ✅           | SQLite-backed DOs are available on the free plan; use `new_sqlite_classes` in the migration                                                                                                                                                                                                                                                                                                                                  |
| Temp audio         | **Supabase Storage**, private bucket `temp-audio` (replaces R2)                     | ✅           | 1 GB storage, **50 MB max file size on free**, signed upload/download URLs via `createSignedUploadUrl` / `uploadToSignedUrl` / `createSignedUrl`. Behind an `AudioStore` interface (§9.4)                                                                                                                                                                                                                                    |
| DB + Auth          | **Supabase** (Postgres + Auth + RLS)                                                | ✅           | 500 MB DB, 50k MAU, projects pause after 7 days inactive (keep-alive cron). Free plan includes custom SMTP, so use it for auth emails                                                                                                                                                                                                                                                                                        |
| YouTube plugin     | **Render** free web service (Docker: Python, `yt-dlp[default]`, `ffmpeg`, **Deno**) | ⚠️          | Fragile by nature (§10). Since late 2025 yt-dlp wants an external JS runtime for full YouTube support (Deno is enabled by default; the `[default]` install includes the `yt-dlp-ejs` component). Cookies, PO tokens, SABR-only experiments, and datacenter-IP blocks can all break it                                                                                                                                        |
| Window effects     | `window.open` popup + `moveTo/resizeTo`                                             | ⚠️          | Reliable only on script-opened popups with no extra tabs, after a user gesture, above minimum sizes. Fallback mandatory (§8.6)                                                                                                                                                                                                                                                                                               |
| Local storage      | IndexedDB (audio + beatmap library, settings)                                       | ❔           |                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Shared code        | `packages/shared`: types, zod schemas, protocol, constants                          | ❔           |                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Beatmap formats    | `packages/beatmap-formats`                                                          | ❔           | §12                                                                                                                                                                                                                                                                                                                                                                                                                          |
| CI/cron            | GitHub Actions (Supabase keep-alive, storage sweep)                                 | ❔           | Free for public repos; private repos have a monthly minutes cap (verify)                                                                                                                                                                                                                                                                                                                                                     |
| Tests              | Vitest (unit), Playwright (e2e, 2 contexts, screenshots)                            | ❔           |                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Package manager    | pnpm workspaces                                                                     | ❔           |                                                                                                                                                                                                                                                                                                                                                                                                                              |
| AI convert         | `onnxruntime-web`, **WASM backend**, in a Web Worker                                | ⚠️          | WASM backend supports all ONNX operators, so the CRNN (conv + BiGRU, \~353k params, \~1.4 MB fp32; no int8 needed) runs there. The WebGPU provider only recently gained GRU, so keep WebGPU **off by default** until the parity test passes. **No multithreaded WASM** (needs COOP/COEP cross-origin isolation, which can break popups and Supabase audio fetches). Runtime and model are lazy-loaded (§7.6). Details in §13 |

### 5.2 Free-tier limits and how to cope

Figures come from 2026 third-party and official pages and some sources disagree; **confirm on each provider's pricing page before relying on them**.

| Service                | Free limit                                                                                                                                                                                                       | What breaks                           | How to cope                                                                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vercel Hobby**       | \~100 GB transfer/month; 100 deployments/day; 1 concurrent build; function default 10 s (configurable up to 60 s); sources disagree on invocations (100K vs \~1M/month), so assume 100K; **non-commercial only** | Deploys blocked or site paused        | Static/client-rendered pages only; audio and beatmaps never touch Vercel; deploy in batches; if monetizing, move to Cloudflare static hosting or Pro                                                                       |
| **Cloudflare Workers** | 100,000 requests/day, 10 ms CPU per request, 50 subrequests, resets 00:00 UTC                                                                                                                                    | Requests error until reset            | Keep Workers thin; cache `/health` 60 s; audio goes browser ↔ Supabase via signed URLs, never streamed through the Worker                                                                                                  |
| **Durable Objects**    | 100K requests/day (SQLite-backed); incoming WebSocket messages bill **20:1**; SQLite-backed DOs also have a separate **100K row-writes/day** free-tier limit | Operations can fail at the limit | Hibernation; batch `judge_batch` (200 ms, fall back to 400 ms); skip empty batches; keep event history compact; checkpoint authoritative target state instead of writing one SQLite row per judge event/batch; close rooms on idle and after match end |
| **Supabase DB/Auth**   | 500 MB DB, 50k MAU, 5 GB egress, 2 active free projects, pauses after 7 days idle, no backups                                                                                                                    | Project paused or writes fail         | **V1.1 — Supabase demoted (D53): guest-only pool BO3, no DB/auth in V1.** Code stays frozen, not wired, not gated. Kept-alive cron off for V1. |
| **Supabase Storage**   | 1 GB total, **50 MB per file**, egress shared with the 5 GB above                                                                                                                                                | Uploads/downloads fail                | **V1.1 — Supabase demoted (D53).** Upload-audio multiplayer = best-effort (D53); pool BO3 works with env unset. |
| **Render free**        | 750 instance hours/month, sleeps after 15 min idle (\~1 min wake), 512 MB RAM / 0.1 CPU, ephemeral disk, may restart any time                                                                                    | Cold start, jobs die mid-download     | **V1.1 — YouTube plugin deferred.** No Render in V1. |
| **GitHub Actions**     | Free for public repos                                                                                                                                                                                            | Cron skipped                          | Keep workflows tiny (one curl, one sweep script)                                                                                                                                                                           |
| **Browser**            | Decoded stereo audio is \~85 MB RAM per 4 min; IndexedDB quota varies by browser                                                                                                                                 | Tab crash or storage full             | Audio ≤ 6 min; decode once, reuse the buffer; show a storage-full warning in the library                                                                                                                                   |

### 5.3 Capacity estimates (planning numbers, not guarantees)

- One multiplayer round ≈ 2,400 incoming WebSocket messages ≈ 120 DO request-units at the 20:1 WebSocket ratio, plus \~10 Worker calls, so **\~130 request-units per round** as a planning estimate. This is separate from SQLite row writes: do **not** write one SQLite row per `judge_batch` or per judged note. Compact checkpoints/audit records only; see §9.2.
- Storage egress: one download per round of \~4–8 MB (4-min mp3, 128–256 kbps) → roughly **600–1,300 rounds/month** on the 5 GB egress budget, less what beatmap downloads use. Hard cap per upload: 10 MB.

### 5.4 Graceful degradation and kill switches

- **Single-player, the editor, and the local library need no Worker, DO, or Storage.** Only multiplayer, publishing, scoreboards, and YouTube depend on backends.
- When room creation or storage errors, show a **capacity screen**: "Servers are busy today. Play solo or try again after 00:00 UTC."
- Env flags: `YT_PLUGIN_ENABLED`, `MAX_ROOMS`, `MULTIPLAYER_ENABLED`.
- Per-user throttles: room creation, uploads, YouTube fetches (5/hour).
- Escape hatch if $0 stops being a hard rule: Workers Paid ($5/month) raises the DO/Workers limits substantially.

### 5.5 Account setup order and secrets (V1 — Supabase demoted, D53)

| When | Set up                                                                                                        | Notes                                |
| ---- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| W1   | GitHub repo, Vercel (import repo, root `apps/web`), Cloudflare (Worker + DO via `wrangler`)                   | none needs a card; **no Supabase in V1** |

| Where                                                                                                              | Secrets                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Vercel                                                                                                             | `NEXT_PUBLIC_WORKER_ORIGIN` (the Cloudflare Worker URL) — **no Supabase env in V1 (D53: guest-only)** |
| Cloudflare Worker                                                                                                  | `ALLOWED_ORIGINS`, `HMAC_MASTER_SECRET` (the Worker-level HMAC derivation master; per D53 the Supabase storage secret is **not set in V1**) |
| The service-role key **never** goes to the browser or Vercel public env. Never commit secrets. |                                                                                                         |

## 6. Visual design spec (the game MUST look like this)

**Principle:** calm, precise, minimal UI; futuristic energy comes from light and effects, not from UI clutter. Idle screens are quiet.

### 6.1 Tokens (`tokens.ts` + CSS variables)

| Token                   | Value                                                              |
| ----------------------- | ------------------------------------------------------------------ |
| `--bg`                  | `#0A0C10`                                                          |
| `--surface`             | `#12151C`                                                          |
| `--line`                | `rgba(255,255,255,0.08)`                                           |
| `--text` / `--text-dim` | `#E8ECF2` / `rgba(232,236,242,0.55)`                               |
| `--you`                 | `#5CE1E6` (cyan): **you are always cyan on your own screen**       |
| `--opp`                 | `#FF5C93` (magenta): opponent is always magenta                    |
| `--warn`                | `#FFC857` (skill telegraph)                                        |
| `--energy`              | `#9B8CFF`                                                          |
| Judgement               | Perfect `#FFFFFF`, Great `#5CE1E6`, Good `#8AA0FF`, Miss `#FF5C5C` |

Radius 10px UI / 6px notes. 1px hairlines. **No photos and no heavy gradients; raster art comes only from the CC0 kit in §6.5.** Fonts: **Inter** (UI), **JetBrains Mono** (numbers), self-hosted via `next/font`. UI transitions 180–260 ms `cubic-bezier(0.22,1,0.36,1)`; nothing bounces.

### 6.2 Multiplayer play screen (FNF-style, 1920×1080 reference; scale to any desktop size)

```
┌──────────────────────────────────────────────────────────────────┐
│ [Opp avatar] Opp  score  ▓▓▓▓▓▓░░░░░░░  score share  [You avatar] You  │ top bar 56px (E1 rule R3: Opp left, You right — mirrors the two-highway layout)
│                                                                  │
│   OPPONENT HIGHWAY (left)   │ center │    YOUR HIGHWAY (right)   │
│  ┌────┬────┬────┬────┐      │ energy │   ┌────┬────┬────┬────┐   │
│  │    │    │    │    │      │  bar   │   │ D  │ F  │ J  │ K  │   │
│  │ ↓  │ ↓  │    │    │      │ combo  │   │ ↓  │    │ ↓  │    │   │
│  ├────┴────┴────┴────┤      │ acc    │   ├────┴────┴────┴────┤   │
│  │ hit line          │      │ round  │   │ hit line          │   │
│  └───────────────────┘      │ 2/3    │   └───────────────────┘   │
│                                                                  │
│            [1 Flip] [2 Blur] [3 Shield]   ← 3 skill slots        │
└──────────────────────────────────────────────────────────────────┘
```

- **Two equal highways**, each \~30% of viewport width. Your highway on the **right** (player side, like FNF); opponent on the **left**. Center column: vertical energy bar, combo, accuracy, round indicator.
- **Opponent highway is live:** it renders the *same beatmap* at the same song time, and shows the opponent's hit/miss animations from the server's `opp_judge` events (§9.3). Attacks landing on them are visible there (blur/fog/flip/etc. applied to that highway container).
- Skill slots under your highway show: icon, key (1/2/3 default), energy cost, cooldown ring. Slots grey out when energy is insufficient or on cooldown.
- **Score share bar** (FNF health-bar style) at top: your score vs. opponent's score as a tug-of-war.
- Notes: rounded rectangles, flat fill (your color / opponent color), 1px lighter top edge; hold body 35% opacity. Hit line 2px, 80% white, soft glow.
- Single-player: one highway centered; same styling; no opponent, no energy bar, no skills.

### 6.3 Futuristic effects toolkit (subtle by default, intense on events)

| Effect                 | Trigger                             | Spec                                                                                                     |
| ---------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Hit bloom              | Perfect/Great                       | additive radial burst at lane, 120 ms, 6–10 particles                                                    |
| Beat pulse             | `pulses[]` beat times               | highway border +12% brightness for 90 ms; center column ticks                                            |
| Chromatic aberration   | skill cast/land, combo 50/100/200   | `RGBSplitFilter` ≤4px, 150 ms decay                                                                      |
| Scanline shimmer       | while an obscuring effect is active | 8% opacity horizontal pass                                                                               |
| Global bloom           | always, low                         | `AdvancedBloomFilter` threshold 0.6, strength 0.6 (toggleable)                                           |
| Beat-synced decoration | continuous                          | subtle background grid pulse, edge glow, floating dust; **all synced to `pulses[]`**, never random-timed |
| Menu grid              | menus only                          | 1px grid drift at 4% opacity                                                                             |

Settings: **Effects intensity (Off / Low / Full)** and **Reduce motion**. These control **cosmetic** effects only (**cosmetic screen shake**, particles, aberration, bloom, flashes, scanlines). A skill's **gameplay-relevant restriction** (blur, fog, invert, fade, flip, speed wobble, and the **skill displacement** of Shake/Collide) is never removed: at Reduce motion/Off it is drawn as a **static equivalent** (same obstruction, no oscillation), see §8.5.

*Vocabulary:* **cosmetic screen shake** = decorative, controlled by Effects intensity/Reduce motion. **Skill displacement** = the gameplay effect of the Shake and Collide skills, never disabled.

### 6.4 Screens (all use §6.1 tokens)

1. **Landing:** name, `Play solo` / `Create room` / `Join with code` / `Editor`. (Auth, Home/Library, Scoreboard, Profile = V1.1, frozen — D47/D53.)
2. **Room lobby (multiplayer):** code, two slots (you cyan / opponent magenta), host settings (BO3, skills on/off, **cosmetic-only skills**; all are room rules, identical for both players), skill loadout (§8.3), `Ready`. (YouTube plugin + `Enable window effects` button = V1.1.)
3. **Song pick:** three tabs → `Upload audio` | `Upload beatmap` | **AI convert** (§13). (YouTube link + Server beatmaps = V1.1.) Waveform preview, metadata, `Confirm`. Opponent sees "Player is choosing…" and a shared progress bar.
4. **Loading/sharing:** stage labels (Fetching → Preparing → Sharing → Ready).
5. **Countdown:** 3-2-1 synced to server time.
6. **Gameplay:** §6.2 (multiplayer) or single centered highway.
7. **Round results / Match results:** scores, accuracy, combos, judgements, winner; `Rematch` / `Leave`.
8. **Editor:** §11.
9. **Settings:** §18. **Calibration:** §7.4.

### 6.5 Assets (free kit; decided)

**Rule: CC0 first, then CC BY. Never NC, SA, or GPL.** Everything shipped is logged (§6.5.4). The developer generates the **logo** (SVG wordmark preferred, so ownership is clear; if an AI generator is used, keep prompts and outputs in `assets/logo/`).

#### 6.5.1 Asset inventory (V1 — D63 retained Sci-Fi set)

| Need                                                    | Source                                                                                                                                                 | License                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| Particles (hit bloom, beat pulse, sparks, dust)         | **Kenney Particle Pack** (80 sprites for particles, light cookies, shaders) + project-owned `oga_light_cookie` / `oga_hit_flare` generated frames (`license=owned`) | CC0 / owned               |
| Highway panels, score/energy bars, skill slots, buttons | **Kenney UI Pack – Sci-Fi** (209 assets, CC0) — the selected V1 frame family; plus project-owned chamfer nine-slices drawn by `bakeSpriteAtlas()` / `assets/scripts/bake-frames.mjs` (`license=owned`) | CC0 / owned               |
| Backgrounds                                             | **Kenney Pattern Pack 2** (60 seamless line patterns), tinted dark at 4–8% opacity + project-owned `oga_grid_bg` generated grid (`license=owned`) | CC0 / owned               |
| Notes + hold bodies                                     | A rounded bar from the chosen UI pack, **9-sliced**, tinted cyan/magenta; project-owned `scifi_receptor` bevel + `scifi_panel_chamfer` 9-slice (`license=owned`) | CC0 / owned               |
| Lane lines, hit line, receptors                         | Drawn in Pixi (thin lines), no sprites; project-owned `scifi_receptor` bevel texture + Kenney Sci-Fi nine-slice detail | owned / CC0               |
| Burst frames (shockwave, impact), 2–3 only              | Project-owned `kenney_spark_03` visual + selected Kenney Particle Pack spark frames (`license=owned` for the generated outputs) | owned                     |
| UI + gameplay SFX                                       | **Kenney Interface/Sci-fi/Digital Audio** sound packs (CC0, selected ≤8 clips) + demo Web Audio synthesis (`owned`)                                      | CC0 / owned               |
| Music for the bundled pool                              | **Incompetech** (CC BY 4.0), ccMixter (per track), CC0 tracks                                                                                          | CC BY needs a credit line |
| Icons (skills + UI)                                     | **Lucide** SVGs (ISC) — one icon per §S row, rasterized to the atlas (D60)                                                                              | ISC                       |
| Fonts                                                   | **Space Grotesk** + **IBM Plex Mono** (SIL OFL-1.1; D59 self-hosted/subset, no CDN)                                                                                                                | OFL                       |
| Avatars                                                 | Code-drawn shapes, or DiceBear styles verified per-style (Lorelei is CC0)                                                                              | per style                 |
| Logo                                                    | Developer-generated SVG                                                                                                                                | owned                     |
| Skill icons, chamfer frames, light cookies, flare, sparks, grid, orbit, tick, key beams, beat ring, waveform | Project-owned procedural outputs drawn by the demo's `bakeSpriteAtlas()` code; recorded as `license=owned` in `ASSETS.csv` — do NOT credit these generated pixels to Kenney/OGA | owned |

**Do not use:** osu!/osu-resources art or sounds (mostly CC BY-NC 4.0, trademarked name), Friday Night Funkin' art or music, Pixabay music as raw repo files (no standalone redistribution), Pixel-art packs (style mismatch), Fab/Unity VFX packs that forbid redistribution, Shadertoy code pasted without checking its license, any asset with an unknown license. **Do not add a separate Kenney Light Masks or OpenGameArt Lens-Flares pack for visual families already procedurally drawn in the demo (D63).** Any later substitution requires a measured visual/performance benefit + a separate asset decision.

**Do not use:** osu!/osu-resources art or sounds (mostly CC BY-NC 4.0, trademarked name), Friday Night Funkin' art or music, Pixabay music as raw repo files (no standalone redistribution), Pixel-art packs (style mismatch), Fab/Unity VFX packs that forbid redistribution, Shadertoy code pasted without checking its license, any asset with an unknown license.

#### 6.5.2 Sprite pipeline

- Pick the sprites once, put source files in `assets/src/` (kept out of the public bundle), and **pack them into a single atlas at build time** (a script in `packages/assets`, using a maintained packer such as PixiJS AssetPack or free-tex-packer; verify at install). One texture = one upload and batched draw calls.
- **Tint at runtime** (you = `--you`, opponent = `--opp`, warn = `--warn`); never ship recolored copies.
- Atlas budget **≤ 400 KB**; SFX ≤ 50 KB each; music loads on demand, never at startup (§7.6).
- Notes use a **9-sliced** sprite so any note height (holds) stays crisp; particles use additive blending.
- Style check (**early check in W2, final gate in W11**): all sprites come from at most two Kenney packs (UI + Particle) plus patterns; screenshots must read as "clean minimal", not "cartoon". The W2 check is one screenshot of a highway with notes, HUD, and the chosen panels, so a mismatch is found before the rest of the UI is built.

#### 6.5.3 Licensing rules

1. **Prefer CC0, then CC BY.** NC would work only while non-commercial but blocks later monetization, so avoid it.
2. A **public GitHub repo counts as redistribution**: raw audio or sprite files must be CC0/CC BY (or otherwise explicitly redistributable).
3. CC BY items require visible credit: add a **Credits screen** and `CREDITS.md`. Example line for Incompetech: "Music by Kevin MacLeod (incompetech.com), Licensed under Creative Commons: By Attribution 4.0".
4. Beatmaps for bundled songs are the developer's own work (generated offline with the model, then hand-polished in the editor); publish them under **CC BY or CC0**. Do not redistribute community charts of licensed songs.
5. Music pool: **minimum 6 tracks, target 8**, 4–5 min, clear beat (electronic/rock). Hosted as **static game assets in Vercel `/public/pool/`** (not Supabase, so the pool works even if Supabase is paused and does not use Storage egress), never in the startup bundle.

#### 6.5.4 Asset log and CI check

- `assets/ASSETS.csv` columns: `file, source_url, author, license, retrieved_on, attribution_text, modified(y/n)`.
- A CI script **fails the build** if any file in `public/` or `assets/` lacks a row, if a license is not in the allow-list (`CC0`, `CC-BY-4.0`, `CC-BY-3.0`, `ISC`, `MIT`, `OFL`, `owned`), or if a CC BY row has no credit text.

### 6.6 Animation (decided)

#### 6.6.1 Architecture: two drivers, never mixed

| Driver                                                           | Used for                                                                                                                                                                                                                   | Rule                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Song-time driven** (pure functions of `t_song` and `pulses[]`) | Everything in gameplay and the editor test-play: beat pulses, avatar bob, note hit flash lifetimes, skill effects (displacement, flip swap, blur/fog ramps, fade, speed wobble), telegraph glyph, cooldown ring, countdown | **No free-running tweens.** Effects take `(tNow, startSongMs, durMs, seed)` and return a value, so pause, seek, hidden-tab throttling, and cross-player sync stay correct and deterministic                                |
| **UI-time driven** (Motion)                                      | Menu/lobby/results transitions, buttons, modals, score count-up on results                                                                                                                                                 | `motion` package (MIT), imported from `motion/react`. Transitions 180–260 ms (§6.1). No GSAP unless a timeline need appears (its license is free for commercial use but is not open source; log any use in `DECISIONS.md`) |

#### 6.6.2 Sprite and shader animation (D52 pooled sprite path)

- **Notes/holds:** pooled `Sprite` from one atlas + tint (you = `--you`, opp = `--opp`, alpha 0.7, no glow); holds use `NineSliceSprite`. **No per-hit sprite construction/destruction.**
- **Static decor:** `cacheAsTexture` once; cached hit-line glow, lane dividers, receptor key beams.
- **Hit particles:** pooled `ParticleContainer` (≤10 per hit Full, 4 Low, 0 Off/Reduce); cap each bloom ≤96 px + alpha ≤0.6. **No continuous decorative particle loops.**
- **Filters** (`pixi-filters` v6): on **containers only**, ramped in/out (300 ms). Blur/Flip/Invert/Fog/etc. apply to `highwayLayer` only (D57); never touch `contactLayer`/`hudLayer`.
- No skeletal animation tools (Spine/Live2D) and no Lottie in gameplay.

#### 6.6.3 Accessibility and safety

- **Photosensitivity:** no **large-area/full-screen** effect may flash more than **3 times per second**; `invert` and white flashes use eased transitions, not strobing. Local note-hit blooms/particles may follow gameplay rate only when they remain spatially localized and do not create a full-screen flash. Show a **first-launch notice** ("This game uses flashing and screen effects") and offer Effects Off.
- **Reduce motion** disables *cosmetic* motion only (cosmetic screen shake, aberration, strobing, particles); gameplay-relevant restrictions, **including skill displacement**, stay as **static equivalents** (§8.5): the displacement is drawn as a fixed or stepped offset (up to 3 fixed positions, changing at ≤ 2 Hz, no oscillation or strobing).
- **Performance guard:** if p95 frame time exceeds budget for 2 s, auto-drop **cosmetic** effects only (particles, bloom, aberration, opponent-highway particle level) and show a toast. It must **never** weaken a gameplay restriction (§8.5).

## 7. Game engine spec

### 7.1 Clock (most important part of the project)

**One timing model, four separate quantities. Never mix them.** The browser's monotonic clocks and the server's epoch clock do not share a zero point. Multiplayer synchronization therefore uses a **server timeline projected onto the client's monotonic `performance.now()` clock**; never add a raw epoch timestamp directly to `performance.now()`.

| Quantity | Meaning | Lives in | Used for |
| --- | --- | --- | --- |
| `chart.song.audioOffsetMs` | Chart correction. **Positive = notes arrive earlier** relative to the audio (fixes charts whose notes feel late) | beatmap | rendering and judging |
| `deviceCalibrationOffsetMs` | Player's measured latency: median of (tap time − beat time). **Positive = input lands late** | localStorage/profile | judging only |
| `serverClockOffset` | Offset of the synchronized **server timeline from the client's monotonic performance clock** | session | shared start, effect scheduling, drift detection, and resync only; never direct note judgement |
| `outputLatency` | Browser-reported output latency | `AudioContext` | initial calibration guess only; never added at runtime |

**Server-time projection:** during each ping round the client records `t0 = performance.now()`, the server stamps `serverTimeMs` when it receives the ping, and the client records `t3 = performance.now()` when the pong arrives. For the accepted low-jitter sample, use `clientPerfAtSyncMs = (t0 + t3) / 2` and `serverEpochAtSyncMs = serverTimeMs`. Then:

```text
serverNowMs = serverEpochAtSyncMs + (performance.now() - clientPerfAtSyncMs)
serverClockOffset = serverEpochAtSyncMs - clientPerfAtSyncMs
serverSongMs = serverNowMs - start_at.serverTimeMs
```

`serverClockOffset` is a derived projection, not a claim that epoch time and `performance.now()` have the same origin. Use the median offset of 8 low-jitter ping samples; keep RTT/jitter for diagnostics. The selected sample's midpoint is the clock anchor, so network RTT is not silently treated as a clock offset. Re-sync every 10 s in lobby and play.

Authoritative local formulas (milliseconds):

```text
chartTime(now) = audioSourceOffsetMs
                 + (audioCtx.currentTime - sourceStartCtxTime) × 1000
                 + chart.song.audioOffsetMs

inputChartTime(ev) = audioSourceOffsetMs
                     + audioClockSeconds(ev.timeStamp) × 1000
                     + chart.song.audioOffsetMs

dt = inputChartTime(ev) - deviceCalibrationOffsetMs - noteTargetTimeMs
// + = late, − = early
```

- `audioSourceOffsetMs` is the playback position represented by the current `AudioBufferSourceNode`. Initial playback starts at offset 0. After resync/recovery, it equals the non-zero source offset passed to `source.start(when, offsetSeconds)`; it is **not** reset to 0.
- `sourceStartCtxTime` is the `AudioContext.currentTime` at which the current source begins. The renderer reads `chartTime` once per animation frame; positions derive from it, never from accumulated frame dt.
- `audioClockSeconds()` maps `KeyboardEvent.timeStamp` (performance clock) onto the current audio timeline using a recent `(performance.now(), audioCtx.currentTime)` pair, refreshed about once per second with `getOutputTimestamp()` when available, then returns seconds relative to `sourceStartCtxTime`.
- Schedule the initial audio with `startCtxTime = audioCtx.currentTime + (start_at.serverTimeMs - serverNowMs) / 1000`, then `AudioBufferSourceNode.start(startCtxTime, 0)`. This maps the shared server start onto the local audio clock; it does not make epoch time and `performance.now()` share an origin.
- Feature-detect `outputLatency`; it is only an initial guess before calibration. Re-run calibration when the output device changes.
- Solo pause records the paused chart position and restarts from it after a 3-2-1. Multiplayer never pauses the authoritative server timeline.

**Multiplayer resync:**
1. Obtain a fresh server-time sample and compute `serverSongMs = serverNowMs - start_at.serverTimeMs`.
2. Desired **audio playback position** = `serverSongMs - chart.song.audioOffsetMs`; clamp to decoded audio duration. If it is past chart end, enter results.
3. Stop/discard the old `AudioBufferSourceNode`.
4. Create a new source and start it on the next safe audio tick with `source.start(when, desiredPlaybackPosition / 1000)`.
5. Set `audioSourceOffsetMs = desiredPlaybackPosition`, capture the new `sourceStartCtxTime`, and refresh the performance/audio clock pair.
6. Resume rendering. Notes whose authoritative windows already passed remain Miss; earlier judgements are never undone.

**Drift rule:** a lightweight local drift poll runs every 250–500 ms. Server clock synchronization still occurs every 10 s. Compare `chartTime` with `serverSongMs`; if `|difference| > 250 ms` continuously for **≥2 s**, schedule exactly one resync at the next safe moment (no hold active, otherwise within 1.5 s). A 400 ms injected drift lasting <2 s must not resync. Never gradually rate-adjust audio.

**Required tests:** zero/positive/negative calibration; high/low output latency; positive/negative chart offset; pause/resume; tab suspension; context suspension; multiplayer start synchronization; resync at 30/90/180 s playback positions; non-zero `AudioBufferSourceNode` offsets; 100 ms drift (no action) and 400 ms drift for <2 s / ≥2 s.

### 7.2 Input

Default lane keys **D F J K** (by screen column), skill keys **1 2 3**; all rebindable. Ignore key repeat. On window `blur`, release all keys. Judgement runs in `keydown`/`keyup` handlers, not in the render loop.

### 7.3 Judgement & scoring (constants in `shared/constants.ts`, tunable)

| Grade   | Window (ms)   | Score weight |
| ------- | ------------- | ------------ |
| Perfect | ±35           | 1.00         |
| Great   | ±70           | 0.75         |
| Good    | ±110          | 0.40         |
| Miss    | >110 or unhit | 0            |

- Round score normalized to **1,000,000**: `score = 1_000_000 × Σ(weight) / totalTargets`, where **`totalTargets = taps + 2 × holds`** (each hold contributes a head and a tail target), plus combo bonus ≤5% (documented in code). Accuracy uses the same denominator, and the scoreboard's "judgement counts sum to the target count" check does too. Buff multipliers (§8.4) apply to points earned while active.
- Holds are two judgeable targets, `head` and `tail`: head is judged like a tap; a release within ±150 ms of the tail counts; early release = tail Miss only.
- Grading is one **shared pure function** `grade(dt, window)` used by the client (prediction) and the Durable Object (authority).
- Round winner = higher score. Tiebreak: accuracy → max combo → server coin flip.

### 7.4 Calibration

Metronome + flash; the player taps 16 times; `deviceCalibrationOffsetMs` = median(tap time − beat time). The first-run initial guess is `outputLatency × 1000` when available, else 0, so the very first round is already close. Stored in localStorage (and the profile when logged in); re-runnable in Settings; also manually editable as the **note delay** setting (§18). It is the **only** device-latency compensation applied at runtime (§7.1).

### 7.5 Performance

Sprite pooling; no per-frame allocations; draw only visible notes; filters on container level, never per note; **two highways must hold p95 frame time ≤ 16.7 ms** (render opponent highway at reduced particle count). Dev overlay `?debug=1` shows FPS/frame ms.

### 7.6 Browser constraints, assets, and loading (compressed — already implemented + tested in W1–W5)

**Audio unlock:** create/resume `AudioContext` only on a user gesture (the "Click to start" surface, T11); `ctx.state === "suspended"` → `resume()` on next gesture + `statechange` listener. Never block gameplay or menus on audio decode.

**Visibility rules:** solo/editor auto-pause on `visibilitychange → hidden` / `blur` (3-2-1 resume); multiplayer **cannot pause** (notes past count as Miss, "You left the game tab" banner on return, 20 s hidden = forfeit). Hidden tabs throttle `requestAnimationFrame` + timers — timing must never depend on them (C4).

**Network handling:** every fetch shows progress, 30 s timeout + one retry; WebSocket reconnect uses exponential backoff + jitter (1 s → 15 s); restore room state from the DO. Slow audio (>15 s) → "Slow connection" + host wait/skip choice. Backends are optional for solo play.

**Asset loading:** one shared atlas (≤400 KB, §6.5.2); SFX ≤50 KB each, preloaded; music on demand. Startup budget ≤2 MB compressed transfer (CI gate).

**PWA:** V1.1 (deferred). No push notifications (non-goal).

## 8. Skills, energy, cooldowns (multiplayer core mechanic)

### 8.1 Energy (owned by the Durable Object)

- Bar 0–100, starts at 0 each round. The DO computes it from accepted judge events and accepted casts; the client only **predicts** it for the UI and reconciles on every `judge_ack`/`state`.
- **Gain (tunable, D64):** hits Perfect +0.3, Great +0.2, Good +0.1. **Damage taken:** Miss +4, receiving an attack +6. **These system-wide economy numbers live in `packages/shared/src/constants.ts` (the runtime source of truth); an automated economy-constants check keeps this prose in sync.**
- **Anti-farming caps (tunable defaults):** damage-derived energy is capped at **20 per rolling 10 s** and **80 per round**. Deterministic bot simulations (§19) must show that deliberately missing does not beat normal play; if it does, lower the damage values or the caps.
- Energy is spent when a skill is cast. No overflow beyond 100.

### 8.2 Cooldowns

Each skill has its own **cooldown** (starts on cast) in addition to its energy cost. Cooldown shown as a ring on the slot.

### 8.3 Loadout

Each player chooses **3 skills** from the pool before round 1 (in the lobby). Default: loadout = K = min(3, N) skills (N = the release's enabled skills), chosen in the lobby, **locked for the whole match, no between-round swapping in V1** (between-round swap is a V1.1 feature). Slots are bound to keys 1/2/3.

### 8.4 Skill pool

The skill pool and their numbers live in `packages/shared/src/skills.ts` (the runtime registry, mirrored by the §S table in `PLAN-4week.md`); this section keeps the energy/economy rules, fairness rules, cast-resolution order, and static-equivalent invariant. Costs/cooldowns/durations are tuning knobs (D64 governs economy), expected to change after playtests.

### 8.5 Fairness rules and cast resolution (enforced by the Durable Object; the client only predicts)

1. **Telegraph:** every attack starts **1000 ms after the server-stamped cast time**. The victim sees a `--warn` glyph + soft sound; the attacker sees a cast animation on the opponent highway. Clients never send a cast time, only `{slot, seq}`; ping cannot make an attack land earlier or later than the server decides.
2. **One obscuring effect at a time per victim** (Blur/Fog/Invert/Fade/Flip/Collide). A cast that would overlap is **rejected** with a UI hint; **no energy is spent** and no cooldown starts.
3. **Victim immunity:** 4 s after any effect ends, the victim is immune to new attacks.
4. **No casting** in the first 8 s or last 5 s of a song. Any effect still active at chart end is cleared when the round closes.
5. Effects never alter **judgement timing**. Flip and Speed wobble change only visual mapping/speed; hit judgement uses the true note times. (Exception: the Wide timing buff, which is intentional.)
6. Hard readability caps: blur ≤6 px, fog opacity ≤0.6; the hit line and combo are never fully obscured.
7. **Accessibility/performance invariant (C10):** Effects intensity, Reduce motion, and the performance guard change **cosmetics only**. A gameplay-relevant restriction (blur, fog, invert, fade, flip, speed wobble, **Shake and Collide displacement**) is **always applied**; at Reduce motion/Off it is drawn as a **static equivalent** (same obstruction, no animation). The host may enable the room rule **cosmetic-only skills**, which turns every attack into a cosmetic cue **for both players**; individual clients cannot opt out of restrictions.
8. Every accepted cast and rejected cast outcome is retained only as compact room audit state needed for recovery/debugging; do not append one SQLite row per cast if doing so would threaten the SQLite write budget.

**Cast resolution order** (the DO processes one cast at a time in deterministic order: server receive order; same-tick ties by caster slot, then client `seq`):

1. Validate sender, slot, and match phase (`PLAYING` only).
2. Validate cooldown and required energy.
3. Resolve the target's state at the authoritative cast time: active effect, queued telegraph, immunity, Shield.
4. For an attack, reject immediately if the victim is immune or another obscuring effect/telegraph would overlap. **Rejected casts spend no energy and start no cooldown.**
5. If the attack would otherwise land and the victim has Shield, consume Shield and resolve the attack as blocked; no effect is scheduled. Shield is not consumed by rejected casts.
6. Consume energy and start the cooldown only for an accepted cast (including a Shield-blocked cast).
7. For an accepted attack, create a server-stamped cast record using the current `serverCastOrdinal`, then schedule the 1000 ms telegraph/effect.
8. Broadcast the authoritative result (`fx_start`/`fx_rejected`/Shield-blocked result).
9. **Cleanse** ends the current negative effect immediately, cancels a queued telegraphing attack, then grants the standard 4 s immunity; this resolution is authoritative and deterministic.

A queued attack counts as an active obscuring effect for overlap checks until it is cancelled or resolves.

### 8.6 Window collide — V1.1 (deferred)

Real browser popup collide/merge deferred. In-page fallback only. See ARCHIVE.md.

## 9. Multiplayer & rooms

### 9.1 Room modes

- **Single-player room:** one player, own songs/beatmaps, no skills, scoreboard submissions allowed (logged in).
- **Multiplayer room:** code join (6 chars, unambiguous alphabet), 2 players, private, expires after 30 min idle.

### 9.2 Match state machine, deadlines, durable state, and recovery (owned by the Durable Object)

```
LOBBY → PICKING(round r, picker p) → PREPARING → SYNC_START → PLAYING → ROUND_CLOSING → ROUND_RESULT
      → (series decided? → MATCH_RESULT : next PICKING)

```

- **BO3:** rounds 1–2 picked by P1, P2; round 3 random. **BO5:** V1.1 (deferred). Early clinch ends the match.
- **Random final song:** from the curated pool (§10): bundled royalty-free tracks only in V1 (YouTube entries = V1.1). Exclude songs already played this match. **The bundled pool must hold ≥ 6 songs.**
- **Seeds:** the DO creates `matchSeed` at match start; `roundSeed = H(matchSeed, round)`; `effectSeed = H(roundSeed, serverCastOrdinal)`; `serverCastOrdinal` starts at 0 each round and increments only for accepted casts. All gameplay-relevant randomness derives from these. Client `seq` is only an idempotency/order field.
- **Readiness:** `PREPARING` ends only when the beatmap is validated, the audio is available, **and both clients report `client_ready`**. Only then does the DO choose `start_at.serverTimeMs = serverNowMs + 3500 ms`.
- **Round completion / forfeit (implemented + tested in W4/W5 — D37, D38):** at the absolute deadline `start_at_ms + chart_end_ms + 5000`, the DO performs one internal close-and-finalize step (final sweep, freeze scores, persist, emit `round_result`); there is no persisted `ROUND_CLOSING` phase and no additional 3 s server wait (the 3 s fade is client-side). A pre-start forfeit (hash-mismatch) has no `rounds` row and its `result_created_ms` is the commit instant. Disconnected player: 30 s reconnect window, then forfeit. All phase deadlines are absolute, derived from persisted values, never from handler-execution time.
- **Clock sync:** 8 ping/pong rounds, median low-jitter sample, re-sync every 10 s in lobby and play.

**State deadlines (every state has a deadline and a timeout action):**

| State               | Ends when                                             | Deadline                                                      | On timeout                                                                                                    |
| ------------------- | ----------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `LOBBY`             | both ready                                            | 30 min idle                                                   | room expires                                                                                                  |
| `PICKING`           | picker confirms a playable song                       | 90 s                                                          | the round uses a random pool song                                                                             |
| `PREPARING`         | beatmap valid + audio available + both `client_ready` | 90 s, **extended to 120 s while AI convert reports progress** | picker failed → one re-pick, then a random pool song; opponent not ready → +30 s, then they forfeit the round |
| `SYNC_START`        | `start_at` reached                                    | 3.5 s                                                         | none                                                                                                          |
| `PLAYING`           | chart end                                             | chart duration + 5 s                                          | DO force-closes                                                                                               |
| `ROUND_CLOSING`     | tail window passed                                    | 3 s                                                           | freeze scores                                                                                                 |
| `ROUND_RESULT`      | auto-advance                                          | 4 s                                                           | advance                                                                                                       |
| Disconnected player | reconnects                                            | 30 s                                                          | forfeits the round                                                                                            |

**Durable state ownership (explicit boundary):**

| Store                            | Holds                                                                                                                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser IndexedDB / localStorage | local audio, local beatmaps/library, settings, calibration offset                                                                                                                                  |
| Supabase Postgres                | profiles, published beatmap revisions, scores, song metadata, reports                                                                                                                              |
| Supabase Storage                 | `temp-audio` only (deleted after use)                                                                                                                                                              |
| Durable Object memory            | sockets and per-tick scratch only (rebuildable)                                                                                                                                                    |
| Durable Object SQLite            | room, players (user id or guest id), match/round state, **authoritative** score/combo/energy/cooldown/effect state, compact target-state checkpoints, accepted cast/audit records, seeds, deadlines (via alarms), current audio reference |

**Failure recovery matrix:**

| Failure                   | Recovery                                                                                                                                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| WebSocket drop            | auto-reconnect with backoff; the DO restores from SQLite; the client resumes with `lastJudgeSeq` and receives a `state` snapshot containing `lastAcceptedJudgeSeq`                                                                                                                                                                |
| Browser refresh mid-round | decoded audio and the audio context are lost; the player rejoins, requests a **fresh signed URL**, re-downloads and decodes the audio, then runs the **resync procedure** (§7.1) to start playback at the current server song time; notes that passed count as Miss; away > 20 s = forfeit |
| Tab hidden                | §7.6 visibility rules                                                                                                                                                                                                                                                                      |
| `AudioContext` suspended  | "Click to resume audio" overlay; misses accrue as for a hidden tab; on resume the client runs the **resync procedure** (§7.1) because the audio clock stopped while the server clock kept running                                                                                          |
| DO hibernation/restart    | state and deadlines come back from SQLite and alarms                                                                                                                                                                                                                                       |
| Guest reconnect           | guest id issued by the DO is stored locally and presented on rejoin                                                                                                                                                                                                                        |

### 9.3 Protocol (zod schemas in `shared/protocol.ts`; JSON over WebSocket)

Client → Server: `join{displayName, token?, lastJudgeSeq?}`, `ready`, `set_settings` (host only: BO3/BO5, skills on/off, cosmetic-only skills, density, YouTube toggle), `set_loadout{skills[3]}`, `pick{songKey, meta, beatmapRevisionId | beatmapInline}`, `audio_uploaded{songKey}`, `client_ready{songKey, beatmapContentHash}`, `judge_batch{seq, events:[{noteId, kind:"tap"|"head"|"tail", dt}]}` (every **200 ms**), `cast{slot, seq}`, `round_done{}` (hint only), `ack_round{round}`, `ping{t}`.
Server → Client: `state{snapshot}` (authoritative scores, combos, energy, cooldowns, effects for both players), `progress{stage,pct}`, `start_at{serverTimeMs}`, `judge_ack{seq, results:[{noteId, kind, grade}], score, combo, energy}` (to the sender), `opp_judge{...}` (to the opponent, for their highway animation), `fx_start{id, caster, target, startSongMs, durMs, seed}`, `fx_end{id}`, `fx_rejected{reason}`, `round_result{...}`, `match_result{...}`, `pong{t, serverTimeMs}`, `error{code}`.

Rules:

- **Identity:** `join` carries no profile. The DO verifies the token, takes only the **user id**, and loads the authoritative profile from Postgres (§14.3). Guests get a DO-issued guest id, a sanitized display name, default cosmetics, and are treated as untrusted.
- **`client_ready` is content-bound:** the DO checks that `beatmapContentHash` matches the authoritative revision/hash selected for the round. On mismatch it resends the authoritative beatmap once; a second mismatch forfeits the unready client.
- **Missing-target deadlines are target-specific:** tap/head use `maxWindow = 110 ms`; hold tail uses `maxWindow = 150 ms`. The DO marks an unreported target Miss after `serverSongMs > targetTime + maxWindow + 1000 ms`.
- **`judge_batch` has no score, combo, accuracy, or energy.** `dt` is the client's calibrated hit offset in ms. The DO already has the beatmap, so it computes grade, score, combo, accuracy, energy, and misses with the shared `grade()` function. A target with no event is a Miss once `serverSongMs > targetTime + maxWindow + 1000 ms`, where `targetTime` is `t` for a tap or head and **`t + d` for a tail** (grace for late batches).
- **Judgement targets:** a judgement target is identified by **`(noteId, kind)`**. A tap is `(id, tap)`; a hold has two independent targets, `(id, head)` and `(id, tail)`, each judged once. The same `noteId` appears at most once per kind. The server tracks state per target.
- **Prediction and reconciliation:** the client grades immediately for responsive feedback and predicts score, combo, energy, and cooldowns; on every `judge_ack`/`state` the server value wins and the UI eases to it (≤150 ms).
- **Ping fairness:** arrival time never affects the grade. Events are validated for plausibility: `|dt| ≤ maxWindow + margin`, the note exists and is not yet judged, `head` precedes `tail`, `seq` is monotonic. Casts are server-stamped.
- **Honest scope:** this is server-validated game state, **not cheat-resistant**; a modified client can still fabricate plausible `dt` values.
- Never send per-note messages. Beatmaps are sent once. Control messages are JSON; beatmap payloads use the explicit `gzip+base64` JSON envelope `{encoding:"gzip+base64", contentHash, data}` (or a binary frame if later implemented). On receipt, verify the encoded size, decompress, verify the canonical SHA-256 `contentHash`, then validate before use. Incoming WebSocket messages are billed 20:1 on Durable Objects, so keep chatter low.
- All clients render effects from `fx_start` at `startSongMs` using the server `seed`. `startSongMs` is the chart time at which the gameplay effect begins, not the cast time.

### 9.4 Audio transfer (opponent must hear the song; user audio never persists — uploaded-audio multiplayer is **best-effort, D53**)

Storage is a **private Supabase Storage bucket `temp-audio`** (file size limit 10 MB, MIME `audio/*`), reached only through **signed URLs** issued by the Worker with the service-role key. Code against `AudioStore` so the backend is swappable (R2, WebRTC P2P).

```ts
interface AudioStore {
  uploadUrl(key: string): Promise<{ url: string; token: string }>;   // createSignedUploadUrl
  downloadUrl(key: string, ttlSec: number): Promise<string>;         // createSignedUrl
  delete(key: string): Promise<void>;                                // remove([path])
}

```

1. Picker's client hashes the audio (SHA-256) and calls Worker `POST /audio/upload-url {roomCode, round, songKey}`. The Worker asks the room DO to confirm the caller is the current picker, then returns a signed upload URL for path `<roomCode>/<round>/<songKey>`. The client uploads with `uploadToSignedUrl`. Limits: **≤10 MB, ≤6 min**, MIME/size validated; over the limit → hint to re-encode (mp3 128-192 kbps).
2. For YouTube songs, the Render service uploads to the same path with the service-role key (§10).
3. After the upload the DO marks the audio `audio_available`; the opponent calls `POST /audio/download-url` (a **5-minute signed URL**; **every request, including recovery after a refresh or reconnect, gets a fresh URL and never reuses an old one**), downloads, decodes locally, and keeps the buffer in memory for the round. Both clients then send `client_ready` (§9.2).
4. **Cleanup:** after `ROUND_RESULT`, both clients `ack_round`; the DO then waits a **60 s retention grace** (so slow or reconnecting clients can still fetch) and deletes the object. A DO **alarm** guarantees deletion at most 10 min after round end even without acks, and on match abandon. A **nightly GitHub Action sweep** removes anything older than 24 h through the Storage API (never via SQL deletes, which can leave orphaned files).
5. Show a notice at upload: "Audio is deleted after the match."
6. Local audio stays in IndexedDB on the player's own device. User audio is never written to Postgres tables and never persists in Storage beyond the round. 6b. **Bundled pool songs skip this whole flow** (no upload, no temp bucket): the DO sends the `songKey`, both clients fetch the static file (`pool.json`, §10.5) and send `client_ready` after decoding. This also saves Supabase egress.
7. If storage returns quota/egress errors, show "temporary audio storage is full, try again later" and offer solo play (§5.4).
8. *Stretch (after W12 features are stable):* WebRTC DataChannel P2P first (signaling through the DO, public STUN), with Supabase Storage as fallback; this drops storage egress to near zero.

### 9.5 Song pick tabs

| Tab                 | Flow                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Upload audio**    | pick file → hash + read tags/duration; user confirms title/artist → `songKey = file:<sha256>`; if no beatmap for this key, the picker runs **AI convert** on their own device (§13, shown to the opponent as a shared progress bar) or imports a beatmap |
| **Upload beatmap**  | any supported format (§12) → parsed to canonical JSON. If the pack includes audio (.osz, .sm folder/zip), use it locally. Otherwise the player must supply the audio; **verify duration within ±2 s**                                                                                                                                                                                             |
| **Bundled pool**    | pick from the curated pool (§10); bundled songs skip the upload flow entirely — the DO sends the `songKey`, both clients fetch the static file, and `client_ready` after decoding |

**Multiplayer requires a playable beatmap for the chosen song.** If none exists, the picker generates one with AI convert (§13) or imports one; if generation fails or no generator is available, the pick is rejected with guidance. Only the picker's device generates; the chart JSON is shared so both players get the identical beatmap (C8).

## 10. Random final pool (V1 — bundled tracks only, D47/D53)

 (in repo, edited by the developer, T8/T41): bundled entries  with **3-5 min** durations. **The bundled pool must hold >= 6 songs** (pool gate T8); a match draws only one random song, so the pool just needs enough variety: the room keeps a history to avoid repeats, and if the pool is exhausted the oldest played song may repeat. **Pool beatmaps ship as static JSON next to the audio** (`/public/pool/`) and are **pinned by `beatmapContentHash`**, so a pool entry can never silently change and the random final does not depend on the database (the DO never trusts a client-supplied pool chart/hash; CI verifies the canonical hash against the manifest before deployment). Bundled royalty-free tracks are the guaranteed V1 path (charts generated offline with the flux generator + post-processed, then polished in the editor). **YouTube entries + the curated `CURATED_YT_IDS` list are V1.1** (the plugin is off by default and not in V1, D47/D53). Do not call YouTube search APIs; the curated list is simpler and avoids quota issues.

YouTube plugin + curated-YT pool entries (V1.1) - see ARCHIVE.md.
## 11. Beatmap editor

Goal: feel like editors of popular rhythm games, scoped as **editor-lite** for V1 (4-lane key count; display target 1080p per D48). T32–T38 own the V1 editor scope.


**Pool authority:** the build produces `public/pool/manifest.json` containing each eligible song's `songKey`, beatmap URL, immutable `beatmapContentHash`, duration, and source metadata. The Worker/DO deployment receives the same manifest plus the authoritative canonical beatmap bytes (embedded or bundled as Worker assets); each manifest entry also records its exact beatmap asset path and source type. The DO never trusts a client-supplied pool chart/hash. CI verifies every pool beatmap's canonical hash against the manifest before deployment.

### 11.1 Entry points

`New empty playground` (choose audio) · `Open local beatmap` · `Import file` · `AI convert` (§13, flux-v1). (`Open server beatmap` = V1.1.)

### 11.2 Layout

Top toolbar · left tool palette · center **vertical scrolling playfield** (4 lanes, same renderer as gameplay) · bottom **waveform + timeline minimap** with section markers · right inspector (selected note, timing point, metadata) · transport controls.

### 11.3 Features (V1 editor-lite scope — T32–T38 own this; "V1.1 list" is out of scope)

| Feature                                                                                                                                                                                  | Priority  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Playback, seek, pause, volume                                                                                                                  | V1        |
| Waveform + beat lines, snap divisions (1/1, 1/2, 1/4, 1/8, 1/16)                                                                               | V1        |
| Timing points (single BPM + offset); multi-BPM imports preserved                                                                                | V1        |
| Tools: tap, drag hold, erase, box-select, move                                                                                                  | V1        |
| **Undo/redo** (command stack: notes + timing)                                                                                                  | V1        |
| Note types: tap, hold. **Skill-cue markers are out of scope for V1**                                                                          | V1        |
| **Test play** from cursor (real gameplay renderer, no scoring saved)                                                                          | V1        |
| Metadata: title, artist, creator, difficulty name                                                                                               | V1        |
| Unsaved-changes guard (autosave deferred — see PLAN-4week F0 cut-ladder #4)                                                                    | V1        |
| Save: local library + `.dbm.json` export/import (T38); `Open server beatmap` = V1.1                                                            | V1        |
| **V1.1 list (do not build in V1):** playback speed options, copy/paste, mirror, shift-by-N-snaps, metronome, hit-sound preview, change-song-audio with offset re-align, select-all-in-range, quantize, NPS graph, lane-specific generators, autosave | V1.1      |

### 11.4 Rules

- Editor uses the **same canonical beatmap model** as gameplay (§12.1); no duplicate model.
- Editor state is a pure data model + command stack; the renderer is a view.
- Keyboard shortcuts: Space play/pause, D F J K place at cursor, Ctrl+Z/Y, arrows step by snap, mouse wheel scroll.

## 12. Beatmap model & file formats

### 12.1 Canonical JSON (`shared/beatmap.ts`, zod-validated, versioned)

`BeatmapCandidate` is the same shape as the canonical playable payload but has no `id`, `revision`, or `content_hash`. All sources return a candidate. The shared pipeline performs normalization and validation, then `canonicalizeBeatmap()` returns the **exact normalized object that is stored, transported, rendered, and judged**. Publishing adds database `id`/`revision`; those fields are excluded from the content hash.

**Canonicalization order:**
1. Normalize omitted defaults (`tier=primary`, required metadata defaults, pulse defaults).
2. Validate 4K, note times/durations, unique source note ids, lane range, hold bounds, no overlapping holds in one lane, and size limits.
3. Sort notes by `(t, lane, type, tier, sourceId)` using deterministic lexical ordering for strings. `sourceId` is the pre-canonical input id and is used only as the final tie-breaker; it is replaced by the canonical id in step 4.
4. Reassign canonical note ids to `0..n-1` in that order. The resulting ids are the ids used by the client protocol and DO judgement.
5. Sort `timing` by `(t, bpm, meter)` and `pulses` by `(t, s, k)` with missing `k` treated as `""`; if an input representation permits duplicate identical keys, preserve a deterministic source-index tie-breaker before canonical serialization.
6. Serialize as canonical UTF-8 JSON: object keys sorted lexicographically at every level, no insignificant whitespace, integer milliseconds, stable array order.
7. Compute `content_hash = SHA-256(canonical UTF-8 JSON)` **before gzip**.
8. Gzip the canonical JSON for storage/transport. The compressed bytes are not part of the hash identity.

`canonicalizeBeatmap()` and `hashBeatmap()` live only in `packages/shared` and have golden fixtures asserting both canonical JSON and expected hashes.

```jsonc
{
  "version": 1,
  "meta": { "title":"", "artist":"", "creator":"", "difficulty":"", "tags":[], "previewMs": 0 },
  "song": { "songKey":"yt:xxxx | file:sha256", "durationMs": 187000, "audioOffsetMs": 0 },
  "timing": [ { "t": 0, "bpm": 128, "meter": 4 } ],       // multiple points allowed
  "keys": 4,
  "notes": [
    { "id": 0, "t": 1234, "lane": 2, "type": "tap" },
    { "id": 1, "t": 1500, "lane": 0, "type": "hold", "d": 480 },
    { "id": 2, "t": 1750, "lane": 3, "type": "tap", "tier": "secondary" }   // "tier" optional, default "primary"
  ],
  "pulses": [ { "t": 0, "s": 0.5 }, { "t": 468, "s": 1.0, "k": "kick" } ],   // beat times with strength s (0-1) and optional kind k; used for beat-synced visuals
  "gen": { "source": "manual|import|ai", "importedFrom": "osu|sm|ssc|mc|qua|json",
           "model": "crnn-v1", "timingSource": "imported|detected|manual" }
}

```

Times are integer ms; notes sorted by `t`; lanes 0–3. `pulses` (time + strength) can be recomputed from `timing`; strength then defaults to 1.0 on downbeats and 0.5 otherwise, and the model's class head may raise it (§13). `tier` (primary/secondary) is optional: absent means primary, and gameplay spawns only the tiers allowed by the room's density setting (§13). `model` and `timingSource` are informational (AI-generated maps are marked so the editor can warn that timing was auto-detected).

**Validation invariants:** `tap.t <= durationMs`; `hold.t + d <= durationMs`; `d > 0`; canonical ids are unique; lanes are 0–3; no overlapping holds in one lane; target count is `taps + 2*holds`; pulses/timing times are within song duration.

### 12.2 Import/export adapters (`packages/beatmap-formats`)

| Format                     | Import | Export | Priority                      |
| -------------------------- | ------ | ------ | ----------------------------- |
| Own JSON (`.dbm.json`)     | yes    | yes    | V1 (canonical format)         |
| osu!mania (`.osu`, `.osz`) | yes    | yes    | V1 (first real-map source)    |
| StepMania (`.sm`, `.ssc`)  | yes    | yes    | V1.1                          |
| Malody (`.mc`, `.mcz`)     | yes    | yes    | V1.1                          |
| Quaver (`.qua`, `.qp`)     | yes    | yes    | V1.1                          |

Rules for every adapter:

- **4K only**: other key counts are rejected with a clear error; other modes (osu!standard etc.) rejected.
- Unsupported features (SV changes, storyboards, keysounds, mines/lifts/rolls) are **dropped with a visible warning list**, never silently.
- Importers must handle multiple difficulties per pack (user picks one).
- **Round-trip tests** (import → canonical → export → import) with ≥3 real sample files per format under `packages/beatmap-formats/fixtures/` (use only files the developer owns or permissive samples).
- Containers (`.osz`, `.mcz`, `.qp`) are zips: extract audio **locally only** (never upload to Supabase).
- Exports produce files that open in the original game without errors (best-effort; document known gaps).

## 13. AI chart generation (browser integration)

**V1 ships the flux spectral-flux generator (flux-v1 default; flux-v2 promoted per D54).** CRNN/ONNX is V1.1 — the model is trained separately and runs in the browser; see ARCHIVE.md §13.1–13.3 for the CRNN contract. Two paths share the same model and post-processing so results match:

- **Browser path (user uploads):** the picker's device generates the chart (C8).
- **Offline path (bundled pool, §10):** the same generator runs offline, output is polished in the editor, then published.

### 13.1 flux-v1/flux-v2 generator policy (V1)

CRNN/ONNX (V1.1) — see ARCHIVE.md §13.1–13.3. V1 ships flux-v1 as default; flux-v2 is promoted only after its suite + blind A/B ≥2/3 + speed budget (D54). No silent switching.

### 13.4 Acceptance suites (V1 = flux rows only; CRNN rows are V1.1 — ARCHIVE.md)

**`flux-v1` suite** (no neural parity tests apply in V1)

| Test          | Pass condition                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| Playability   | A 3-min song produces a valid, playable 4-lane chart in < 20 s                                             |
| Lane validity | No more than 2 consecutive same-lane taps; lanes in 0–3; chord cap respected                               |
| Hold validity | No overlapping holds in one lane; `d ≥ 250 ms`                                                             |
| Density       | NPS ≤ `targetNps` in every rolling 1 s window                                                              |
| Onset sanity  | F-score against the Stage-0 baseline on the held-out songs matches the Python `baseline.py` within 1 point |
| Determinism   | Same audio + options → identical beatmap twice                                                             |

**CRNN (`crnn-v1`) suite — V1.1 (ARCHIVE.md).** Mel parity, logit parity, peak-pick parity, end-to-end quality, playability, determinism.

**W8 go/no-go gate:** the CRNN becomes the default generator only if its whole suite passes and the speed budget is met on a mid-range laptop. Otherwise `flux-v1` stays the default and the CRNN is shipped as an optional "experimental" generator or deferred; the multiplayer architecture does not change either way. **The generator that ships as the default must pass its own suite.**

## 14. Server DB (V1.1 — moved to ARCHIVE.md)

Guest-only in V1 (D47/D53). Supabase auth/sync code stays in the tree, frozen, not wired, not gated. Full schema, RLS, lifecycle: see ARCHIVE.md.

## 18. Settings

| Group                                                                     | Options                                                                                                                                                                           |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audio                                                                     | master/music/SFX volumes, **hit-sound default** (solo ON at 35%, versus OFF per D58), **audio offset (note delay, ms)** with calibration, offset test screen, early/late display  |
| Gameplay                                                                  | scroll speed (with preview), **downscroll/upscroll**, key binds (4 lanes + 3 skill keys), hit-line position, judgement display on/off, **approach time** (one setting, 3 presets per T24) |
| **Custom playfield**                                                      | **deferred to V1.1** (one highway skin, one layout — A6/R4; already in §18 deferred list)                                                                                          |
| Visual                                                                    | **cosmetic** effects intensity Off/Low/Full, reduce motion (cosmetic only; gameplay restrictions are never removed, §8.5), bloom on/off, FPS cap, opponent-highway particle level |
| Persist locally (localStorage) — guest-only in V1 (D53: no `profiles.settings` sync; that channel is V1.1, frozen not wired). |                                                                                                                                                                                   |

## 19. Testing & verification (agent must do these)
Release gates live in **PLAN-4week.md §G** (single source of truth; §19 reduced per A2). Key rows:

- **Unit (Vitest):**  windows, scoring math, energy gain/spend + anti-farming caps, cooldown/immunity/overlap rules, cast resolution (same-tick ties, Shield, Cleanse), beatmap zod, protocol schemas, editor command stack, format round-trips (osu!mania +  in V1).
- **Timing (§7.1):** calibration ±, output latency, chart offset ±, pause/resume, tab suspension, multiplayer start sync;  suspended 1/5/20 s; refresh at 30 s and 6 min; injected drift 100 ms (no action) and 400 ms (one resync).
- **Server authority:** tampered score/combo/energy fields ignored; head/tail distinct; late final batch counted; slow client delays ; every deadline fires; reconnect restores from DO SQLite.
- **Accessibility invariant (C10):** at Off/Reduce-motion/Low/Full, each attack imposes the same obstruction/displacement magnitude; Blur never touches contact/HUD layers (D57); performance guard never weakens a restriction.
- **E2E (Playwright, 2 contexts):** create → join → ready → play → results; BO3; skill cast server-validated; disconnect/reconnect + refresh mid-round.
- **Balance (deterministic bots):** MissFarmBot ≤ HumanLikeBot on win rate; ≥1 cast per ~30 s/player; energy not at 100% for >10 s; per-§S-uid=197609(MrTerminal) gid=197609 groups=197609 cast share (T27).
- **Perf (C7):** 3-min two-highway p95 ≤ 16.7 ms, HUD ≤ 1.0 ms/frame p95, extra draw calls ≤ 8, zero per-frame allocations — GPU PC only (T13/T28/T46).
- **Flash/Photosensitivity (WCAG 2.2 SC 2.3.1):** ≤3 general/red flashes per second, no full-screen flash; bloom ≤96 px or alpha ≤0.6 (E10).

## 20. Rules for you, the AI agent

1. Re-read §2, §7.1, §8.5 before touching timing or skill code.
2. Work milestone by milestone; show evidence (tests, screenshots) before moving on.
3. `packages/shared` is the single source of truth for types/protocol/skills/beatmap. No duplicated types.
4. Small commits, conventional messages. Never commit secrets, cookies, audio files, or copyrighted beatmap fixtures you don't have rights to.
5. No new dependency without a one-line justification in `DECISIONS.md`.
6. Heavy work (parsing big packs, waveform, AI convert) goes in Web Workers.
7. Never claim something works without running it. If you can't run it, say so.
8. No features outside this file; put ideas in `IDEAS.md`.
9. Effects must be toggleable and readable. A fair game beats a flashy one.
10. YouTube code lives only in `apps/yt-service` and thin client hooks. The app must run fine with the plugin absent.
11. Prefer boring, well-known solutions. This is a 12-week solo project.
12. Ask the human only when blocked (missing secret, contradictory requirement); otherwise use defaults in §21.
13. **Server owns truth; client owns responsiveness.** Never compute authoritative score, energy, cooldowns, or effect timing on the client; predict for the UI only, and let the server value win. A setting that changes presentation must never change gameplay (§8.5).
14. **One review/fix pass per task; core files (clock, judge, cast resolution) max two** (PLAN-4week A2 §20 rule; the D21-style 5–10 round review passes are retired in favour of the cut-ladder regression week).

## 21. Open decisions (defaults apply unless the human overrides — resolved rows deleted, PLAN-4week A2)

| #   | Question                                  | Default                                                                                                                                                                     |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q8  | Random final pool                         | Bundled royalty-free tracks only (minimum 6 songs; target 8); **H3 picks the 4 pool songs** (or approves generated stopgap) |
| Q18 | Audio caps                                | ≤10 MB and ≤6 min per song                                                                                                                                                  |

All other Q-rows are resolved: Q1 name, Q2 energy (D64), Q3 dropped, Q4 loadout (D66), Q5 highway side, Q6 guests, Q7 excluded, Q9 licensing, Q10 flux-v1 (D54), Q11 sound, Q12 commercial, Q13 difficulty, Q14 keep-alive (superseded by D53), Q16 temp audio (Supabase demoted, D53), Q17 WebRTC stretch, Q19 PixiJS v8, Q20 asset kit (D63), Q21 logo, Q22 motion, Q23 burst sheets, Q24 beat tracker, Q25 WebGPU off, Q26 tiers, Q27 chord cap, Q28 cosmetic-only, Q29 anti-farming (D64), Q30 tie-break, Q31 revisions, Q32 yt-dlp (V1.1), Q33 size constants.

## 22. Definition of done (v1) — see PLAN-4week §G

The V1 done criteria live in **`web_app/PLAN-4week.md` §G** (single source of truth; this section is replaced by that file per PLAN-4week A2). Summary: BO3 on 2 machines with pool ≥6 · server-authoritative + J4/J6 · `count(§S release=v1)` skills · HUD E3 elements + E10 matrix 0/0 · HUD ≤1.0 ms/frame p95 and C7 ≤16.7 ms on GPU PC · chosen flux generator passes its suite · editor create/import/edit/test-play/save/export · eight-screen visual gate 0 Critical / 0 Important at 1920×1080 and 1366×768 · no prototype placeholder/debug content in production · A1 recorded · licenses/credits with `ships` filter · deployed + smoke + rollback.

## 23. Glossary

**4K:** 4 lanes. **BO3/BO5:** best of 3/5. **DO:** Cloudflare Durable Object. **Beatmap/chart:** JSON list of timed notes. **songKey:** stable ID linking beatmaps to a song without storing the audio. **Telegraph:** advance warning before an effect. **NPS:** notes per second. **FNF:** Friday Night Funkin'. **Revision:** an immutable published version of a beatmap; scores reference revisions. **Authoritative state:** game state owned by the Durable Object; clients only predict it. **BeatmapCandidate:** a generated or imported beatmap before normalization, validation, and publishing.