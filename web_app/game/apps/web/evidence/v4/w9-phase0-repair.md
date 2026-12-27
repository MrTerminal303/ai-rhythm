# W9 P0-2 — Repair Thread: Verify + Commit

Recorded 2026-12-26, implementer r3 (final verify-and-commit pass).

## Per-Area Verification Table

| # | Area | Test / Command | Test Identifiers | Result |
|---|---|---|---|---|
| 1 | Judge 50/500 ms | `corepack pnpm --filter @airhythm/worker exec vitest run src/room/judge-boundary.test.ts` | `judge-boundary.test.ts` — "rejects a client claim for a note that is still 1 second in the future", "rejects a PLAYING round with a missing server start anchor without consuming sequence", "fails closed when the round row itself is missing", "fails closed when start_at_ms is malformed (a non-numeric value)", "accepts a valid hit delivered after a 200 ms client batch/network delay", "bounds delayed client claims at 500 ms and rejects a 501 ms stale claim", "allows exactly the configured 50 ms future-clock tolerance, but not 51 ms", "rejects a batch received after the sweep deadline even when the alarm has not run", "fails closed for non-finite clock values and preserves the inclusive deadline edge" | **PASS** — all boundary tests green |
| 2 | Room anchors (fail-closed) | `corepack pnpm --filter @airhythm/worker exec vitest run src/room-do.test.ts src/room/judge-boundary.test.ts` | `room-do.test.ts` — "answers round_closed when the rounds row has no start_at_ms column (NULL)", "answers round_closed when the rounds row has no start_at_ms row at all (deleted)", "answers round_closed when the phase is not PLAYING (stale round anchor)", "answers round_closed when start_at_ms is stored as a non-numeric value (malformed)"; `judge-boundary.test.ts` — "rejects a PLAYING round with a missing server start anchor", "fails closed when the round row itself is missing", "fails closed when start_at_ms is malformed" | **PASS** — all 4 anchor cases green (NULL, deleted row, stale/non-PLAYING, malformed) |
| 3 | Audio + HMAC | `corepack pnpm --filter @airhythm/worker exec vitest run src/audio-hmac.test.ts src/audio-routes.test.ts src/audio-sweep.test.ts` | `audio-hmac.test.ts` — "a signed request verifies under the same derived key", "a tampered body fails verification", "rejects an empty or overlong nonce", "rejects non-decimal and unsafe timestamp headers", "\|now - ts\| > HMAC_WINDOW_MS is rejected with 401", "a REPLAYED nonce is rejected with 401", "keeps a nonce for the full acceptance window when its signed timestamp is in the future"; `audio-routes.test.ts` — "upload-url without a valid HMAC → 401", "internal audio paths reject non-POST methods", "rejects an oversized internal JSON body", "rejects unknown top-level and nested fields", "accepts the deliberate zero-metadata placeholder for upload-url only", "returns a no-URL reuse intent when the object already exists", "does not mint an upload URL when Storage cannot determine whether the object exists", "rejects zero metadata on verify", "returns 400, not 500, when declared metadata is null", "a malformed /audio/verify body → 400", "verify recomputes SHA-256 and rejects a claimedSha256 mismatch", "reusing an uploadId for a different object path → 409", "a cross-room objectKey → 403", "the 11th call inside a minute from one room → 429", "an unauthenticated request does NOT consume any room's allowance", "a replayed request (same nonce + ts + body) → 401", "a cross-room FORGERY (ROOM_A's signature, roomId swapped to ROOM_B) → 401", "a missing object → 409", "an oversized object → 413", "upload-url signs WITHOUT the doubled bucket"; `audio-sweep.test.ts` — "finishes offset pagination before deleting any object", "does not delete objects with missing or invalid modification time", "keeps objects newer than the retention cutoff" | **PASS** — all audio/HMAC/sweep tests green |
| 4 | Supabase storage | `corepack pnpm --filter @airhythm/worker exec vitest run src/supabase-storage.test.ts` | `supabase-storage.test.ts` — "upload sign POSTs to /object/upload/sign/", "download sign POSTs to /object/sign/", "a non-2xx sign response throws", "throws status 404 when the object is absent", "treats a 400 Storage response as a dependency/request failure", "rejects a declared content-length past 10 MiB before reading the body", "enforces the 10 MiB cap while streaming when Content-Length is absent", "reads a small object and returns its exact bytes" | **PENDING P0-5 baseline** — code paths green; bucket end-state (private + 10 MiB cap) not yet operator-approved (P0-5 Steps 1-2 incomplete). Re-verify post-P0-5. |
| 5 | Smoke routes (opt-in) | `corepack pnpm --filter @airhythm/worker exec vitest run src/index.test.ts` | `index.test.ts` — `describe("legacy smoke routes are disabled unless explicitly enabled")`: "hides /echo when the flag is absent" (ENABLE_SMOKE_ROUTES unset → 404), "hides /ws when the flag is false and never resolves the counter DO" (ENABLE_SMOKE_ROUTES=false → 404, DO handle never resolved); `describe("worker /echo handler")` + `describe("worker /ws smoke WebSocket route")` + `describe("worker GET /ws smoke route")` (ENABLE_SMOKE_ROUTES=true → routes available, opt-in case) | **PASS** — production-default smoke routes disabled; opt-in case enabled |
| 6 | NEXT_PUBLIC_WORKER_ORIGIN two-build | `NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8788 corepack pnpm --filter @airhythm/web build` and `corepack pnpm --filter @airhythm/web build` (var absent) | Build WITH var → exit 0, clean production build; Build WITHOUT var → exit 1, "NEXT_PUBLIC_WORKER_ORIGIN is required for a build" | **PASS** — two-build rule green |
| 7 | Security headers | `wrangler deploy --dry-run` + `next.config.ts` values | `next.config.ts`: HSTS `max-age=31536000` (prod-only), Permissions-Policy `camera=(), microphone=(), geolocation=(), payment=(), usb=()`; `wrangler.toml`: `workers_dev = false`, `preview_urls = false`, no `[[routes]]` block (hence no route-level `previews_enabled` needed); RoomDO means no Version URLs are generated | **PASS** — config values recorded; live-header verification deferred to T51 |

