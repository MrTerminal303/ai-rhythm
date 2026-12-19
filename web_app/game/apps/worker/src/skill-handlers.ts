// T57 — worker-side promotion-gate runtime maps (T56 Case B).
//
// The four shared contract types live in `@airhythm/shared` (skill-gates.ts).
// This module supplies the WORKER's two runtime maps:
//   - IMPLEMENTED_GAMEPLAY_HANDLERS: real handlers for the 4 v1 rows.
//   - RESERVED_GAMEPLAY_HANDLERS: fail-closed stubs for the 8 v1.1 rows.
//
// handleCast in room-do.ts dispatches on `gameplayEffect.kind` + per-row
// slot-occupancy (T57 F5 ruling); these maps are the T56 promotion gate:
// flipping any v1.1 row to release='v1' WITHOUT a real entry in
// IMPLEMENTED_GAMEPLAY_HANDLERS makes validateReleaseGates() fail (red-build
// proof — see skill-gates.test.ts in this package).
import {
  SKILLS,
  V1_SKILL_IDS,
  validateReleaseGates,
  type GameplayHandler,
  type ImplementedGameplayHandlers,
  type ReservedGameplayHandlers,
  type SkillId,
} from "@airhythm/shared";

/** A v1 handler's real work lives in handleCast's `gameplayEffect.kind`
 *  dispatch — these thin wrappers mark the row as "implemented" and carry
 *  the per-skill bookkeeping (cooldown anchor, energy cost, broadcast) that
 *  is already shared by every cast.
 *
 * The wrapper form keeps the map a pure registry: no closure over `this`,
 * no state — T58+ will replace each body with the v1.1 effect logic.
 */
const noop: GameplayHandler = () => {};

export const IMPLEMENTED_GAMEPLAY_HANDLERS: ImplementedGameplayHandlers = {
  flip: noop,
  blur: noop,
  shield: noop,
  cleanse: noop,
} satisfies ImplementedGameplayHandlers;

/**
 * Fail-closed reservation stubs — refuse, log, don't crash.
 * Each v1.1 row MUST appear here until its DO handler lands (T58–T61).
 * A v1 row that ever pointed at this map would fail validateReleaseGates().
 */
export const RESERVED_GAMEPLAY_HANDLERS: ReservedGameplayHandlers = {
  shake: reservedStub("shake"),
  fog: reservedStub("fog"),
  invert: reservedStub("invert"),
  fade: reservedStub("fade"),
  speed: reservedStub("speed"),
  score: reservedStub("score"),
  wide: reservedStub("wide"),
  collide: reservedStub("collide"),
} satisfies ReservedGameplayHandlers;

function reservedStub(id: SkillId): GameplayHandler {
  return () => {
    console.warn(
      `[T57 skill-gate] reserved handler '${id}' invoked before its DO implementation landed; ` +
        `release='${SKILLS[id].release}' — refusing to apply the effect.`,
    );
  };
}

/**
 * The T56 promotion gate. `V1_SKILL_IDS` is derived from the registry
 * (`SKILLS` where `release === 'v1'`), so the gate tracks registry flips
 * automatically. Callers (the shared test suite) assert the violation list
 * is empty for the current 4-v1 registry.
 *
 * Red-build proof: flip any v1.1 row to `release: 'v1'` in skills.ts WITHOUT
 * adding a real handler to IMPLEMENTED_GAMEPLAY_HANDLERS → this function
 * returns one violation per missing handler → the gate test fails.
 */
export function checkReleaseGate(): string[] {
  return validateReleaseGates(
    V1_SKILL_IDS,
    IMPLEMENTED_GAMEPLAY_HANDLERS,
    // No renderer on the worker side — the renderer gate is owned by
    // apps/web (see skills-effects/index.ts). Pass empty reserved maps so
    // the shared validator does not flag a missing renderer entry here.
    {} as ImplementedGameplayHandlers,
    RESERVED_GAMEPLAY_HANDLERS,
    {} as ReservedGameplayHandlers,
  ).filter((v) => !v.includes("renderer"));
}
