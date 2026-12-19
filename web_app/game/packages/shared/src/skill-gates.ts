/**
 * T57 — skill-gates.ts: shared promotion-gate contracts (T56 Case B machinery).
 *
 * Ships the TYPE definitions + release-validation helper ONLY.
 * The four runtime promotion maps (IMPLEMENTED_GAMEPLAY_HANDLERS, etc.)
 * live in their owning apps (worker / web) and are typed `satisfies` against
 * the shared contracts here.
 *
 * packages/shared must NOT import runtime implementation handlers from
 * apps/worker or apps/web (shared→app dependency the other direction
 * already forbids).
 */
import type { SKILLS, SkillId } from "./skills.js";

// ── Shared promotion-map TYPE definitions ───────────────────────────────────

/**
 * The four promotion maps: each is a Partial<Record<SkillId, thunk>>.
 * "Implemented" = a real implementation is registered. "Reserved" = a
 * fail-closed stub (refuse, log, don't crash).
 *
 * Each entry is a thunk `((ctx?: unknown) => void)` so it can close over
 * the app-local runtime context (highwayLayer: Container, sql, DO state, …)
 * that the real handler/renderer needs, without importing those types into
 * packages/shared (which must stay dependency-free of app types). The
 * `ctx` param is `unknown` at the shared level; the owning app narrows it.
 */
export type PromotionEntry = (ctx?: unknown) => void;
export type ImplementedGameplayHandlers = Partial<Record<SkillId, PromotionEntry>>;
export type ReservedGameplayHandlers = Partial<Record<SkillId, PromotionEntry>>;
export type ImplementedRenderers = Partial<Record<SkillId, PromotionEntry>>;
export type ReservedRenderers = Partial<Record<SkillId, PromotionEntry>>;

// ── Release-validation helper (T56 Case B) ─────────────────────────────────

/**
 * For every `release: 'v1'` skill, BOTH maps must have a real (non-reserved)
 * entry. A `v1.1` row MAY point at reserved. Returns a list of violations
 * (empty = valid).
 */
export function validateReleaseGates(
  v1Ids: readonly SkillId[],
  implementedGameplay: ImplementedGameplayHandlers,
  implementedRenderers: ImplementedRenderers,
  reservedGameplay: ReservedGameplayHandlers,
  reservedRenderers: ReservedRenderers,
): string[] {
  const violations: string[] = [];
  for (const id of v1Ids) {
    if (!(id in implementedGameplay)) {
      violations.push(`v1 row '${id}' has no IMPLEMENTED gameplay handler`);
    }
    if (!(id in implementedRenderers)) {
      violations.push(`v1 row '${id}' has no IMPLEMENTED renderer`);
    }
    // Reserved entries are acceptable for v1.1 rows only — a v1 row pointing
    // at reserved is a contract violation.
    if (id in reservedGameplay) {
      violations.push(`v1 row '${id}' points at RESERVED gameplay stub`);
    }
    if (id in reservedRenderers) {
      violations.push(`v1 row '${id}' points at RESERVED renderer stub`);
    }
  }
  return violations;
}

/**
 * For a single `v1.1` row: it is LEGAL to point at reserved (fail-closed stub).
 * Returns true if the reservation is acceptable for this release tier.
 */
export function isReservationAcceptable(
  release: "v1" | "v1.1",
  id: SkillId,
  reservedGameplay: ReservedGameplayHandlers,
  reservedRenderers: ReservedRenderers,
): boolean {
  if (release === "v1") return false; // v1 rows must have real handlers
  // v1.1: reserved is acceptable if the row IS in a reserved map
  return id in reservedGameplay || id in reservedRenderers;
}
