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
| C9  | Gameplay is **4K only** (editor and importers too). Other key counts are rejected with a clear message. The AI model is likewise trained and used for 4K only.                                                                                                                                                                                   |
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
| **Supabase DB/Auth**   | 500 MB DB, 50k MAU, 5 GB egress, 2 active free projects, pauses after 7 days idle, no backups                                                                                                                    | Project paused or writes fail         | gzip beatmaps (\~20–80 KB), cap 200 KB each, dedupe by `content_hash`; keep-alive cron every 3 days; periodic **local** dump of the tables by the developer (never a public GitHub artifact, which could expose user data) |
| **Supabase Storage**   | 1 GB total, **50 MB per file**, egress shared with the 5 GB above                                                                                                                                                | Uploads/downloads fail                | Bucket limit 10 MB, MIME `audio/*`; delete on round end; nightly sweep; audio ≤ 6 min; "storage busy" UI (§5.4)                                                                                                            |
| **Render free**        | 750 instance hours/month, sleeps after 15 min idle (\~1 min wake), 512 MB RAM / 0.1 CPU, ephemeral disk, may restart any time                                                                                    | Cold start, jobs die mid-download     | **No keep-alive pings** (they burn the 750 hours); pre-warm when the YouTube tab opens; one job at a time; write straight to Storage, never rely on local disk; retry once on restart                                      |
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

### 5.5 Account setup order and secrets

| When | Set up                                                                                                        | Notes                                |
| ---- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| W1   | GitHub repo, Vercel (import repo, root `apps/web`), Cloudflare (Worker + DO via `wrangler`), Supabase project | none needs a card                    |
| W5   | Supabase Storage bucket `temp-audio`, cleanup workflow                                                        | private bucket; file limit 10 MB     |
| W10  | Render service, cookies file, HMAC secret                                                                     | throwaway Google account for cookies |

| Where                                                                                                              | Secrets                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Vercel                                                                                                             | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_REALTIME_URL`                 |
| Cloudflare Worker                                                                                                  | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, JWT secret or JWKS URL, `YT_SERVICE_URL`, `YT_HMAC_SECRET` |
| Render                                                                                                             | `HMAC_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, cookies as a Secret File                    |
| GitHub Actions                                                                                                     | `SUPABASE_URL`, `SUPABASE_ANON_KEY` (keep-alive), `SUPABASE_SERVICE_ROLE_KEY` (sweep)                   |
| The service-role key **never** goes to the browser or Vercel public env. Never commit secrets or the cookies file. |                                                                                                         |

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
│ [avatar] You  score        ▓▓▓▓▓▓▓▓▓░░░░░░  score share      Opp  │ top bar 56px
│                                                                  │
│   OPPONENT HIGHWAY (left)   │ center │    YOUR HIGHWAY (right)   │
│  ┌────┬────┬────┬────┐      │ energy │   ┌────┬────┬────┬────┐   │
│  │    │    │    │    │      │  bar   │   │ D  │ F  │ J  │ K  │   │
│  │ ↓  │ ↓  │    │    │      │ combo  │   │ ↓  │    │ ↓  │    │   │
│  ├────┴────┴────┴────┤      │ acc    │   ├────┴────┴────┴────┤   │
│  │ hit line          │      │ round  │   │ hit line          │   │
│  └───────────────────┘      │ 2/3    │   └───────────────────┘   │
│                                                                  │
│            [1 Shake] [2 Flip] [3 Shield]   ← 3 skill slots        │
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

1. **Landing:** name (or login), `Play solo` / `Create room` / `Join with code` / `Editor` / `Scoreboard`.
2. **Auth:** email+password (+ optional magic link), minimal card. Guests skip.
3. **Home/Library:** local library (IndexedDB) + server beatmaps browser (search by title/artist).
4. **Room lobby (multiplayer):** code, two slots (you cyan / opponent magenta), host settings (BO3/BO5, skills on/off, **cosmetic-only skills**, YouTube plugin on/off; all are room rules, identical for both players), skill loadout (§8.3), `Enable window effects` button, `Ready`.
5. **Song pick:** four tabs → `Upload audio` | `YouTube link` | `Upload beatmap` | `Server beatmaps` (§9.5). Waveform preview, metadata, `Confirm`. Opponent sees "Player is choosing…" and a shared progress bar.
6. **Loading/sharing:** stage labels (Fetching → Preparing → Sharing → Ready).
7. **Countdown:** 3-2-1 synced to server time.
8. **Gameplay:** §6.2 (multiplayer) or single centered highway.
9. **Round results / Match results:** scores, accuracy, combos, judgements, winner; `Rematch` / `Leave`.
10. **Editor:** §11.
11. **Scoreboard:** §15.
12. **Profile:** §16.
13. **Settings:** §18. **Calibration:** §7.4.

### 6.5 Assets (free kit; decided)

**Rule: CC0 first, then CC BY. Never NC, SA, or GPL.** Everything shipped is logged (§6.5.4). The developer generates the **logo** (SVG wordmark preferred, so ownership is clear; if an AI generator is used, keep prompts and outputs in `assets/logo/`).

#### 6.5.1 Asset inventory

| Need                                                    | Source                                                                                                                                                 | License                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| Particles (hit bloom, beat pulse, sparks, dust)         | **Kenney Particle Pack** (80 sprites for particles, light cookies, shaders)                                                                            | CC0                       |
| Highway panels, score/energy bars, skill slots, buttons | **Kenney UI Pack** (400+ sprites, 5 colors, vector sources); *or* **UI Pack – Sci-fi** (209 assets). **Use one pack, not a mix**                       | CC0                       |
| Backgrounds                                             | **Kenney Pattern Pack 2** (60 seamless line patterns), tinted dark at 4–8% opacity. Kenney *Background Elements* only if its style is checked and fits | CC0                       |
| Notes + hold bodies                                     | A rounded bar from the chosen UI pack, **9-sliced**, tinted cyan/magenta                                                                               | CC0                       |
| Lane lines, hit line, receptors                         | Drawn in Pixi (thin lines), no sprites                                                                                                                 | n/a                       |
| Burst frames (shockwave, impact), 2–3 only              | OpenGameArt "cc0 special effects" collection (e.g. hit/energy sheets), downscaled                                                                      | CC0 per item (check each) |
| UI + gameplay SFX                                       | **Kenney Interface/UI/Digital/Impact/Sci-fi sound packs**, Freesound (CC0 filter), Web Audio oscillator fallback                                       | CC0                       |
| Music for the bundled pool                              | **Incompetech** (CC BY 4.0), ccMixter (per track), CC0 tracks                                                                                          | CC BY needs a credit line |
| Icons (12 skills + UI)                                  | **Lucide** (ISC) or **Phosphor** (MIT); Game-icons.net only with CC BY 3.0 credit                                                                      | see §6.5.3                |
| Fonts                                                   | Inter, JetBrains Mono (SIL OFL; verify)                                                                                                                | OFL                       |
| Avatars                                                 | Code-drawn shapes, or DiceBear styles verified per-style (Lorelei is CC0)                                                                              | per style                 |
| Logo                                                    | Developer-generated SVG                                                                                                                                | owned                     |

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

#### 6.6.2 Sprite and shader animation

- **Particles:** pooled sprites from the Kenney Particle Pack with scale/alpha/rotation curves; cap **≈ 10 per hit at Full, ≈ 4 at Low, 0 at Off/Reduce motion**.
- **Burst frames:** 2–3 CC0 sheets via Pixi `AnimatedSprite`, pooled, tinted; downscale oversized sheets before atlasing.
- **Code-drawn animation:** expanding rings and line bursts for shockwaves; no per-frame allocations.
- **Filters** (`pixi-filters` v6): bloom, RGB split, glitch/CRT variants on **containers only**, ramped in and out (300 ms).
- No skeletal animation tools (Spine/Live2D) and no Lottie in gameplay. Lottie is optional for 1–2 page-UI accents only (its free license forbids redistributing files standalone, so keep it out of the public repo unless cleared).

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

### 7.6 Browser constraints, assets, and loading (generic web-game checklist, filtered for this project)

This game is **2D, desktop-only, built from a small CC0 sprite kit (§6.5) plus code-drawn shapes**, so 3D/mobile advice (KTX2/Basis textures, Draco/glTF, mobile data limits, home-screen install) is **out of scope**. What applies:

| Constraint                   | Strategy for this game                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No local file access         | Ship the app shell, fonts, and SFX as bundled static assets. Users' own files come in through `<input type="file">`/drag-drop and are kept in IndexedDB (§9.4); no filesystem assumptions |
| Tab throttling / hidden tabs | See "Visibility rules" below. **Do not simply pause**: multiplayer cannot pause                                                                                                           |
| Audio autoplay policy        | Create/resume `AudioContext` only after a user gesture (see "Audio unlock")                                                                                                               |
| Slow or flaky networks       | See "Network handling" below                                                                                                                                                              |
| Asset size                   | Compress what we ship; user audio is capped (§9.4)                                                                                                                                        |

**Optimization priorities (map to existing rules in §7.5)**

1. **Asset compression:** all sprites ship in **one atlas** (§6.5), target ≤ 400 KB. Other raster images (avatar presets) use **WebP/SVG**; the logo is **SVG**. SFX are short **Opus in WebM/Ogg** (≤ 50 KB each) with MP3 fallback; no texture-compression pipeline needed.
2. **Lazy loading:** dynamic-import the **editor**, each **beatmap-format adapter** (`.osu`, `.sm`, `.mc`, `.qua`), the **Scoreboard**, and (later) the **chartgen/ONNX** code. The first load contains only landing, auth, and the gameplay core.
3. **Object pooling:** notes, particles, judgement popups, hit-sound sources (§7.5). No allocations in the hot loop; reuse typed arrays.
4. **Draw-call batching:** notes use pooled sprites from **one shared texture/atlas** (the **build-time atlas** of §6.5.2; nothing is generated at startup) so Pixi batches them; filters sit on **containers**, never per note; avoid blend-mode and filter switching between notes.
5. **Web Workers:** beatmap parsing/export, waveform peak computation for the editor, hashing (SHA-256), and **AI convert** (resample, mel features, ONNX inference, peak-picking) run in workers.
6. **Renderer:** WebGL explicitly (§5.1); do not depend on WebGPU.

**Loading budget**

