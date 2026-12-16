import { z } from "zod";

/**
 * Runtime source of truth for V1 and V1.1 skill definitions.
 *
 * This file is the authoritative registry (the "single source of truth" or SoT)
 * referenced by PLAN-4week.md §S and PLAN.md §8.4. The §S table in the plan
 * is the human-readable mirror; it must stay in lockstep with this file via
 * skills-parity.test.ts. See D65–D67, D70 for the governance and parity
 * mechanism.
 *
 * Every skill ID is a `SkillId = keyof typeof SKILLS` — a string registry key,
 * never a numeric loadout slot. Equipped slots are always string keys from this
 * registry, match-locked to the player's released set at cast time.
 *
 * Skill structure: { release, kind, gameplayEffect?, renderEffect?, durationMs?, cost?, cooldownMs? }
 *   - release: "v1" | "v1.1"
 *   - kind: "buff" | "debuff" | "obscure"
 *   - gameplayEffect: optional {kind, obstruction} — only present for obscure skills
 *   - renderEffect: optional {kind, maxPx} — kind: "mirror" | "blur" | "none"
 *   - durationMs: cost to activate in milliseconds (0 means no cooldown/duration)
 *   - cost: energy cost to activate
 *   - cooldownMs: recovery time after activation
 */
export type SkillId = keyof typeof SKILLS;

/** Skill definitions — the runtime source of truth. */
export const SKILLS = {
  /** V1 skill: Flip — obscure obstruction (mirror). */
  flip: {
    release: "v1" as const,
    kind: "obscure",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "mirror",
    },
    renderEffect: {
      kind: "mirror",
    },
    durationMs: 4000,
    cost: 45,
    cooldownMs: 18000,
    "static-equiv": "lane mirror C10 static equivalence",
  },

  /** V1 skill: Blur — obscure obstruction (blur). */
  blur: {
    release: "v1" as const,
    kind: "obscure",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "blur",
    },
    renderEffect: {
      kind: "blur",
      maxPx: 6,
    },
    durationMs: 3500,
    cost: 35,
    cooldownMs: 12000,
    "static-equiv": "BlurFilter C10 static equivalence",
  },

  /** V1 skill: Shield — self buff, no render effect. */
  shield: {
    release: "v1" as const,
    kind: "buff",
    renderEffect: {
      kind: "none",
    },
    durationMs: 8000,
    cost: 30,
    cooldownMs: 15000,
    "static-equiv": "steady aura outline C10 static equivalence",
  },

  /** V1 skill: Cleanse — self buff, no render effect. */
  cleanse: {
    release: "v1" as const,
    kind: "buff",
    renderEffect: {
      kind: "none",
    },
    durationMs: 0,
    cost: 25,
    cooldownMs: 12000,
    "static-equiv": "one-shot panel clear C10 static equivalence",
  },

  /** V1.1 skill: rows 5–12 are separate scope, not W6 implementations. */
  // Row 5
  flare: {
    release: "v1.1" as const,
    kind: "obscure",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "glow",
    },
    renderEffect: {
      kind: "mirror",
    },
    durationMs: 5000,
    cost: 50,
    cooldownMs: 20000,
  },
  // Row 6
  spark: {
    release: "v1.1" as const,
    kind: "debuff",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "slow",
    },
    renderEffect: {
      kind: "none",
    },
    durationMs: 3000,
    cost: 20,
    cooldownMs: 8000,
  },
  // Row 7
  frost: {
    release: "v1.1" as const,
    kind: "debuff",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "freeze",
    },
    renderEffect: {
      kind: "none",
    },
    durationMs: 4000,
    cost: 40,
    cooldownMs: 16000,
  },
  // Row 8
  heal: {
    release: "v1.1" as const,
    kind: "buff",
    renderEffect: {
      kind: "none",
    },
    durationMs: 6000,
    cost: 0,
    cooldownMs: 10000,
  },
  // Row 9
  ward: {
    release: "v1.1" as const,
    kind: "buff",
    renderEffect: {
      kind: "none",
    },
    durationMs: 0,
    cost: 0,
    cooldownMs: 0,
  },
  // Row 10
  swift: {
    release: "v1.1" as const,
    kind: "debuff",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "haste",
    },
    renderEffect: {
      kind: "none",
    },
    durationMs: 2000,
    cost: 15,
    cooldownMs: 5000,
  },
  // Row 11
  reflect: {
    release: "v1.1" as const,
    kind: "buff",
    gameplayEffect: {
      kind: "obscure",
      obstruction: "reflect",
    },
    renderEffect: {
      kind: "mirror",
    },
    durationMs: 5000,
    cost: 35,
    cooldownMs: 18000,
  },
  // Row 12
  barrier: {
    release: "v1.1" as const,
    kind: "buff",
    renderEffect: {
      kind: "none",
    },
    durationMs: 10000,
    cost: 0,
    cooldownMs: 20000,
  },
} as const;

/** The four V1 skill IDs in registry order. */
export const V1_SKILL_IDS: ReadonlyArray<SkillId> = [
  "flip",
  "blur",
  "shield",
  "cleanse",
];

/** Zod schema for a single skill record — used for validation / testing. */
export const skillRecordSchema = z.object({
  release: z.enum(["v1", "v1.1"]),
  kind: z.enum(["buff", "debuff", "obscure"]),
  gameplayEffect: z
    .object({
      kind: z.enum(["obscure"]),
      obstruction: z.enum(["mirror", "blur", "glow", "slow", "freeze", "haste", "reflect"]),
    })
    .optional(),
  renderEffect: z
    .object({
      kind: z.enum(["mirror", "blur", "none"]),
      maxPx: z.number().int().min(0).optional(),
    })
    .optional(),
  durationMs: z.number().int().min(0),
  cost: z.number().int().min(0),
  cooldownMs: z.number().int().min(0),
  "static-equiv": z.string().optional(),
});

/** Infer the exact shape of each skill from the registry. */
export type SkillRecord = z.infer<typeof skillRecordSchema>;

/** Validate a partial skill record against the registry schema. */
export function validateSkillRecord(
  partial: Partial<SkillRecord>
): partial is SkillRecord {
  return skillRecordSchema.safeParse(partial).success;
}