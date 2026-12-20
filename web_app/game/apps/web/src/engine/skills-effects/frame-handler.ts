/**
 * T58.5 — the fx frame handler: fx_start/fx_end → renderer arms.
 *
 * The W8 skill dock's live-cast consumer. The Room DO broadcasts fx_start to
 * BOTH players with the caster's playerId; the C4 pixel-isolation law (the
 * committed harness in c4-pixel-isolation.test.ts) says only the TARGET's
 * client renders the effect — the caster's mirror pane stays pixel-identical.
 * All v1 attack skills target "opp", so a frame renders exactly when the
 * receiving client IS the target:
 *
 *   - attacks (target "opp"): render when playerId !== myPlayerId
 *   - self-buffs (target "self"): render when playerId === myPlayerId
 *
 * fx_end carries only {loadoutSlot, seq} — no skillId — so fx_start tracks
 * the active effect per cast under `slot:seq`, and fx_end removes whatever
 * that cast applied (the renderer re-derives its full-canvas filterArea only
 * on resize, so the handler also restores the full filter pass).
 *
 * The effect state itself is per-HIGHWAY, and this engine has ONE
 * highwayLayer hosting both panes' notes: the filterArea pane rect (D57) is
 * what scopes the effect to the target pane. The rect replicates the
 * renderer's own dual-pane geometry including its <640px mobile clamp —
 * paneLayout() alone would clip the real pane on small viewports.
 */
import { Rectangle, type Container } from "pixi.js";
import { SKILLS, type SkillId } from "@airhythm/shared";
import {
  IMPLEMENTED_RENDERERS,
  removeFlipFromHighway,
  removeBlurFromHighway,
  removeShakeFromHighway,
  removeFogFromHighway,
  removeInvertFromHighway,
  removeFadeFromHighway,
  removeSpeedFromHighway,
  removeCollideFromHighway,
  type RendererCtx,
} from "./index.js";

/** The live playfield surface the handler reads at frame time. */
export interface FxSurface {
  /** This client's playerId (the `state_self` frame's). */
  myPlayerId: () => string | null;
  /** The D57 highway layer (null before the renderer's buildScene). */
  highwayLayer: () => Container | null;
  /** The play canvas's CSS size. */
  viewport: () => { width: number; height: number };
}

/** Extract<ServerMessage, …> shapes without importing the whole protocol. */
export interface FxStartFrame {
  type: "fx_start";
  loadoutSlot: "p1" | "p2";
  seq: number;
  skillId: string;
  playerId: string;
  /** Song timestamp in ms for effects that need elapsed time (fade, speed). */
  songTimestampMs?: number;
}
export interface FxEndFrame {
  type: "fx_end";
  loadoutSlot: "p1" | "p2";
  seq: number;
}

/** One live effect: the skillId + the remove arm keyed by its module. */
interface ActiveFx {
  skillId: SkillId;
  remove: (hl: Container) => void;
}

/** Per-skill removal arms (the apply side lives in IMPLEMENTED_RENDERERS). */
const REMOVERS: Partial<Record<SkillId, (hl: Container) => void>> = {
  flip: removeFlipFromHighway,
  blur: removeBlurFromHighway,
  shake: removeShakeFromHighway,
  fog: removeFogFromHighway,
  invert: removeInvertFromHighway,
  fade: removeFadeFromHighway,
  speed: removeSpeedFromHighway,
  collide: removeCollideFromHighway,
  // shield/cleanse: renderEffect "none" — the apply side never touched the layer.
};

/** The dual-pane geometry, mirroring renderer-pixi's own mobile clamp. */
function targetPaneRect(viewport: { width: number; height: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const mobile = viewport.width < 640;
  const paneW = viewport.width * (mobile ? 0.42 : 0.3);
  const gap = viewport.width * (mobile ? 0.06 : 0.08);
  const pairX0 = (viewport.width - (2 * paneW + gap)) / 2;
  // An attack always lands on the target's playable pane: the "own" (right) rect.
  return { x: pairX0 + paneW + gap, y: 0, width: paneW, height: viewport.height };
}

/** The renderer's full-canvas filter pass (buildScene/applyFilterArea default). */
function fullCanvasRect(viewport: { width: number; height: number }): Rectangle {
  return new Rectangle(0, 0, viewport.width, viewport.height);
}

export interface FxFrameHandler {
  start(m: FxStartFrame): void;
  end(m: FxEndFrame): void;
  /** Remove any still-active effect (the run-effect's unmount cleanup). */
  dispose(): void;
}

export function createFxFrameHandler(surface: FxSurface): FxFrameHandler {
  /** Active effects keyed `loadoutSlot:seq` → what to remove on fx_end. */
  const active = new Map<string, ActiveFx>();

  const start = (m: FxStartFrame): void => {
    const myId = surface.myPlayerId();
    if (myId === null) return; // no identity yet — the frame cannot be classified
    const def = SKILLS[m.skillId as SkillId];
    if (def === undefined) return;
    // C4: render exactly when THIS client is the cast's target.
    const isTarget = def.target === "opp" ? m.playerId !== myId : m.playerId === myId;
    if (!isTarget) return;
    const hl = surface.highwayLayer();
    if (hl === null) return; // renderer not built yet — nothing to attach to
    const arm = IMPLEMENTED_RENDERERS[m.skillId as SkillId];
    if (arm === undefined) return; // reserved v1.1 stub — fail closed

    const rect = targetPaneRect(surface.viewport());
    const ctx: RendererCtx = {
      highwayLayer: hl,
      paneRect: rect,
      // The cast seq is the per-cast seed (the shake/fog arms consume it).
      seed: m.seq,
      // Song timestamp for fade/speed effects that need elapsed time.
      fxStartSongMs: m.songTimestampMs,
      // Static mode: full mode (interpolation/wobble) by default for T59 v1 promotion.
      staticMode: false,
    } as RendererCtx;
    arm(ctx);
    // A cast is a protocol promise of exactly one fx_end — overwrite the key.
    active.set(`${m.loadoutSlot}:${m.seq}`, {
      skillId: m.skillId as SkillId,
      remove: REMOVERS[m.skillId as SkillId] ?? (() => {}),
    });
  };

  const end = (m: FxEndFrame): void => {
    const key = `${m.loadoutSlot}:${m.seq}`;
    const fx = active.get(key);
    if (fx === undefined) return; // unknown cast (or a never-rendered one)
    active.delete(key);
    const hl = surface.highwayLayer();
    if (hl === null) return;
    fx.remove(hl);
    // The renderer re-derives filterArea only on resize — restore the
    // full-canvas pass so no pane-scoped rect survives the effect.
    hl.filterArea = fullCanvasRect(surface.viewport());
  };

  const dispose = (): void => {
    for (const fx of active.values()) {
      const hl = surface.highwayLayer();
      if (hl === null) break;
      fx.remove(hl);
    }
    active.clear();
    const hl = surface.highwayLayer();
    if (hl !== null) hl.filterArea = fullCanvasRect(surface.viewport());
  };

  return { start, end, dispose };
}
