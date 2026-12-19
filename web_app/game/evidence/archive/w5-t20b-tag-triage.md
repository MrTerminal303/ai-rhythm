## W5 — T20b e2e tag triage (D43 ceiling re-classification)

**Date:** 2026-11-18. **Operator:** PCMan (MrTerminal). **HEAD:** `0b2902b` (worktree `w5-web-app-sdd`).
**Trigger:** commit `4ba54f1` retagged 9 `@complete` rows to `@floor` ("now that the pick handler lands").
That was TOO AGGRESSIVE: several of the now-`@floor` rows require a **playing song** (the `SYNC_START`
activation), which is **unstartable under SwiftShader** (this dev box: Intel HD 530 software-WebGL, no GPU)
— the documented D41/D43 A1 clock-pair ceiling.

### D43 ceiling rows (retagged `@floor` → `@complete`, GPU-gated, excluded from the FLOOR run)

These 7 rows require `bothReady` → round activation (`SYNC_START` / `/play` nav / `PLAYING`).
Under SwiftShader the audio clock is unstartable, the round never activates. They are D43-ceiling
rows (the D8 hardware PC unblocks them). The FLOOR run (`--grep-invert @complete`) SKIPS them.

| File | Row | Why it needs playback |
|---|---|---|
| `w5-audio.spec.ts:110` | trusted pipeline — `choose_with_expected_inputs` | `bothReady` → polls `phase === "SYNC_START"` → asserts decoded audio duration + `judge_ack` |
| `w5-bo5.spec.ts:120` | BO5 — clinch at 3 | drives 3 rounds through `driveHold` + `round_result` + `match_result` (PLAYING) |
| `w5-match.spec.ts:81` | BO3 match shape — create → join → format → picker → pick-deadline | steps 5–6: `bothReady` → leave-lobby nav → round-2 picker advances (SYNC_START) |
| `w5-reconnect.spec.ts:73` | refresh-mid-PLAYING re-anchors at the ROUND position | `bothReady` → `/play` nav → `page.reload()` → restore bundle (checkpoint requires an active round) |
| `w5-reconnect.spec.ts:165` | socket-drop-mid-PLAYING — rejoin inside 30 s cancels the deadline | `bothReady` → `/play` nav → `page.reload()` → rejoin (30 s forfeit window requires an active round) |
| `w5-visibility.spec.ts:87` | backgrounded tab sends `visibility{hidden:true}` — deadline arms; return inside 20 s cancels | `bothReady` → `/play` nav → visibility arm/cancel (20 s forfeit requires an active round) |
| `w5-visibility.spec.ts:169` | past 20 s the round is forfeited by the hidden player | `bothReady` → `/play` nav → visibility banner (forfeit clock requires an active round) |

