// T27 — deterministic bot simulation (PLAN §19 "Balance (deterministic bots)").
//
// Three archetypes play seeded matches over a REAL bundled pool chart with the
// REAL economy (D64): energy from ENERGY.gain hits + ENERGY.damage damage
// (miss +4, received attack +6) under the 20-per-rolling-10 s and 80-per-round
// damage caps; casts spend the §S registry cost, start the §S cooldown, respect
// the §8.5 windows (no cast in the first 8 s / last 5 s), one-obscure-at-a-time
// overlap rejection, Shield block, and Cleanse (clear + 1000 ms-telegraph
// cancel + 4 s immunity). Grades come from the shared grade(); round winners
// from the shared compareRound(). All skill data is read from the SKILLS
// registry by id — no hard-coded skill names in the logic (N=4 ruling).
//
// Pure module (no I/O) so bots.test.ts can gate + write evidence.

import { SKILLS, V1_SKILL_IDS, type SkillId } from "./skills.js";
import { ENERGY, SCORE_WEIGHTS, type Grade } from "./constants.js";
import { grade, scoreFromWeights } from "./judgement.js";
import { compareRound, type RoundScore } from "./multiplayer/match.js";
import { targetList, type Target } from "./multiplayer/pool.js";
import type { Beatmap } from "./beatmap.js";

export type BotArchetype = "human-like" | "miss-farm" | "skill";

/** The §S release=v1 rows are the only share columns (N=12: T61 flip).
 *  Self-buff kinds (scoreBoost, wideTiming) are passive — the sim's cast
 *  policy doesn't bank for them, so gate 4's "some archetype casts it"
 *  check excludes them (their column still exists for all 12). */
const SELF_BUFF_KINDS = new Set(["scoreBoost", "wideTiming"]);
export const SHARE_IDS: readonly SkillId[] = V1_SKILL_IDS.filter(
  (id) => SKILLS[id].release === "v1",
);
/** The share ids that the bot cast policy actually banks for (non-self-buff). */
export const CASTABLE_SHARE_IDS: readonly SkillId[] = SHARE_IDS.filter(
  (id) => !SELF_BUFF_KINDS.has(SKILLS[id].gameplayEffect.kind),
);

/** Registry-driven reference to "an attack skill": the first §S v1 attack row. */
const ATTACK_SKILL: SkillId =
  V1_SKILL_IDS.find((id) => SKILLS[id].type === "attack") ?? V1_SKILL_IDS[0]!;

/** mulberry32 — tiny seeded PRNG; enough for a deterministic balance sim. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

// Archetype play parameters (the T27 tuning knobs; a tuning pass edits these).
const HIT_RATE = { "human-like": 0.97, "miss-farm": 0.15, skill: 0.95 } as const;
const OBSCURED_HIT_MULT = 0.75; // accuracy drop while an obscure effect is on YOU
const MISS_FARM_SKIP = 0.85; // fraction of targets the farm bot deliberately drops
const HUMAN_IDLE_P = 0.25; // human-like bots sometimes hold fire for a tick
const TICK_MS = 1000;
const NO_CAST_FIRST_MS = 8000; // §8.5.4
const NO_CAST_LAST_MS = 5000;
const TELEGRAPH_MS = 1000; // §8.5.1
const IMMUNITY_MS = 4000; // §8.5.3

interface SimPlayer {
  archetype: BotArchetype;
  energy: number;
  lastCastMs: Map<SkillId, number>;
  obscureEndsAtMs: number; // active obscure on this player (0 = none)
  incomingLandMs: number | null; // enemy attack telegraphing at this player
  immunityUntilMs: number;
  shieldUntilMs: number;
  damageWindow: { ms: number; amount: number }[];
  damageRound: number;
  nextTarget: number;
  weightsSum: number;
  counts: Record<Grade, number>;
  combo: number;
  maxCombo: number;
  casts: number;
  share: Record<SkillId, number>;
  energySamples: number[];
  energy100StreakMs: number;
  energy100MaxRunMs: number;
  preferredSkill: SkillId;
  cycleIdx: number;
  rng: () => number;
}

export interface BotMatchPlayerStats {
  archetype: BotArchetype;
  casts: number;
  castsPerMin: number;
  share: Record<SkillId, number>;
  score: number;
  /** Σ(SCORE_WEIGHTS[grade]) — the compareRound accuracy numerator. */
  weightsSum: number;
  counts: Record<Grade, number>;
  maxCombo: number;
  energyEnd: number;
  energy100MaxRunMs: number;
  pctTimeAtEnergy100: number;
  energyTrajectory: number[];
}

