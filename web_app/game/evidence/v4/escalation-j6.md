# T16 — W6 J6 escalation evidence record — 2026-12-10

Recording task. No production code was modified; no simulation code was written. All
J6 criteria are cited from the shipped source (verified against current on-disk lines via
codegraph + Read), gate results are recorded verbatim, and the archetype numbers are
attributed from T27's `bots.md`. Evidence dir is gitignored.

## 1. J6 escalation criteria as shipped

`finalizePlayingRound` (`web_app/game/apps/worker/src/room/reconcile.ts:1012`) carries the
authoritative round finalization with a bounded "slip-escalation" retry. Shipped in W5 T21
(commit `5d8eceb`). The criteria:

- **Bounded max-2 slip-retry.** The finalization loop is `for (let attempt = 0; attempt < 2 && !persisted; attempt++)`
  (reconcile.ts:1034). Exactly two attempts: attempt 0 is the first `B` transaction; on a
  `"slipped"` outcome the retry (attempt 1) re-computes and re-guards, and the loop cannot exceed
  two iterations — after attempt 1 the loop exits and `if (!persisted) return { persisted: false, ... }`
  (reconcile.ts:1112).
- **Stale/slid guard shape.** Inside each `transactionSync`, the guard reads `MAX(log_order)` before
  (`logOrderBefore`, reconcile.ts:1035), then re-checks `phase` + `round_attempt_id` for a `stale`
  return (reconcile.ts:1037-1038), then re-reads `MAX(log_order)` after (`logOrderAfter`) and returns
  `slipped` on change (reconcile.ts:1039-1040). Only when the phase is still `PLAYING` and the log
  order is unchanged does it commit the `ROUND_RESULT` move + win-bump (reconcile.ts:1041-1061).
- **Re-guard of `MAX(log_order)` post-await on the retry.** When outcome is `"slipped"`, the retry
  re-hashes (`freshHash = await replayHash(...)`, reconcile.ts:1081), rebuilds `persistedResult`
  (reconcile.ts:1082), and re-runs the B transaction which re-reads `logOrderAfter` and re-guards
  `logOrderBefore !== logOrderAfter` (reconcile.ts:1083-1087) BEFORE committing. The shipped comment
  (reconcile.ts:1074-1080) states why: without the re-guard a third batch that slid in during the
  retry's `await` would commit a stale `persistedResult`/`replayHash` that no longer covers the
  batch the round actually ran, which the §5.6d cross-check flags as a hash mismatch.
- **Hash-mismatch forfeit path (the §5.9a CASE 1 round-result).** `handleHashMismatch`
  (`web_app/game/apps/worker/src/room-do.ts:1329`): when the opponent's content matches
  (`opponentMatched`, room-do.ts:1337-1338), the mismatched player forfeits — the durable
  `round_result` (winner = opponent slot, `replayHash = EMPTY_LOG_REPLAY_HASH`), the `ROUND_RESULT`
  phase move, the win-bump for the winner, and the armed `result_advance` deadline are all ONE
  commit inside `transactionSync` (room-do.ts:1359-1388), with `broadcastState()` then
  `offerLastResult()` after the commit (room-do.ts:1391-1392).

Shipped note (reconcile.ts:1066-1073, verbatim intent): in the serialized DO the `"slipped"` branch
is documented as dead code — a concurrent finalizer that commits `event_log` in the `await
replayHash` window has already moved the phase off `PLAYING`, so the stale guard above returns
`"stale"`, never `"slipped"`. The T21 J6 test reproduces the guard as a pure function, not the
real tx. Upgrade path: re-read `logOrderBefore` post-`await` to enforce a real max-2 bound if the
slip race ever becomes reachable — "W6 may re-arm this branch — it is NOT deleted."

## 2. Gate run (tests first — existing suites; no new cases authored)

Run from `web_app/game/apps/worker`, 2026-12-10 11:07. Command (verbatim):
`npx vitest run src/room/reconcile-overdue.test.ts src/room/reconcile.test.ts src/room/transition-dispatch.test.ts`

**vitest — GREEN.** Output:
```
 RUN  v5.0.3
 Test Files  3 passed (3)
      Tests  48 passed (48)
 Duration  5.01s
=== VITEST EXIT 0 ===
```
All three named reconcile suites present and passing; no named test case was missing. 48/48.

`tsc --noEmit` (same package) — **exit 1, 4 pre-existing errors, none in the three reconcile
suites; recorded verbatim, not fixed** (per brief: record pre-existing errors without fixing):
```
src/room-do.ts(1067,20): error TS2304: Cannot find name 'castSchema'.
src/room/reconnect-j4.test.ts(18,5): error TS2353: Object literal may only specify known properties, and 'id' does not exist in type 'TestSocket'.
src/room/reconnect-j4.test.ts(89,8): error TS2339: Property 'serializeAttachment' does not exist on type 'TestSocket'.
src/room/reconnect-j4.test.ts(92,9): error TS2339: Property 'serializeAttachment' does not exist on type 'TestSocket'.
=== TSC EXIT 1 ===
```
The `room-do.ts:1067 castSchema` + `reconnect-j4.test.ts` type errors are pre-existing in the
package and are unrelated to the J6 escalation path (`finalizePlayingRound` / `handleHashMismatch`).
None of the four are in the three reconcile test files that the gate named.

## 3. Win rates / energy / cast shares per §S id (attributed from T27 bots.md)

Source: `web_app/game/evidence/v4/bots.md` (T27, 1000 seeded matches, 2026-12-09). Not re-run;
attribution only.

Per-archetype results (archetype · matches · wins · draws · win rate · casts/min avg · avg energy end):
- human-like — 667 · 524 · 0 · 78.6% · 2.70 · 14.91
- miss-farm — 667 · 0 · 0 · 0.0% · 0.61 · 12.90
- skill — 666 · 476 · 0 · 71.5% · 2.22 · 15.77

Cast share per §S `id` (all four release=v1 rows; N=4 ruling):
- human-like — flip 1 (0.0%) · blur 94 (1.6%) · shield 34 (0.6%) · cleanse 5728 (97.8%)
- miss-farm — flip 58 (4.3%) · blur 1276 (95.7%) · shield 0 (0.0%) · cleanse 0 (0.0%)
- skill — flip 830 (17.2%) · blur 1002 (20.8%) · shield 76 (1.6%) · cleanse 2908 (60.4%)

Gate results (all PASS): missFarmWinRateAtMostHumanLike · headToHeadMissFarmNotAhead ·
castCadenceAtLeast1Per30s · energyNotAt100For10s · castShareCompleteAllFourV1.

## 4. Status

J6 escalation SHIPPED (W5 T21, commit `5d8eceb`). Gate GREEN on the three reconcile suites
(48/48 tests, 3 files, vitest exit 0). `tsc --noEmit` exit 1 with 4 pre-existing package errors
(room-do.ts castSchema + reconnect-j4.test.ts) — recorded, not fixed, unrelated to the J6 path.
Win/energy/cast-share reported via T27 `bots.md`.
