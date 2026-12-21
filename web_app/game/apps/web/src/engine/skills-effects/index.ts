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
 *
 * Each entry is a zero-arg thunk so it can close over the runtime context
 * the real functions need (a `highwayLayer: Container`, the renderer's
 * effect state) without importing those types into packages/shared.
 */
import { applyFlipToHighway, removeFlipFromHighway, mirrorLaneLane } from "./flip.js";
import { applyBlurToHighway, removeBlurFromHighway, BLUR_STRENGTH_PX } from "./blur.js";
import {
  applyShakeToHighway,
  removeShakeFromHighway,
  getShakeState,
  getCollideOffsetForLane,
} from "./shake.js";
import { applyFogToHighway, removeFogFromHighway } from "./fog.js";
import { applyInvertToHighway, removeInvertFromHighway } from "./invert.js";
import {
  createShieldState,
  applyShieldDamage,
  isShieldActive,
  updateShield,
  type ShieldState,
} from "./shield.js";
import {
  createCleanseState,
  applyCleanse,
  updateCleanse,
  isCleanseImmunityActive,
  type CleanseState,
} from "./cleanse.js";
import {
  applyFadeToHighway,
  removeFadeFromHighway,
  getFadeState,
  computeFadeAlpha,
} from "./fade.js";
import {
  applySpeedToHighway,
  removeSpeedFromHighway,
  getSpeedState,
  computeEffectiveScrollPxPerMs,
} from "./speed.js";
import {
  applyCollideToHighway,
  removeCollideFromHighway,
  collideDisplacePx,
  laneInputUnaffectedByCollide,
} from "./collide.js";
import type { Container } from "pixi.js";
import type {
  ImplementedRenderers,
  ReservedRenderers,
} from "@airhythm/shared";

// Re-export all symbols so consumers can import from this barrel.
export {
  applyFlipToHighway,
  removeFlipFromHighway,
  mirrorLaneLane,
  applyBlurToHighway,
  removeBlurFromHighway,
  BLUR_STRENGTH_PX,
  applyShakeToHighway,
  removeShakeFromHighway,
  getShakeState,
  getCollideOffsetForLane,
  applyFogToHighway,
  removeFogFromHighway,
  applyInvertToHighway,
  removeInvertFromHighway,
  createShieldState,
  applyShieldDamage,
  isShieldActive,
  updateShield,
  type ShieldState,
  createCleanseState,
  applyCleanse,
  updateCleanse,
  isCleanseImmunityActive,
  type CleanseState,
  applyFadeToHighway,
  removeFadeFromHighway,
  getFadeState,
  computeFadeAlpha,
  applySpeedToHighway,
  removeSpeedFromHighway,
  getSpeedState,
  computeEffectiveScrollPxPerMs,
  applyCollideToHighway,
  removeCollideFromHighway,
  collideDisplacePx,
  laneInputUnaffectedByCollide,
};

// ── Renderer registration maps ─────────────────────────────────────────────

/**
 * Runtime context for renderer entries. The web engine supplies
 * `highwayLayer` when wiring live cast frames in W8; the renderer map
 * itself is a pure registry — it carries the function, not the layer.
 */
export interface RendererCtx {
  /** The D57-filtered highway layer — the only layer effect filters attach to. */
  highwayLayer: Container;
  /** T58.5 — the target pane's rect: scope's the filter pass to the pane (D57/C4). */
  paneRect?: { x: number; y: number; width: number; height: number };
  /** T58.5 — the per-cast seed (the fx_start frame's seq). */
  seed?: number;
  /** T59 — the server song timestamp when fx_start was received (for fade/speed effects). */
  fxStartSongMs?: number;
  /** T59 — whether the effect is in static mode (discrete steps vs interpolation). */
  staticMode?: boolean;
}

/**
 * The implemented renderers — real functions for all 12 V1 rows
 * (the 4 original + 8 promoted: shake, fog, invert, fade, speed, score,
 * wide, collide). `satisfies` against the shared contract: the type system
 * proves this map is an `ImplementedRenderers`
 * (Partial<Record<SkillId, (ctx?: unknown) => void>>).
 *
 * Each entry is a thunk that narrows `ctx` to `RendererCtx` — the caller
 * (W8 skill dock) invokes it after setting up the context.
 */