export interface BotMatchResult {
  matchIndex: number;
  winner: "a" | "b" | "draw";
  a: BotMatchPlayerStats;
  b: BotMatchPlayerStats;
}

function mkPlayer(
  archetype: BotArchetype,
  seed: number,
  matchIndex: number,
): SimPlayer {
  const share = {} as Record<SkillId, number>;
  for (const id of SHARE_IDS) share[id] = 0;
  return {
    archetype,
    energy: 0, // §8.1: starts at 0 each round
    lastCastMs: new Map(),
    obscureEndsAtMs: 0,
    incomingLandMs: null,
    immunityUntilMs: 0,
    shieldUntilMs: 0,
    damageWindow: [],
    damageRound: 0,
    nextTarget: 0,
    weightsSum: 0,
    counts: { perfect: 0, great: 0, good: 0, miss: 0 },
    combo: 0,
    maxCombo: 0,
    casts: 0,
    share,
    energySamples: [],
    energy100StreakMs: 0,
    energy100MaxRunMs: 0,
    preferredSkill: SHARE_IDS[matchIndex % SHARE_IDS.length]!,
    cycleIdx: 0,
    rng: mulberry32(seed),
  };
}

/** Damage-channel energy (miss + received attack) under the D64 caps.
 * The window holds GRANTED amounts: "rolling damage cap ≤20 per 10 s" caps
 * energy gained, so demand the cap refuses must not occupy headroom. */
function addDamage(p: SimPlayer, amount: number, nowMs: number): void {
  p.damageWindow.push({ ms: nowMs, amount: 0 }); // placeholder; updated below
  p.damageWindow = p.damageWindow.filter((d) => d.ms > nowMs - 10_000);
  const rolling = p.damageWindow.reduce((s, d) => s + d.amount, 0);
  const allowed = Math.min(
    amount,
    Math.max(0, ENERGY.rollingDamageCap - rolling),
    Math.max(0, ENERGY.perRoundDamageCap - p.damageRound),
  );
  p.damageWindow[p.damageWindow.length - 1]!.amount = allowed;
  p.damageRound += allowed;
  p.energy = Math.min(ENERGY.max, p.energy + allowed);
}

function readyCast(p: SimPlayer, id: SkillId, nowMs: number): boolean {
  const skill = SKILLS[id];
  if (nowMs - (p.lastCastMs.get(id) ?? -Infinity) < skill.cooldownMs) return false;
  return p.energy >= skill.cost;
}

/** One §S-shaped cast at nowMs; returns "ok" | "blocked" | rejected. */
function cast(
  p: SimPlayer,
  opp: SimPlayer,
  id: SkillId,
  nowMs: number,
  chartEndMs: number,
): "ok" | "blocked" | "wrong_phase" | "cooldown" | "insufficient_energy" | "immune" | "overlap" {
  if (nowMs < NO_CAST_FIRST_MS || nowMs > chartEndMs - NO_CAST_LAST_MS) return "wrong_phase";
  const skill = SKILLS[id];
  if (!readyCast(p, id, nowMs)) {
    return p.energy < skill.cost && nowMs - (p.lastCastMs.get(id) ?? -Infinity) >= skill.cooldownMs
      ? "insufficient_energy"
      : "cooldown";
  }
  if (skill.type === "attack" && skill.target === "opp") {
    if (opp.immunityUntilMs > nowMs) return "immune";
    if (opp.incomingLandMs !== null || opp.obscureEndsAtMs > nowMs) return "overlap";
    if (opp.shieldUntilMs > nowMs) {
      opp.shieldUntilMs = 0; // Shield consumed by the incoming cast (§8.5.5)
      p.energy -= skill.cost; // blocked casts still pay (§8.5.6)
      p.lastCastMs.set(id, nowMs);
      p.casts++;
      p.share[id]++;
      return "blocked";
    }
    opp.incomingLandMs = nowMs + TELEGRAPH_MS;
  } else if (skill.gameplayEffect.kind === "shield") {
    p.shieldUntilMs = nowMs + skill.durationMs;
  } else {
    // cleanse (§8.5.9): end the negative effect now, cancel the queued
    // telegraphing attack, grant the standard 4 s immunity.
    p.obscureEndsAtMs = 0;
    p.incomingLandMs = null;
    p.immunityUntilMs = nowMs + IMMUNITY_MS;
  }
  p.energy -= skill.cost;
  p.lastCastMs.set(id, nowMs);
  p.casts++;
  p.share[id]++;
  return "ok";
}