| Phase      | Load                                                                                                                                                    | Budget                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Startup    | App shell, Pixi core, fonts, core SFX                                                                                                                   | **≤ 2 MB compressed transfer size on first load** (measure in CI with the Next bundle analyzer; fail the build above the budget) |
| Gameplay   | Song audio (signed URL), beatmap JSON                                                                                                                   | streamed/downloaded on demand with a progress bar; never block the UI                                                            |
| Background | While waiting on the opponent or on the results screen, prefetch the next screen's chunks and the next round's audio when its `audio_available` arrives | prefetch only when idle                                                                                                          |

**Audio unlock and handling**

- Show an explicit **"Click to start"** gesture on Landing; create the `AudioContext` there. If `ctx.state === "suspended"`, call `resume()` on the next gesture and listen to `statechange`.
- Never block gameplay or menus on audio decode: decode with `decodeAudioData` asynchronously; show a progress/"Preparing" state.
- Preload small SFX once as `AudioBuffer`s; play each hit with a fresh lightweight `AudioBufferSourceNode` (cheap, effectively a pool). Master/music/SFX gain nodes (§18).
- User songs are accepted as uploaded (mp3/ogg/wav/m4a); the 10 MB cap (§9.4) controls size. *Stretch:* re-encode to **Opus/WebM** before upload to cut storage egress (feature-detect WebCodecs/MediaRecorder; skip if unavailable).

**Visibility rules (tab hidden / window blurred)**

- **Single-player and editor:** auto-pause on `visibilitychange → hidden` and on window `blur`; resume only on explicit user action (with a 3-2-1).
- **Multiplayer rounds cannot pause** (the opponent keeps playing). If the tab is hidden: audio keeps running, notes that pass count as Miss, show a "You left the game tab" banner on return, and report a `visibility` event so the opponent UI can show "opponent away". Forfeit after 20 s hidden.
- Hidden tabs throttle `requestAnimationFrame` and timers: timing must never depend on them (C4). The `judge_batch` sender may use a timer; late batches are acceptable, and the DO tolerates gaps.
- Reduce work when hidden: stop particles/filters, skip rendering.

**Network handling**

- Every fetch/download shows progress, has a timeout (30 s) and one retry; WebSocket reconnect uses exponential backoff with jitter (1 s → 15 s) and restores room state from the DO.
- If audio download is slow (> 15 s), show "Slow connection" and let the host choose to wait or skip the round.
- All backends are optional for solo play: offline/slow network never blocks single-player or the editor.

**PWA (cuttable, W11)**

- Requirements: HTTPS (Vercel provides it), a web app manifest (`display: "standalone"`, icons), and a **service worker** (use a maintained Next.js PWA integration such as Serwist; verify compatibility with the pinned Next version).
- Scope: cache the **app shell, fonts, SFX, and editor chunks** so **single-player, the editor, and the local library work offline**. Multiplayer, server beatmaps, scoreboard, and YouTube need the network and must show a clear offline state.
- Cache safety: versioned caches, a visible "New version, reload" prompt (no silent `skipWaiting`), and never cache signed URLs or user audio in the service worker.
- Add a **Fullscreen** button (Fullscreen API) in Settings/Gameplay. **No push notifications** (non-goal).

**Anti-patterns for this project**

| Don't                                             | Do                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| Load the editor, format adapters, or ONNX upfront | Dynamic import on route/feature use                                         |
| Ignore tab visibility                             | Follow the visibility rules above (pause solo, count misses in multiplayer) |
| Block on audio decode or download                 | Async with progress, never freeze the UI                                    |
| Ship uncompressed assets                          | WebP/SVG images, Opus SFX, gzip/brotli bundles (Vercel default)             |
| Assume a fast connection                          | Timeouts, retries, backoff, "slow connection" state                         |
| Allocate in the render loop                       | Pools and typed arrays                                                      |
| Put a filter on every note                        | Filter containers only                                                      |

## 8. Skills, energy, cooldowns (multiplayer core mechanic)

### 8.1 Energy (owned by the Durable Object)

- Bar 0–100, starts at 0 each round. The DO computes it from accepted judge events and accepted casts; the client only **predicts** it for the UI and reconciles on every `judge_ack`/`state`.
- **Gain (tunable):** hits Perfect +1.5, Great +1.0, Good +0.5. **Damage taken:** Miss +4, receiving an attack +6. This gives comebacks to the trailing player.
- **Anti-farming caps (tunable defaults):** damage-derived energy is capped at **20 per rolling 10 s** and **80 per round**. Deterministic bot simulations (§19) must show that deliberately missing does not beat normal play; if it does, lower the damage values or the caps.
- Energy is spent when a skill is cast. No overflow beyond 100.

### 8.2 Cooldowns

Each skill has its own **cooldown** (starts on cast) in addition to its energy cost. Cooldown shown as a ring on the slot.

### 8.3 Loadout

Each player chooses **3 skills** from the pool before round 1 (in the lobby). Default: loadout is locked for the match but swappable between rounds. Slots are bound to keys 1/2/3.

### 8.4 Skill pool (all unlocked from the start)

| #  | Skill                      | Type   | Target   | Duration  | Cost | Cooldown | Behavior                                                                                                                                                                                                                                                                                 |
| -- | -------------------------- | ------ | -------- | --------- | ---- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | Shake (skill displacement) | attack | opponent | 2.5 s     | 30   | 10 s     | the victim's highway is displaced by a seeded offset pattern synced to the beat (animated at Full/Low); at Reduce motion/Off it becomes a **stepped static offset** (up to 3 fixed positions, ≤ 2 Hz) with the same displacement magnitude. It is a gameplay restriction, never disabled |
| 2  | Flip                       | attack | opponent | 4 s       | 45   | 18 s     | visual columns mirrored (col *i*→3−*i*); **keys map to screen columns**; 300 ms animated swap                                                                                                                                                                                            |
| 3  | Blur                       | attack | opponent | 3.5 s     | 35   | 12 s     | `BlurFilter` ≤6 px, 300 ms ramp                                                                                                                                                                                                                                                          |
| 4  | Fog                        | attack | opponent | 4 s       | 40   | 14 s     | noise overlay drifting over upper 60% of highway, opacity ≤0.6                                                                                                                                                                                                                           |
| 5  | Invert                     | attack | opponent | 3 s       | 30   | 10 s     | `ColorMatrixFilter` negative on the highway only                                                                                                                                                                                                                                         |
| 6  | Fade                       | attack | opponent | 3 s       | 45   | 18 s     | notes fade out over the last 40% before the hit line                                                                                                                                                                                                                                     |
| 7  | Speed wobble               | attack | opponent | 4 s       | 40   | 15 s     | scroll speed oscillates ±25% (visual only; timing unaffected)                                                                                                                                                                                                                            |
| 8  | Window collide             | attack | opponent | 3.5 s     | 50   | 20 s     | real popup windows collide/merge (§8.6); in-page fallback                                                                                                                                                                                                                                |
| 9  | Score boost                | buff   | self     | 6 s       | 40   | 20 s     | ×1.25 points earned during the effect                                                                                                                                                                                                                                                    |
| 10 | Shield                     | buff   | self     | up to 8 s | 30   | 15 s     | blocks the next incoming attack (consumed)                                                                                                                                                                                                                                               |
| 11 | Cleanse                    | buff   | self     | instant   | 25   | 12 s     | ends the current negative effect + 4 s immunity                                                                                                                                                                                                                                          |
| 12 | Wide timing                | buff   | self     | 6 s       | 35   | 18 s     | judgement windows +20%                                                                                                                                                                                                                                                                   |

Costs/cooldowns/durations live in `shared/skills.ts`; they are **tuning knobs**, expect to change after playtests.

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

### 8.6 `Window collide` (real browser windows)

Browsers only allow moving/resizing windows **the page opened itself**, and only after a **user gesture**.

- Lobby button **`Enable window effects`** opens one small popup (`window.open(url,'fx','popup,width=420,height=300')`) and keeps the reference. If blocked → set `windowFx=false` and use the fallback.
- When the skill lands **on you**: the popup's position is a **pure function of song time** (`progress = curve((songMs − startSongMs) / durMs)`) moving from a screen edge toward the main window's center column, overlapping it, then **merging** into the center column bounds with a white flash of ≤120 ms and closing (\~3.5 s total). `requestAnimationFrame` only **draws** the current progress and never accumulates steps, so throttling or dropped frames cannot change the outcome. **The gameplay restriction of `collide` is the 3.5 s strong skill displacement of the victim's highway** (identical in popup and fallback modes; a stepped static offset at Reduce motion/Off); the popup/ghost window is presentation and must stay clear of the victim's own highway and hit line.
- Popup shows only a colored panel + scanline; sync with `BroadcastChannel`. **Never move the main window itself.**
- **Browser reality (checked 2026):** `moveTo/resizeTo` work reliably only on popups the page opened itself, with no extra tabs; `window.open` is blocked outside a user gesture; popups have browser/OS minimum sizes (roughly 100-140 px); Firefox refuses to resize the main window. If the browser opens the popup as a tab, or `popup.closed` is true right after opening, set `windowFx=false` and use the fallback.
- Optional progressive enhancement: Window Management API (`getScreenDetails`) for multi-monitor.
- **Fallback (default when blocked/unsupported):** a translucent "ghost window" div slides into the center column, collides (displacement), merges (flash). It imposes the same gameplay restriction (the displacement) as the popup version.
- The main window must **keep input focus**. Test early. Close the popup on round end.
- The attacker always sees the **in-page version** on the opponent highway.

## 9. Multiplayer & rooms

### 9.1 Room modes

- **Single-player room:** one player, own songs/beatmaps, no skills, scoreboard submissions allowed (logged in).
- **Multiplayer room:** code join (6 chars, unambiguous alphabet), 2 players, private, expires after 30 min idle.

### 9.2 Match state machine, deadlines, durable state, and recovery (owned by the Durable Object)

```
LOBBY → PICKING(round r, picker p) → PREPARING → SYNC_START → PLAYING → ROUND_CLOSING → ROUND_RESULT
      → (series decided? → MATCH_RESULT : next PICKING)

```

