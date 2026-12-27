# duelbeat — game monorepo

## Setup
Run from the workspace root (`web_app/game`):

```sh
corepack enable
corepack prepare pnpm@12.8.1 --activate
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm -r test
pnpm --filter @airhythm/web dev      # http://localhost:3000
```

Start the Worker in a second terminal with `pnpm --filter @airhythm/worker dev`. See `DEPLOYMENT.md` for local variables, release steps and production smoke checks.

## Deploy
See [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the full release runbook, environment variables, Supabase Storage migration, smoke checks and rollback notes. The repository currently documents a **manual** release process; no GitHub Actions workflow is included in this archive.

Deploy Worker after configuring its production variables/secrets:

```sh
pnpm --filter @airhythm/worker run deploy
```

Run the production-safe smoke check (health + Durable Object SQLite). In PowerShell:

```powershell
$env:WORKER_URL="https://airhythm-worker.trung-nt235444.workers.dev"
$env:APP_ORIGIN="https://your-confirmed-production-frontend.example"
node scripts/smoke.mjs
```

`APP_ORIGIN` is optional and enables checks that legacy `/echo` and counter `/ws` diagnostics still return 404. Do **not** set `ENABLE_SMOKE_ROUTES=true` in production.

## Vercel (web production)
- Project Root Directory: `apps/web` (relative to repository root `web_app/game`); enable including workspace files outside the Root Directory if the project settings expose this option.
- Install Command: `pnpm install --frozen-lockfile`
- Build Command: `cd ../.. && pnpm --filter @airhythm/web build`
- Build environment: set `NEXT_PUBLIC_WORKER_ORIGIN` to the bare HTTPS Worker origin before build; optional Supabase Auth variables must be configured as a pair. Never put secrets in `NEXT_PUBLIC_*`.
- Deploy: from the workspace root run `./apps/web/node_modules/.bin/vercel --prod` (pinned CLI 62.2.0; direct binary preserves workspace-root cwd).
- README deployment reference (not a live-status assertion): https://dualbeat-trungfa30-gmailcoms-projects.vercel.app

## Development
Run everything from `web_app/game/`.

Gate chain (plan T24 order):

```sh
pnpm -r typecheck && pnpm -r test && pnpm --filter @airhythm/web build && pnpm --filter @airhythm/web exec playwright test && pnpm build:atlas && pnpm check:assets
```

Routes: `/` (home), `/play` (gameplay), `/room` (1v1 lobby), `/import` (chart import), `/library` (local chart/audio library), `/editor` (chart editor), `/ensomi` (AI chart generation), `/calibrate` (input/audio calibration), `/settings` (local settings), and `/auth` (optional Supabase sign-in). `/select` is a redirect route. `/spike` and `/spike-probe` are development/probe routes, not core user journeys.

Click-track audio fixture is gitignored — regenerate with `pnpm --filter @airhythm/web gen:audio` (the Playwright global setup also regenerates it automatically when missing).
The web `prebuild` also materializes ignored production assets: ONNX Runtime WASM, Ensomi runtime/resampler files, the click-track WAV, and the `/spike/long.webm` benchmark copy. Run the web build before `pnpm check:assets`; checking assets before prebuild will report these intentionally generated files as absent.

`--webpack` remains required (see D15) until import specifiers are rewritten.


## Automated two-player browser bot test (W8)

The `e2e:bots` script runs a real multiplayer match with **two independent Playwright browser contexts**. Each bot sends normal browser keyboard events (`keydown`/`keyup` for D/F/J/K), scheduled against that page's live `__w2.chartTimeMs()` audio clock. The test does not inject judgement frames or bypass the Worker. It verifies both clients' server `judge_ack` results, cross-client `opp_judge` events, and matching final `round_result` scores.

The Worker must be running separately because the Playwright config starts the built Next.js web application but does not start Cloudflare Wrangler.

### Windows PowerShell

Run these commands from `web_app/game/` in separate terminals.

**Terminal 1 — configure and start the local Worker:**

```powershell
Copy-Item apps/worker/.dev.vars.example apps/worker/.dev.vars
pnpm --filter @airhythm/worker dev -- --port 8788
```

The example allowlists `http://localhost:3000`. `.dev.vars` is local-only and ignored by Git. Do not add production secrets to the example file.

**Terminal 2 — build the Worker-enabled web app and run the two-bot test:**

```powershell
$env:NEXT_PUBLIC_WORKER_ORIGIN = "http://localhost:8788"
pnpm --filter @airhythm/web e2e:bots
```

The Playwright `webServer` builds and starts the app on `http://localhost:3000`; `NEXT_PUBLIC_WORKER_ORIGIN` must be set before the command because Next.js inlines it during the build and uses it to construct the Content Security Policy. The test normally takes about the chart duration (approximately 30 seconds) plus build/start and room setup time.

### Linux / macOS shell

```sh
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
pnpm --filter @airhythm/worker dev -- --port 8788
```

In another terminal:

```sh
NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8788 pnpm --filter @airhythm/web e2e:bots
```

Requirements: Node.js 22+, the pinned pnpm version, workspace dependencies installed, Playwright's Chromium browser installed, and a machine/browser environment capable of initializing WebGL2. This test is intentionally skipped when `NEXT_PUBLIC_WORKER_ORIGIN` is unset; a skipped test is not a pass. See `e2e/w8-two-bots.spec.ts` and `e2e/browser-bot.ts` for the scenario and driver.


## Mobile playable UI

The phone layout preserves the Duelbeat visual system while reflowing the menu, library, room lobby and gameplay for touch. Solo and multiplayer gameplay use four touch/hold pads connected to the same `GameEngine` input path and audio/chart clock as keyboard play. Mobile note streams, receptors and hit lines share one responsive lane-geometry calculation; the two-player layout uses the corresponding shared pane geometry. The mobile-specific UI/E2E coverage and physical-device release checklist are documented in `docs/MOBILE_PLAYABLE_UI.md`.

Run the mobile browser suite with `pnpm --filter @airhythm/web e2e:mobile` after installing the workspace dependencies and ensuring the required Worker service is available. Test source is not a substitute for a successful runtime run or iOS/Android device validation.
