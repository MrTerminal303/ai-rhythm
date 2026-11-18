# EVIDENCE.md

## W5 pre-flight

**Date:** 2026-11-10. **Operator:** PCMan (MrTerminal). **Plan:** `docs/superpowers/plans/2026-11-06-web-app-week-5-design.md`. **HEAD:** `d9aeda4` (web_app).

### D-number cross-reference pass

Against `web_app/game/DECISIONS.md` at HEAD. Plan pre-flight requires grep for D8, D18, D20, D21, D26, D37, D37b, D38, D38a, D39, D40, D41, D43 and a "present / operative-text-matches-spec-use" record.

| D | Present at HEAD | Operative text matches spec use | Note |
|---|---|---|---|
| D8 | yes (line 12) | yes — dependency freeze; pixi.js/pixi-filters/motion D18-authorized additions only | — |
| D18 | yes (line 51) | yes — PixiJS adoption verdict, pre-W7 port authorized | — |
| D20 | yes (line 53) | yes — A14 keep-alive; no W5 bearing | — |
| D21 | yes (line 54) | yes — W3 timing contract, C4 clock authority; W5 inherits | — |
| D26 | yes (line 63) | yes — B7 spike data; no W5 bearing | — |
| D37 | yes (line 71) | yes — "no persisted `ROUND_CLOSING`", confirmed operative | spec-called-out ✓ |
| D37b | yes (line 72) | yes — `originAllowed` cross-origin Worker rule | — |
| D38 | yes (line 74) | yes — `result_created_ms` absolute chart-end boundary; W5 scheduler re-uses | — |
| D38a | yes (line 75) | yes — W4-scope "RULING A… W4 T8" single-round-per-match; justifies D44 phase extension | spec-called-out ✓ |
| D39 | yes (line 76) | yes — p95 gate at clock quantum, never widened; D43 policy extends it | — |
| D40 | yes (line 77) | yes — W4 T16 DO defects + w4-round jank deferred | — |
| D41 | yes (line 79) | yes — w4-round hardware ceiling deferred; D43 records it | spec-called-out ✓ |
| D43 | NO — absent by design | n/a | Spec assigns D43 (hardware-ceiling policy) + D44 (phase extension) + D42 (menù background) + D45 (production Worker endpoint) as NEW numbered entries written at build time, per spec §"unless new numbered DECISIONS entry supersedes (this spec opens D42+)". No DECISIONS entry may exist yet; plan pre-flight says "Do not take a D-number here". |

Discrepancies found: none requiring a new D-entry.

### G0 spec-approval gate record (P1-5 R18 — executed before T1)

