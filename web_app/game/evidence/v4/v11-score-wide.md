# T60 Evidence: Wire wide target-time detection + score interval recompute

**Date**: 2026-12-20
**Task**: W8 T60 fix r1 — make self-buff tests green via real wiring
**Commit**: `W8 T60 fix r1: wire wide target-time detection + score interval recompute (W8 T60)`

---

## Summary

Fixed the 20/37 self-buff test failures and the 1 cast-economy failure. The
core issue: `processBatch`'s 3rd positional argument (`judgeIntervals`) was
never passed from `commitJudge` — `senderIv` was only inside the `BatchArgs`
object (2nd param) which `processBatch` ignores.

## Changes

### 1. `apps/worker/src/room-do.ts` — commitJudge
- Pass `senderIv` as the 3rd positional argument to `processBatch`:
  `processBatch(this.sql(), {...}, senderIv)`
- This was the central blocker: without it, wide/score intervals never
  reached the judging core and all wide/score tests failed.

### 2. `apps/worker/src/room/self-buff.test.ts` — test input fixes
- **Fixed clock** (`state.nowMs = () => T0`): the harness's default
  `start_at_ms = now + SYNC_START_MS` put the buff start 3.5 s into the
  future relative to the fixed test clock. Pinning `start_at_ms = T0 + 1000`
  gives `startSongMs = -1000` and the buff interval `[-1000, 5000)`
  covers the entire short-pool target range (0–4000 ms).
- **seq input fixes**: judge batch seq must start at 1 (activation resets
  `last_seq` to NULL). All C5 timing tests and score tests previously used
  `seq: 2` (or `seq: 3` for one test) → changed to `seq: 1` (or `seq: 2`
  when a preceding judge batch exists in the same test).
- **reconnect tests**: after re-join, read `socket_gen` from the players
  row instead of hard-coding `socketGen: 2` (the join handler bumps it
  from the previous value, which is 1, so it becomes 2 — but reading it
  is correct and robust).
- **Removed `void hostT`** — `hostT` was undefined; the variables
  `headT`/`tailT` are the ones in scope.

### 3. `apps/worker/src/room/judge.ts` — clean up T60-TRACE
- Removed the `console.log` T60-TRACE debug statement in `processBatch`.

### 4. `apps/worker/src/room-do.ts` — clean up T60-AB
- Removed the `console.log` T60-AB debug statement in `activeBuffIntervals`.

### 5. `apps/worker/src/room/cast-economy.test.ts`
- `unsupported_in_v1` test now points at `collide` (the last remaining v1.1
  row after T60 promoted `score` and `wide` to v1).

### 6. `apps/worker/src/skill-gates.test.ts`
- V1 count updated: 9 → 11 (added `score` + `wide`).
- V1.1 count updated: 3 → 1 (only `collide` remains).

### 7. `packages/shared/src/bots.ts`
- `CASTABLE_SHARE_IDS`: filter out `scoreBoost`/`wideTiming` kinds (self-buffs
  are not castable in the share gate).
- Gate field renamed `castShareCompleteAllTwelveV1` →
  `castShareCompleteAllElevenV1` (N=11 after T60).

### 8. `packages/shared/src/bots.test.ts`
- Gate 4 test renamed to "all eleven V1 skills (T60: N=11)".
- `expect(SHARE_IDS).toHaveLength(11)` and
  `expect(report.gates.castShareCompleteAllElevenV1).toBe(true)`.

## Test counts (before → after)

| suite | before | after |
|---|---|---|
| worker self-buff (37 tests) | 17 pass / 20 fail | **37 pass / 0 fail** |
| worker full (564 tests) | — | **564 pass / 0 fail** |
| shared (142 tests) | — | **142 pass / 0 fail** |
| web (818 tests) | — | **812 pass / 6 skipped / 0 fail** |