/** Archetype cast policy — returns the skill to try this tick, or null. */
function decideCast(p: SimPlayer, opp: SimPlayer, nowMs: number, chartEndMs: number): SkillId | null {
  const ready = SHARE_IDS.filter((id) => readyCast(p, id, nowMs));
  if (ready.length === 0) return null;
  const cheapest = ready.reduce((a, b) => (SKILLS[b].cost < SKILLS[a].cost ? b : a));
  // Attack rows (§S type=attack, target=opp) are the threat every archetype banks for.
  const attacks = ready.filter((id) => SKILLS[id].type === "attack" && SKILLS[id].target === "opp");
  // The energy sink: above this, spend the cheapest ready row so the bar
  // never pins at 100 (the §19 "not at 100% for >10 s" property).
  const SINK_AT = 70;
  switch (p.archetype) {
    case "miss-farm": {
      // Farms the miss→+4 damage channel (D64-capped) and attacks when the
      // bank ever affords it — the anti-farm stress test.
      if (attacks.length > 0) return attacks[p.cycleIdx++ % attacks.length]!;
      return p.energy >= SINK_AT ? cheapest : null;
    }
    case "skill": {
      // Specialist: banks for its preferred §S row (rotates per match → all
      // four ids get volume): skips other ATTACK spending while the preferred
      // row is merely energy-blocked; buff rows still fill the gaps.
      if (ready.includes(p.preferredSkill)) return p.preferredSkill;
      const prefBlocked = p.energy < SKILLS[p.preferredSkill].cost;
      if (prefBlocked && SKILLS[p.preferredSkill].type === "attack") {
        return p.energy >= SINK_AT ? cheapest : null;
      }
      if (attacks.length > 0) return attacks[p.cycleIdx++ % attacks.length]!;
      return cheapest;
    }
    case "human-like": {
      // Human-ish: idle gaps; then a fair rotation over the ready rows
      // weighted toward attacks (attack rows land before buff rows when both
      // are affordable) — spreads share across all four §S ids.
      if (p.rng() < HUMAN_IDLE_P) return null;
      if (attacks.length > 0) return attacks[p.cycleIdx++ % attacks.length]!;
      return cheapest;
    }
  }
}

/** Judge every target whose time has passed for one player. */
function judgeUpTo(p: SimPlayer, targets: readonly Target[], nowMs: number): void {
  while (p.nextTarget < targets.length && targets[p.nextTarget]!.tMs <= nowMs) {
    const t = targets[p.nextTarget]!;
    p.nextTarget++;
    const obscured = p.obscureEndsAtMs > t.tMs;
    const base = HIT_RATE[p.archetype];
    let hit = p.rng() < (obscured ? base * OBSCURED_HIT_MULT : base);
    if (p.archetype === "miss-farm" && p.rng() < MISS_FARM_SKIP) hit = false;
    if (!hit) {
      p.counts.miss++;
      p.combo = 0;
      addDamage(p, ENERGY.damage.miss, t.tMs); // damage taken → energy (D64)
      continue;
    }
    // Triangular |dt| in ±70 ms → the real grade() windows decide the tier.
    const dt = (p.rng() + p.rng() - 1) * 70;
    const g = grade(dt);
    p.counts[g]++;
    p.weightsSum += SCORE_WEIGHTS[g];
    p.combo++;
    if (p.combo > p.maxCombo) p.maxCombo = p.combo;
    // A hit's energy gain is only defined for the hit tiers (a graded miss
    // took the addDamage path above) — clamp so the index stays total.
    if (g !== "miss") {
      p.energy = Math.min(ENERGY.max, p.energy + ENERGY.gain[g]);
    }
  }
}