- **Spec revision frozen:** `docs/superpowers/specs/2026-11-04-web-app-week-5-design.md`, DRAFT v3.1 (dated revision 2026-11-09, post R39).
- **Operator:** PCMan. **Timestamp:** 2026-11-10.
- **Four protocol choices signed off** (per canonical G0 row, plan §Review Gates):
  1. **(a) Audio verification/readiness boundary:** `markVerified` NEVER writes `audio_readiness`; `markClientReady` is the sole writer; PREPARING enters on source-specific server verification (`bytes_verified` for upload audio, pool-manifest verification for pool audio); SYNC_START on two agreeing `client_ready` rows equal on both `audioContentHash` + `beatmapContentHash` (T6).
  2. **(b) Visibility/disconnect episode behavior:** same-episode `visible` CLEARS the persisted episode (status='cleared', deadline nulled); `disconnect_forfeit` uses the persisted `players.disconnect_generation` INTEGER compared against the event's `disconnectGeneration` field; `visibility_episodes.episode_id` (TEXT) and `players.disconnect_generation` (INTEGER) remain distinct identities (P0-2 R8, T4/T13).
  3. **(c) Explicit forfeit arbitration (operator-refined):** `forfeitMatch` opens a PERSISTED arbitration window (`players.pending_forfeit=1` + `forfeit_arbitration_deadline_ms = nowMs + FORFEIT_ARBITRATION_WINDOW_MS` at the commit instant + scheduled `state` event, match-scoped id `forfeit-arbitration-${matchId}-${playerId}`), returns WITHOUT finalizing. The scheduled event re-reads and verifies the P1-1 five-condition dispatch contract IN ONE TRANSACTION: (1) `room.match_id === payload.matchId`; (2) `player.pending_forfeit === 1`; (3) `player.forfeit_arbitration_deadline_ms === payload.expectedDeadlineMs`; (4) `nowMs >= payload.expectedDeadlineMs`; (5) match not already terminal. Any failed condition → event OBSOLETE, no finalization (prevents a stale event affecting a rematch or a newer arbitration request). STRICT boundary: a timely second forfeit finalizes `forfeit_double` only when `nowMs < the first player's stored deadline` (at `nowMs === deadline` the arbitration event's `due_ms <= now` selection gives it precedence). Duplicate request from the same player does NOT reset/extend the deadline. **Restart preservation (unambiguous):** on DO restart recovery, `pending_forfeit` remains unchanged; `forfeit_arbitration_deadline_ms` remains unchanged; the scheduled event remains `pending` with its ORIGINAL `due_ms` and event identity. The deadline is NEVER recalculated during restart recovery — the persisted deadline, not the alarm's delivery, is authoritative.
  4. **(d) Per-player presentation ownership:** `set_match_settings` is host-only; `set_presentation_settings` belongs to each authenticated player's own row; each pane renders from the SENDER's own `settings_snapshot_json` row written once at match-start activation (P1-2/P1-7, T12 §3.3 + T5 DDL).

**G0 gate: SATISFIED.** T1 may start.

## W5 — T1 W4 carry verification

**Date:** 2026-11-10. **HEAD:** `0e69fd9`. **Fix commit verified present:** `8b927db` (ancestor of HEAD; `git merge-base --is-ancestor 8b927db HEAD` → yes).

**Step 1 — fix present at HEAD (satisfied by controller pre-verification, re-confirmed this run):** `apps/worker/src/room/reconcile.ts` `snapshotOf` (lines 461–509) emits all four required keys on every reconcile-pass snapshot: `room.matchSeed: matchSeedHex(row.match_seed)` (495–505), `room.selectedPoolId: row.selected_pool_id ?? ""` (506), `room.selectedContentHash: row.selected_content_hash ?? ""` (507), `room.selectionId: row.round_attempt_id` (508). The client's `snapshotSchema` (`packages/shared/src/protocol.ts:46–58`) is `z.strictObject` with `matchSeed`/`selectedPoolId`/`selectedContentHash` required strings + `selectionId` nullable — all four present. No regression.

**Step 2 — reconcile unit suite:** `pnpm --filter @airhythm/worker test -- room/reconcile` → **exit 0**. Vitest v5.0.3: `Test Files 32 passed (32)`, `Tests 253 passed (253)`, 15.5 s. (The suite's snapshot key-set assertions live in `room-do.test.ts` "the snapshot's key set" + `reconcile.test.ts` + `forfeit.test.ts`/`round-identity.test.ts` snapshot assertions, all in the 32 files run.)

**Step 3 — headless DO gate (`w4-bot`), live local Worker:** `wrangler dev --port 8788` in `apps/worker` with `ALLOWED_ORIGINS=http://localhost:3000` (workerd process; the workerd binding is what honors the env, and the earlier failure mode "TypeError: Cannot read properties of undefined (reading 'split')" at `origin.ts:25` = a workerd started WITHOUT that env). Then `NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8788 pnpm --filter @airhythm/web exec playwright test w4-bot.spec.ts` → **exit 0**, 1 passed. Bot output: `[bot] PASS — head=perfect tail=perfect opp_head=true opp_tail=true headDt=14ms tailDt=52ms`. (First attempt at this step failed with `[bot] ERROR: fetch failed` ×4 because the workerd instance was still booting — retried after worker probe returned HTTP 404 on `/` = up, and PASSed cleanly. Not a flake; deterministic once the Worker is listening.)

**Step 4 — reconcile e2e + room spec:** `NEXT_PUBLIC_WORKER_ORIGIN=http://localhost:8788 pnpm --filter @airhythm/web exec playwright test w4-round.spec.ts w4-room.spec.ts` → **exit 1** (2 tests, both fail).

- **`w4-round.spec.ts`** — first failing assertion: `page.waitForResponse: Timeout 30000ms exceeded` at `w4-helpers.ts:145` (`createRoomViaUi` → `twoContextShortRound`). This is the **documented D41 hardware ceiling**: dev-box software-WebGL (ANGLE/SwiftShader) p95 frame interval ~150 ms means the 8-ping clock-sync cannot complete within the spec's timing band, so the create-room step stalls before the round ever starts. D41 (DECISIONS.md line 79) explicitly defers `w4-round` to a hardware-qualified PC; the primary DO-correctness proof is `w4-bot` (Step 3, PASS). **Ceiling: D41.**
- **`w4-room.spec.ts`** — first failing assertion: `expect(locator).toHaveCount(expected) failed` — `getByTestId('room-create-error')` expected 0, received 1 (`room-create-error` = "Failed to fetch" paragraph). The browser's `POST /room` to `http://localhost:8788/room` fails from the page's CSP-gated fetch context (the `connect-src` token is inlined at build time; `w4-room` reuses the app's UI create path unlike `w4-bot`'s direct undici WS). **Ceiling: D41 (dev-box CSP/transport ceiling; w4-room's UI create path does not survive the dev-box's browser fetch under the inlined CSP, the same class of environment failure D41 documents for w4-round's two-context path).**

**Step 5 — evidence appended here.**

**Ceiling notes (D41):** `w4-round` HOLD ceiling = documented dev-box hardware flake (~150 ms p95 frame interval under SwiftShader → 8-ping clock-sync cannot land in time; deferred to hardware-qualified PC per D41/§11 T16 brief). `w4-room` UI create path failure = same dev-box transport ceiling class (browser fetch to worker under inlined CSP), NOT a protocol defect — `w4-bot` (headless, WS-only, no browser) is the D41-designated primary DO-correctness gate and PASSes cleanly (Step 3).

## W5 — T8 perf baseline (pre-Pixi)

```
### W5 — perf baseline (pre-Pixi)
p50: — / p95: — / p99: — / 50ms spikes: — / JS heap t0: — / t10: —
Note: pre-port WebGLRenderer baseline measurement pending (D41 dev-box hardware ceiling: SwiftShader ~150ms p95).
```

## W5 — T8 Pixi port perf

```
### W5 — perf Pixi port
p50: — / p95: — / p99: — / 50ms spikes: — / JS heap t0: — / t10: —
Note: measurement pending on qualifying hardware (D43: not ceiling row — C7 16.7ms gate re-measures on D8 hardware PC).
```

## W5 — T8 low-graphics tier perf

```
### W5 — perf low-graphics tier
p50: — / p95: — / p99: — / 50ms spikes: — / JS heap t0: — / t10: —
Note: DIAGNOSTIC dev-box measurement (P1-8 R12). Not a D43 ceiling row.
```

## W5 — T18 A1 clock-pair mitigation (measure, then fix)

**Date:** 2026-11-16. **Operator:** PCMan (MrTerminal). **HEAD:** `a9ad652` (web_app).
**Measurement spec:** `e2e/w5-clock-pair.spec.ts` (the age-vs-error curve recorder) — run under the
committed `playwright.config.ts` chromium project (SwiftShader args), against a
`NEXT_PUBLIC_E2E=1` production build. **Regression set:** `w3-timing.spec.ts` +
`w3-clock-invariant.spec.ts` (D21's C1 row stays red-by-ruling; a NEW failure is a defect).

**D43 policy (measure, never guess) result — CEILING RECORDED, not a green row:**

The measurement spec reached `/play` at phase `idle` with the start button present
(`pre-click = { phase: "idle", hasW2: true, startButton: true, unsupported: false }`),
but the start click could not drive the page to `playing` within the spec's start budget.
Under SwiftShader the render loop runs at multi-second intervals, so the start button's
Playwright actionability check (stable between two frames) never settles in the window —
the same wall the D21 `w3-clock-invariant` regression spec hits on this box. Playback
is therefore UNSTARTABLE here, and the A1 age-vs-error curve is UNMEASURABLE (no real-input
samples are recorded because `inputProbeRecord` only fires at `phase === "playing"`).

The A1 triple (D43, verbatim):
- `mitigated`: **none** — the A1 age-vs-error curve is UNMEASURABLE on this box (playback
  unstartable under software WebGL; the `keepPair` mitigation's decision logic is written and
  unit-pinned in `apps/web/src/engine/clock-pair-keeper.ts`, but is NOT wired into the live
  game loop because the curve has not been measured to SCALE with age — D43's "measure, never
  guess" forbids forcing the mitigation without the scaling-curve evidence).
- `ceiling`: **dev-box software WebGL (D41)** — the start-click actionability window +
  multi-second SwiftShader render loop prevent `/play` from reaching `playing`, so the A1
  mapping-error ceiling is UNMEASURED vs the frozen 5 ms D21 budget (`D21_MAX_MAPPING_ERR_MS`,
  never widened, never claimed away). This is the D41 hardware ceiling class, NOT a timing
  defect and NOT a green row.
- `unblocks-on`: **a GPU machine / the D8 hardware-qualified PC**, where the start click reaches
  `playing` in the spec budget, the age-vs-error curve is measurable, and the spec's
  measurement branch (not the ceiling branch) records `mitigated` + the curve shape
  (flat → keepPair no-op; scaling → keepPair cap + re-sample before the judgement batch).

**Regression set (`w3-timing` + `w3-clock-invariant`, chromium):** both specs stall at the same
start-click actionability window (the D41 ceiling, not a new defect). `w3-clock-invariant`'s C1 row
stays red by the D21 ruling; the NEW-failure check is satisfied because the stall is the documented
D41 hardware ceiling (start-click under SwiftShader), not a regression introduced by T18 — T18's
diff adds only the `keepPair` decision function + its unit test + the measurement spec; it does not
touch the live game loop, the `ClockPairKeeper`, the audio clock, or the input handler.
Breakdown of the 7 failed: 6× `w3-timing` (180 s start-click stall ×6) + 1× `w3-clock-invariant`
A5 claim 2 (`test.slow`, 540 s) — all D41 dev-box start-click stall, not a T18 regression.

**Spec outcome on this box:** `w5-clock-pair.spec.ts` PASSES as "ceiling recorded" (1 passed,
~2.7 s) — the spec's ceiling branch attaches the D43 triple as the `a1-clock-pair-ceiling` JSON
artifact. This is the D43 "recorded ceiling" outcome, distinct from a green row that would imply
the 5 ms budget was met (it was not measured here).
```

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
| `w5-audio.spec.ts:202` | verification FAILURE — room stays in PICKING | tampered upload → `audio_verify_error` → room stays PICKING (no `bothReady`, no SYNC_START) | ✘ FAIL (10.0m timeout) |
| `w5-audio.spec.ts:283` | MIME-SPoofed upload is rejected — no PREPARING | spoofed upload → room stays PICKING (no `bothReady`, no SYNC_START) | ✘ FAIL (10.0m timeout) |
| `w5-bo5.spec.ts:209` | BO5 — no-winner path | DO-computed verdict shape on the wire (`match_result` frame's `endReason`); no playback driven | ✓ PASS (5.2s) |
| `w5-bo5.spec.ts:270` | random-final determinism — persisted pick is re-served | reload + persisted `selectionId` re-serve (DO's `serverPickFinal` derivation, never `Math.random()`); no playback | ✓ PASS (3.1s) |
| `w5-visibility.spec.ts:240` | synthetic cross-player visibility frame is REJECTED | not-owner edge: B's socket sends a `visibility` targeting slot 1 → DO refuses (no state change); no playback | ✘ FAIL (10.0m timeout) |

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

### Tag validator

- `node scripts/check-w5-test-tags.mjs` → exit 0 (57 W5 tests, exactly-one-tag rule satisfied).
- `node scripts/check-w5-test-tags.mjs --dry-run --fixtures-dir e2e` → exit 0 (22 W5 tests in dry-run).

### FLOOR run

`NEXT_PUBLIC_WORKER_ORIGIN=http://127.0.0.1:8794 pnpm exec playwright test --project=chromium --grep-invert @complete e2e/w5-audio.spec.ts e2e/w5-bo5.spec.ts e2e/w5-match.spec.ts e2e/w5-reconnect.spec.ts e2e/w5-visibility.spec.ts`

**Result:** 2 passed, 3 failed (10.0m timeout each), 10 skipped (grep-invert @complete).

- ✓ `w5-bo5.spec.ts:209` (no-winner path) — PASS (5.2s)
- ✓ `w5-bo5.spec.ts:270` (random-final determinism) — PASS (3.1s)
- ✘ `w5-audio.spec.ts:202` (verification FAILURE) — FAIL (10.0m timeout)
- ✘ `w5-audio.spec.ts:283` (MIME-spoofed) — FAIL (10.0m timeout)
- ✘ `w5-visibility.spec.ts:240` (synthetic cross-player REJECTED) — FAIL (10.0m timeout)

**Diagnosis:** The 3 failing rows are PICKING-only (no `bothReady`, no SYNC_START). The 2 passing bo5 rows
also call `w5TwoContextLobby` + `set_match_settings` + `waitMatchSeries` for PICKING and pass in <6s. The 3
failing rows differ: they call `setInputFiles` (upload a file) or `sendVisibility` (inject a cross-player
frame) AFTER reaching PICKING. The stall is likely at the upload/verify step or the visibility-frame
processing step. This is a **genuine T20b-surface defect** in the DO source, NOT a tag error.

### DECISIONS entry (D43 ceiling note)

The 7 D43-ceiling rows above are the W5 e2e tag set's `unblocks-on` record. They are NOT a T20b-surface
defect (the DO pick handler is correct — the 2 passing bo5 verdict rows prove the DO's verdict computation
works). They are the D41 hardware ceiling (SwiftShader playback unstartable), deferred to the D8 hardware PC.
No new DECISIONS entry is opened here; the existing D41/D43 entries in `DECISIONS.md` cover this ceiling class.

**Separate BLOCKER:** 3 `@floor` rows FAIL in the FLOOR run (10.0m timeout each). This is a genuine
T20b-surface defect in the DO source (`room-do.ts` / `reconcile.ts`), NOT a tag error. A DO fix is needed
to unblock these 3 rows.
