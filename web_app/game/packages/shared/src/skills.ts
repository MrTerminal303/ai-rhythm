import { z } from "zod";

/**
 * Runtime source of truth for V1 and V1.1 skill definitions.
 *
 * This file is the authoritative registry (the "single source of truth" or SoT)
 * referenced by PLAN-4week.md §S. The §S table in the plan is the
 * human-readable mirror; it must stay in lockstep with this file via
 * skills-parity.test.ts. See D65–D67, D70 for the governance and parity
 * mechanism.
 *
 * Every skill ID is a `SkillId = keyof typeof SKILLS` — a string registry key,
 * never a numeric loadout slot. Equipped slots are always string keys from this
 * registry, match-locked to the player's released set at cast time.
 *
 * Skill structure (W6 SkillDefBase restored contract):
 *   { release, type, target, gameplayEffect, renderEffect, durationMs, cost,
 *     cooldownMs, icon, staticEquiv }
 *
 *   - release: "v1" | "v1.1"
 *   - type: "attack" | "buff"
 *   - target: "self" | "opp" (attack → "opp", buff → "self")
 *   - gameplayEffect: discriminated union on .kind
 *   - renderEffect: discriminated union on .kind
 *   - durationMs: effect window in ms
 *   - cost: energy cost to activate
 *   - cooldownMs: recovery time after activation
 *   - icon: Lucide SVG name (D60)
 *   - staticEquiv: C10 static equivalent description (mandatory)
 */

// ── gameplayEffect kinds ─────────────────────────────────────────────────────
export type GameplayEffectKind =
  | "mirror"
  | "blur"
  | "shield"
  | "cleanse"
  | "displace"
  | "noise"
  | "invert"
  | "noteFade"
  | "speedWobble"
  | "scoreBoost"
  | "wideTiming"
  | "collide";

// ── renderEffect kinds ───────────────────────────────────────────────────────
export type RenderEffectKind =
  | "mirror"
  | "blur"
  | "none"
  | "displace"
  | "noise"
  | "invert"
  | "noteFade"
  | "speedWobble"
  | "scoreBoost"
  | "wideTiming"
  | "collide";

// ── gameplayEffect variants ──────────────────────────────────────────────────
export interface GfxMirror {
  kind: "mirror";
}
export interface GfxBlur {
  kind: "blur";
  maxPx: number;
}
export interface GfxShield {
  kind: "shield";
}
export interface GfxCleanse {
  kind: "cleanse";
}
export interface GfxDisplace {
  kind: "displace";
  /** shake: 12 px max displacement */
  displaceMagPx: number;
  /** Frozen 9-position offsets (C10 control points) */
  offsets: ReadonlyArray<{ x: number; y: number }>;
  /** slotOccupancy: true = occupies the obscuring slot */
  slotOccupancy: boolean;
}
export interface GfxNoise {
  kind: "noise";
  /** fog: max opacity 0.6 over upper 60% */
  opacityMax: number;
  /** upper fraction of highway affected */
  upperFraction: number;
  slotOccupancy: boolean;
}
export interface GfxInvert {
  kind: "invert";
  /** full ColorMatrixFilter negative on highwayLayer */
  full: boolean;
  slotOccupancy: boolean;
}
export interface GfxNoteFade {
  kind: "noteFade";
  /** fade: alphaFloor 0.35 */
  alphaFloor: number;
  /** Frozen alpha levels (Full mode linear interpolation between these) */
  alphaLevels: readonly number[];
  slotOccupancy: boolean;
}
export interface GfxSpeedWobble {
  kind: "speedWobble";
  /** Full: wobblePct 25 → rate(t) = 1.0 + 0.25 × sin(2π × (t − fxStartSongMs)/1000) */
  wobblePct: number;
  /** Frozen static schedule: 4-level sequence, 500 ms step, floor-only */
  staticSpeedLevels: readonly number[];
  staticStepMs: number;
  /** speed never occupies the obscuring slot */
  slotOccupancy: false;
}
export interface GfxScoreBoost {
  kind: "scoreBoost";
  /** score: ×1.25 points earned during effect */
  multiplier: number;
  /** self buff, never occupies */
  slotOccupancy: false;
}
export interface GfxWideTiming {
  kind: "wideTiming";
  /** wide: judgement windows +20% */
  pct: number;
  slotOccupancy: false;
}
export interface GfxCollide {
  kind: "collide";
  /** collide: displacement as % of target pane width (magnPct 20) */
  magnPct: number;
  popup: boolean;
  slotOccupancy: boolean;
}

