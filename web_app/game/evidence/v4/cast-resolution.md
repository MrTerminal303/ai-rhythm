# T18 — Cast Protocol + Resolution (D18) — Evidence

**W7 final-fix C1 (ruling 8): the stale standalone `packages/shared/src/cast-resolution.ts`
module has been REMOVED** — it had zero importers; all cast-resolution semantics live
in the DO handler. This file now documents what `handleCast` in
`apps/worker/src/room-do.ts` ACTUALLY ships, with the test anchor for every claim.

**Test anchors:**
- Precedence / replay / M4 / resolution: `apps/worker/src/room/cast-economy.test.ts`
  (describes "cast economy — fx_rejected precedence" + "cast economy — resolution")
- Reconnect preservation: `apps/worker/src/room/reconnect-j4.test.ts`
- Schema columns: `apps/worker/src/room/schema.test.ts`
- Wire frame shapes + rejection-code union: `packages/shared/src/protocol.ts`
  (`CastRejectionCode`, `fxBlockedSchema`, `fxRejectedSchema`, `fxEndSchema`,
  `fxStartSchema`, `fxTelegraphSchema`)

## What ships

### Entry: `handleCast` (room-do.ts)

Pipeline, in order:

1. **Attachment** — unjoined sockets are ignored (`att === null || !att.joined`).
2. **Parse** — `castSchema.safeParse`; parse failure → `{ type: "error", code: "bad_batch" }`
   to the sender only (never broadcast).
3. **M4 slot check** — the wire `loadoutSlot` must equal the SENDER's own attachment slot
   (`p1` if `att.slot === 1`, else `p2`); mismatch → `bad_batch`.
   (Test: cast-economy "M4: loadoutSlot that is not the sender's own slot → bad_batch".)
4. **Replay guard FIRST** — `SELECT last_cast_seq`; `seq <= last_cast_seq` → **silent
   atomic no-op**: no frame sent, no cost, no state change.
   (Test: cast-economy "replay: seq <= last_cast_seq is a SILENT no-op".)
5. **Fixed rejection precedence** (all as sender-only `fx_rejected` frames — NOT
   `{type:"error"}`, NOT broadcast):
   1. `wrong_phase` — room phase is not `PLAYING`
   2. `cooldown` — `now - last_cast_ms < skill.cooldownMs` (per-skill, registry-driven;
      NOT a flat constant)
   3. `insufficient_energy` — `energy < skill.cost`
   4. `immune` — the TARGET's `immunity_end_ms > now` (obscure skills only; checked
      against the opponent's row, not the caster's)
   5. `overlap` — target has an incoming telegraph or an active obscure window
      (per-DO in-memory `obscureActive` / `pendingLandAt` maps)
   6. `unsupported_in_v1` — registry row with `release !== "v1"` parses but is refused

   Note: checks 4–5 only exist on the obscure path, so for self-cast buff skills
   (shield/cleanse) the effective order is 1, 2, 3, 6.
   (Tests: one cast-economy `it` per code, "wrong_phase …", "cooldown >
   insufficient_energy …", "insufficient_energy rejects without cost …",
   "immune rejects …", "overlap rejects …", "unsupported_in_v1 …".)

### Cost model — registry-driven, per-skill

- Successful cast deducts `SKILLS[skillId].cost` (shared registry): flip 45, blur 35,
  shield 30, cleanse 25. **There is no flat "20 energy" cost.**
- The rejection code `insufficient_energy` fires when `energy < skill.cost`.
- Cooldown is per-skill (`skill.cooldownMs`), anchored at `last_cast_ms = now`.
- Energy column clamped 0–100; gains come from the judge damage/grade channels
  (`judge.ts`, capped per-player — see `judge-energy.test.ts`).

### Resolution — obscure skills (flip/blur)

