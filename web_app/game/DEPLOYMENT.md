# AIRhythm deployment and release runbook

This guide describes the deployment shape currently represented by this repository. It does not assert that a production deployment is live. Confirm the Cloudflare, Vercel and Supabase project settings in the team's own accounts before using the URLs or commands below.

## 1. Topology

- **Web:** Next.js app in `apps/web`, deployed through Vercel.
- **Realtime/API:** Cloudflare Worker in `apps/worker`, deployed with Wrangler.
- **Room and replay state:** Cloudflare Durable Objects (`RoomDO`, `NonceDO`) with SQLite-backed storage.
- **Temporary audio:** private Supabase Storage bucket `temp-audio`; the Worker uses a server-side Storage secret to manage/verify objects, while the browser transfers bytes using signed URLs.
- **Optional account data:** Supabase Auth/Postgres. Leave these browser variables unset for guest-only operation.

The browser talks directly to the Worker for HTTP API and WebSocket. Do not configure Vercel as a reverse proxy for the Worker unless the application protocol and CSP/CORS settings are deliberately redesigned.

## 2. Prepare local dependencies

From the workspace root (`web_app/game`):

```sh
corepack enable
corepack prepare pnpm@12.8.1 --activate
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm -r test
pnpm --filter @airhythm/web build
```

For the complete browser gate, install the Playwright Chromium binary and run the E2E commands documented in `README.md`. These commands are release gates to run; the presence of scripts does not imply a past successful run.

## 3. Configure Supabase Storage

1. Open the intended Supabase project (prefer a dedicated test project before production).
2. Confirm the `temp-audio` bucket exists. The migration deliberately fails if it does not find exactly one bucket row.
3. Apply `../supabase/migrations/20261222_temp_audio_bucket_limits.sql` with a project-owner SQL session.
4. Verify:

```sql
select id, public, file_size_limit
from storage.buckets
where id = 'temp-audio';
```

Expected: one row, `public = false`, `file_size_limit = 10485760`.

5. Separately inspect `storage.objects` RLS policies for every policy that could match `temp-audio`. The migration changes only `storage.buckets.public` and `file_size_limit`; it does not create, remove, or inspect object policies. Record the policy inventory and verify that no `anon`/`public` policy grants direct read or write access to `temp-audio`.
6. Test an accepted signed upload below the limit and a rejected upload above the limit in a dedicated test project. Do not infer that the migration ran just because the SQL file exists in Git. Never send an oversized test object to the production bucket.
7. Record the project/environment, exact bucket query result, policy inventory, and negative-upload result. The approved expected state and signed-URL rules are normative in `SECURITY_OPERATIONS.md`.

## 4. Configure and deploy the Worker

Before deploying, set these values in the target Cloudflare Worker environment:

| Name | Type | Rule |
|---|---|---|
| `ALLOWED_ORIGINS` | Plain variable | Exact frontend origin(s), e.g. `https://your-verified-web-domain`; no wildcard/path/trailing slash. |
| `HMAC_MASTER_SECRET` | Secret | Generate a high-entropy secret; never commit or log it. |
| `SUPABASE_STORAGE_SECRET` | Secret | Supabase server-side Storage secret; never expose to the browser. |
| `SUPABASE_STORAGE_BASE` | Optional variable | Only override the source default for a deliberate project/test endpoint. |

`SUPABASE_BUCKET` is currently fixed to `temp-audio` in Worker source. Do not set `ENABLE_SMOKE_ROUTES=true` in production. The `.dev.vars.example` values are only a local template.

Before deployment, complete the account-level gates in `SECURITY_OPERATIONS.md`:

- Confirm the target Cloudflare plan supports the required independent room-creation and WebSocket-handshake rate-limit rules. Approve the thresholds and burst/mitigation periods before testing; do not substitute one shared rule for two independent endpoint limits.
- Configure an active edge action for excess requests. `log` is observation only and is not an enforcement result. For WebSocket handshakes, use `block` unless an alternative is proven compatible with the actual HTTP 101 upgrade flow.
- Inventory the Worker public URL surfaces (production route/custom domain, workers.dev, workers.dev Preview, Version URLs, custom-domain Preview and unique Deployment URLs). `workers_dev = false` and `preview_urls = false` are explicit repository settings, but they do not prove that every account-level alias is disabled or protected. The current `wrangler.toml` has no custom-domain `[[routes]]` entry.
- Keep every unused alternate endpoint disabled, or protected by Cloudflare Access and equivalent rate-limit coverage; record each enabled alias and test direct-access bypass.

Then inspect the configured service/DO bindings with a dry run, and deploy only after the storage and edge-security prerequisites are satisfied:

```sh
pnpm --filter @airhythm/worker exec wrangler deploy --dry-run
pnpm --filter @airhythm/worker run deploy
```

The Worker config declares DO migrations (`v1` CounterDO, `v2` RoomDO, `v3` NonceDO), a `SELF` Service Binding, and cron `43 3 * * *` UTC. The `SELF` binding is explicitly documented in `wrangler.toml` as requiring validation in the actual Cloudflare topology. Run the audio lifecycle test/smoke in a controlled deployment before relying on this path.

After deployment, run the Worker health smoke:

```sh
WORKER_URL=https://your-worker.workers.dev node scripts/smoke.mjs
```

Optional diagnostics-off checks (use the exact production frontend origin):

