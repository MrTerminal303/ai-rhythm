## W5 — T22.3b production audio-lifecycle smoke (live run, 2026-11-22)

**Run:** `w5-production-smoke.spec.ts` (`@complete`) against the live Worker
(`https://airhythm-worker.trung-nt235444.workers.dev`) + the local web build
(`http://localhost:3000`, baked with the live Worker origin + the `temp-audio`
Supabase bucket). Operator-gated Steps 1–2 landed: the Vercel deploy + the
`wrangler deploy` (SELF-proven topology, single Worker) + the three secrets
(`HMAC_MASTER_SECRET`, `SUPABASE_STORAGE_SECRET`, `ALLOWED_ORIGINS` carrying
`https://dualbeat-303.vercel.app,http://127.0.0.1:3000,http://localhost:3000`).

**Room/socket smoke (Step 3): PASS.** `POST /room` → 201 `{"code":"ADZZRP"}`
(the live Worker is reachable + the room-create path works — the
`NEXT_PUBLIC_WORKER_ORIGIN` unblock is confirmed).

**Audio-lifecycle smoke (Step 3b): PASS.** Re-run 2026-11-22 against the
deployed Worker (version `57445b9c`), `NEXT_PUBLIC_WORKER_ORIGIN` baked at
`http://localhost:3000` + the live Worker origin. `1 passed (11.1s)`, exit 0.
The full pipeline certified: r1 upload→verify→download round-trip, r2 pool
clinch, the persisted `MATCH_RESULT` re-offer (P1-02), and — now that T22b
(win-bump) + T22d (upload-sign endpoint) are deployed — the strict
`player1Wins === 2` / `endReason === "clinch"` terminal verdict (the brief's
original assertion, tightened from the pre-T22b `>= 1` placeholder in
`w5-production-smoke.spec.ts:374`, commit `9913d51`).

**Supabase Storage root causes (the two W5-side defects that kept the
sign from minting):**
1. **Bucket-doubling (T22c, commit `c084b4d`):** the `audioObjectKey` shape
   (§2.3 step 1) is `temp-audio/<roomId>/<matchId>/<roundId>/<uploadId>/audio.<ext>`
   — the first segment is the bucket name. The Supabase REST sign/GET/PUT URLs
   *already* add the bucket (`/object/sign/{bucket}/{path}`), so passing the
   full objectKey doubled it → `POST /object/sign/temp-audio/temp-audio%2F…` →
   HTTP 400. Fix: `storagePath()` in `audio-routes.ts` strips the `<bucket>/`
   prefix before the call.
2. **Wrong sign endpoint (T22d, commit `b0cdac9`):** `createSignedUploadUrl`
   minted the **download-sign** endpoint (`/object/sign/`), which Supabase
   requires the object to *already exist* → `404 NoSuchKey` on every fresh
   upload path. The Supabase upload-sign endpoint is `/object/upload/sign/`
   (what `supabase-js`'s `createSignedUploadUrl` calls): it signs a fresh path,
   reads `upsert` from the `x-upsert` **header** (supabase-js sends it as a
   header, not the body), and returns a RELATIVE `url` the client PUTs to.
   Fix: `mintSignedUrl` now branches on `kind` — upload →
   `/object/upload/sign/` + `x-upsert: false`; download → `/object/sign/`
   (unchanged — correct, since the object exists by download time). The
   returned upload `signedUrl` is absolutized against the storage base
   (the response's `url` is relative; the browser's `fetch(signedUrl, {
   method:"PUT" })` needs an absolute URL).

**Operator-verified prerequisites that landed (the original deferral's three
checklist items):**
1. The `temp-audio` Storage bucket EXISTS on the live Supabase project
   (`https://crxlxefkfylmsyaprgzj.supabase.co`), `public: false`,
   `created_at` 2026-11-22T03:43:24Z.
2. The service-role key (`SUPABASE_STORAGE_SECRET`) can mint a signed URL
   against it — confirmed by a direct `POST /object/upload/sign/temp-audio/…`
   probe (HTTP 200, a valid `url` + `token` returned) using the
   `sb_secret_…` key set as the Worker's `SUPABASE_STORAGE_SECRET` secret.
3. The `SUPABASE_STORAGE_BASE` secret was set to the live project's storage
   host (`https://crxlxefkfylmsyaprgzj.supabase.co/storage/v1`) — the
   Worker's code default (`https://airhythm.supabase.co/storage/v1`) is the
   wrong host. The bucket + secrets + both fixes (T22c/T22d) are now in the
   deployed version `57445b9c`.

Re-run command (the `@complete` invocation):
`cd web_app/game/apps/web && NEXT_PUBLIC_WORKER_ORIGIN=https://airhythm-worker.trung-nt235444.workers.dev npx playwright test w5-production-smoke.spec.ts --project=chromium --workers=1`
The test's disposable-object cleanup + the room expiry (`IDLE_EXPIRY_MS`) are
recorded in the test's `testInfo.attach`.

