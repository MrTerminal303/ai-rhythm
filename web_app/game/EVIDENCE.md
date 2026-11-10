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