export type GameplayEffect =
  | GfxMirror
  | GfxBlur
  | GfxShield
  | GfxCleanse
  | GfxDisplace
  | GfxNoise
  | GfxInvert
  | GfxNoteFade
  | GfxSpeedWobble
  | GfxScoreBoost
  | GfxWideTiming
  | GfxCollide;

// ── renderEffect variants ────────────────────────────────────────────────────
export interface RfxMirror {
  kind: "mirror";
}
export interface RfxBlur {
  kind: "blur";
  maxPx: number;
}
export interface RfxNone {
  kind: "none";
}
export interface RfxDisplace {
  kind: "displace";
  displaceMagPx: number;
  offsets: ReadonlyArray<{ x: number; y: number }>;
}
export interface RfxNoise {
  kind: "noise";
  opacityMax: number;
  upperFraction: number;
}
export interface RfxInvert {
  kind: "invert";
  full: boolean;
}
export interface RfxNoteFade {
  kind: "noteFade";
  alphaFloor: number;
  alphaLevels: readonly number[];
}
export interface RfxSpeedWobble {
  kind: "speedWobble";
  wobblePct: number;
  staticSpeedLevels: readonly number[];
  staticStepMs: number;
}
export interface RfxScoreBoost {
  kind: "scoreBoost";
  multiplier: number;
}
export interface RfxWideTiming {
  kind: "wideTiming";
  pct: number;
}
export interface RfxCollide {
  kind: "collide";
  magnPct: number;
  popup: boolean;
}

export type RenderEffect =
  | RfxMirror
  | RfxBlur
  | RfxNone
  | RfxDisplace
  | RfxNoise
  | RfxInvert
  | RfxNoteFade
  | RfxSpeedWobble
  | RfxScoreBoost
  | RfxWideTiming
  | RfxCollide;

