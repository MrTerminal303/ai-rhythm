# ARCHIVE.md — moved text (PLAN-4week A1/A2, 2026-11-24)

All moved text preserved here; live PLAN.md no longer carries it. Git keeps history.


---

## 10.1–10.4 YouTube plugin (moved from PLAN.md §10, V1.1)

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


---

## 13.1–13.3 CRNN/ONNX model contract + pipeline (moved from PLAN.md §13, V1.1)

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


---

## 14–16. Server DB / scoreboard / profile (moved from PLAN.md, V1.1)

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