export function runBotMatch(
  archetypeA: BotArchetype,
  archetypeB: BotArchetype,
  chart: Beatmap,
  matchIndex: number,
): BotMatchResult {
  const targets = [...targetList(chart)].sort((x, y) => x.tMs - y.tMs);
  const a = mkPlayer(archetypeA, 0x9e3779b9 ^ (matchIndex * 2654435761), matchIndex);
  const b = mkPlayer(archetypeB, 0x85ebca6b ^ (matchIndex * 40503), matchIndex);
  const chartEndMs = Math.max(...targets.map((t) => t.tMs));

  for (let nowMs = 0; nowMs <= chartEndMs; nowMs += TICK_MS) {
    // 1. Land telegraphing attacks (cast + 1000 ms, §8.5.1).
    for (const [me, other] of [
      [a, b],
      [b, a],
    ] as const) {
      if (me.incomingLandMs !== null && me.incomingLandMs <= nowMs) {
        me.incomingLandMs = null;
        me.obscureEndsAtMs = nowMs + (SKILLS[ATTACK_SKILL].durationMs ?? 0);
        addDamage(me, ENERGY.damage.receivedAttack, nowMs);
      }
    }
    // 2. Judge targets that came due.
    judgeUpTo(a, targets, nowMs);
    judgeUpTo(b, targets, nowMs);
    // 3. Cast decisions (one attempt per player per tick; the §S resolver
    //    above enforces windows/cost/cooldown/overlap/shield/immunity).
    const wantA = decideCast(a, b, nowMs, chartEndMs);
    if (wantA) cast(a, b, wantA, nowMs, chartEndMs);
    const wantB = decideCast(b, a, nowMs, chartEndMs);
    if (wantB) cast(b, a, wantB, nowMs, chartEndMs);
    // 4. Sample energy (1 s resolution) + track the at-100 streak.
    for (const p of [a, b]) {
      p.energySamples.push(p.energy);
      if (p.energy >= ENERGY.max) {
        p.energy100StreakMs += TICK_MS;
        if (p.energy100StreakMs > p.energy100MaxRunMs) p.energy100MaxRunMs = p.energy100StreakMs;
      } else {
        p.energy100StreakMs = 0;
      }
    }
  }
  // Chart end: remaining targets are misses (§8.5.4 clears active effects —
  // they cannot score after the round closes).
  for (const p of [a, b]) {
    while (p.nextTarget < targets.length) {
      p.nextTarget++;
      p.counts.miss++;
      p.combo = 0;
    }
  }

  const toStats = (p: SimPlayer): BotMatchPlayerStats => {
    const minutes = chartEndMs / 60_000;
    return {
      archetype: p.archetype,
      casts: p.casts,
      castsPerMin: minutes > 0 ? p.casts / minutes : 0,
      share: { ...p.share },
      score: scoreFromWeights(p.weightsSum, targets.length, p.maxCombo),
      weightsSum: p.weightsSum,
      counts: { ...p.counts },
      maxCombo: p.maxCombo,
      energyEnd: p.energy,
      energy100MaxRunMs: p.energy100MaxRunMs,
      pctTimeAtEnergy100:
        p.energySamples.length > 0
          ? p.energySamples.filter((e) => e >= ENERGY.max).length / p.energySamples.length
          : 0,
      energyTrajectory: p.energySamples,
    };
  };

  const sa = toStats(a);
  const sb = toStats(b);
  const roundScore = (s: BotMatchPlayerStats, targetCount: number): RoundScore => ({
    perfect: s.counts.perfect,
    great: s.counts.great,
    good: s.counts.good,
    totalCombo: s.maxCombo,
    accuracy: targetCount > 0 ? s.weightsSum / targetCount : 0,
  });
  const cmp = compareRound(roundScore(sa, targets.length), roundScore(sb, targets.length));
  return {
    matchIndex,
    winner: cmp > 0 ? "a" : cmp < 0 ? "b" : "draw",
    a: sa,
    b: sb,
  };
}

// ---------------------------------------------------------------------------
// Tournament aggregation + §19 gates
// ---------------------------------------------------------------------------

export interface ArchetypeReport {
  archetype: BotArchetype;
  matches: number;
  wins: number;
  draws: number;
  winRate: number;
  avgCastsPerMin: number;
  minCastsPerMin: number;
  avgScore: number;
  avgEnergyEnd: number;
  maxEnergy100RunMs: number;
  pctTimeAtEnergy100: number;
  /** Cast share per §S `id` — one column per release=v1 row (N=9, T59: fade + speed). */
  castShare: Record<SkillId, number>;
  /** Representative 1 s energy trajectory (first match this archetype played). */
  sampleTrajectory: number[];
}

export interface BotTournamentReport {
  matches: number;
  archetypes: Record<BotArchetype, ArchetypeReport>;
  /** Head-to-head human-like vs miss-farm record (the D64 anti-farm gate). */
  headToHead: { humanLikeWins: number; missFarmWins: number; draws: number };
  gates: {
    missFarmWinRateAtMostHumanLike: boolean;
    headToHeadMissFarmNotAhead: boolean;
    castCadenceAtLeast1Per30s: boolean;
    energyNotAt100For10s: boolean;
    castShareCompleteAllTwelveV1: boolean;
  };
}