**Per-row status on this box:** `ceiling-recorded` (deferred-with-DECISIONS-entry: D41/D43 A1 clock-pair ceiling).
**Unblocks-on:** a GPU machine / the D8 hardware-qualified PC (where `bothReady` → `SYNC_START` → `PLAYING`
reaches the spec's budget).

### `@floor` rows that PASS on this box (pure-PICKING-UI / DO-computed verdict, no playback)

These 5 rows do NOT require `bothReady` / round activation. They assert the PICKING-phase wire shape,
the DO's own verdict computation, or the persisted-selection re-serve — all computable server-side by the DO
without a playing song.

| File | Row | What it asserts | Status on this box |
|---|---|---|---|
| `w5-audio.spec.ts:202` | verification FAILURE — room stays in PICKING | tampered upload → `audio_verify_error` → room stays PICKING (no `bothReady`, no SYNC_START) | ✓ PASS (5.5s) |
| `w5-audio.spec.ts:325` | MIME-Spoofed upload is rejected — no PREPARING | spoofed upload → room stays PICKING (no `bothReady`, no SYNC_START) | ✓ PASS (9.2s) |
| `w5-bo5.spec.ts:209` | BO5 — no-winner path | DO-computed verdict shape on the wire (`match_result` frame's `endReason`); no playback driven | ✓ PASS (5.2s) |
| `w5-bo5.spec.ts:270` | random-final determinism — persisted pick is re-served | reload + persisted `selectionId` re-serve (DO's `serverPickFinal` derivation, never `Math.random()`); no playback | ✓ PASS (3.1s) |
| `w5-visibility.spec.ts:240` | synthetic cross-player visibility frame is REJECTED | not-owner edge: B's socket sends a `visibility` targeting slot 1 → DO refuses (no state change); no playback | ✓ PASS (6.0s) |

**Note:** the 2 `w5-bo5` verdict rows (no-winner + clinch-at-3) — the clinch row was retagged `@complete`
(above) because it drives 3 rounds through PLAYING. The no-winner row stays `@floor` because it only
asserts the DO's terminal verdict shape on the wire (no playback). The DO is healthy for the verdict
computation: the 2 passing bo5 rows prove the DO's `match_result` + `serverPickFinal` work.

**BLOCKER:** 3 `@floor` rows FAIL in the FLOOR run (10.0m timeout each). These rows are PICKING-only
(no `bothReady`, no SYNC_START). The 2 passing bo5 rows also call `w5TwoContextLobby` + `set_match_settings`
+ `waitMatchSeries` for PICKING and pass in <6s. The 3 failing rows differ: they call `setInputFiles`
(upload a file) or `sendVisibility` (inject a cross-player frame) AFTER reaching PICKING. The stall is likely
at the upload/verify step or the visibility-frame processing step. This is a **genuine T20b-surface defect**
in the DO source (`room-do.ts` / `reconcile.ts`), NOT a tag error. The rows are correctly tagged `@floor`
(they don't need playback). A DO fix is needed to unblock them.
SUPERSEDED by F1+F3 (commits 34e5e45 + c39966c): all 3 rows now GREEN — see the FLOOR run (POST-FIX result) section.

### Tag validator

- `node scripts/check-w5-test-tags.mjs` → exit 0 (57 W5 tests, exactly-one-tag rule satisfied).
- `node scripts/check-w5-test-tags.mjs --dry-run --fixtures-dir e2e` → exit 0 (23 W5 tests in dry-run — the 8th spec `w5-production-smoke.spec.ts` added 1 test; re-recorded 2026-11-21 under T22 Step 8b: `OK — 23 W5 test(s), every one carries exactly one of floor / complete.`).

### FLOOR run (POST-FIX result, 2026-11-21 — replaces the pre-fix 2-passed/3-failed record)

**Date:** 2026-11-21. **HEAD:** `a6a7904` (worktree `w5-web-app-sdd`). **Log:**
`handoff/w5-f1-f3-floor-final.playwright.log` — **3 passed (23.1 s)**.

The pre-fix FLOOR run (this section's original `### FLOOR run` text, 2 passed /
3 failed, 10.0 m timeout each) is STALE: it predates the F1 local Supabase
Storage stub + the F3 `client_ready` guard. Both are now landed:

- **F1 closed** (`w5-audio.spec.ts:202` "verification FAILURE — room stays in
  PICKING" PASS 5.5 s): the local Supabase Storage stub
  (`apps/worker/scripts/supabase-storage-stub.mjs`, commit `34e5e45` — Node ESM,
  in-memory sign/PUT/GET/info; wired via `SUPABASE_STORAGE_BASE=
  http://127.0.0.1:8795 SUPABASE_BUCKET=temp-audio`).
- **F2 closed** (`w5-audio.spec.ts:325` "MIME-SPoofed upload is rejected — no
  PREPARING" PASS 9.2 s): the client-side `pick-upload-error` rejection is
  asserted + works (T20b hotfix `b9a12e0`).
- **F3 closed** (`w5-visibility.spec.ts:240` "a synthetic cross-player
  visibility frame is REJECTED" PASS 6.0 s): commit `c39966c`
  (`client_ready` accepts the DO-persisted `selection_id` — the pool-pool ready
  stall fix) + `5ac375c` (FLOOR-unblock work; the `room-ready` click is no
  longer intercepted by the PickPanel dialog).

| Row | Result (post-fix) |
|---|---|
| `w5-audio.spec.ts:202` verification FAILURE — room stays in PICKING | ✓ PASS (5.5 s) |
| `w5-audio.spec.ts:325` MIME-SPoofed upload is rejected — no PREPARING | ✓ PASS (9.2 s) |
| `w5-visibility.spec.ts:240` synthetic cross-player visibility frame REJECTED | ✓ PASS (6.0 s) |

**Full-suite note:** the 4-project full-suite FLOOR/COMPLETE run is
OOM-killed on this box (`handoff/w5-all-suite-oom-killed.partial.log`, 2026-11-20,
1.1 h, 23 passed / 53 failed / 1 skipped / 61 did-not-run — the box ran out of
memory; the 53 failures are the D41/D43 A1 ceiling + WebKit platform gaps, NOT
regressions — see `handoff/W5-e2e-failed-tests-handoff-4.md`). FLOOR and
COMPLETE are therefore run as SEPARATE, targeted invocations on this box
(P2-7 R36's two-gate chain).

**Ceiling classification for the room-dependent `@complete` rows (D41/D43 A1
bucket — Intel HD 530 D3D11, operator-gated, unblocks-on a D8 hardware PC /
GPU):** the 9 `@complete` pick/playback-dependent rows are D41/D43 A1 ceiling
on this box (handoff-4 §1.1 #3–#10: `w5-audio.spec.ts:136`,
`w5-match.spec.ts:81`/`:206`, `w5-reconnect.spec.ts:73`/`:165`/`:237`/`:300`,
`w5-visibility.spec.ts:88`/`:181` — each requires `bothReady` →
`SYNC_START` → `PLAYING`, which the audio clock cannot start here; root causes
per row in `handoff/W5-e2e-failed-tests-handoff-4.md`). The DO verdict rows
(`w5-bo5.spec.ts:209` no-winner, `w5-bo5.spec.ts:270` random-final
determinism) PASS in the targeted FLOOR run — the DO's `match_result` +
`serverPickFinal` are green; only the FULL match flow (playback) is
ceiling-recorded.

### DECISIONS entry (D43 ceiling note)

The 7 D43-ceiling rows above are the W5 e2e tag set's `unblocks-on` record. They are NOT a T20b-surface
defect (the DO pick handler is correct — the 2 passing bo5 verdict rows prove the DO's verdict computation
works). They are the D41 hardware ceiling (SwiftShader playback unstartable), deferred to the D8 hardware PC.
No new DECISIONS entry is opened here; the existing D41/D43 entries in `DECISIONS.md` cover this ceiling class.

**Separate BLOCKER:** 3 `@floor` rows FAIL in the FLOOR run (10.0m timeout each). This is a genuine
T20b-surface defect in the DO source (`room-do.ts` / `reconcile.ts`), NOT a tag error. A DO fix is needed
to unblock these 3 rows.
SUPERSEDED: the 3 @floor rows are now GREEN (F1+F3, commits 34e5e45 + c39966c) — see the FLOOR run (POST-FIX result) section.