```sh
WORKER_URL=https://your-worker.workers.dev \
APP_ORIGIN=https://your-verified-web-domain \
node scripts/smoke.mjs
```

The script checks `/health`, `/health?db=1`, and—when `APP_ORIGIN` is set—that `/echo` and `/ws` return 404. It intentionally does not turn on legacy endpoints or create a persistent room as part of a generic health check. **It is not the required live pool-BO3 game smoke.** The operator must separately open two independent browser contexts, create/join a room, complete the pool-BO3 flow, and record the real WebSocket, readiness, judgement and result evidence required by W9 T51.

## 5. Configure and deploy the web app on Vercel

Project settings represented in `README.md`:

- Root Directory: `apps/web`.
- Install Command: `pnpm install --frozen-lockfile`.
- Build Command: `cd ../.. && pnpm --filter @airhythm/web build`.
- Ensure workspace files outside the app root are included in the build context.

Set build-time environment variables in the Vercel project:

| Name | Required | Meaning |
|---|---|---|
| `NEXT_PUBLIC_WORKER_ORIGIN` | Yes for multiplayer | Bare HTTPS Worker origin; this value becomes browser-visible and is inlined at build. |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional; pair with publishable key | Enables optional Supabase client integration. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Optional; pair with URL | Public browser key only; never use service-role/secret key here. |

Do not put `HMAC_MASTER_SECRET`, `SUPABASE_STORAGE_SECRET`, service-role keys, or any private key in Vercel `NEXT_PUBLIC_*` variables. After changing a `NEXT_PUBLIC_*` variable, rebuild/redeploy the web app; a runtime dashboard change alone does not rewrite an existing browser bundle.

From the workspace root, the README documents the pinned Vercel CLI invocation:

```sh
./apps/web/node_modules/.bin/vercel --prod
```

Use `vercel login` and link the intended Vercel project before production deployment. Confirm the final production domain from the Vercel project dashboard; do not assume a deployment-specific URL is a stable alias.

## 6. Post-deploy acceptance

A successful `/health` response only proves the Worker responded. A successful `/health?db=1` probes the CounterDO SQLite database; it does not prove RoomDO, NonceDO, Storage, or the WebSocket game path is healthy.

Before marking a release accepted:

1. Open the web URL from an incognito window and a network outside the development machine; confirm HTTPS.
2. Check browser console/network for CSP and CORS errors.
3. Run the smoke script above.
4. Open two independent browser contexts, create/join a room, ready both players, complete a short round, and compare server ACK/opponent/result frames.
5. Test the mobile layout and touch scoring on a real iOS/Android device; viewport emulation alone is not device acceptance.
6. Confirm the deployed web response headers (CSP, HSTS, Permissions-Policy, COOP, COEP, X-Frame-Options, Referrer-Policy and nosniff).
7. Verify edge-rate-limit behavior for `POST /room` and the initial `GET /room/{code}/ws` handshake, including the chosen excess action, client-IP-unavailable behavior and bypass attempts against every enabled hostname/alias. A rate-limit result is abuse mitigation, not a globally exact quota.
8. If audio is enabled, run upload → verify → download → cleanup in the dedicated test project and confirm the live bucket cap, private visibility and `storage.objects` policy inventory.
9. Complete the live two-client pool-BO3 room smoke. The generic `/health` smoke is not a substitute.
10. Save the deployment URL, deployed Worker/Vercel identifiers, exact commit SHA, UTC timestamp, test outputs and screenshots with secrets/room tokens/signed URLs redacted.

## 7. Rollback and recovery

- **Vercel:** promote/restore the last known-good deployment through the project's deployment history. Record the deployment ID and source commit.
- **Cloudflare Worker:** use the Worker deployment/version history in the account to roll back to a known-good version, or the matching Wrangler rollback workflow supported by the installed CLI. Save the version/deployment ID before each release.
- **Durable Object state:** rolling back Worker code does not reverse SQLite data changes or DO class migrations. Do not delete namespaces to recover. For incompatible state changes, use a forward migration/fix or a separately reviewed recovery procedure.
- **Supabase:** keep SQL migrations versioned. Do not run ad-hoc destructive SQL as a rollback. Take/verify a backup before changes to persistent account data; the repository does not currently provide a verified backup/restore procedure.
- **First-deploy recovery:** before public exposure, define a concrete release-disable mechanism or known-good fallback deployment, then rehearse the actual recovery procedure in an environment that demonstrates the relevant failure and recovery. Record both the recovery action and rehearsal evidence; a staging deploy alone does not prove the production disable path.
- **Storage invariant during rollback:** the tightened `temp-audio` bucket remains private and capped through application rollback. Never roll back Worker/web code in a way that restores a world-writable or uncapped bucket while any public application endpoint remains exposed. If the previous application version cannot use the tightened bucket safely, disable public exposure until a compatible safe storage configuration is restored.

## 8. Current limitations to resolve

- No CI/CD workflow is present in the supplied repository archive; release remains a manual operator procedure.
- No staging environment or isolated production-like Supabase test project is proven by this archive.
- No monitoring/alerting service, uptime probe history, backup schedule or restore test is evidenced.
- Vercel/Cloudflare/Supabase account plans, current quotas and actual costs must be confirmed in the project dashboards.
- Production URLs in README, `ALLOWED_ORIGINS`, Worker secrets, `SELF` binding, cron execution and Storage migration must be checked against the live project before submission.