// ── The registry ─────────────────────────────────────────────────────────────
export const SKILLS = {
  // ── V1 rows 1–4 ───────────────────────────────────────────────────────────
  /** V1 skill: Flip — lane mirror i→3−i on highwayLayer. */
  flip: {
    release: "v1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: { kind: "mirror" as const },
    renderEffect: { kind: "mirror" as const },
    durationMs: 4000,
    cost: 45,
    cooldownMs: 18000,
    icon: "flip-horizontal-2" as const,
    staticEquiv: "lane mirror i→3−i, no swap animation (C10 static equivalence)",
  },

  /** V1 skill: Blur — BlurFilter ≤6 px on highwayLayer. */
  blur: {
    release: "v1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: { kind: "blur" as const, maxPx: 6 },
    renderEffect: { kind: "blur" as const, maxPx: 6 },
    durationMs: 3500,
    cost: 35,
    cooldownMs: 12000,
    icon: "droplets" as const,
    staticEquiv: "BlurFilter 6 px obstruction, no easing (C10 static equivalence)",
  },

  /** V1 skill: Shield — blocks next valid incoming attack. */
  shield: {
    release: "v1" as const,
    type: "buff" as const,
    target: "self" as const,
    gameplayEffect: { kind: "shield" as const },
    renderEffect: { kind: "none" as const },
    durationMs: 8000,
    cost: 30,
    cooldownMs: 15000,
    icon: "shield" as const,
    staticEquiv: "steady aura outline, no pulse (C10 static equivalence)",
  },

  /** V1 skill: Cleanse — ends own negative effect, 4 s immunity. */
  cleanse: {
    release: "v1" as const,
    type: "buff" as const,
    target: "self" as const,
    gameplayEffect: { kind: "cleanse" as const },
    renderEffect: { kind: "none" as const },
    durationMs: 0,
    cost: 25,
    cooldownMs: 12000,
    icon: "sparkles" as const,
    staticEquiv: "one-shot panel clear, no flash (C10 static equivalence)",
  },

  // ── V1.1 rows 5–12 ────────────────────────────────────────────────────────
  /** V1.1 skill: Shake — highway displacement, 12 px max, 9 frozen offsets. */
  shake: {
    release: "v1.1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: {
      kind: "displace" as const,
      displaceMagPx: 12,
      offsets: [
        { x: 0, y: 0 },
        { x: 12, y: 0 },
        { x: -12, y: 0 },
        { x: 8.5, y: 8.5 },
        { x: 8.5, y: -8.5 },
        { x: -8.5, y: 8.5 },
        { x: -8.5, y: -8.5 },
        { x: 0, y: 12 },
        { x: 0, y: -12 },
      ],
      slotOccupancy: true,
    },
    renderEffect: {
      kind: "displace" as const,
      displaceMagPx: 12,
      offsets: [
        { x: 0, y: 0 },
        { x: 12, y: 0 },
        { x: -12, y: 0 },
        { x: 8.5, y: 8.5 },
        { x: 8.5, y: -8.5 },
        { x: -8.5, y: 8.5 },
        { x: -8.5, y: -8.5 },
        { x: 0, y: 12 },
        { x: 0, y: -12 },
      ],
    },
    durationMs: 2500,
    cost: 30,
    cooldownMs: 10000,
    icon: "move-horizontal" as const,
    staticEquiv: "stepped static offset, ≤3 fixed positions, ≤2 Hz (C10 static equivalence)",
  },

  /** V1.1 skill: Fog — noise overlay, upper 60%, opacity ≤0.6. */
  fog: {
    release: "v1.1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: {
      kind: "noise" as const,
      opacityMax: 0.6,
      upperFraction: 0.6,
      slotOccupancy: true,
    },
    renderEffect: { kind: "noise" as const, opacityMax: 0.6, upperFraction: 0.6 },
    durationMs: 4000,
    cost: 40,
    cooldownMs: 14000,
    icon: "cloud" as const,
    staticEquiv: "same noise, same opacity, no drift (C10 static equivalence)",
  },

  /** V1.1 skill: Invert — full ColorMatrixFilter negative on highwayLayer. */
  invert: {
    release: "v1.1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: { kind: "invert" as const, full: true, slotOccupancy: true },
    renderEffect: { kind: "invert" as const, full: true },
    durationMs: 3000,
    cost: 30,
    cooldownMs: 10000,
    icon: "contrast" as const,
    staticEquiv: "same inversion, no animation (C10 static equivalence)",
  },

  /** V1.1 skill: Fade — notes fade over last 40% before hit line. */
  fade: {
    release: "v1.1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: {
      kind: "noteFade" as const,
      alphaFloor: 0.35,
      alphaLevels: [1.0, 0.7, 0.5, 0.35],
      slotOccupancy: true,
    },
    renderEffect: { kind: "noteFade" as const, alphaFloor: 0.35, alphaLevels: [1.0, 0.7, 0.5, 0.35] },
    durationMs: 3000,
    cost: 45,
    cooldownMs: 18000,
    icon: "eye-off" as const,
    staticEquiv:
      "discrete steps: 1.0 on [0,1/3), 0.7 on [1/3,2/3), 0.5 on [2/3,1), 0.35 at hit line (C10 static equivalence)",
  },

  /** V1.1 skill: Speed — scroll speed oscillates ±25% (visual only). */
  speed: {
    release: "v1.1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: {
      kind: "speedWobble" as const,
      wobblePct: 25,
      staticSpeedLevels: [1.25, 1.0, 0.75, 1.0],
      staticStepMs: 500,
      slotOccupancy: false,
    },
    renderEffect: {
      kind: "speedWobble" as const,
      wobblePct: 25,
      staticSpeedLevels: [1.25, 1.0, 0.75, 1.0],
      staticStepMs: 500,
    },
    durationMs: 4000,
    cost: 40,
    cooldownMs: 15000,
    icon: "gauge" as const,
    staticEquiv:
      "STATIC_SPEED_LEVELS [1.25,1.0,0.75,1.0], 500 ms step, floor-only, server song-ms (C10 static equivalence)",
  },

  /** V1.1 skill: Score — ×1.25 points earned during effect. */
  score: {
    release: "v1.1" as const,
    type: "buff" as const,
    target: "self" as const,
    gameplayEffect: { kind: "scoreBoost" as const, multiplier: 1.25, slotOccupancy: false },
    renderEffect: { kind: "scoreBoost" as const, multiplier: 1.25 },
    durationMs: 6000,
    cost: 40,
    cooldownMs: 20000,
    icon: "trophy" as const,
    staticEquiv: "no visual restriction (n/a)",
  },

  /** V1.1 skill: Wide — judgement windows +20%. */
  wide: {
    release: "v1.1" as const,
    type: "buff" as const,
    target: "self" as const,
    gameplayEffect: { kind: "wideTiming" as const, pct: 20, slotOccupancy: false },
    renderEffect: { kind: "wideTiming" as const, pct: 20 },
    durationMs: 6000,
    cost: 35,
    cooldownMs: 18000,
    icon: "maximize" as const,
    staticEquiv: "no visual restriction (n/a)",
  },

  /** V1.1 skill: Collide — real browser popup collide/merge. */
  collide: {
    release: "v1.1" as const,
    type: "attack" as const,
    target: "opp" as const,
    gameplayEffect: {
      kind: "collide" as const,
      magnPct: 20,
      popup: true,
      slotOccupancy: true,
    },
    renderEffect: { kind: "collide" as const, magnPct: 20, popup: true },
    durationMs: 3500,
    cost: 50,
    cooldownMs: 20000,
    icon: "app-window" as const,
    staticEquiv: "same displacement, no popup (C10 static equivalence)",
  },
} as const;