- **BO3:** rounds 1–2 picked by P1, P2; round 3 random. **BO5:** picks P1, P2, P1, P2; round 5 random. Early clinch ends the match.
- **Random final song:** from the curated pool (§10.5): bundled royalty-free tracks always, curated YouTube IDs only if the plugin is healthy; exclude songs already played this match. **The bundled pool must hold ≥ 6 songs.** A match draws only **one** random song, so the pool just needs enough variety: the room keeps a history to avoid repeats, and if the pool is exhausted the oldest played song may repeat.
- **Seeds:** the DO creates `matchSeed` at match start; `roundSeed = H(matchSeed, round)`; `effectSeed = H(roundSeed, serverCastOrdinal)`; `serverCastOrdinal` starts at 0 each round and increments only for accepted casts. The seed inputs are canonical encoded values, not ambiguous string concatenation. All gameplay-relevant randomness (displacement pattern, fog offsets, tiebreak coin flip) derives from these. Client `seq` is only an idempotency/order field and never seeds gameplay randomness. Clients never use `Math.random()` for gameplay-relevant visuals.
- **Readiness:** `PREPARING` ends only when the beatmap is validated, the audio is available, **and both clients report `client_ready`** (audio downloaded, decoded, playback prepared). Only then does the DO choose `start_at.serverTimeMs = serverNowMs + 3500 ms`.
- **Round completion:** a client's `round_done` is only a hint. At chart end the DO enters `ROUND_CLOSING`, waits a **judgement-tail window (1 s)** for in-flight `judge_batch` events, marks unreported notes as Miss, freezes the authoritative score, and emits `round_result`.
- **Clock sync:** 8 ping/pong rounds, median low-jitter sample, re-sync every 10 s in lobby and play. The client projects the server epoch timeline onto `performance.now()` as defined in §7.1. `serverNowMs` is used for shared start, effect scheduling, drift detection, and resync; it is never used directly as a note-judgement clock.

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

### 9.4 Audio transfer (opponent must hear the song; user audio never persists)

Storage is a **private Supabase Storage bucket `temp-audio`** (file size limit 10 MB, MIME `audio/*`), reached only through **signed URLs** issued by the Worker with the service-role key. Code against `AudioStore` so the backend is swappable (R2, WebRTC P2P):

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
| **Upload audio**    | pick file → hash + read tags/duration; user confirms title/artist → `songKey = file:<sha256>`; server beatmaps for this key listed; if none, the picker runs **AI convert** on their own device (§13, shown to the opponent as a shared progress bar) or imports a beatmap; until a generator is available (the fallback from W4, the CRNN after the W8 gate), the pick is rejected with guidance |
| **YouTube link**    | paste URL → `resolve` (title/artist/duration/videoId) → `songKey = yt:<videoId>` → server beatmaps listed → confirm → plugin fetches audio (§10). If the plugin is unhealthy: show "YouTube unavailable, upload the audio instead"                                                                                                                                                                |
| **Upload beatmap**  | any supported format (§12) → parsed to canonical JSON. If the pack includes audio (.osz, .sm folder/zip), use it locally. Otherwise the player must supply the audio; **verify duration within ±2 s**                                                                                                                                                                                             |
| **Server beatmaps** | search by title/artist → choose beatmap → audio must come from the player (upload) or YouTube if `yt:` key                                                                                                                                                                                                                                                                                        |

**Multiplayer requires a playable beatmap for the chosen song.** If none exists, the picker generates one with AI convert (§13) or imports one; if generation fails or no generator is available, the pick is rejected with guidance. Only the picker's device generates; the chart JSON is shared so both players get the identical beatmap (C8).

## 10. YouTube plugin (optional, isolated)

**Reality check for the agent:** YouTube blocks datacenter IPs and rotates defenses; yt-dlp on Render **will fail intermittently**. Design for failure. Downloading from YouTube also conflicts with YouTube's Terms of Service; keep the plugin **off by default in production config** (`YT_PLUGIN_ENABLED=false`), non-commercial, and clearly labeled "experimental" in the UI. The developer accepted this risk.

### 10.1 Architecture

- `apps/yt-service/`: Dockerfile (Python + `yt-dlp[default]` + `ffmpeg` + **Deno**), tiny HTTP server (FastAPI or similar).
- Only the **Cloudflare Worker** calls it (shared HMAC secret header). Browsers never call it directly. No open proxy.
- Endpoints: `GET /health` (runs a check against a known video ID, returns `ok|degraded|down`), `POST /resolve {url}` → `{videoId,title,artist,durationMs}`, `POST /fetch {videoId,songKey}` → downloads best audio, converts to **mp3 ≤ 10 MB** (\~128-192 kbps), uploads to the Supabase `temp-audio` bucket at the path the Worker provides (service-role key), returns `{ok}`.
- Limits: audio only, ≤ 6 min, 1 concurrent job, ≤ 5 fetches/hour/user, request timeout 120 s.
- **Everything is pinned** (base image, Python, ffmpeg, `yt-dlp`, Deno, dependencies) and there is **no auto-update at container start**. Upgrade yt-dlp deliberately: bump the pin, run the health check, redeploy; `/health` reports the yt-dlp version; cookies come from an env secret (Netscape format) using a **throwaway** Google account; document how to refresh them. Optional: `bgutil-ytdlp-pot-provider` (needs Node ≥ 20 or Deno ≥ 2). Expect breakage from PO-token requirements and SABR-only streaming experiments; the health check and fallback UI exist for this reason.

### 10.2 Client behavior

- Worker checks `/health` (cached 60 s). If not `ok` → the YouTube tab shows a friendly disabled state with a link to Upload.
- Show "waking the server, up to \~60 s" on cold start. On any failure → message + fall back to Upload; never crash the room.
- Any of `YT_PLUGIN_ENABLED`, health check, or per-room "YouTube plugin" toggle can disable the plugin.

### 10.3 Beatmap matching

`songKey = yt:<videoId>` for YouTube songs. Beatmaps saved for a YouTube song are reusable by anyone who supplies that video (via plugin) or manually links matching audio (§14.2).

### 10.4 What never changes

Even if YouTube works perfectly, audio goes only into the temp bucket → clients and is deleted after the round. Never into Postgres tables, never persisted.

### 10.5 Random final pool