export const IMPLEMENTED_RENDERERS: ImplementedRenderers = {
  flip: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    // flip.ts: applyFlipToHighway(ctx.highwayLayer)
    applyFlipToHighway(c.highwayLayer);
  }) as unknown as (ctx?: unknown) => void,
  blur: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    // blur.ts: applyBlurToHighway(ctx.highwayLayer)
    applyBlurToHighway(c.highwayLayer);
  }) as unknown as (ctx?: unknown) => void,
  shield: () => {
    // shield.ts: renderEffect.kind === "none" — UI-state outline only,
    // no layer filter. No-op body is correct; entry certifies the gate.
  },
  cleanse: () => {
    // cleanse.ts: renderEffect.kind === "none" — one-shot panel clear.
    // No layer filter; No-op body certifies the gate.
  },
  shake: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    // shake.ts: applyShakeToHighway(ctx.highwayLayer, seed, paneRect, staticMode, fxStartSongMs)
    // The seed, paneRect, and fxStartSongMs are carried on the RendererCtx at call time.
    const { highwayLayer, paneRect, seed } = c;
    const staticMode = (c as unknown as { staticMode?: boolean }).staticMode ?? false;
    const fxStartSongMs = (c as unknown as { fxStartSongMs?: number }).fxStartSongMs;
    applyShakeToHighway(highwayLayer, seed ?? 0, paneRect, staticMode, undefined, fxStartSongMs);
  }) as unknown as (ctx?: unknown) => void,
  fog: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    const { highwayLayer, paneRect, seed } = c;
    const staticMode = (c as unknown as { staticMode?: boolean }).staticMode ?? false;
    applyFogToHighway(highwayLayer, seed ?? 0, paneRect, staticMode);
  }) as unknown as (ctx?: unknown) => void,
  invert: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    applyInvertToHighway(c.highwayLayer, c.paneRect);
  }) as unknown as (ctx?: unknown) => void,
  fade: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    const { highwayLayer, paneRect } = c;
    const staticMode = (c as unknown as { staticMode?: boolean }).staticMode ?? false;
    // fade.ts: applyFadeToHighway(ctx.highwayLayer, fxStartSongMs, paneRect, staticMode)
    // fxStartSongMs is carried as a separate field on RendererCtx (T58.5 pattern)
    const fxStartSongMs = (c as unknown as { fxStartSongMs?: number }).fxStartSongMs;
    if (fxStartSongMs !== undefined) {
      applyFadeToHighway(highwayLayer, fxStartSongMs, paneRect, staticMode);
    }
  }) as unknown as (ctx?: unknown) => void,
  speed: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    const { highwayLayer, paneRect } = c;
    const staticMode = (c as unknown as { staticMode?: boolean }).staticMode ?? false;
    // speed.ts: applySpeedToHighway(ctx.highwayLayer, fxStartSongMs, paneRect, staticMode)
    // fxStartSongMs is carried as a separate field on RendererCtx
    const fxStartSongMs = (c as unknown as { fxStartSongMs?: number }).fxStartSongMs;
    if (fxStartSongMs !== undefined) {
      applySpeedToHighway(highwayLayer, fxStartSongMs, paneRect, staticMode);
    }
  }) as unknown as (ctx?: unknown) => void,
  /** T61 — collide: in-page displacement of the target pane's highway via
   * shake's shared displacement path at the frozen 20 % pane width
   * (center-merge). The paneWidth comes from the paneRect; a paneRect-less
   * call would displace 0, and the frame handler ALWAYS supplies one. */
  collide: ((ctx: unknown) => {
    const c = ctx as RendererCtx | undefined;
    if (!c) return;
    const { highwayLayer, paneRect, seed } = c;
    const staticMode = (c as unknown as { staticMode?: boolean }).staticMode ?? false;
    const fxStartSongMs = (c as unknown as { fxStartSongMs?: number }).fxStartSongMs;
    applyCollideToHighway(highwayLayer, seed ?? 0, paneRect?.width ?? 0, paneRect, staticMode, fxStartSongMs);
  }) as unknown as (ctx?: unknown) => void,
  /** T60 self buffs — HUD state only, no highwayLayer filter. No-op bodies certify
   * the promotion gate; the caster's own HUD indicator and the mirror-pane
   * indicator are registry-driven, not layer-filter-driven. */
  score: () => {
    // renderEffect.kind === "scoreBoost" — HUD-state multiplier only,
    // no layer filter. No-op body is correct; entry certifies the gate.
  },
  wide: () => {
    // renderEffect.kind === "wideTiming" — HUD-state window scale only,
    // no layer filter. No-op body is correct; entry certifies the gate.
  },
} satisfies ImplementedRenderers;

/**
 * The reserved renderer stubs — fail-closed (refuse, log, don't crash)
 * for the remaining V1.1 rows. No v1.1 rows remain (T61 promoted collide —
 * every §S row is now v1), so this map is empty.
 */
export const RESERVED_RENDERERS: ReservedRenderers = {} satisfies ReservedRenderers;
