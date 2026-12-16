# J4 Reconnect Race Evidence

**Task:** T15 — W6 J4 reconnect race (inherited); W7 final-fix I6 — the test now
exercises the REAL cast handler path instead of a hand-rolled scenario.

**The test:** `web_app/game/apps/worker/src/room/reconnect-j4.test.ts`
(describe "reconnect — J4 reconnect race (skill cast state preservation)"), 2 tests.
Both drive `RoomDO.webSocketMessage` with real wire frames through
`makeState()` (node:sqlite Durable Object harness) — the production handler, not a
scenario mock.

## What "J4" means

A player who disconnects and reconnects during/after a skill cast must retain the
cast's durable state. What's durable and what's not:

- **Durable (SQLite `players` columns, W7 migration)**: `energy`, `last_cast_ms`
  (cooldown anchor), `last_cast_seq` (replay guard), `pending_forfeit`,
  `connected`, `has_shield`, `immunity_end_ms`.
- **NOT durable by design** (documented shortcut at `handleCast`): in-flight
  telegraph/land timers, the `obscureActive` / `pendingLandAt` in-memory maps —
  a DO restart drops them. W7-acceptable.

## Test 1 — flip cast, disconnect, reconnect (cost 45)

Setup (`setupCastRound`): both players join, both `client_ready` (the SECOND
`client_ready` activates the round), `UPDATE room SET phase='PLAYING'` after both,
then `UPDATE players SET energy = 100` for the host.

1. Real cast frame: `{ type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 }`.
   Assertions on the `players` row immediately after:
   - `energy === 100 − SKILLS.flip.cost` (exactly 45, registry-driven — not flat 20)
   - `last_cast_ms > 0` (cooldown anchor set)
   - `last_cast_seq === 1` (replay guard advanced)
   - `connected === 1`
2. `doer.webSocketClose(host)` — the drop.
3. Rejoin: new socket, `{ type: "join", displayName: "Host", resumeToken }` where
   `resumeToken` is read from the ORIGINAL socket's `state_self` frame.
4. Post-reconnect assertions:
   - `connected === 1` (rejoined)
   - `energy === 100 − 45` (deducted energy SURVIVED — not refunded, not
     re-deducted)
   - `last_cast_ms` and `last_cast_seq` unchanged from pre-disconnect
   - `pending_forfeit === 0` (reconnect inside the 30 s window cancels the armed
     forfeit)

## Test 2 — blur cast, reconnect, replay no-op (cost 35)

Same setup with `skillId: "blur"`. After the cast + disconnect + reconnect, the
rejoined socket re-sends the IDENTICAL cast frame (`seq: 1`):

- `energy` still `100 − 35` (no double deduction)
- `again.sent.length` unchanged (ZERO frames in reply — the `seq <= last_cast_seq`
  guard makes a replay a SILENT atomic no-op, no `fx_rejected`, nothing at all)

## Verification record

`npx vitest run apps/worker/src/room/reconnect-j4.test.ts` → 2 passed (run in the
W7 final-fix wave; see `task-FINAL-fix-report.md` gate outputs).

---

**Note:** recorded locally, not committed (operator freeze in effect). The earlier
hand-scenario table (fake "disconnect_generation", "forfeit deadline armed/cancelled"
rows with no test behind them) is superseded by the two tests above — every claim in
this file now maps to an assertion in `reconnect-j4.test.ts`.