`pool.json` (in repo, edited by the developer): bundled entries `{songKey, title, artist, durationMs, source:"bundled", audioUrl, beatmapUrl, beatmapContentHash}`; YouTube entries `{songKey, title, artist, durationMs, source:"youtube", videoId, beatmapUrl, beatmapContentHash}` with **4–5 min** durations. YouTube entries never contain an `audioUrl`; audio is fetched on demand through the plugin. **Pool beatmaps ship as static JSON next to the audio** (`/public/pool/`) and are **pinned by `beatmapContentHash`** (matching the immutable revision's `content_hash`), so a pool entry can never silently change and the random final does not depend on the database. Bundled royalty-free tracks with ready beatmaps are the guaranteed path (their charts may be generated offline with the same model and post-processing as §13, then polished in the editor); YouTube entries come from the developer-curated `CURATED_YT_IDS` list (**default: empty**, which means bundled-only) and are used only when the plugin is healthy. **Do not** call YouTube search APIs; the curated list is simpler and avoids quota issues.

## 11. Beatmap editor

Goal: feel like editors of popular rhythm games, scoped for 12 weeks and 4K only.


**Pool authority:** the build produces `public/pool/manifest.json` containing each eligible song's `songKey`, beatmap URL, immutable `beatmapContentHash`, duration, and source metadata. The Worker/DO deployment receives the same manifest plus the authoritative canonical beatmap bytes (embedded or bundled as Worker assets); each manifest entry also records its exact beatmap asset path and source type. The DO never trusts a client-supplied pool chart/hash. CI verifies every pool beatmap's canonical hash against the manifest before deployment.

### 11.1 Entry points

`New empty playground` (choose audio) · `Open local beatmap` · `Open server beatmap` · `Import file` · `AI convert` (§13; uses the fallback generator from W4 and the CRNN after the W8 gate).

### 11.2 Layout

Top toolbar · left tool palette · center **vertical scrolling playfield** (4 lanes, same renderer as gameplay) · bottom **waveform + timeline minimap** with section markers · right inspector (selected note, timing point, metadata) · transport controls.

### 11.3 Features (MVP → later)

| Feature                                                                                                                                                                                  | Priority  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Playback, seek, pause, playback speed (0.5×, 0.75×, 1×), volume                                                                                                                          | MVP       |
| Waveform + beat lines, snap divisions (1/1, 1/2, 1/3, 1/4, 1/6, 1/8, 1/12, 1/16)                                                                                                         | MVP       |
| Timing points (BPM + offset), **multiple BPM changes**; AI-generated maps arrive with detected timing the user can correct, plus a "Quantize selection" action since AI notes are raw-ms | MVP       |
| Tools: place tap, place hold (drag), erase, select (box)                                                                                                                                 | MVP       |
| Move, copy/paste, delete, mirror (flip lanes), shift by N snaps                                                                                                                          | MVP       |
| **Undo/redo** (unlimited, command pattern)                                                                                                                                               | MVP       |
| Note types: tap, hold. **Skill-cue markers** are out of scope for v1                                                                                                                     | MVP       |
| Hit-sound preview on note pass, metronome                                                                                                                                                | MVP       |
| **Test play** from cursor (real gameplay renderer, no scoring saved)                                                                                                                     | MVP       |
| Metadata: title, artist, creator, difficulty name, tags, preview point                                                                                                                   | MVP       |
| Change song audio (with offset re-align + duration check)                                                                                                                                | MVP       |
| Autosave to IndexedDB every 30 s; unsaved-changes guard                                                                                                                                  | MVP       |
| Save: local file export, local library, server (§14)                                                                                                                                     | MVP       |
| Select-all-in-range, quantize selection, density stats (NPS graph)                                                                                                                       | Later     |
| Lane-specific notes (jack/stair patterns) generator tools                                                                                                                                | Later/cut |

### 11.4 Rules

- Editor uses the **same canonical beatmap model** as gameplay (§12.1); no duplicate model.
- Editor state is a pure data model + command stack; the renderer is a view.
- Keyboard shortcuts: Space play/pause, D F J K place at cursor, Ctrl+Z/Y, Ctrl+C/V, arrows step by snap, mouse wheel scroll, Ctrl+wheel zoom.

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
| Own JSON (`.dbm.json`)     | yes    | yes    | W2                            |
| osu!mania (`.osu`, `.osz`) | yes    | yes    | W2–W3 (first real-map source) |
| StepMania (`.sm`, `.ssc`)  | yes    | yes    | W8                            |
| Malody (`.mc`, `.mcz`)     | yes    | yes    | W10 (cuttable)                |
| Quaver (`.qua`, `.qp`)     | yes    | yes    | W10 (cuttable)                |

Rules for every adapter:

- **4K only**: other key counts are rejected with a clear error; other modes (osu!standard etc.) rejected.
- Unsupported features (SV changes, storyboards, keysounds, mines/lifts/rolls) are **dropped with a visible warning list**, never silently.
- Importers must handle multiple difficulties per pack (user picks one).
- **Round-trip tests** (import → canonical → export → import) with ≥3 real sample files per format under `packages/beatmap-formats/fixtures/` (use only files the developer owns or permissive samples).
- Containers (`.osz`, `.mcz`, `.qp`) are zips: extract audio **locally only** (never upload to Supabase).
- Exports produce files that open in the original game without errors (best-effort; document known gaps).

## 13. AI chart generation (browser integration)

The model is trained separately (the developer's AI plan: Kaggle/Colab, PyTorch → ONNX). **This repo runs it in the browser; it never trains.** Two paths share the same model and post-processing so results match:

- **Browser path (user uploads):** the picker's device generates the chart (C8).
- **Offline path (bundled pool, §10.5):** the same model runs in Python on Kaggle, output is polished in the editor, then published.

### 13.1 Model contract (what the AI plan must deliver; keep in `models/`)

| Item            | Content                                                                                                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model           | CRNN: 3×(Conv2d→BN→ReLU→MaxPool over frequency only) → Linear → BiGRU → heads. \~353k params, fp32 ONNX, **dynamic time axis**; fixed-400-frame export is the fallback                                                |
| Input           | `spec`, shape `(1, 1, 128, T)`, float32 log-mel                                                                                                                                                                       |
| Features        | 22050 Hz mono, n_fft 2048, **hop 220** (≈ **9.977 ms/frame**, 100.227 fps), 128 mels, training chunks of 400 frames                                                                                                   |
| Outputs         | `onset_logits (1,T,1)`; later `active_logits (1,T,1)` (hold), `count_logits (1,T,5)` ({0,1,2,3,4+}), optional `class_logits` (special class), optional secondary-note head. Output names are fixed in `model_card.md` |
| `preproc.json`  | **Every** feature parameter: sr, n_fft, hop, n_mels, fmin, fmax, mel scale/htk/norm, power, log scaling, normalization, window, padding/center                                                                        |
| `postproc.json` | Peak-pick thresholds, merge distance, tolerance, count thresholds, hold-end rules (same constants as the Python baseline)                                                                                             |
| `testvectors/`  | Test WAV + expected mel features + expected logits + expected note list                                                                                                                                               |
| `model_card.md` | Heads, output names, training data filter (4K only), difficulty band, known limits, data provenance                                                                                                                   |

Time conversion is always `ms = round(frame × hop / sr × 1000)`. **Never assume 10 ms per frame** (that caused label drift before).

### 13.2 Pipeline (`packages/chartgen`, in `chartgen.worker.ts`)

1. **Decode** the audio; **resample to 22050 Hz mono** (OfflineAudioContext). Cap AI convert at **4:00** (longer songs: warn, or truncate with the host's consent).
2. **Features:** log-mel in TypeScript using `preproc.json` exactly. The browser resampler and FFT differ slightly from librosa's, so parity is measured (§13.4), not assumed.
3. **Inference:** `onnxruntime-web` WASM. Use the dynamic time axis if it exports cleanly; otherwise sliding 400-frame windows with overlap (for example hop 300, discarding \~50 frames at each edge, because the BiGRU sees less context there). Report progress.
4. **Peak picking:** a **TypeScript port** of the Python Stage-0 peak-pick/merge function, with the same constants from `postproc.json`. Onset times come from the onset head.
5. **Holds:** from each onset, walk the `active` head forward until it drops, then set `d`. If the active head is not available yet, all notes are taps.
6. **Chords:** `count` head gives the number of simultaneous notes. **Clamp to 2 by default** (configurable); 3+ only if the chart density setting allows.
7. **Lane assignment (not done by the model):** deterministic, seeded heuristic. The generator receives the canonical audio SHA-256 explicitly as `audioHash`; it does not hash decoded floating-point samples. Define `laneSeed = SHA-256(canonical UTF-8 JSON({audioHash, generationOptions, generatorId, generatorVersion}))` and seed the shared PRNG with that value. The exact same TypeScript lane step runs in browser and offline pool generation: no more than 2 consecutive same-lane taps (jack cap), spread by last-lane history, no overlapping holds in one lane, chord lanes not adjacent-only, optional mirror balance. Same input + options + generator version → same chart.
8. **Density control:** `targetNps` default **7**. Keep the highest-confidence onsets in each rolling 1 s window until the cap, so the chart matches the game's single adaptive difficulty (the model should be trained on a mid-difficulty band; thinning covers the rest).
9. **Tiers (optional, only if the AI plan ships Stage 5):** merge primary and secondary candidates, primary wins overlaps, set `tier`. Room/host setting **Density: Normal = primary only; Hard = primary + secondary**, applied identically for both players. If the model has no tier output, everything is primary.
10. **Beat tracking (new requirement):** the model outputs onsets only, with no BPM. A TypeScript beat tracker (default: Essentia.js rhythm extraction; alternative: tempogram on the onset curve; record the choice in `DECISIONS.md`) produces `timing[]` and `pulses[]`. If confidence is low, fall back to a constant 120 BPM and set `gen.timingSource = "manual"` with an editor banner "Timing unverified". **Notes stay raw-ms; no forced quantization** (the editor offers Quantize).
11. **Special-class head (optional Stage 4):** used only to set **pulse/decoration strength** in `pulses[]` (e.g. kick = strong pulse, crash = bright flash within §6.6.3 limits). Chart-marked special notes do not exist in this game (§8).
12. **Validate** with zod; on any failure raise a clear error. The UI behavior is explicit: if the default generator fails or times out, offer **Retry** and **Cancel**; when the default is CRNN, also offer **Use flux-v1**. If `flux-v1` is already the default, do not present it as a fallback choice. Never switch generators silently.
13. **Output is a `BeatmapCandidate`.** Every source (manual, imported, CRNN, fallback) passes through the same **normalize → validate → `BeatmapRevision`** pipeline (§14.1); the generators differ only in how onsets are found.

### 13.3 Runtime rules

- ORT-web **WASM, single-thread, SIMD**; WebGPU only behind a flag after the parity test passes.
- Runtime, model (\~1.4 MB), and chartgen code are **lazy-loaded** only when AI convert is used, and cached (HTTP cache or service worker; never cache user audio).
- Compute budget (my estimate): ≈1.2M multiply-adds per frame × 24,000 frames ≈ 30 G per 4-minute song. **Target < 40 s on a mid-range laptop**; measure in the W3 spike and adjust (shorter cap, overlap size) rather than guessing.
- Interface (unchanged shape, extended options):

```ts
export interface ChartGenerator {
  id: string;                                   // "crnn-v1"
  generate(audio: AudioBuffer, opts: {
    audioHash: string;
    targetNps?: number;                         // default 7
    density?: "normal" | "hard";                // primary only vs primary + secondary
    onProgress(stage: "decoding" | "analyzing" | "building", pct: number): void;
    signal?: AbortSignal;
  }): Promise<BeatmapCandidate>;                 // candidate only; shared pipeline adds revision identity
}

```

- **Fallback generator `flux-v1` (built in W3):** a port of the developer's spectral-flux onset baseline (`baseline.py`) implemented as a second `ChartGenerator`. It produces onsets only and then uses the **same** steps 7–13 (lane assignment, density control, beat tracking, validation, candidate pipeline), so it is not a second architecture. It unblocks multiplayer testing before the CRNN is ready and is the runtime fallback if the CRNN fails, times out, or fails the W8 gate. Before either generator exists, `NotAvailableGenerator` throws "AI convert not available yet" and the UI shows `AI convert` disabled.
- Weights provenance: the model is trained on scraped osu!mania maps and audio. Record this in `model_card.md`; the developer decides whether the `.onnx` file lives in the public repo and logs the decision in `DECISIONS.md`. Raw training data never enters this repo.

### 13.4 Acceptance suites (each shipped generator must pass **its own** suite before AI convert is enabled)

**CRNN (`crnn-v1`) suite**

| Test               | Pass condition                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mel parity         | TS features vs Python test vector: mean abs error ≤ `MEL_TOL`. **Default 1e-3 on the log-mel values; the value measured in the W3 spike is frozen in `DECISIONS.md` and then used as the release gate** |
| Logit parity       | ORT-web vs PyTorch on test vectors: max abs diff < 1e-3 (the Python-side check is 1e-4; browser float differences are tolerated)                                                                        |
| Peak-pick parity   | Same note times as the Python implementation on the test vector                                                                                                                                         |
| End-to-end quality | F-score on **browser-preprocessed** audio within **1 point** of the Python evaluation on the same held-out songs                                                                                        |
| Playability        | A 3-min song produces a playable 4K chart (no lane/hold violations, NPS ≤ cap) in < 40 s                                                                                                                |
| Determinism        | Same audio + options → identical beatmap twice                                                                                                                                                          |

**`flux-v1` fallback suite** (no neural parity tests apply)

| Test          | Pass condition                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| Playability   | A 3-min song produces a valid, playable 4K chart in < 20 s                                                 |
| Lane validity | No more than 2 consecutive same-lane taps; lanes in 0–3; chord cap respected                               |
| Hold validity | No overlapping holds in one lane; `d ≥ 250 ms`                                                             |
| Density       | NPS ≤ `targetNps` in every rolling 1 s window                                                              |
| Onset sanity  | F-score against the Stage-0 baseline on the held-out songs matches the Python `baseline.py` within 1 point |
| Determinism   | Same audio + options → identical beatmap twice                                                             |

**W8 go/no-go gate:** the CRNN becomes the default generator only if its whole suite passes and the speed budget is met on a mid-range laptop. Otherwise `flux-v1` stays the default and the CRNN is shipped as an optional "experimental" generator or deferred; the multiplayer architecture does not change either way. **The generator that ships as the default must pass its own suite.**

## 14. Server database & beatmap library

### 14.1 Supabase schema (sketch; write real SQL migrations in `supabase/migrations/`)

```sql
profiles(id uuid pk references auth.users, username text unique, avatar jsonb, theme jsonb,
         settings jsonb, created_at timestamptz)
songs(song_key text pk, title text, artist text, duration_ms int, yt_id text null)      -- metadata ONLY, no audio
beatmaps(id uuid pk, song_key text references songs, creator_id uuid references profiles,
         title text, visibility text default 'public',          -- public | unlisted | deleted
         moderation_status text default 'active',               -- active | hidden | removed
         latest_revision_id uuid, created_at timestamptz, updated_at timestamptz)
beatmap_revisions(id uuid pk, beatmap_id uuid references beatmaps, revision int,
         difficulty text, note_count int, bpm_main numeric, nps_avg numeric,
         data bytea /* gzip(JSON), IMMUTABLE */, content_hash text unique, gen jsonb,
         created_at timestamptz, unique (beatmap_id, revision))
scores(id uuid pk, beatmap_revision_id uuid references beatmap_revisions, user_id uuid null,
       score int, accuracy numeric, max_combo int, judgements jsonb, created_at timestamptz)
reports(id uuid pk, beatmap_id uuid, reporter_id uuid, reason text, created_at timestamptz)
-- view: best_scores = best score per (beatmap_revision_id, user_id)

```

- **Immutable revisions:** publishing creates a revision; editing a published map creates revision *n+1*. Revisions are insert-only. Scores reference the exact revision, so a leaderboard always matches the chart that was played. The UI shows the latest revision's board by default; older revisions stay viewable.
- **RLS:** anyone reads public, active beatmaps/revisions/scores; users write only their own rows; `content_hash` dedupes identical uploads.
- **Size constants** (in `shared/constants.ts`): `MAX_BEATMAP_JSON_BYTES = 500 KB` (editor save and import), `MAX_BEATMAP_GZIP_BYTES = 200 KB` (upload, database, WebSocket transfer). Rate-limit uploads per user.
- **Lifecycle (kept small):** owners can set `unlisted` or `deleted`; a report sets `moderation_status = hidden` pending the developer's review; **account deletion** sets the user's beatmaps to `deleted` and anonymizes their scores (`user_id = null`).

### 14.2 Matching & reuse

- Songs table keyed by `songKey` (`yt:<id>` or `file:<sha256>`). For `file:` keys, also store `title/artist/duration_ms` so players can find beatmaps by **metadata search** when their file's hash differs (different encode).
- UI: after choosing audio, show (1) **exact `songKey` matches** as confident matches, then (2) metadata matches (duration within ±2 s) labeled **"Possible match — verify audio"**. A metadata match is **never attached silently**: after explicit confirmation, the existing immutable revision may be played against the confirmed local audio without cloning the revision. The revision keeps its original `songKey`; the match session records the local playback `songKey` separately. The player previews the chart against their audio (remasters, live versions, radio edits, and sped-up versions can all pass a title/artist/duration check) and confirms; the **offset fixer** (shift `audioOffsetMs` and test) remains available.
- Saving from the editor: `Save to server` requires login; **each publish creates a new immutable revision**; if a `content_hash` match exists, link to it instead of duplicating. A perceptual audio fingerprint can replace the metadata matching later.

### 14.3 Auth

Supabase Auth email+password (+ optional magic link); email verification and password reset use Supabase's built-in flows. Guests can play single-player, join multiplayer, and use the local library; they can't publish beatmaps or submit scores. The JWT is passed on `join`; the Worker/DO verifies it, takes only the **user id**, and **loads the authoritative profile** (username, cosmetics) from Postgres. Client-supplied profile fields are ignored. Guests receive a DO-issued guest id, a sanitized display name, and default cosmetics, and are marked untrusted.

## 15. Scoreboard

- Per **beatmap revision** leaderboard: top 50 by score (best per user), showing rank, avatar, username, score, accuracy, max combo, date. The latest revision is shown by default; older revisions remain viewable.
- Song page lists all beatmaps for that song; each has its own board.
- **Only single-player, skills-off runs on server-saved beatmaps are eligible.** Multiplayer and buffed rounds never submit (buffs distort scores).
- **Integrity (stated honestly): server-validated score format, not cheat-resistant scoring.** The client submits `{beatmapRevisionId, score, accuracy, maxCombo, judgements}`; the server checks: score ≤ theoretical max for that revision, judgement counts sum to the target count (§7.3), accuracy is consistent with those counts, and `maxCombo` ≤ the target count. *Stretch:* submit the judge event list and recompute the score server-side with the shared `grade()` function. The v1 contract does not claim cheat resistance.
**Theoretical maximum:** for a revision with `totalTargets = taps + 2*holds`, let `baseMax = 1_000_000 × (1 + comboBonusMax)` and let `buffMax` be the maximum allowed score multiplier under the eligible skills-off rules (therefore `buffMax = 1`). The scoreboard accepts `score <= floor(baseMax)`; `comboBonusMax` is the documented 5% cap. Skills/buffs are never eligible for leaderboard submissions.

- Filters: global, "my scores". No friends/regions. Personal best highlighted.

## 16. Profile & cosmetics

- **Cosmetic only.** All skills are unlocked from the start.
- Editable: username, avatar (generated shapes/colors from a preset gallery, no uploads), accent tint (limited palette so cyan/magenta identity rules still work), **note skin** (3–5 built-in, built from the §6.5 kit with different tints/shapes), **highway theme** (3–5), **hit-effect style** (3), **title/badge** text preset.
- Cosmetic variants are made from the §6.5 CC0 kit (tint, 9-slice shape, pattern choice) plus code-drawn shapes, so there is no extra art dependency or license.
- Cosmetics apply in-game on your own highway; the opponent sees your cosmetics on the opponent highway.
- Stored in `profiles.avatar`/`theme`; loaded by the DO from the verified user id (§14.3). Cosmetics never replace the identity colors used for readability (you = cyan, opponent = magenta): an opponent's cosmetics appear as shapes/skins drawn in the opponent identity color.
- Settings/profile are cached locally for guests.

## 17. Milestones (12 weeks; each with acceptance criteria)

Risky dependencies are tested early (AI spike in W3, AI gate in W8). Multiplayer (W4–W6) never waits for the CRNN: it runs on imported maps and the fallback generator.

| Week    | Goal                                                | Done when                                                                                                                                                                                                                                                       | Status             |
| ------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **W1**  | Skeleton + single-player core                       | Monorepo; Next.js on Vercel; Worker+DO echo; Supabase project; Pixi highway scrolling a **hand-made chart**, keys, judgement, HUD                                                                                                                               | Delivered          |
| **W2**  | Timing model, calibration, beatmap model, asset kit | The §7.1 formulas and all required timing tests pass; notes sync to audio ±10 ms; calibration works; canonical beatmap + zod; **.osu/.osz importer**; Kenney kit picked and **early style check (§6.5.2)**, atlas build script, `ASSETS.csv` + CI license check | Delivered (2026-10-08) |
| **W3**  | Two tracks: **Track A review-driven hardening** (gate — must land first) + Track B single-player rooms + local library + AI spike | Track A hardening gate green (table below) **AND** Track B: Song/beatmap upload, IndexedDB library, results screen, settings v1, Supabase auth (login/guest); **AI spike:** toy ONNX in a worker, mel parity, speed measured; **`flux-v1` fallback generator** through the shared candidate pipeline | Work landed 2026-10-21 (`web_app` @ `4b70fd6`), 26/26 tasks. **NOT closed**: A1 is operator-gated on hardware, A14's 10-day window runs 2026-10-21 → ~10-31. Carry-over C1–C14 below. |
| **W4**  | Multiplayer core (server-authoritative)             | Rooms with code, clock sync, ready, `client_ready` + `start_at`, **DO judging from `judge_batch` events** (grade/score/combo recomputed), seeds, **FNF two-highway layout** driven by `opp_judge`; tampered client score fields have no effect. **Also inherits the W3 carry-over C1–C14** (12 open, C4/C5 closed, C12 vacuous) — see the re-audited table below. | planned — carried carry-over attached 2026-10-22 |
| **W5**  | Match flow + **frontend design overhaul**           | Turn-based picking, state deadlines, Supabase Storage audio transfer with ack + grace cleanup, reconnect/recovery matrix, BO3/BO5, random final from the pool (≥ 6 songs), round/match results; **plus the W5 frontend design overhaul below (PixiJS + React)**    | planned            |
| **W6**  | Skills & energy                                     | Energy with anti-farming caps, cooldowns, loadout, all attack/buff skills except window collide, cast resolution order, static-equivalent restrictions at every effects setting, **deterministic bot simulation** harness                                       | planned            |
| **W7**  | Editor I                                            | Waveform timeline, snap, tap/hold placement, undo/redo, test play, local save/load                                                                                                                                                                              | planned            |
| **W8**  | Editor II + formats + **AI gate**                   | Multi-BPM, copy/paste/mirror, playback speed, metadata, **StepMania** adapter, `.dbm.json` export; **CRNN goes through the pipeline and the §13.4 tests decide go/no-go**                                                                                       | planned            |
| **W9**  | Server beatmaps + AI hardening                      | DB + RLS, **immutable revisions**, publish/browse/search, "possible match" flow; lane-assignment contract with property-based tests, determinism, speed tuning                                                                                                  | planned            |
| **W10** | Scoreboard + optional integrations                  | Per-revision scoreboard and score submission; then (each cuttable) YouTube plugin (Render, health/fallback UI, curated pool), **Window collide**, **Malody/Quaver** adapters                                                                                    | planned            |
| **W11** | Profile, settings, polish                           | Cosmetics, custom playfield settings, sounds, transitions, **style gate (§6.5.2)**, **photosensitivity notice (§6.6.3)**, full §6 compliance, PWA/offline (§7.6, cuttable)                                                                                      | planned            |
| **W12** | Buffer & ship                                       | Playtests, perf pass, bug bash, docs, production deploy. **No new features**                                                                                                                                                                                    | planned            |

### W3 carry-over — RE-AUDITED 2026-10-22 and carried into W4

**Status: W3 is DONE by operator ruling 2026-10-22 ("consider W3 is done").** The milestone is
declared complete with the items below explicitly carried, not silently dropped. This is a scope
ruling, not a claim that A1/A14 are green — `W3 complete` still formally requires every A-row green,
so the ruling moves the residual risk into W4, where it is tracked below.

W3's **code and tests are complete and merged** (`web_app` @ `4b70fd6`, 26/26 tasks, final review +
fix wave + two scoped re-reviews clean; W4 geometry landed after as `4fc16b7`/`5fc2daa`/`5f12a9e`,
CI contract as `412e2cf`/`37cd1ec`). Every row below was re-verified against the tree and CI on
2026-10-22 — not restated from memory. Four rows changed state:

- **C4 — CLOSED** (production CSP header verified against the live domain).
- **C5 — CLOSED**: CI's `e2e:fixture-decode` step ran green on the Ubuntu runner (`37cd1ec`, run
  `39689605088`), and the committed config declares all three engines (`w3-fixture-decode.config.ts`
  projects: chromium/firefox/webkit), so chromium + firefox + **webkit** all passed the decode
  contract. `.webm`/Opus is no longer provisional.
- **C9 — UNBLOCKED, not done**: this machine has no Python interpreter (`py -3` → "No installed
  Python found"), so the reference still cannot be generated here. The work needs nothing but a
  Python 3 with numpy; it moved from "blocked" to "not yet picked up".
- **C12 — VACUOUS**: the referenced `web_app/game/docs/reviews/2026-10-19-complexity-audit-*.md`
  files **do not exist in the tree and never did in git history**, so the old "carried as triage
  input" next-action had no artifact to point at. Re-derive the findings or drop the row.

Nothing below is a code defect; each is blocked by environment, hardware, deployment, cost, or an
operator action. **W4 inherits all of them.**

| # | Item | Why it cannot be closed here | How to close it |
| - | ---- | ---------------------------- | --------------- |
| C1 | **A1 — D21 timing contract, claim-1 evidence** | Real-browser mapping error measures **8.79 ms alone / 6.57 ms in the full suite** vs the frozen **5 ms** `MAX_MAPPING_ERR_MS`. The COOP/COEP cross-origin-isolation hypothesis was **tested and refuted** (8.06 ms vs 8.79 ms baseline — statistically identical). D21 forbids widening the budget. No code fix identified. **Operator ruling 2026-10-21: this red is EXPECTED.** CI's `e2e` job is not green until an operator runs it on conforming hardware — that is the documented state, not a regression to chase. Reproduced 2026-10-21 on this machine at **12.85 ms** (chromium, `workers=1`), and at **11.58 ms** on CI, so the number is machine-dependent and moves in the 5–13 ms band. | Re-run `e2e/w3-clock-invariant.spec.ts:150` on a machine whose D21 mapping error is ≤ 5 ms. The error tracks **pair age** (~980 ms extrapolation), not timer resolution. |
| C2 | **A14 — Supabase keep-alive, 10-day window** | The `SUPABASE_PROJECT_URL` secret pointed at `supabase.com` (the Studio dashboard) instead of the project API host, so **no request ever reached PostgREST** — every run, old and new, pinged a website. Proven from a run body that came back as the dashboard's own 404 page. **Fixed 2026-10-21**; first successful PostgREST ping recorded. | The ~10-day no-warning window is **running from 2026-10-21, closing ~2026-10-31**. Track:
1. Dispatch `Supabase keep-alive` once more and confirm the step logs `host=<ref>.supabase.co` then `keepalive status=200` / `OK`.
2. Record the dispatch date + window end in `evidence/a14-keepalive.md` (gitignored).
3. Watch for idle-pause warning emails for 10 days. Zero warnings → A14 green. A warning → escalate to the UPSERT mutation ping (D20); a **paid Pro upgrade is NOT a W3 exit path (C2)**. If UPSERT also fails, record A14 INCOMPLETE and carry to W4 — floor completion is unaffected. |
| C3 | **A14 sub-item — migrations are unapplied to any environment** | `web_app/supabase/migrations/20261012_keepalive.sql` and `20261012_auth_profiles_runs.sql` have no recorded apply step on any live project. A migration nobody applied is not a delivered migration. | Paste both into the Supabase dashboard SQL editor (no CLI dependency, $0). Verify `public.keepalive` has 1 row + an RLS SELECT policy, and that `profiles`/`runs` exist with the grants. If PostgREST still 404s afterwards, run `notify pgrst, 'reload schema';`. |
| C4 | **T9 — post-deploy CSP check** | ~~Headless CSP is GREEN locally (D34, zod `jitless`), but the production header had never been inspected.~~ **CLOSED 2026-10-21** — verified against the live production domain: `Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; worker-src 'self' blob:; connect-src 'self'; font-src 'self'`. All §18.2 directives present; `connect-src 'self'` because the build is a GUEST-ONLY build (no Supabase env — see C7/C8). Re-check after the Supabase env vars land: `connect-src` must then carry the project origin, not `'self'`. |
| C5 | **T14 — WebKit decode gate** | **CLOSED 2026-10-22.** The `e2e:fixture-decode` step ran green on the Ubuntu runner (`37cd1ec`, run `39689605088`). The committed config declares all three engines, so the WebKit build on CI hardware has Web Audio + Opus and the decode contract is confirmed there. Playwright's **Windows** WebKit (this machine) still has no Web Audio — that stays a local-environment gap, not a product one. `.webm`/Opus is confirmed, no longer provisional. | None. Re-open only if the CI WebKit build changes. |
| C6 | **T15 — claim-2 ≥100-hit distribution** | Passes 4/4 alone on this machine since the ANGLE launch args landed, but **fails at `workers: 2`** (5.70 ms under contention, P2). | Needs an operator or CI engine run at serial workers. `pnpm e2e:timing` is the dedicated single-worker entry point. |
| C7 | **T23 — RLS evidence** | **Zero executed evidence.** `rls.test.ts` skips with a NOT-a-pass banner; 10 cases unexecuted; no Supabase project available to run them against. **AND the Vercel project has ZERO environment variables** (`vercel env ls` → "No Environment Variables found") and no Supabase connector, so the deployed app is a GUEST-ONLY build: `connect-src 'self'`, no auth, no sync, no runs upload. That is why "no Supabase is linked" on the live site. | Two separate steps. **(a) Deploy config:** add `NEXT_PUBLIC_SUPABASE_URL` = `https://<ref>.supabase.co` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_…` to the Vercel project (Production + Preview + Development). They are PUBLIC, browser-shipped credentials — safe by design here because RLS + the explicit grants in the migration are the real control. **Never a secret key or the legacy `service_role` JWT.** The `connect-src` origin then follows the URL automatically. **(b) Test evidence:** export the same two vars **plus `SUPABASE_TEST=1`** in the shell, then `pnpm test`; record the 10 case results in `evidence/b6-rls.md`. |
| C8 | **T26 — journey 4 (auth)** | Skips unless `SUPABASE_TEST === "1"` **and** both `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set (`e2e/w3-journey-auth.spec.ts:31`). The explicit opt-in exists (ruling R28) so an ordinary configured shell cannot trigger a SIGNUP with the fixed test password. | Same env as C7, then run `e2e/w3-journey-auth.spec.ts`. A skip is NOT a pass. |
| C9 | **T25 — flux-v1 parity row** | `models/spike/baseline_flux.py` is written but **never run** against the fixture, and `baseline_onsets.json` is **not generated**, so the parity row skips with a printed banner (R13). Measured later: the row PASSES once the reference exists, and a plain Python 3.12 with numpy is sufficient — the D17-pinned env is not strictly required. **Re-audited 2026-10-22: still not done — this machine has no Python interpreter** (`py -3` → "No installed Python found!"), and `models/spike/testvectors/` holds the ONNX + mel fixtures but **no `baseline_onsets.json`**. Moved from "blocked" to "not yet picked up": nothing but a Python 3 + numpy is required. | Generate `models/spike/testvectors/baseline_onsets.json` as `{tMs, confidence}[]` over `input.wav` with `baseline_flux.py`, commit it, re-run chartgen tests. |
| C10 | **C9 perf — 4K resolution** | Measured **7.5 fps at 3840×2160** on GPU-less hardware. The 4K row is **unsatisfiable here**, and the operator has NOT authorised a spec amendment. | Needs a machine with a real GPU, or an authorised amendment to the 4K acceptance criterion. Do not widen the gate to green. |
| C11 | **D26 mel-parity number is not reproducible** | Suite measures mean abs error **8.504e-4**; D26 and `task-17-report.md:57` record **8.576e-4**. Not a defect (both under `MEL_TOL` 1e-3) but the frozen number came from a different run. | Either re-freeze D26 against a recorded run, or annotate D26 that the committed-tree value is 8.504e-4. |
| C12 | **`deferred-items.md` §3 — five unverified audit findings** | **VACUOUS as written (re-audited 2026-10-22).** The cited artifacts `web_app/game/docs/reviews/2026-10-19-complexity-audit-{apps,pkgs}.md` **do not exist in the tree and never appeared in git history** (`git log --all -- 'web_app/game/docs/reviews/*'` → empty; the docs tree holds only `WEB-APP-ARCHITECTURE.md`, `pixi-eval.md`, `w3-deferred-items-corrections.md`, `diagrams/`). The findings were said to live in a gitignored review workspace that is now gone, so there is nothing to triage. | Decide: re-run the two complexity audits against current HEAD and file the findings as their own reviewed W4 tasks, or drop the row. Do not carry a citation to a file that does not exist. |
| C13 | **`next.config.ts` vs `auth.ts` configuration asymmetry** | `next.config.ts:16-17` derives the CSP `connect-src` origin from the **URL alone**, while `isSupabaseConfigured()` requires **URL AND key**. A URL-only shell therefore builds a guest-only app whose CSP still carries a project origin. Harmless today (the spec tolerates 1–2 connect tokens) but it is the same URL-vs-URL-AND-key shape fixed twice in review. | Align the two conditions, or document the deliberate difference. Observation, not a defect against the shipped code. |
| C14 | **F2 branch-correct sync notice is untested** | `apps/web/src/app/settings/page.tsx:219-221` renders two distinct strings for `invalid-remote` vs retryable failures, but `settings.test.ts:298` / `auth.test.ts:543` assert presence only — never the wording. | One assertion per branch. Small, and it closes a "cannot fail" gap of the class this week's review targeted. |

**What IS delivered and needs nothing further:** Track A hardening (A2–A13), Track B (upload, IndexedDB
library, results, settings v1, Supabase auth code + RLS migration), the AI spike with recorded numbers,
`flux-v1` through the shared candidate pipeline, the §7 journeys 1–3 in a real browser, and the W3
final review + fix wave + two scoped re-reviews (all findings addressed). Gates on the merged tree:
`pnpm -r typecheck` 0, `pnpm -r test` **573 passed / 7 skipped**, `check-assets` 1741 OK,
`playwright --list` 68 tests / 23 files.

### W3 Track A — review-driven hardening (external reviews, 2026-10-11)

Digest source: `game/docs/WEB-APP-ARCHITECTURE.md` §18 (integrated architecture-review + code-review verdicts at HEAD `3227b32`). All rows open. Track A is the **gate for Track B**: no Track B feature work until this table is green. Product-level sequencing ruling: Track A first; **Track B's first item is audio persistence** — imported song audio stored via an explicit asset lifecycle (IndexedDB, distinct chart/audio hashes) — because the game is not a real song-playing rhythm game until it lands.

| # | Hardening item | Acceptance criterion (gate) | Why (§18 ref) |
| - | -------------- | --------------------------- | ------------- |
| A1 | Define the render/input/audio timing contract (chart time = scheduled-audio vs audible-output domain) | Contract written in `time-math.ts`/`clock-pair.ts` comments; render and input map onto one reference (or validated compensation); unit tests cover **both** clock-pair sources under simulated output delay | 18.1(c), CR table |
| A2 | Fix calibration fallback (`outputLatency*1000` → contract-implied value, typically 0) | Fallback value matches A1's contract; regression matrix green: saved/missing/corrupt calibration × both pair sources × ± offsets × pause/resume | 18.1(a), 18.3 |
| A3 | Eliminate per-frame snapshot copying **and** the O(notes×targets) `syncStates` scan (two separate fixes) | Incremental note/target state; emitted snapshot is compact (chartTime, combo, score, judgement flash — no full per-note array); renderer consumes compact state, HUD gets summary + events; both fixes independently tested | 18.1(b), CR table |
| A4 | Tighten production CSP | Dev/prod split or nonce-based `script-src`; add `object-src 'none'`, `base-uri`, `form-action`, `frame-ancestors`; CSP-violation e2e against the **production** build | 18.2 |
| A5 | Multi-browser timing e2e | Firefox + WebKit installed and run in CI alongside chromium; timing-**distribution** assertions (not single hits) | 18.2 (P1.11) |
| A6 | Full-frame perf gate | Gate on frame-interval percentiles (p95 ≤ 16.7 ms), not render-duration alone; report allocation/memory; measurements on a production build with a large chart | CR table (render-only gate) |
| A7 | WebGL context-loss handling | `webglcontextlost` pauses safely, `webglcontextrestored` rebuilds GL resources; `WEBGL_lose_context` e2e | CR table (absent handling) |
| A8 | Gate hardening | Licence check **fails** on missing asset roots (no vacuous `walk()`); per-package test-discovery policy replaces the global `passWithNoTests: true`; import warns/rejects out-of-range coordinates and non-finite/zero beat lengths (no silent clamps, no meter coercion) | CR table (3 P1s) |
| A9 | Failure/recovery affordances | Atlas fetch timeout + permanent fallback; completed-run screen distinct from pause (may share Track B results screen); `startError` surfaced **and** tested; calibrate save failure surfaced to the user | CR table (parked minors) |

### W5 frontend design overhaul (PixiJS + React)

Full frontend overhaul, scheduled in W5 (after W3/W4 mechanics freeze, with a one-week buffer before the W7 editor) per **D18** (PixiJS verdict: adopt pre-W7) and the W2 design-review findings. Two workstreams:

**1. Renderer: WebGL2 → PixiJS v8 (D18, ~1–2 days port + stabilization)**
- Port `renderer-webgl.ts` (code-drawn quads) to a Pixi scene graph: `noteY()` math unchanged; lanes/receptors/notes become sprites/Graphics; atlas frames (`ui/button_rectangle_flat`, `slide_horizontal_grey_section_wide`) become `Sprite`s with 9-slice (`NineSliceSprite`) instead of the custom `nineSliceRect` path.
- Filters per the D18 checklist: `AdvancedBloomFilter`, `RGBSplitFilter`, `BlurFilter`, `ColorMatrixFilter` (invert), noise/fog (custom or noise sprite), scanline = one custom GLSL (≤ 2 allowed by D18).
- The scene graph is also the enabler for the **W7 editor** (display-tree tooling) — migration MUST complete before W7 starts.
- Acceptance: `[perf]` p95 ≤ 16.7 ms on the W1 benchmark (same gate as today); all unit + e2e green; D18 records the migration landing; spike-pin hygiene (exact pins, DECISIONS entry).

**2. React UI: distinctive design pass (anti-generic, §6 compliant)**
- Run the `frontend-design` skill (Anthropic official — deliberate aesthetic direction, bans AI-slop defaults) + `design-consultation` to define the token system: typography pair, palette, motion intent — coherent with §6 "clean minimal" and the T23 style gate, but with a real visual identity (not template defaults).
- Fix the W2 design-review findings as part of the overhaul (inputs, not new scope):
  - **F-06** shared route shell: consistent heading scale, vertical centering, one Back component, styled file input on `/import`.
  - **F-04** pause affordance: Esc binding + visible pause control (blur-only pause is undiscoverable).
  - **F-05** song-end: results/summary screen (also W3's "results screen" — land one implementation).
  - **M-01** favicon · **M-03** `inert`/`role="dialog"` on overlays · **M-07** consistent overlay treatment (opaque vs HUD-behind) · **M-04** lane dividers / key indicators near the play field.
- Route-level polish: HUD anchoring, focus states, hover states, empty/error states per the design-review report (`design-uiux-review.md` evidence pack).
- Acceptance: design + responsive review re-run returns 0 Critical / 0 Important; viewport matrix (2560→800) stays clean; gate chain (typecheck, unit, e2e, atlas, license) green.

**Ordering:** port the renderer first (day 1–2), then the React pass on top of the stable scene graph; keep the perf gate running between the two. If behind, the React pass degrades to F-04/F-06/M-03 fixes + tokens (identity work slides to W6), but the PixiJS port never slides past W5.

> **Note:** the PixiJS migration (D18) remains scheduled pre-W7 and is **not** a performance fix — the recorded benchmark had p95 identical (16.70 ms both); it rides its own rationale (effects coverage + W7 editor tooling). Do not present it as closing the W3 perf gate (A6).

### Scope-cut order (cut top → bottom if behind)

1. PWA/offline install (§7.6), then Malody + Quaver adapters.
2. Window collide real-popup version (keep in-page fallback only).
3. Editor "Later" items; playback-speed options beyond 1×.
4. Fog, Speed wobble skills.
5. Cosmetic variety (keep 1 skin/theme + avatar).
6. YouTube plugin (keep upload path).
7. BO5 → BO3 only. **Never cut:** the timing model and calibration, server-authoritative judging, shared-beatmap sync, `client_ready` start synchronization, fairness rules and the accessibility invariant, immutable revisions, the FNF two-highway layout, beatmap-only server storage, and **AI convert** (the CRNN if it passes the W8 gate, otherwise the `flux-v1` fallback), because multiplayer needs a playable beatmap for any uploaded song.

### W4 deferred to W5 — 2026-11-04 (from final whole-branch review + T16 redo)

W4 delivered and merged `web_app` @ `d752c45`. The items below are deferred to W5 — each
was reviewed and judged non-blocking for W4 exit. Three groups:

**DO / protocol (load-bearing — fix early in W5):**
- `reconcile.ts snapshotOf()` — fixed in `8b927db` (was Critical: missing `selectedContentHash`
  caused the client's `strictObject` to reject every reconcile-path `state` frame). Verify green
  on merge.
- `FATAL_ERROR_CODES` (`room_full`, `hash_mismatch`) declared fatal in `protocol.ts` but the
  client never consults the set — a refused third player or hash-mismatched socket closes with
  no visible UI error and no terminal state. Wire `onError` to the set, surface a terminal message.
- Extract the 8-pong constant: hardcoded in `connection.ts:464`, `connection.ts:699`,
  `w4-clock.spec.ts:116,120` — coupled; editing one without the others stalls `finishSync`.
  Promote to a shared export.

**Client / UX (W5 design-overhaul scope):**
- Late-start UI surface: `play/page.tsx` Stage 3D guard is log-only (`console.info` under
  `NEXT_PUBLIC_E2E`). When `serverNow - startAt > 5000 ms` the front-replay clamp silently
  starts from t=0 and early targets sweep-miss. Add a visible "start missed" state that
  disables input.
- `handoffConn` module-level slot holds exactly one `RoomConnection`. A second different room
  code in the same tab silently builds a fresh connection and `releaseRoomConnection()` can
  close the wrong socket. Latent today (no two-room UI); document the assumption or guard it.
- `w4-helpers.ts:394-449` `clickReadyUntilSlotReady` is dead code — the live path uses
  `settle()` + `readyClicked[]`. Remove or use.
- `room/page.tsx:298-299` Ready-mismatch path returns without calling `ctx.close()` —
  accumulates `AudioContext` leaks on repeated Ready clicks.
- `w4-bot.spec.ts` PASS-regex is redundant with the exit-code gate and can mask a crash
  after an intermediate "PASS" log line. Drop the regex, keep the exit-code check.

**Hygiene (no urgency):**
- `w4-helpers-diag.log` and `w4-round-diag.log` committed in `a3f70d6` — add to `.gitignore`
  or remove.
- `accuracy: 0` hardcoded in `reconcile.ts:522` and `room-do.ts:1146` — T10's comment says
  accuracy is derived from committed aggregates but the literal is still 0.
- `MISS_FLASH_MS`/`FLASH_MISS_MS` restated in `renderer-webgl.ts:76` and `opp-flash.ts:34` —
  drift risk.
- `tools/w4-bots` was missing from `pnpm-workspace.yaml` — fixed in `a268740`.

**Still-failing test — w4-round jank:**
- `w4-round.spec.ts` FAILS on this dev box (software WebGL, p95 frame ~150 ms, p99 ~517 ms):
  the 8-ping clock-sync round lands ~35 s after `start_at` fires, so the HOLD `judge_ack`
  poll times out at the spec's 600 s global. This is the §5.3 environment ceiling, not a
  protocol defect. `w4-bot` (headless, no audio clock) is the DO-correctness gate and passes
  in 11.9 s. `w4-round` is the hardware-PC smoke test — run on the designated test PC
  (DECISIONS D8), not this dev box. D41 records the deferral. **W5 action: run `w4-round`
  on a hardware-qualified PC; do not widen the spec's timeouts to mask the jank.**

## 18. Settings

| Group                                                                     | Options                                                                                                                                                                           |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audio                                                                     | master/music/SFX volumes, hit-sound on/off, **audio offset (note delay, ms)** with calibration, offset test screen                                                                |
| Gameplay                                                                  | scroll speed (with preview), **downscroll/upscroll**, key binds (4 lanes + 3 skill keys), hit-line position, judgement display on/off, early/late indicator                       |
| **Custom playfield**                                                      | highway width, lane width, playfield X position, lane cover (0–50%), background dim, note size, colored/mono lane separators, hide UI elements individually                       |
| Visual                                                                    | **cosmetic** effects intensity Off/Low/Full, reduce motion (cosmetic only; gameplay restrictions are never removed, §8.5), bloom on/off, FPS cap, opponent-highway particle level |
| Profile                                                                   | link to §16                                                                                                                                                                       |
| Persist locally (localStorage) and to `profiles.settings` when logged in. |                                                                                                                                                                                   |

## 19. Testing & verification (agent must do these)

- **Unit (Vitest):** `grade()` windows, scoring math, energy gain/spend and anti-farming caps, cooldown/immunity/overlap rules, cast resolution order (including same-tick ties, Shield and Cleanse cases), beatmap zod, protocol schemas, editor command stack, **format round-trips**.
- **Timing (§7.1):** zero/positive/negative calibration, high/low output latency, chart offset ±, pause/resume, tab suspension, multiplayer start synchronization; **`AudioContext` suspended for 1 s, 5 s, and 20 s, then resumed**: audio and playfield must realign with `serverSongMs` within 100 ms; browser refresh at 30 s and at 6 min (fresh URL, correct resume position); injected clock drift of 100 ms (no action) and 400 ms (one resync).
- **Server authority:** a client that sends tampered score/combo/energy fields gets the same result as an honest one (fields are ignored); hold `head`/`tail` events are distinct; a final `judge_batch` arriving after `round_done` is still counted inside the tail window; a slow client delays `start_at` until `client_ready`; every state deadline fires its timeout action; reconnect restores state from DO SQLite without requiring replay of a per-note event log; compact target-state checkpoints are sufficient.
- **Accessibility invariant:** at Off, Reduce motion, Low, and Full, each attack imposes the same obstruction or displacement magnitude (compare obstruction masks and highway offsets in screenshots), including Shake and Collide; the performance guard never weakens a restriction; cosmetic-only skills applies to both players.
- **E2E (Playwright, 2 contexts):** create → join → ready → play → results; BO3 progression; skill cast validated by the server; disconnect/reconnect and browser refresh mid-round; YouTube plugin down → graceful fallback.
- **Balance (deterministic bots):** PerfectBot, GoodBot, HumanLikeBot, EarlyBot, LateBot, RandomBot, MissFarmBot, AggressiveSkillBot play thousands of seeded rounds; report win rates, energy, skill frequency, and score distributions. Pass: MissFarmBot does not out-score or out-win HumanLikeBot.
- **Visual check:** after each milestone take Playwright screenshots (lobby, pick, gameplay idle, each skill, results, editor, scoreboard) to `e2e/screenshots/` and compare against §6.
- **Perf:** 3-min song, two highways, full effects; report **p95 frame time** (target ≤ 16.7 ms).
- **Latency:** manual slow-mo recording test in W2 and W11.
- **Security:** RLS tests (a user can't edit another user's beatmap/scores; revisions are insert-only), zod validation on every WS message, rate limits, profile data comes only from the verified user id.
- **Revisions:** editing after publish creates revision n+1; scores always reference the revision played; canonicalization golden tests verify exact canonical JSON and SHA-256 hash; client `client_ready` hash matches the authoritative revision.
- **Pool:** every bundled pool entry resolves to an authoritative canonical beatmap whose content hash matches the build manifest; the DO can validate random-final picks without trusting the browser.
- **Transport:** gzip+base64 beatmap payloads round-trip to the exact canonical JSON and reject oversized, malformed, or hash-mismatched payloads.
- **AI convert:** each generator's §13.4 suite runs in Vitest (CRNN: mel, logits, peak-pick, quality, determinism, with fixtures in `models/testvectors/`; `flux-v1`: playability, lane/hold validity, density, determinism); the shared lane/density/validation tests run on both.
- **Visibility/audio:** hide the tab mid-round in solo (auto-pause) and in multiplayer (misses counted, banner on return, 20 s forfeit); suspended `AudioContext` resumes after a gesture; startup bundle ≤ 2 MB compressed enforced in CI.
- **Storage:** signed-URL expiry, oversize/MIME rejection, delete after ack + grace (and by alarm without acks), nightly sweep leaves no object older than 24 h, capacity-screen path when storage errors.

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

## 21. Open decisions (defaults apply unless the human overrides)

| #   | Question                                  | Default                                                                                                                                                                     |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Game name                                 | `duelbeat` until the developer sets `GAME_NAME` in `shared/config.ts`                                                                                                       |
| Q2  | Energy numbers/skill costs                | Values in §8; tune after playtests (including the anti-farming caps)                                                                                                        |
| Q3  | Chart-marked "special notes" from v1 plan | **Dropped**; skills replace them                                                                                                                                            |
| Q4  | Skill loadout timing                      | Locked per match; swappable between rounds                                                                                                                                  |
| Q5  | Your highway side                         | Right (FNF player side); opponent left                                                                                                                                      |
| Q6  | Guests                                    | May play solo and multiplayer; no saving/scores                                                                                                                             |
| Q7  | Multiplayer scores on leaderboards        | Excluded                                                                                                                                                                    |
| Q8  | Random final pool                         | Bundled royalty-free + curated YT IDs when plugin healthy; minimum 6 bundled songs, target 8                                                                                |
| Q9  | Bundled tracks/licensing                  | Only CC0 or explicit-permission tracks; ship `LICENSES.md`                                                                                                                  |
| Q10 | Stand-in chart generator before AI        | `flux-v1` spectral-flux fallback through the same candidate pipeline; the CRNN becomes default only after the W8 gate (§13)                                                 |
| Q11 | Sound design                              | CC0 or procedural WebAudio sounds                                                                                                                                           |
| Q12 | Commercial plans                          | None (keeps Vercel Hobby valid)                                                                                                                                             |
| Q13 | Difficulty display                        | Auto-computed NPS + note count; no star rating in v1                                                                                                                        |
| Q14 | Supabase keep-alive                       | GitHub Actions cron every 3 days                                                                                                                                            |
| Q15 | Beatmap visibility                        | Public by default; `unlisted` and `deleted` options; reports hide pending review                                                                                            |
| Q16 | Temp audio backend                        | Supabase Storage bucket behind `AudioStore` (R2 needs a payment card)                                                                                                       |
| Q17 | WebRTC P2P audio transfer                 | Stretch only, after core features are stable                                                                                                                                |
| Q18 | Audio caps                                | ≤10 MB and ≤6 min per song                                                                                                                                                  |
| Q19 | Render engine                             | **PixiJS v8** (Phaser 4 was considered: it is only \~5 months old, and this game bypasses most of its built-ins: audio manager, scenes, physics). Do not switch mid-project |
| Q20 | Visual asset kit                          | Kenney UI Pack + Particle Pack + Pattern Pack 2 (CC0), 9-sliced notes, drawn lanes (§6.5)                                                                                   |
| Q21 | Logo                                      | Developer generates an SVG wordmark; placeholder text logo until then                                                                                                       |
| Q22 | Animation libraries                       | `motion` for UI; song-time functions for gameplay; no GSAP (§6.6)                                                                                                           |
| Q23 | Burst-frame sheets                        | 2–3 CC0 sheets max; skip if the style gate fails                                                                                                                            |
| Q24 | Beat tracker                              | Essentia.js rhythm extraction; constant 120 BPM + "Timing unverified" banner if confidence is low                                                                           |
| Q25 | WebGPU inference                          | Off by default; enable only after the §13.4 parity test passes                                                                                                              |
| Q26 | Secondary-note tier                       | Primary only until the AI plan ships Stage 5; then host-set Normal/Hard density, same for both players                                                                      |
| Q27 | Chord cap                                 | 2 notes per chord by default                                                                                                                                                |
| Q28 | Cosmetic-only skills                      | Off by default; a host room rule, identical for both players (§8.5)                                                                                                         |
| Q29 | Energy anti-farming caps                  | ≤20 damage-derived energy per rolling 10 s and ≤80 per round; tune with bot simulations                                                                                     |
| Q30 | Cast tie-break                            | Server receive order, then caster slot, then cast `seq`                                                                                                                     |
| Q31 | Beatmap versions                          | Immutable revisions; scores reference a revision                                                                                                                            |
| Q32 | yt-dlp policy                             | Pin everything; no auto-update; deliberate upgrades with a health check                                                                                                     |
| Q33 | Beatmap size constants                    | `MAX_BEATMAP_JSON_BYTES` 500 KB, `MAX_BEATMAP_GZIP_BYTES` 200 KB (§14.1)                                                                                                    |

## 22. Definition of done (v1)

- [ ] Full BO3 between two machines with skills, no desync/crash.
- [ ] Single-player rooms, coded multiplayer rooms, song pick with all four tabs (YouTube degrades gracefully).
- [ ] AI convert (the CRNN if it passed the W8 gate, otherwise `flux-v1`) produces a playable 4K chart for a 3-min song in < 40 s on a mid-range laptop, and the shipped default generator passes its own §13.4 suite (CRNN or `flux-v1`).
- [ ] Editor can create, modify, test-play, and save a full map; supports import/export for at least osu!mania + StepMania (+ Malody/Quaver if not cut).
- [ ] Server persistent app data is limited to beatmaps/revisions, metadata, scores, profiles, reports, temporary room state/event logs/checkpoints, and temporary-audio references; user-provided audio bytes never persist.
- [ ] Per-beatmap-revision scoreboard works with auth and server-side validation (format validation, not cheat-resistant). Published beatmaps are immutable revisions.
- [ ] Server-authoritative judging: tampered client score/energy fields have no effect; round close, readiness (`client_ready`), deadlines, and reconnect behave as in §9.2.
- [ ] The accessibility invariant test passes: the same gameplay restriction at every effects setting, including localized-vs-full-screen flash semantics.
- [ ] Look matches §6; effects intensity and reduce-motion work.
- [ ] p95 frame time ≤ 16.7 ms over a 3-minute round with two highways and full effects on a mid-range laptop.
- [ ] Deployed: Vercel (web), Cloudflare (realtime), Supabase (DB, auth, temp audio bucket), optional Render plugin. README setup in < 15 commands.
- [ ] Runs on free tiers only.
- [ ] Every shipped asset is in `ASSETS.csv` with an allowed license; CI check passes; Credits screen shows all CC BY attributions.
- [ ] No large-area/full-screen effect flashes more than 3×/s; local hit feedback remains spatially localized; photosensitivity notice and Reduce motion work.

## 23. Glossary

**4K:** 4 lanes. **BO3/BO5:** best of 3/5. **DO:** Cloudflare Durable Object. **Beatmap/chart:** JSON list of timed notes. **songKey:** stable ID linking beatmaps to a song without storing the audio. **Telegraph:** advance warning before an effect. **NPS:** notes per second. **FNF:** Friday Night Funkin'. **Revision:** an immutable published version of a beatmap; scores reference revisions. **Authoritative state:** game state owned by the Durable Object; clients only predict it. **BeatmapCandidate:** a generated or imported beatmap before normalization, validation, and publishing.