/** All 12 skill IDs in registry order. */
export type SkillId = keyof typeof SKILLS;

/** The V1 skill IDs (release === "v1") in registry order. */
export const V1_SKILL_IDS: ReadonlyArray<SkillId> = (
  Object.keys(SKILLS) as SkillId[]
).filter((id) => SKILLS[id].release === "v1");

/** All 12 skill IDs (v1 + v1.1) in registry order. */
export const ALL_SKILL_IDS: ReadonlyArray<SkillId> = Object.keys(SKILLS) as SkillId[];

/**
 * Frozen C10 control-point values (registry-enforced, parity-tested).
 * These are the quantitative static equivalents per effect kind.
 */
export const C10_FROZEN = {
  shake: {
    displaceMagPx: 12,
    offsets: [
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: -12, y: 0 },
      { x: 8.5, y: 8.5 },
      { x: 8.5, y: -8.5 },
      { x: -8.5, y: 8.5 },
      { x: -8.5, y: -8.5 },
      { x: 0, y: 12 },
      { x: 0, y: -12 },
    ],
  },
  fog: { opacityMax: 0.6 },
  invert: { full: true },
  fade: {
    alphaFloor: 0.35,
    alphaLevels: [1.0, 0.7, 0.5, 0.35],
  },
  speed: {
    wobblePct: 25,
    // F1 ruling: the 4-level form is the binding contract (execution-handoff round 3).
    STATIC_SPEED_LEVELS: [1.25, 1.0, 0.75, 1.0],
    staticStepMs: 500,
  },
  collide: { magnPct: 20 },
} as const;

/** Overlap classification: which gameplayEffect kinds occupy the obscuring slot. */
export const SLOT_OCCUPANT_KINDS: ReadonlySet<string> = new Set([
  "mirror", // flip
  "blur",
  "noise", // fog
  "invert",
  "noteFade", // fade
  "displace", // shake
  "collide",
]);