- **Normal path**: transaction — `UPDATE players SET energy = energy - cost,
  last_cast_ms = now, last_cast_seq = seq` + set in-memory `pendingLandAt` /
  `obscureActive` — then broadcast `fx_start` (with `skillId` — M5 — and `playerId`)
  + `fx_telegraph` (with `skillId`, `targetSlot`). The obscure lands on the target at
  `+1000 ms` (`setTimeout` → `landObscure`), which grants the target its
  received-attack energy (+6 under the D70 damage caps, I2.3) and keeps the active
  obscure window (`durationMs`).
  (Test: cast-economy "obscure resolve: fx_start carries skillId (M5),
  fx_telegraph carries skillId + targetSlot; attacker pays registry cost +
  cooldown anchor".)
- **Blocked-cast-pays (§8.5.6)**: if the target's `has_shield === 1`, the shield is
  consumed (`has_shield = 0`), the attacker STILL pays cost + cooldown anchor, and the
  broadcast frame is `fx_blocked` (NOT `fx_start`) — with `broadcastState()` so both
  clients see the new energy.
  (Test: cast-economy "blocked cast: target's shield consumed, attacker still pays,
  fx_blocked broadcast (NOT fx_start)".)

### Resolution — buff skills (shield/cleanse)

- **shield**: transaction — pay + `UPDATE players SET has_shield = 1`; broadcast
  `fx_start`; a `+durationMs` (8000 ms) timer clears `has_shield` and sends `fx_end`.
  (Test: cast-economy "shield self-cast: has_shield = 1, pays cost, fx_start broadcast".)
- **cleanse**: transaction — pay + clear own `pendingLandAt` / `obscureActive` +
  `UPDATE players SET immunity_end_ms = now + 4000`; broadcast `fx_start`; a
  `+4000 ms` timer sends `fx_end`.
  (Test: cast-economy "cleanse self-cast: grants 4 s immunity, clears own obscure
  tracking, pays cost".)

### Frame lifecycle (what's real)

| Frame | Sent when | Notes |
|---|---|---|
| `fx_start` | successful resolution, broadcast to all recipients | carries `skillId` + `playerId` |
| `fx_telegraph` | with `fx_start` (cast time), and at land time (state-only; the land broadcast is `void`-ed, no duplicate frame) | carries `skillId` + `targetSlot` |
| `fx_blocked` | target's shield consumed the cast; attacker still pays | broadcast; NOT `fx_start` |
| `fx_rejected` | any precedence rejection, sender-only | carries the rejection code |
| `fx_end` | shield expiry (`+durationMs`) or cleanse immunity expiry (`+4000 ms`) | broadcast |
| `{type:"error", code:"bad_batch"}` | cast schema parse failure OR M4 slot mismatch | sender-only |

### Durability + restart limits (the documented shortcut)

- **Durable**: `players.energy`, `last_cast_ms`, `last_cast_seq`, `immunity_end_ms`,
  `has_shield` — all SQLite columns (added by `ensureSchema` W4→W5 migration; verified
  in `schema.test.ts`). A reconnecting player retains deducted energy, the cooldown
  anchor, and the replay guard. (Test: `reconnect-j4.test.ts`.)
- **Shortcut (documented at handleCast)**: in-flight telegraph/land timers, the
  `obscureActive` and `pendingLandAt` maps live in DO memory only — a DO restart drops
  them. W7-acceptable; upgrade to `scheduled_events` persistence when effects must
  survive restarts.

### Reconnect race (J4)

`reconnect-j4.test.ts` exercises the REAL handler path (a real `cast` frame, energy
asserted to drop by exactly the registry cost):
- **Test 1** (flip, cost 45): cast → energy `100 − 45`, `last_cast_ms > 0`,
  `last_cast_seq = 1`, `connected = 1`; then `webSocketClose` + rejoin with the
  `resumeToken` from `state_self` → all five values preserved, `pending_forfeit = 0`
  (reconnect inside the window cancels the armed forfeit).
- **Test 2** (blur, cost 35): same, then REPLAY the identical cast frame
  (`seq: 1`) after reconnect → energy unchanged, ZERO new frames sent (atomic no-op).

### What no longer exists

- `packages/shared/src/cast-resolution.ts` — **deleted** in this fix wave (C1 ruling
  8); zero importers repo-wide at deletion. The rejection-code union `CastRejectionCode`
  and the frame schemas remain in `packages/shared/src/protocol.ts` (single definition).