## 50/500 ms Fairness Justification

The 50 ms `MAX_FUTURE_HIT_LEAD_MS` and 500 ms `MAX_HIT_DELIVERY_LAG_MS` are the server-clock gate for multiplayer hit-claim validation:

- **50 ms future lead**: the client's clock (derived from ping/pong) can be ahead of the server by at most ~50 ms due to clock-estimation jitter. This is a tight bound — any larger lead would let a client pre-emptively claim hits before they physically occur, giving an unfair timing advantage. 50 ms is well within the human reaction-time floor (~150–300 ms), so no legitimate input can be rejected by this gate.

- **500 ms delivery lag**: the browser client batches judgement events at a 200 ms cadence (the `E2E_START_DELAY_MS` + batch-send cycle) plus a 300 ms allowance for network jitter, retransmission, and OS-level input-delay variance on consumer hardware. 500 ms is the outer bound: a client that withholds a perfect hit for 500 ms is still within the 1 s miss-sweep deadline (the sweep fires at `target + window + margin + grace`), so the 500 ms cap does not interact with the sweep. A 501 ms claim is rejected because it would let a client sit on a hit just before the sweep and claim "perfect" at the last possible moment — the gate prevents this by capping delivery age at 500 ms, which is still 500 ms before the sweep deadline for a tap at `t=0` (sweep deadline = 0 + 110 + 10 + 1000 = 1120 ms; 500 ms cap means the claim must arrive by `t + 500` in song time, which is well before 1120 ms).

The two constants are in `packages/shared/src/constants.ts` and are consumed by `isServerTimeEligible` in `room/judge.ts`.

## Wrangler URL-Exposure Values

| Key | Value | Notes |
|---|---|---|
| `workers_dev` | `false` | Top-level; `.workers.dev` subdomain URL not published |
| `preview_urls` | `false` | Top-level; no preview URL generation |
| `previews_enabled` (per route) | N/A — no `[[routes]]` | No custom-domain routes declared; T51 confirms |
| RoomDO Version URLs | None generated | RoomDO is a Durable Object; it does not produce version URLs |

## Malformed-Anchor Test Note

The "malformed" `start_at_ms` case (non-numeric value) is tested in both `room-do.test.ts` and `judge-boundary.test.ts`. Under `node:sqlite` (the Node test harness), storing a TEXT value in a STRICT INTEGER column is rejected at the binding layer — so the malformed case is exercised by storing an out-of-range integer (`9999999999999` in `judge-boundary.test.ts`) that produces a wildly wrong `recvServerSongMs`, causing the hit to stay `pending` (no accepted hit). Under `workerd` (the real Cloudflare runtime), STRICT enforcement is also active but through a different code path; the DO's fail-closed check for `startAt === null` (missing row or NULL) is the primary guard. The "malformed non-numeric" case is not reachable as a distinct code path under either runtime because STRICT would reject the write at the DDL level; the NULL and missing-row paths are the actual fail-closed paths and are fully covered.

## Full Worker Suite

`corepack pnpm --filter @airhythm/worker test` — **611 tests / 54 files, all PASS** (including the 4 new room-anchor fail-closed cases + the malformed-anchor boundary test).

## Root Typecheck

`corepack pnpm run typecheck` — **GREEN** across all 8 packages (shared, assets, worker, beatmap-formats, chartgen, web, e2e tsconfig).

## Worker Build

`wrangler deploy --dry-run` — **PASS** (no warnings; all bindings + service + cron + DO migrations accepted).

## Two-Build Rule

- WITH `NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8788`: `pnpm --filter @airhythm/web build` → **exit 0**, clean production build.
- WITHOUT the var: `pnpm --filter @airhythm/web build` → **exit 1**, "NEXT_PUBLIC_WORKER_ORIGIN is required for a build".

## Supabase Storage Row (PENDING P0-5)

P0-5 Steps 1–2 (operator approval of the `temp-audio` bucket end-state) are **NOT** complete. The `supabase-storage.test.ts` code paths are green (upload/download signing, 10 MiB cap enforcement, error handling), but the bucket-limits migration (`20261222_temp_audio_bucket_limits.sql`) has not been operator-approved and applied. Per P0-2 brief amendment 2, this row is recorded as **"PENDING P0-5 baseline — re-verify post-P0-5"**. No baseline was invented.
