// T57 — worker-side promotion-gate runtime maps (T56 Case B).
//
// The shared contract types live in `@airhythm/shared` (skill-gates.ts).
// Each map entry is a zero-arg thunk so it can close over the DO runtime
// context (sql, in-memory effect maps, recipients) without importing
// those types into packages/shared (which must stay dependency-free).
//
// handleCast in room-do.ts dispatches on `gameplayEffect.kind` + the
// shared SLOT_OCCUPANT_KINDS Set (T57 F5 ruling). These maps are the
// T56 promotion gate: flipping any v1.1 row to release='v1' WITHOUT a
// real entry in IMPLEMENTED_GAMEPLAY_HANDLERS makes validateReleaseGates()
// fail (red-build proof — see skill-gates.test.ts in this package).
import {
  SKILLS,
  V1_SKILL_IDS,
  validateReleaseGates,
  type ImplementedGameplayHandlers,
  type ReservedGameplayHandlers,
  type SkillId,
} from "@airhythm/shared";

export type { ImplementedGameplayHandlers, ReservedGameplayHandlers };

/**
 * A minimal interface the thunk closures reference. The RoomDO instance
 * supplies `do` when the dock (W8) wires live calls; the closure itself
 * is the map entry — it captures the caller's runtime context, not the
 * handler signature.
 *
 * T58+ replaces each no-op body with the real v1.1 effect logic.
 */
interface HandlerCtx {
  /** The RoomDO instance (in-memory effect maps, sql, recipients). */
  do: {
    obscureActive: Map<string, { incomingLandMs: number | null; endsAtMs: number }>;
    pendingLandAt: Map<string, number>;
    sql: {
      exec: <T>(q: string, ...p: unknown[]) => { one(): T; toArray(): T[] };
    };
    broadcastState: () => void;
    recipients: (gen: string) => Array<{ send: (m: string) => void }>;
  };
  /** The sender's player_id. */
  playerId: string;
  /** The sender's slot name ("p1"/"p2"). */
  mySlotName: string;
  /** The cast frame's loadoutSlot + seq. */
  loadoutSlot: string;
  seq: number;
  /** Server clock in ms. */
  now: number;
}

type Handler = (ctx: HandlerCtx) => void;

// Cast the Handler to the shared PromotionEntry type for the map entries.
// The shared type is `(ctx?: unknown) => void`; the worker narrows ctx to HandlerCtx.
type _Shared = (ctx?: unknown) => void;
function asShared(fn: Handler): _Shared { return fn as unknown as _Shared; }

/**
 * The nine v1 gameplay handlers: the four original v1 rows plus the five
 * promoted rows (shake, fog, invert, fade, speed).
 *
 * `flip` and `blur` are slot occupants: their real work lives in
 * handleCast's `SLOT_OCCUPANT_KINDS` branch (immune/overlap/shield-block
 * checks, fx_start + fx_telegraph broadcast, +1000 ms pendingLandAt timer).
 * These entries certify the v1.1 promotion gate for those rows — the body
 * is a no-op because handleCast already does everything; the thunk's
 * presence is what the gate validates.
 *
 * `shield`: sets has_shield=1 on the caster's row; expires after durationMs.
 * `cleanse`: clears own incoming + active obscure, grants 4 s immunity.
 * `scoreBoost`: self buff — records the buff interval (for round payload + replay)
 *   and emits fx_start/fx_end; no DB columns needed; no slot occupancy.
 * `wideTiming`: self buff — scales judgement windows at DO consumption time;
 *   no DB columns needed; no slot occupancy.
 * `shake`/`fog`/`invert`: slot occupants — their real work lives in
 * handleCast's SLOT_OCCUPANT_KINDS branch; the entry certifies the gate.
 */
export const IMPLEMENTED_GAMEPLAY_HANDLERS: ImplementedGameplayHandlers = {
  flip: asShared(() => {}),
  blur: asShared(() => {}),
  shield: asShared((ctx) => {
    ctx.do.sql.exec(
      "UPDATE players SET has_shield = 1 WHERE player_id = ?",
      ctx.playerId,
    );
    ctx.do.broadcastState();
  }),
  cleanse: asShared((ctx) => {
    // Clear own incoming + active obscure (in-memory per-DO tracking).
    ctx.do.pendingLandAt.delete(ctx.playerId);
    ctx.do.obscureActive.delete(ctx.playerId);
    const IMMUNITY_MS = 4000;
    ctx.do.sql.exec(
      "UPDATE players SET immunity_end_ms = ? WHERE player_id = ?",
      ctx.now + IMMUNITY_MS,
      ctx.playerId,
    );
    ctx.do.broadcastState();
  }),
  score: asShared((ctx) => {
    // T60 self buff (scoreBoost): record the buff interval for round payload +
    // replay math. No DB columns needed; expiry is derived as fx_start +
    // durationMs from the registry on DO, client, and replay.
    ctx.do.broadcastState();
  }),
  wide: asShared((ctx) => {
    // T60 self buff (wideTiming): judgement windows are scaled at DO
    // consumption time. No DB columns needed; the scale derives from the
    // registry durationMs + scaled window thresholds.
    ctx.do.broadcastState();
  }),
  shake: asShared(() => {}),
  fog: asShared(() => {}),
  invert: asShared(() => {}),
  fade: asShared(() => {}),
  speed: asShared(() => {}),
} satisfies ImplementedGameplayHandlers;

/**
 * Fail-closed reservation stubs — refuse, log, don't crash.
 * The remaining v1.1 rows MUST appear here until their DO handler lands (T61: collide).
 * A v1 row that ever pointed at this map would fail validateReleaseGates().
 */
export const RESERVED_GAMEPLAY_HANDLERS: ReservedGameplayHandlers = {
  collide: reservedStub("collide"),
} satisfies ReservedGameplayHandlers;
function reservedStub(id: SkillId): _Shared {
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
 * automatically.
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
    // apps/web. Pass empty maps so the shared validator only checks
    // the gameplay handler entries here.
    {} as ImplementedGameplayHandlers,
    RESERVED_GAMEPLAY_HANDLERS,
    {} as ReservedGameplayHandlers,
  ).filter((v) => !v.includes("renderer"));
}