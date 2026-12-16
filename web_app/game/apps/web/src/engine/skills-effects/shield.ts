/**
 * Shield — defensive state.
 *
 * Gameplay rules (from §S row 3 & E3 #43 / E6 timeline):
 * - Defensive state with cap = durationMs (8 s). The shield lasts exactly
 *   durationMs ms; it is NOT renewable while active.
 * - Consumed on block: when the shielded player would be hit, the shield
 *   absorbs the attack and is immediately consumed (set to inactive). The
 *   blocked cast still costs the attacker energy/cooldown (per E6: "Blocked
 *   cast still costs attacker").
 * - Steady aura outline on `scifi_panel_chamfer` family (E3 #43): a steady
 *   low-alpha outline rendered around the player while the shield is active.
 *   No sine-wave pulse or animated flicker — just a constant outline.
 * - Immunity: while the shield is active, the player has immunity from
 *   incoming attacks (the shield block itself is the immunity mechanism).
 * - renderEffect: kind "none" — the visual is a UI-state outline, not a
 *   Pixi filter applied to a layer.
 */
export type ShieldState = {
  /** True when the shield is active (has not been consumed yet). */
  active: boolean;
  /** Milliseconds remaining until the shield expires naturally. */
  remainingMs: number;
  /** Milliseconds when the shield was activated (for immunity tracking). */
  activatedAtMs: number;
};

/** Create a new shield state, active for durationMs ms. */
export function createShieldState(durationMs: number): ShieldState {
  return {
    active: true,
    remainingMs: durationMs,
    activatedAtMs: Date.now(),
  };
}

/** Apply shield damage — consume the shield if active, return whether block occurred. */
export function applyShieldDamage(
  shield: ShieldState,
  nowMs: number
): { block: boolean; shieldAfter: ShieldState } {
  if (!shield.active) {
    return { block: false, shieldAfter: shield };
  }

  // Consume the shield on block — it's a one-shot defense
  const shieldAfter: ShieldState = {
    active: false,
    remainingMs: 0,
    activatedAtMs: shield.activatedAtMs,
  };

  return { block: true, shieldAfter };
}

/** Check if shield is active and still has time remaining. */
export function isShieldActive(shield: ShieldState): boolean {
  return shield.active && shield.remainingMs > 0;
}

/** Update shield remaining time by delta ms. Returns the updated shield state. */
export function updateShield(shield: ShieldState, deltaMs: number): ShieldState {
  const newRemaining = shield.remainingMs - deltaMs;
  return {
    ...shield,
    remainingMs: Math.max(0, newRemaining),
  };
}