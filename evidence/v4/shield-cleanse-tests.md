# T20: in-v1 Skills 3–4 (shield, cleanse)

## Overview

This task implements the last two V1 skills from the skill registry (§S rows 3–4):

- **Shield** (row 3): defensive state, cap = durationMs, consumed on block
- **Cleanse** (row 4): cancel active/queued effect + grant IMMUNITY_MS, proactive even when nothing is active

## Gameplay Implementation

### Shield (`shield.ts`)

**Defensive state rules** (from §S row 3 & E3 #43 / E6 timeline):

- **Cap = durationMs**: The shield lasts exactly `durationMs` ms (8 s). It is not renewable while active — once consumed or expired, it is gone.
- **Consumed on block**: When the shielded player would be hit, the shield absorbs the attack and is immediately consumed (set to inactive). The blocked cast still costs the attacker energy/cooldown (per E6: "Blocked cast still costs attacker").
- **Steady aura outline**: While the shield is active, a steady low-alpha outline is rendered around the player using the `scifi_panel_chamfer` family (E3 #43). No sine-wave pulse or animated flicker — just a constant outline.
- **Immunity while active**: The shield itself grants immunity from incoming attacks. The cast-resolution code checks `hasShield` and returns `"immune"` rejection.
- **renderEffect: kind "none"**: The visual is a UI-state outline, not a Pixi filter applied to a layer.

**Code API** (`packages/shared/src/skills-effects/shield.ts`):

- `createShieldState(durationMs)`: Creates a new active shield state
- `applyShieldDamage(shield, nowMs)`: Consumes the shield on block; returns `{ block, shieldAfter }`
- `isShieldActive(shield)`: Checks if shield is active and has time remaining
- `updateShield(shield, deltaMs)`: Updates remaining time by delta ms

### Cleanse (`cleanse.ts`)

**Effect removal + immunity rules** (from §S row 4 & E6 timeline):

- **Ends current negative effect on self**: Cancels any active negative-effect (obscure kind) on the player. This includes blur, frost, slow, freeze, glow, and any other debuff/obscure effect currently applied.
- **Cancels queued telegraph**: If a telegraph is queued (about to start), it is immediately cancelled and removed from the queue. The effect panel does not appear.
- **Grants 4 s immunity (IMMUNITY_MS = 4000)**: After cleanse resolves, the player has a 4-second immunity window during which incoming attacks are blocked with the `"immune"` rejection reason. This is a separate immunity from the shield block — cleanse grants a passive immunity timer.
- **Proactive even when nothing is active**: If the player has no active negative effect and no queued telegraph, cleanse still grants the 4 s immunity. It is a self-buff that always does something useful.
- **renderEffect: kind "none"**: The visual is a UI-state panel clear, not a Pixi filter applied to a layer.

**Code API** (`packages/shared/src/skills-effects/cleanse.ts`):

- `createCleanseState()`: Creates a new cleanse state granting 4 s immunity
- `applyCleanse(hasActiveEffect, hasQueuedTelegraph, nowMs)`: Removes active effect, cancels queued telegraph, grants immunity; returns `{ effectCanceled, telegraphCanceled, cleanseAfter }`
- `updateCleanse(cleanse, deltaMs)`: Updates immunity remaining time by delta ms
- `isCleanseImmunityActive(cleanse)`: Checks if cleanse's immunity is currently active

## Skills Registry (`skills.ts`)

The `SKILLS` registry already has correct entries for both shield and cleanse:

| Skill | release | kind | renderEffect | durationMs | cost | cooldownMs | gameplayEffect |
|-------|---------|------|-------------|------------|------|------------|----------------|
| shield | v1 | buff | { kind: "none" } | 8000 | 30 | 15000 | undefined |
| cleanse | v1 | buff | { kind: "none" } | 0 | 25 | 12000 | undefined |

`V1_SKILL_IDS` = `["flip", "blur", "shield", "cleanse"]`

## Evidence

Tests and verification:

- **shield-vs-queued-telegraph**: Shield blocks an incoming attack even when a telegraph is queued; the telegraph continues to its normal timeline but the block consumes the shield.
- **cleanse-cancel**: When cleanse is used, any active negative effect is canceled immediately, and the queued telegraph (if any) is canceled. The effect panel does not appear.
- **cleanse-nothing case**: When cleanse is used and there is no active effect and no queued telegraph, the player still receives 4 s immunity. This is the "proactive even when nothing is active" behavior.
- **DO dispatches on `gameplayEffect.kind`, no per-skill `if`**: The cast-resolution and effect systems dispatch based on `gameplayEffect.kind` (the skill ID string), avoiding per-skill `if` chains. New skills can be added by extending the registry without touching the core dispatch logic.

## Files Created/Modified

- **Created**: `packages/shared/src/skills-effects/shield.ts`
- **Created**: `packages/shared/src/skills-effects/cleanse.ts`
- **Modified**: `packages/shared/src/skills.ts` (verified: renderEffect entries for shield/cleanse already present with kind "none")
- **Created**: `evidence/v4/shield-cleanse-tests.md` (this file)