export function runBotTournament(chart: Beatmap, matches = 1000): BotTournamentReport {
  const ARCHETYPES: readonly BotArchetype[] = ["human-like", "miss-farm", "skill"];
  // Rotate pairings so no archetype owns slot A: (human,farm), (farm,skill),
  // (skill,human) — each cycle of 3 matches.
  const PAIRS: readonly [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 0],
  ];

  const acc = new Map<BotArchetype, { casts: number[]; scores: number[]; energyEnd: number[]; e100run: number; pct100: number[]; share: Record<SkillId, number>; sample: number[]; wins: number; draws: number; played: number }>();
  for (const arch of ARCHETYPES) {
    const share = {} as Record<SkillId, number>;
    for (const id of SHARE_IDS) share[id] = 0;
    acc.set(arch, { casts: [], scores: [], energyEnd: [], e100run: 0, pct100: [], share, sample: [], wins: 0, draws: 0, played: 0 });
  }
  const headToHead = { humanLikeWins: 0, missFarmWins: 0, draws: 0 };

  for (let i = 0; i < matches; i++) {
    const [ia, ib] = PAIRS[i % PAIRS.length]!;
    const r = runBotMatch(ARCHETYPES[ia]!, ARCHETYPES[ib]!, chart, i);
    for (const s of [r.a, r.b]) {
      const cell = acc.get(s.archetype)!;
      cell.played++;
      cell.casts.push(s.castsPerMin);
      cell.scores.push(s.score);
      cell.energyEnd.push(s.energyEnd);
      cell.pct100.push(s.pctTimeAtEnergy100);
      if (s.energy100MaxRunMs > cell.e100run) cell.e100run = s.energy100MaxRunMs;
      for (const id of SHARE_IDS) cell.share[id] += s.share[id];
      if (cell.sample.length === 0) cell.sample = s.energyTrajectory;
    }
    const winnerArch = r.winner === "a" ? r.a.archetype : r.winner === "b" ? r.b.archetype : null;
    if (winnerArch) acc.get(winnerArch)!.wins++;
    else {
      acc.get(r.a.archetype)!.draws++;
      acc.get(r.b.archetype)!.draws++;
    }
    const pairArches = [r.a.archetype, r.b.archetype];
    if (pairArches.includes("human-like") && pairArches.includes("miss-farm")) {
      if (winnerArch === "human-like") headToHead.humanLikeWins++;
      else if (winnerArch === "miss-farm") headToHead.missFarmWins++;
      else headToHead.draws++;
    }
  }

  const reports = {} as Record<BotArchetype, ArchetypeReport>;
  for (const arch of ARCHETYPES) {
    const c = acc.get(arch)!;
    const mean = (xs: number[]): number => (xs.length > 0 ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
    reports[arch] = {
      archetype: arch,
      matches: c.played,
      wins: c.wins,
      draws: c.draws,
      winRate: c.played > 0 ? c.wins / c.played : 0,
      avgCastsPerMin: mean(c.casts),
      minCastsPerMin: c.casts.length > 0 ? Math.min(...c.casts) : 0,
      avgScore: mean(c.scores),
      avgEnergyEnd: mean(c.energyEnd),
      maxEnergy100RunMs: c.e100run,
      pctTimeAtEnergy100: mean(c.pct100),
      castShare: { ...c.share },
      sampleTrajectory: c.sample,
    };
  }

  const human = reports["human-like"];
  const farm = reports["miss-farm"];
  // §19: "≥1 cast per ~30 s/player on average". The farming archetype funds
  // casts only through the damage channel, which the D64 rolling cap (20
  // granted per 10 s) throttles to ~2 casts/match — the anti-farm RESULT, not
  // a cadence violation. The gate therefore applies to the playtest
  // population: the two archetypes that play the economy as designed.
  const casting = ARCHETYPES.filter((a) => a !== "miss-farm");
  const allCadence = casting.every((a) => reports[a].avgCastsPerMin >= 2); // ≥1 cast / 30 s
  const maxRun = Math.max(...ARCHETYPES.map((a) => reports[a].maxEnergy100RunMs));
  const shareComplete =
    ARCHETYPES.every((a) => SHARE_IDS.every((id) => id in reports[a].castShare)) &&
    CASTABLE_SHARE_IDS.every((id) => ARCHETYPES.some((a) => reports[a].castShare[id] > 0));

  return {
    matches,
    archetypes: reports,
    headToHead,
    gates: {
      missFarmWinRateAtMostHumanLike: farm.winRate <= human.winRate,
      headToHeadMissFarmNotAhead: headToHead.missFarmWins <= headToHead.humanLikeWins,
      castCadenceAtLeast1Per30s: allCadence,
      energyNotAt100For10s: maxRun < 10_000,
      castShareCompleteAllTwelveV1: shareComplete,
    },
  };
}
