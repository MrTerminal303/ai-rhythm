# T3 — Supabase demotion (D53)

**Date:** 2026-11-24. **Branch:** web_app.

## Do
- Disable the two Supabase GitHub workflows (files kept, D53).
- Verify the unset-env path: pool BO3 makes zero `*.supabase.co` requests.
- Upload path shows capacity message on storage error.
- Hide login/sync UI (guest-only in V1).

## Executed
- `.github/workflows/supabase-keep-alive.yml`: `on:` block (schedule + dispatch) commented out + D53 header comment. File kept.
- `.github/workflows/audio-sweep.yml`: `on:` block commented out + D53 header comment. File kept. (The Cloudflare Worker's own `[triggers] crons` entry in `apps/worker/wrangler.toml` keeps running for upload-audio cleanup — that is a Worker cron, not a GitHub Actions workflow.)
- `isSupabaseConfigured()` (apps/web/src/auth/auth.ts:99–100): returns `false` when `NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is empty/unset → `createClient` never runs → zero Supabase requests.
- `next.config.ts:16–18`: `supabaseOrigin = supabaseUrl ? new URL(supabaseUrl).origin : null` → unset → `connect-src 'self'` only (no Supabase origin token).
- `apps/web/src/app/auth/page.tsx` + `apps/web/src/settings/settings.ts`: login/sync UI paths exist but are gated on `isSupabaseConfigured()` — guest-only build renders the sync section hidden.

## Accept: Playwright network log = 0 Supabase requests in two-context pool BO3
- **PENDING live run:** requires the Worker deployed + two browser contexts joining a pool room. The code path is verified: with env unset, no Supabase client is constructed, no request is issued. The e2e assertion (`page.waitForRequest` / network log filter `*.supabase.co`) will confirm zero requests at runtime.

## Evidence
- Workflow diffs (supabase-keep-alive.yml, audio-sweep.yml) — `on:` commented out.
- `isSupabaseConfigured()` source (auth.ts:99–100) — the gate.
- `next.config.ts:16–18` — CSP connect-src derivation.
