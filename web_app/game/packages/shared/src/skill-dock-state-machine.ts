/**
 * Skill Dock State Machine (E4) — per-slot, data-driven from §S.
 *
 * One state machine applied uniformly to every §S row where release=v1.
 * Per-skill visual differences (icon shape, cost digit, aura vs ring) are
 * read from the row, not re-specified here.
 *
 * States (from PLAN-4week.md §E4):
 *   Ready         — energy ≥ cost, off cd, not blocked
 *   Low energy    — energy < cost
 *   Cooling       — cd remaining > 0
 *   Active        — server says buff active (e.g. shield up to 8 s)
 *   Cast confirmed — server accepted
 *   Blocked by phase — first 8 s / last 5 s / not PLAYING
 *   Rejected      — fx_rejected
 */
export type DockSlotState =
  | "ready"
  | "low-energy"
  | "cooling"
  | "active"
  | "cast-confirmed"
  | "blocked-by-phase"
  | "rejected";

/**
 * Dock slot data driven from §S. One slot per equipped skill.
 * The slot order follows the equipped loadout (subset of §S rows,
 * chosen in T42) → keys 1/2/3 (rebindable).
 */
export interface DockSlotDeps {
  /** Energy 0–100, owned by the Durable Object; client predicts. */
  energy: number;
  /** Per-skill cooldown remaining in ms. */
  cooldownRemainingMs: number;
  /** Per-skill active buff duration remaining in ms. */
  activeBuffRemainingMs: number | undefined;
  /** Server-cast stamp: when the cast was authoritatively accepted. */
  castAtMs?: number;
  /** True while the player is in the first 8 s of the song. */
  first8s: boolean;
  /** True while the player is in the last 5 s of the song. */
  last5s: boolean;
  /** True while the player is in PLAYING phase. */
  inPlaying: boolean;
  /** Callback to notify parent of state change. */
  onStateChange?: (slotIndex: number, state: DockSlotState) => void;
  /** The skill ID for this slot (from §S V1 rows). */
  skillId: "flip" | "blur" | "shield" | "cleanse";
}

import { SKILLS } from "./skills.js";

/**
 * Update the dock slot state machine. Returns the new state.
 * All per-skill data (kind, cost) is read from the §S registry (SKILLS) —
 * no hard-coded skill-name branches.
 */
export function updateDockSlotState(
  deps: DockSlotDeps
): DockSlotState {
  const { energy, cooldownRemainingMs, activeBuffRemainingMs, castAtMs,
    first8s, last5s, inPlaying, skillId } = deps;

  // --- Blocked by phase: first 8 s / last 5 s / not PLAYING ---
  if (!inPlaying || first8s || last5s) {
    return "blocked-by-phase";
  }

  // --- Cast confirmed: server just accepted the cast ---
  if (castAtMs !== undefined && castAtMs > Date.now() - 150) {
    return "cast-confirmed";
  }

  // --- Active: buff rows have active duration (registry-driven: kind === "buff") ---
  // Only buff rows (shield, cleanse) show as active while a buff duration is
  // remaining. Obscure rows (flip, blur) are not buffs, so their active state
  // is handled differently (see Rejected/Ready).
  if (SKILLS[skillId].kind === "buff" && activeBuffRemainingMs !== undefined) {
    if (activeBuffRemainingMs > 0) {
      return "active";
    }
    // Shield just expired — fall through to cooldown state
  }

  // --- Cooling: cooldown remaining > 0 ---
  if (cooldownRemainingMs > 0) {
    return "cooling";
  }

  // --- Low energy: energy < cost (cost read from the §S registry) ---
  const cost = SKILLS[skillId].cost;
  if (energy < cost) {
    return "low-energy";
  }

  // --- Ready: everything else ---
  return "ready";
}