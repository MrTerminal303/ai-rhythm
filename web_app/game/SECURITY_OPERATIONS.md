# AIRhythm security operations notes

This file separates repository-enforced controls from actions that must be configured in the hosting accounts. It contains no production credentials.

## Worker environment

Required production Worker secrets/configuration are supplied through the Cloudflare Workers dashboard or Wrangler secret management, not committed to this repository:

- `ALLOWED_ORIGINS`: comma-separated exact frontend origins (no wildcard, no trailing path).
- `HMAC_MASTER_SECRET`: high-entropy server-only signing secret shared by RoomDO signing and the Worker verifier.
- `SUPABASE_STORAGE_SECRET`: server-only Supabase Storage secret key. Never expose an `sb_secret_...` key or legacy `service_role` JWT through `NEXT_PUBLIC_*`.
- `ENABLE_SMOKE_ROUTES`: unset or set to `false` in production. Set to `true` only in local/test environments that intentionally use `/echo` or the counter `/ws` smoke route.

The browser-visible `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are not server secrets. They are safe to expose only with the intended Supabase grants/RLS policies applied and verified. V1 guest-only deployments should omit both variables.

## Local development

Copy `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars`. The example enables smoke routes for local tests; `.dev.vars` is ignored by Git. Fill in audio secrets only when testing the audio integration. Do not copy local values into a deployment without reviewing each variable.

## Rate limiting that is not implemented in application source

The Worker currently enforces a durable 10-request/60-second per-room limit on HMAC-authenticated audio operations. It does **not** implement a general IP-based rate limit for `POST /room` or `GET /room/{code}/ws`. Exact Origin checks are not a substitute: non-browser clients can omit/forge the header. Before public exposure, configure Cloudflare edge rate limiting/WAF rules for room creation and WebSocket handshakes, choose thresholds using expected class concurrency/NAT behavior, and monitor false positives. Record the deployed rule IDs and test results in the report.

## Secret rotation

1. Generate a new high-entropy HMAC master secret outside source control.
2. Coordinate deployment of the signing side and verification side; review `HMAC_KEY_VERSION` and the key-derivation implementation so both sides use the same version during cutover.
3. Rotate the Supabase Storage secret in the Supabase project and Cloudflare Worker environment; verify upload/download and sweep paths with a disposable test object.
4. Revoke the previous credential only after the new path is verified; inspect deployment logs for accidental values and never paste keys into issues or reports.
5. If a key may have leaked, revoke/rotate immediately and treat signed URLs/nonces as exposed for their remaining validity window.

## Supabase Storage bucket hardening

The browser uploads audio directly to Supabase Storage using a signed upload URL. The Worker's 10 MiB limit is enforced when it later reads/verifies the stored object, so that check alone does not cap the initial PUT. From `web_app/game`, apply `../supabase/migrations/20261222_temp_audio_bucket_limits.sql` with a Supabase project-owner role before enabling audio sharing. The migration makes the existing `temp-audio` bucket private and sets `file_size_limit = 10485760` (10 MiB); it intentionally fails if the bucket does not exist. This is migration source, not proof that the live project has been changed.

### Expected `temp-audio` bucket end-state (normative — operator-approved 2026-12-26, W9 P0-5)

This section is the independently-approved end-state that P0-2/P0-5 verification and T51's live bucket check compare against. Values are approved, not derived from the migration's output:

- **Bucket visibility:** `public = false` (anonymous public reads/uploads are NOT possible; the bucket is private).
- **Max object size:** `file_size_limit = 10485760` (10 MiB). Oversized signed PUTs are rejected at the bucket boundary.
- **Allowed MIME types:** W9 scope decision — **no MIME allow-list is applied to `storage.objects` in W9** (out of scope). The application layer is the enforcement point: the browser only uploads audio files (`.webm`/`.mp3`/`.wav` per the import UI) and the Worker verifies the stored object's content (mime/size) at read/verify time, rejecting non-audio payloads before they are ever playable. Recording this decision here so the P0-5 scratch verification's MIME row asserts the application-layer check, not a bucket-column MIME policy.
- **Read/write access policy (RLS on `storage.objects`):** the application does not perform browser-side Storage CRUD or depend on a Supabase user session. The Worker uses the server-only `SUPABASE_STORAGE_SECRET` to mint scoped signed upload/download URLs. This migration changes only `storage.buckets.public` and `file_size_limit`; it does **not** create, remove, or inspect `storage.objects` RLS policies. Before public exposure, the operator must inspect the target project's `storage.objects` policies and verify that no `anon`/`public` policy grants direct read or write access to objects in `temp-audio`; record the actual policy inventory and result. The private bucket plus the signed-URL flow is the intended browser access path. Guest-only deployments work because the browser receives a Worker-issued signed URL rather than an authenticated Supabase session.
- **Authorization path:** Worker-signed URLs only for application clients. Every signed URL is a bearer capability: never log it, scope the path, keep it short-lived; revocation is provider-wide signing-key rotation only. The server-side Storage secret is never exposed to browser code.

This is the normative reference for: P0-5's scratch-apply verification (step 3), P0-2's Supabase-storage acceptance row, and T51 step 7(e)'s live bucket check. Any change to these values requires a re-approval on this line.

After applying, run the verification query in the migration comment and confirm exactly one row with `public = false` and `file_size_limit = 10485760`. Separately inspect `pg_policies` for `storage.objects` and review each policy that could match `temp-audio`; the bucket migration does not change those policies. Then attempt a signed upload just above 10 MiB in a dedicated test project and confirm Storage rejects it before the Worker verification step. Record the date, project/environment, bucket query result, policy inventory, and negative-upload result in the deployment evidence. Do not test by uploading oversized data to the production bucket. Supabase documents signed upload URLs as valid for two hours; the application now reports that provider-defined lifetime instead of implying a custom 30-minute expiry. Download signed URLs remain configured for 30 minutes. Treat every signed URL as a bearer capability and never log it; individual signed URLs cannot be revoked independently, so keep the path scoped and short-lived and use provider-wide signing-key rotation only for emergency bulk revocation.

## Deployment verification checklist

- Apply and verify the `temp-audio` bucket migration; confirm the bucket is private and has a 10 MiB object-size cap.
- Check production frontend responses for CSP, HSTS, Permissions-Policy, COOP, COEP, X-Frame-Options, Referrer-Policy and nosniff.
- Check the Worker `ALLOWED_ORIGINS` value against exact deployed frontend origins.
- Confirm `ENABLE_SMOKE_ROUTES` is absent/false in production.
- Confirm HMAC/Storage secrets are set as Worker secrets and never shipped to browser bundles.
- Verify Cloudflare edge rate limiting for `POST /room` and `GET /room/*/ws`.
- Verify signed upload URLs expire at the provider-documented two hours and signed download URLs at the configured 30 minutes in a dedicated test project.
- Run the Worker, auth/RLS, CSP and audio lifecycle suites against dedicated test resources, not production user data.
