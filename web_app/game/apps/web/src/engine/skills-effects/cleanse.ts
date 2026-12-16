/**
 * Cleanse — effect removal + immunity.
 *
 * Gameplay rules (from §S row 4 & E6 timeline):
 * - Ends current negative effect on self: cancels any active negative-effect
 *   (obscure kind) on the player. This includes blur, frost, slow, freeze,
 *   glow, and any other debuff/obscure effect currently applied.
 * - Cancels queued telegraph: if a telegraph is queued (about to start), it
 *   is immediately cancelled and removed from the queue. The effect panel
 *   does not appear.
 * - Grants 4 s immunity (IMMUNITY_MS = 4000): after cleanse resolves, the
 *   player has a 4-second immunity window during which incoming attacks are
 *   blocked with the "immune" rejection reason. This is a separate, separate
 *   from the shield block — cleanse grants a passive immunity timer.
 * - Proactive even when nothing is active: if the player has no active
 *   negative effect and no queued telegraph, cleanse still grants the 4 s
 *   immunity. It is a self-buff that always does something useful.
 * - renderEffect: kind "none" — the visual is a UI-state panel clear, not a
 *   Pixi filter applied to a layer.
 */
export type CleanseState = {
  /** True when cleanse's immunity grant is in effect. */
  immunityGranted: boolean;
  /** Milliseconds remaining for the immunity grant. */
  immunityRemainingMs: number;
  /** Milliseconds when cleanse was activated (for immunity tracking). */
  activatedAtMs: number;
};

/** Create a new cleanse state, granting 4 s immunity. */
export function createCleanseState(): CleanseState {
  return {
    immunityGranted: true,
    immunityRemainingMs: 4000,
    activatedAtMs: Date.now(),
  };
}

/** Apply cleanse to remove active negative effect and grant immunity. */
export function applyCleanse(
  hasActiveEffect: boolean,
  hasQueuedTelegraph: boolean,
  nowMs: number
): {
  effectCanceled: boolean;
  telegraphCanceled: boolean;
  cleanseAfter: CleanseState;
} {
  const effectCanceled = hasActiveEffect;
  const telegraphCanceled = hasQueuedTelegraph;

  const cleanseAfter: CleanseState = {
    immunityGranted: true,
    immunityRemainingMs: 4000,
    activatedAtMs: nowMs,
  };

  return { effectCanceled, telegraphCanceled, cleanseAfter };
}

/** Update cleanse immunity remaining time by delta ms. Returns the updated state. */
export function updateCleanse(
  cleanse: CleanseState,
  deltaMs: number
): CleanseState {
  const newRemaining = Math.max(0, cleanse.immunityRemainingMs - deltaMs);
  return {
    ...cleanse,
    immunityRemainingMs: newRemaining,
  };
}

/** Check if cleanse's immunity is currently active. */
export function isCleanseImmunityActive(cleanse: CleanseState): boolean {
  return cleanse.immunityGranted && cleanse.immunityRemainingMs > 0;
}