/** The zod schema for a single skill record — updated to the W6 contract. */
export const skillRecordSchema = z.object({
  release: z.enum(["v1", "v1.1"]),
  type: z.enum(["attack", "buff"]),
  target: z.enum(["self", "opp"]),
  gameplayEffect: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("mirror") }),
    z.object({ kind: z.literal("blur"), maxPx: z.number().int().min(0) }),
    z.object({ kind: z.literal("shield") }),
    z.object({ kind: z.literal("cleanse") }),
    z.object({
      kind: z.literal("displace"),
      displaceMagPx: z.number().min(0),
      offsets: z.array(z.object({ x: z.number(), y: z.number() })),
      slotOccupancy: z.boolean(),
    }),
    z.object({
      kind: z.literal("noise"),
      opacityMax: z.number().min(0).max(1),
      upperFraction: z.number().min(0).max(1),
      slotOccupancy: z.boolean(),
    }),
    z.object({ kind: z.literal("invert"), full: z.boolean(), slotOccupancy: z.boolean() }),
    z.object({
      kind: z.literal("noteFade"),
      alphaFloor: z.number().min(0).max(1),
      alphaLevels: z.array(z.number()),
      slotOccupancy: z.boolean(),
    }),
    z.object({
      kind: z.literal("speedWobble"),
      wobblePct: z.number().min(0),
      staticSpeedLevels: z.array(z.number()),
      staticStepMs: z.number().int().min(0),
      slotOccupancy: z.literal(false),
    }),
    z.object({
      kind: z.literal("scoreBoost"),
      multiplier: z.number().min(1),
      slotOccupancy: z.literal(false),
    }),
    z.object({
      kind: z.literal("wideTiming"),
      pct: z.number().min(0),
      slotOccupancy: z.literal(false),
    }),
    z.object({
      kind: z.literal("collide"),
      magnPct: z.number().min(0),
      popup: z.boolean(),
      slotOccupancy: z.boolean(),
    }),
  ]),
  renderEffect: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("mirror") }),
    z.object({ kind: z.literal("blur"), maxPx: z.number().int().min(0) }),
    z.object({ kind: z.literal("none") }),
    z.object({
      kind: z.literal("displace"),
      displaceMagPx: z.number().min(0),
      offsets: z.array(z.object({ x: z.number(), y: z.number() })),
    }),
    z.object({
      kind: z.literal("noise"),
      opacityMax: z.number().min(0).max(1),
      upperFraction: z.number().min(0).max(1),
    }),
    z.object({ kind: z.literal("invert"), full: z.boolean() }),
    z.object({
      kind: z.literal("noteFade"),
      alphaFloor: z.number().min(0).max(1),
      alphaLevels: z.array(z.number()),
    }),
    z.object({
      kind: z.literal("speedWobble"),
      wobblePct: z.number().min(0),
      staticSpeedLevels: z.array(z.number()),
      staticStepMs: z.number().int().min(0),
    }),
    z.object({ kind: z.literal("scoreBoost"), multiplier: z.number().min(1) }),
    z.object({ kind: z.literal("wideTiming"), pct: z.number().min(0) }),
    z.object({
      kind: z.literal("collide"),
      magnPct: z.number().min(0),
      popup: z.boolean(),
    }),
  ]),
  durationMs: z.number().int().min(0),
  cost: z.number().int().min(0),
  cooldownMs: z.number().int().min(0),
  icon: z.string().min(1),
  staticEquiv: z.string().min(1),
});

/** Infer the exact shape of each skill from the registry. */
export type SkillRecord = z.infer<typeof skillRecordSchema>;

/**
 * The `effectiveReduceMotion` resolver (F9 ruling — the LOGIC lives here;
 * T36 wires the two raw inputs later). T57 ships the OR + truth-table test.
 */
export function effectiveReduceMotion(
  prefersReducedMotion: boolean,
  inGameReduceMotion: boolean,
): boolean {
  return prefersReducedMotion || inGameReduceMotion;
}

/** Validate a partial skill record against the registry schema. */
export function validateSkillRecord(partial: Partial<SkillRecord>): partial is SkillRecord {
  return skillRecordSchema.safeParse(partial).success;
}
