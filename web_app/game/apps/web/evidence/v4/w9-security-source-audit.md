# W9 security source audit — repository-only review

**Status: SOURCE REVIEW ONLY · NO ACCOUNT VERIFICATION · NO TESTS RUN.**

Reviewed on 2026-12-27 from the supplied Git-backed archive. This report records what is visible in repository source/configuration and what remains an operator task. It is not a Cloudflare, Vercel, or Supabase security certification.

## 1. Worker IP rate limiting

### Source finding

`apps/worker/src/index.ts` routes `POST /room` to the room-creation Durable Object and `GET /room/{code}/ws` to the WebSocket upgrade path. The routing code performs exact Origin/CORS checks, but there is no general IP-based quota or abuse limiter on either public entry point.

The repository does contain a durable 10-request/60-second per-room limiter for HMAC-authenticated audio operations. That is a different control and does not protect room creation or WebSocket handshakes. The presence of an `Origin` check must not be described as an IP rate limit; non-browser clients can omit or forge that header.

### Required action before public exposure

Configure and verify Cloudflare edge rate-limiting/WAF coverage for:

- `POST /room` (room creation);
- `GET /room/*/ws` (initial WebSocket handshake only).

The plan must use actual account-plan capabilities and separately enforce independent endpoint limits. The WebSocket excess action must remain compatible with HTTP 101 upgrade semantics; `block` is the default safe action unless a different action is tested end-to-end. Record rule IDs, thresholds, burst/mitigation periods, trusted-client-IP behavior, false-positive monitoring, and bypass tests. These rules cannot be created or verified from this repository archive.

## 2. Worker URL exposure

`apps/worker/wrangler.toml` explicitly sets:

- `workers_dev = false`;
- `preview_urls = false`.

The file currently contains no `[[routes]]` custom-domain block. That means there is no repository-defined custom-domain route whose `previews_enabled` value can be assessed here. These declarations do not prove the state of already-created account-level Version, Preview, Deployment, or alternate URLs. The Durable Object implementation detail is relevant to Version URL behavior but does not remove the need to inspect the deployed account's full public URL inventory.

### Required action before public exposure

Using the pinned Wrangler version and the target Cloudflare account, inventory all Worker entry points: production custom domain/route, workers.dev, workers.dev Preview, Version URLs, custom-domain Preview routes, and unique Deployment URLs. Disable unused endpoints or equivalently protect them and apply rate-limit coverage. Record effective deployed settings and test direct access against every enabled alias. No live account inspection was performed for this report.

## 3. Supabase `temp-audio` bucket

The repository migration `supabase/migrations/20261222_temp_audio_bucket_limits.sql` updates exactly the existing `storage.buckets` row named `temp-audio` to `public = false` and `file_size_limit = 10485760` (10 MiB), and fails if it does not update exactly one row.

The migration does **not** create, remove, or inspect `storage.objects` RLS policies. The revised `SECURITY_OPERATIONS.md` now calls this out: before public exposure, the operator must inspect all policies that could grant `anon`/`public` read or write access to `temp-audio`, record the inventory, and verify that the intended signed-URL-only application path is the only permitted access route.

### Required action before public exposure

Apply the migration to a scratch Supabase project and verify it; record the before/after bucket state and `storage.objects` policies. Apply it to production during the controlled release and verify the live state before any application endpoint is exposed. Test a signed upload just above 10 MiB only in the dedicated test project. A source migration file is not proof of a live project change.

## 4. Secrets, audio authorization and smoke routes

`SECURITY_OPERATIONS.md` specifies that `HMAC_MASTER_SECRET` and `SUPABASE_STORAGE_SECRET` are server-only Worker secrets, and that the browser must only receive scoped, short-lived Worker-issued signed URLs. It also requires `ENABLE_SMOKE_ROUTES` to be absent/false in production. These are documented requirements; source review cannot establish the actual secret values or deployed environment.

The code/config source must continue to be checked for secret leakage and for the production-default behavior of smoke routes. Live secret presence, browser-bundle inspection and signed-URL lifecycle tests remain operator verification items.

## 5. Web security headers

`apps/web/next.config.ts` configures the security-header policy. A repository configuration does not prove the headers are present on the deployed Vercel responses, nor that the policy is compatible with all deployed routes and external assets.

### Required action before public exposure

Inspect live production responses for CSP, HSTS, Permissions-Policy, COOP, COEP, X-Frame-Options, Referrer-Policy and `X-Content-Type-Options: nosniff`; record response evidence. Re-run after any deployment/config change that affects headers.

## 6. Explicit non-claims

This audit did not:

- access Cloudflare, Vercel or Supabase accounts;
- create or inspect live WAF rules, Worker aliases, secrets, routes or deployments;
- apply or verify the bucket migration;
- inspect live `storage.objects` RLS policies;
- run tests, build, typecheck, browser checks, smoke tests or penetration tests;
- authorize public exposure, production deployment or v1.0 tagging.

**Disposition:** the repository documentation is more accurate after the `SECURITY_OPERATIONS.md` corrections, but T51's security gate remains **OPEN** pending account-level configuration and live verification. The `temp-audio` bucket hardening remains a non-waivable prerequisite to public exposure.
