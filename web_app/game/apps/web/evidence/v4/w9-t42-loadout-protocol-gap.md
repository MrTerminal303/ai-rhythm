# W9 T42 / T18 — loadout and cast protocol source audit — 2026-12-27

Status: **SOURCE GAP / NOT IMPLEMENTED / NOT RUN**. This is a read-only source audit with a recommended implementation contract. No protocol, database, UI, or cast-handler changes were made for this gap because a partial change would either break existing T18 tests and clients or leave the authority hole in place.

## Normative requirements

`web_app/PLAN-4week.md` pins:

- T17: loadout validation is `K = min(3, N)`; current `N = 12` released V1 skills.
- T18: the client sends `cast{loadoutSlot, seq}` and the server resolves the `skillId` from the match-locked loadout.
- T42: present 12 registry-driven skill cards; choose exactly 3 distinct skills; lock after Ready; no between-round changes in V1; keyboard-operable; receiving/server side validates invalid selections too.
- HUD task T23: cost ticks follow equipped loadout order (keys 1/2/3), not a hard-coded subset.

## Observed implementation

| Layer | Source observation | Consequence |
|---|---|---|
| Select route | `apps/web/src/app/select/page.tsx` only calls `redirect("/library")`. | No `/select` three-skill chooser is implemented. |
| Gameplay client | Repository search finds no client `type: "cast"` sender in `apps/web/src`; current cast frames are constructed by Worker tests. | Player cannot use a real in-game skill dock to cast selected skills. |
| Shared protocol | `packages/shared/src/protocol.ts` `castSchema` requires client-supplied `skillId` and `loadoutSlot: "p1" | "p2"`. | It accepts an arbitrary released registry ID, not a slot within an equipped 3-skill selection. |
| Worker | `apps/worker/src/room-do.ts` `handleCast()` reads `skillId` from the parsed client frame and resolves `SKILLS[skillId]`. Its M4 check only verifies that `loadoutSlot` matches the authenticated player's p1/p2 room slot. | The Worker does not resolve the skill from a stored loadout. A client can choose any V1 registry skill regardless of intended equipped selection. |
| Persistence | `apps/worker/src/room/schema.ts` `W5_PLAYERS_DDL` persists energy, last-cast time/sequence, immunity and shield state, but no skill loadout or loadout-match binding. | There is no authoritative match-locked selection to resolve against or restore on reconnect. |
| HUD | `apps/web/src/ui/hud-pixi.ts` `_initCostTicks()` hard-codes `flip`, `blur`, `shield`, `cleanse`. | It does not render the three equipped skills by selection order and still represents only the original four skill costs. |

## Why a local-only patch is unsafe

Changing only `castSchema` or only the DO handler would leave an incomplete wire contract. Changing only `/select` would allow the UI to display a selection that the server does not store or enforce. A UI-side skill allow-list is not an authority boundary. Existing Worker tests deliberately send direct `skillId` values and will need migration to the new contract together with reconnect, replay, ordering, rejection precedence, and effect-frame tests.

There is also a naming collision: the current `loadoutSlot` field is `p1` / `p2` and identifies the *player's room slot*. It is not one of the player's three skill positions. The existing outgoing `fx_*` frames use the same p1/p2 concept. T18's client cast field needs an unambiguous semantic definition before any protocol edit.

## Recommended complete implementation shape

This is a design recommendation to use when the T42 repair is started; it is not yet implemented:

1. **Persist the chosen 3 IDs per player and match.** Add a bounded canonical representation (e.g. three-element JSON + match ID or equivalent normalized rows) with migration/backfill behavior for rooms created before the new code. A stored loadout must be tied to the active `match_id`; no mid-match mutation.
2. **Use server validation at both ingress and commit.** Require exactly `K = 3` distinct known IDs from `release === "v1"` for the current N=12 baseline. Reject fewer, more, duplicates, unknown IDs, unavailable IDs, malformed JSON/shape, and stale-match submissions. Validate on the browser boundary for UX, then revalidate in the DO before persistence.
3. **Lock at Ready / match start.** After the first Ready locks the player's choice for that match, later set-loadout frames are rejected until a new match. Between-round state retains the same loadout. A fresh match must deliberately initialize/choose a new loadout.
4. **Cast by skill position, never client skill ID.** Use an explicit skill-position field (1–3) in the client cast frame plus `seq`; resolve the ID from the authenticated player's persisted match loadout inside the DO. Keep player identity (`p1`/`p2`) separate in effect frames. The server owns the cast skill, cost, cooldown, target and release status.
5. **Reconnect and replay invariants.** State snapshots / resume re-offer the locked loadout; reconnect cannot clear or replace it. Cast replay remains a durable no-op. Equal-time cast tie ordering remains deterministic by player slot then sequence.
6. **Drive all UI from registry + authoritative state.** `/select` chooser offers all 12 current V1 registry rows, exactly 3 cards, progress `n/3`, disabled/invalid states and keyboard interaction. Ready locks the selection. HUD dock positions / keys 1, 2, 3 / costs / cooldowns derive from the selected ordered tuple. The client sends skill positions, never IDs.
7. **Test both sides.** Add client and DO cases for 0/1/2, 4+, duplicate, unknown, unavailable, malformed, valid 3, mutation after Ready, mutation between rounds, match change, reconnect, stale match ID, client-supplied skill ID rejection, skill-position range, cast replay, and deterministic tie behavior. Update all existing tests that currently send `{skillId, loadoutSlot: "p1"|"p2", seq}`.

## Acceptance status

- [ ] 12-card chooser / exactly 3 distinct IDs — **NOT IMPLEMENTED**
- [ ] Server-side validation categories — **NOT IMPLEMENTED**
- [ ] Match-bound persistent loadout — **NOT IMPLEMENTED**
- [ ] Ready lock / no between-round swap — **NOT IMPLEMENTED**
- [ ] Client cast sender by skill position — **NOT IMPLEMENTED**
- [ ] Server resolves skill from stored loadout — **NOT IMPLEMENTED**
- [ ] Registry-driven 3-slot HUD dock — **NOT IMPLEMENTED**
- [ ] Two-client / reconnect / replay regression — **NOT RUN**

T42/T18 loadout authority is a **release blocker** until the whole contract is implemented and the user runs the relevant test suites. No partial code was applied for this thread.
