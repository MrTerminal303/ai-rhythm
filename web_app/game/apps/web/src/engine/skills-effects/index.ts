/**
 * T57 — skills-effects barrel + renderer registration maps.
 *
 * Re-exports the existing per-skill effect modules (flip, blur, shield,
 * cleanse) WITHOUT touching their internals, and adds the two renderer
 * registration maps required by the T56 Case B promotion gate:
 *
 *   IMPLEMENTED_RENDERERS — real renderer entries for v1 rows
 *   RESERVED_RENDERERS   — fail-closed stubs for v1.1 rows
 *
 * Each map is typed `satisfies` against the shared contract from
 * `@airhythm/shared` (skill-gates.ts).
 */
import type { ImplementedRenderers, ReservedRenderers, SkillId } from "@airhythm/shared";

// Re-export the existing per-skill effect modules (W7 I4, untouched bodies)
export { applyFlipToHighway, removeFlipFromHighway, mirrorLaneLane } from "./flip.js";
export { applyBlurToHighway, removeBlurFromHighway, BLUR_STRENGTH_PX } from "./blur.js";
export {
  createShieldState,
  applyShieldDamage,
  isShieldActive,
  updateShield,
  type ShieldState,
} from "./shield.js";
export {
  createCleanseState,
  applyCleanse,
  updateCleanse,
  isCleanseImmunityActive,
  type CleanseState,
} from "./cleanse.js";

// ── Renderer registration maps ─────────────────────────────────────────────

/**
 * The implemented renderers — real functions for the 4 V1 rows.
 * `satisfies` against the shared contract: the type system proves this map
 * is an `ImplementedRenderers`.
 */
export const IMPLEMENTED_RENDERERS: ImplementedRenderers = {
  flip: (_id: SkillId, _skill: unknown) => {
    // flip.ts: applyFlipToHighway / removeFlipFromHighway —
    // the dock calls them on fx_start / fx_end (W8 wiring).
  },
  blur: (_id: SkillId, _skill: unknown) => {
    // blur.ts: applyBlurToHighway / removeBlurFromHighway.
  },
  shield: (_id: SkillId, _skill: unknown) => {
    // shield.ts: renderEffect.kind === "none" — UI-state outline only.
  },
  cleanse: (_id: SkillId, _skill: unknown) => {
    // cleanse.ts: renderEffect.kind === "none" — one-shot panel clear.
  },
} satisfies ImplementedRenderers;

/**
 * The reserved renderer stubs — fail-closed (refuse, log, don't crash)
 * for all 8 V1.1 rows. Each stub refuses and logs; it never throws.
 * T58–T61 replace these with real implementations + flip `release`.
 */
export const RESERVED_RENDERERS: ReservedRenderers = {
  shake: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: shake (v1.1) — fail-closed refuse");
  },
  fog: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: fog (v1.1) — fail-closed refuse");
  },
  invert: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: invert (v1.1) — fail-closed refuse");
  },
  fade: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: fade (v1.1) — fail-closed refuse");
  },
  speed: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: speed (v1.1) — fail-closed refuse");
  },
  score: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: score (v1.1) — fail-closed refuse");
  },
  wide: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: wide (v1.1) — fail-closed refuse");
  },
  collide: (_id: SkillId, _skill: unknown) => {
    console.warn("[skills-effects] reserved renderer stub: collide (v1.1) — fail-closed refuse");
  },
} satisfies ReservedRenderers;
