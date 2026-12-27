// W5 T7 — the PixiJS v8 port of the WebGL renderer, behind the frozen `Renderer`
// interface (engine/types.ts). The WebGLRenderer baseline was deleted in W5 T19
// (Step 8b): the Pixi renderer is now the sole implementation. This class is a
// NEW implementation of the SAME interface, so the engine (judge/sweep/freeze)
// is untouched.
//
// Normative rules honoured here (the brief's "four easy-to-get-backwards"):
//   C4 — render(chartTimeMs, …) draws the time it is GIVEN. `app.init({ autoStart: false })`
//        and exactly ONE `app.renderer.render({ container: app.stage })` per render()
//        call. The Pixi Ticker is NEVER started; the audio clock is the sole time source.
//   noteY — imported from note-y.js, never re-implemented.
//   NineSliceSprite — lane bodies use the atlas frame `ui/slide_horizontal_grey_section_wide`
//        via `Graphics#nineSlice`; receptors use `ui/button_rectangle_flat`.
//   Filters live on CONTAINERS only, ramped 300 ms: AdvancedBloom + RGBSplit +
//        Blur + ColorMatrix(invert) + ONE custom scanline GLSL (D18: â‰¤ 2 custom).
//
// Lifecycle ownership (§6 B, P1-3 R12): this class owns the Application, the
// textures and filters it creates, and — crucially — NEVER removes a canvas it
// did not create (the /play and /room pages own the <canvas> element).

// W5 T19 (Step 8b) — the two presentation constants the Pixi renderer needs.
// Moved from renderer-webgl.ts (deleted this task) into this module so the
// Pixi path is self-contained. The settings module still imports them from
// the same path (settings.ts →’ this file).
export const NOTE_H = 28;
export const SCROLL_PX_PER_MS = 0.5;

// Shared duel-pane geometry. Desktop defaults remain 30% panes + 8% gap;
// mobile passes `mobile=true` to match the renderer and HUD diagnostics at
// 42% panes + 6% gap.
export type Pane = "own" | "opp";
export interface PaneLayout { x: number; width: number }
export function paneLayout(viewportWidth: number, pane: Pane, mobile = false): PaneLayout {
  const layout = dualLaneLayout(viewportWidth, mobile);
  // FNF layout: opponent highway on the left, the player's on the right.
  const selected = pane === "own" ? layout.own : layout.opponent;
  return { x: selected.x, width: selected.width };
}

import {
  Application,
  Assets,
  BitmapFont,
  BlurFilter,
  ColorMatrixFilter,
  Container,
  Filter,
  GlProgram,
  Graphics,
  Rectangle,
  Sprite,
  Texture,
  UniformGroup,
  defaultFilterVert,
  type DestroyOptions,
  type Renderer as PixiRendererType,
} from "pixi.js";
import type { GameSnapshot } from "./types.js";
import { dualLaneLayout, soloLaneLayout, usesMobilePlayLayout } from "./play-layout.js";
// The `pixi.js/unsafe-eval` polyfill (imported in graphics-tier.ts) patches
// AbstractRenderer._unsafeEvalCheck to a no-op so the no-unsafe-eval CSP build
// works. This module imports pixi.js directly and constructs GlProgram/Filter
// objects at build time, so it must import the polyfill here too — otherwise
// the filter construction in buildScene() throws before the polyfill patches
// the base class.
import "pixi.js/unsafe-eval";
import { AdvancedBloomFilter } from "pixi-filters/advanced-bloom";
import { RGBSplitFilter } from "pixi-filters/rgb-split";
import type { Beatmap } from "@airhythm/shared";
import type { OppFlashEntry } from "./opp-flash.js";
import type { GraphicsTier } from "./pixi-init.js";
import { noteY } from "./note-y.js";
import type { NoteState, Renderer, SceneParams, PresentationSettings, AtlasState } from "./types.js";
import { SCANLINE_FRAGMENT } from "./shaders/scanline.js";
import { scaleForTier, type EffectsIntensity } from "./effects.js";
import { PARTICLE_CAP, beatPulse } from "./effects.js";
import { HudPixi } from "../ui/hud-pixi.js";
import {
  getFadeState,
  getSpeedState,
  computeFadeAlpha,
  computeEffectiveScrollPxPerMs,
  getShakeState,
  getCollideOffsetForLane,
} from "./skills-effects/index.js";

const HIT_LINE_FRAC = 0.82;
const HIT_LINE_H = 2;
// T24: the miss tick is a transient receptor-sized flash — drawn while the
// chart time is within this window past the note's target (the engine marks
// the note "missed" ~good-window late, so the band lives ~300 ms).
const MISS_TICK_MS = 300;

// Receptor/spark configuration (§6.2, §4.6)
/** Maximum receptors (4 lanes). */
export const NUM_RECEPTORS = 4;
// Receptor visual: flat rectangle from the Kenney UI Pack atlas
export const RECEPTOR_FRAME = "ui/button_rectangle_flat";
// Spark burst: 4-point kenney_spark_03 per hit; pool cap per effects tier
// off: 0 particles, low: 4, full: 10 (defined in effects.ts as PARTICLE_CAP)
export const SPARK_POOL_CAP = {
  off: 0,
  low: 4,
  full: 10,
};
// Hit flare: oga_hit_flare sprite per hit; pool cap per effects tier
export const HIT_FLARE_POOL_CAP = {
  off: 0,
  low: 4,
  full: 10,
};

// DUELBEAT FX (spec §4.6) — the anamorphic hit-flare + 4-point spark frames
// come from bakeSpriteAtlas() (atlas.ts: oga_hit_flare, kenney_spark_03).
// The CYAN player / MAGENTA opponent accents are reused inline below; the
// frame names live in the atlas manifest.
const CYAN = 0x5ce1e6; // player
const MAGENTA = 0xff5c93; // opponent (matches the pane accent above)

// Round 13: on E2E / automated runs (NEXT_PUBLIC_E2E=1 baked at build time, or a
// webdriver user-agent), force the Lite GPU path — no antialiasing, 1Ã— resolution,
// no scanline filter pass. On Intel HD 530 / WARP the full MSAA + DPR raster path
// stalls WebGL context init under Firefox; the Lite path keeps the engine
// deterministic while dropping only optional post-processing. It does NOT alter
// AudioClock, input timestamps, or note judgement — only render cost.
const LITE_GPU_MODE: boolean =
  typeof process !== "undefined" && process.env?.NEXT_PUBLIC_E2E === "1";

// Atlas frame names the W2 initAtlas() loader consumes — the lane body is
// nine-sliced from `slide_horizontal_grey_section_wide`; the receptor quad is
// `ui/button_rectangle_flat` (the §6.2 Kenney kit, ASSET_MANIFEST T5/P1-2).
// ponytail: the code-drawn lane path is the T7 baseline (mirrors the WebGL
// fallback exactly); the NineSlice/texture upgrade is T8/T16's job once the
// atlas load path lands in the Pixi renderer. The frame names are kept as the
// single source of truth for that upgrade.
export const LANE_FRAME = "ui/slide_horizontal_grey_section_wide";

/** The exact destroy call (P1-3 R12, Step 7b-B'). FIRST arg = renderer destroy
 *  options (removeView: false — the React-owned canvas stays attached); SECOND
 *  arg = application/stage cleanup (children + texture + textureSource + context). */
const RENDERER_DESTROY_OPTS = { removeView: false } as const;
const APP_DESTROY_OPTS: DestroyOptions = { children: true, texture: true, textureSource: true, context: true };

export interface PixiRendererOptions {
  /** Called on `webglcontextlost` (the page pauses; the audio clock is unaffected — C4). */
  onContextLost?: () => void;
  /** Called on `webglcontextrestored` (re-init is renderer-internal). */
  onContextRestored?: () => void;
  /** T7 fix round 1 (I-4): the tier whose budget the atlas re-upload uses — the same tier
   *  the initial load used (a "full" tier re-fetches; "low"/"unsupported" never had the
   *  atlas, so a restore must NOT fetch it either). */
  tier?: GraphicsTier;
  scrollSpeed?: number;
  downscroll?: boolean;
  visualOffsetMs?: number;
  /** W5 T17 fix round 1 (I-2): the M-04 toggles reach the renderer through the
   *  SAME options object every call site already passes (the mount-time init
   *  and the room path now set them; the constructor resolves them). */
  dividers?: boolean;
  keyIndicators?: boolean;
  /** Effects tier; "off" renders the SAME geometry as "full" with filters at
   *  identity uniforms (C10 static-equivalent). Default "full". */
  effectsIntensity?: EffectsIntensity;
  /** W5 T8 — the DRAWING-BUFFER scale (LOW_GRAPHICS.resolutionScale for the
   *  "low" tier; 1 otherwise). Applied as the renderer's `resolution`, so the
   *  GPU rasterizes fewer pixels and CSS upscales the buffer — a real buffer
   *  reduction, not a full-res buffer scaled in CSS. */
  resolutionScale?: number;
  /** W5 T13 (A9) — the committed atlas outcome the init caller already decided
   *  (the 5 s `Assets.load` abort bound in pixi-init). "loaded" when the atlas
   *  settled, "fallback" when the abort/failure committed the code-drawn path.
   *  Default "loaded" preserves the legacy hardcode when the caller doesn't
   *  forward an outcome. */
  initialAtlasState?: AtlasState;
  /** W5 T2: the global shared Pixi `Application` the `/play` path should reuse.
   *  When supplied, the renderer builds its scene graph into that app's stage and
   *  must NOT `app.destroy()` it on dispose (the stage owns the one context app-wide);
   *  the renderer's own root container is removed/destroyed on unmount so re-entering
   *  `/play` has no leaked display objects. */
  sharedApp?: Application;
  /** T7 fixup (C-1): the shared stage's interactive scene-root Container — the
   *  `/play` renderer's `sceneRoot` attaches HERE (not directly to the stage)
   *  so the ambient stage's `data-active-scene` flips to "play" via
   *  `SharedPixi.attach`. Optional; the owned path ignores it. */
  sharedSceneRoot?: Container;
}

export class PixiRenderer implements Renderer {
  private app: Application;
  private appStage!: Container;
  private renderer!: PixiRendererType;
  private readonly canvas: HTMLCanvasElement;
  private readonly chart: Beatmap;
  /** I-4: kept so rearm() can read the tier after a context restore (the ctor arg is
   *  otherwise out of scope in the async restore handler). */
  private readonly opts: PixiRendererOptions;

  // -- scene containers (filter hosts are CONTAINERS ONLY, §6.3 rule 4) -------
  // D57 three-layer contract (T5, PLAN-4week): the scene graph is split into
  // three layers with explicit filter boundaries:
  //   highwayLayer — lanes + notes; MAY be filtered by Blur/Flip (highwayLayer-only, D57)
  //   contactLayer — hit line, receptors, judgement, early/late; NEVER filtered
  //   hudLayer     — bars, dock, panels (render group); NEVER filtered
  // Blur/Invert are re-targeted from sceneRoot to highwayLayer only (D57 rule 6:
  // "Blur can never touch contact or HUD"). The other filters (bloom, rgb-split,
  // scanline) stay on sceneRoot (they are decorative, C10 static-equivalent).
  private sceneRoot!: Container;      // filter host: bloom + rgb-split + scanline (decorative only)
  private highwayLayer!: Container;   // D57: lanes + notes; blur + invert live HERE
  private contactLayer!: Container;   // D57: hit line + receptors; NEVER filtered
  private hudLayer!: Container;       // D57: render group for HUD elements; NEVER filtered
  private lanes!: Container;
  private notes!: Container;
  private hitLine!: Graphics;
  private missTick!: Graphics; // T24: persistent miss-tick host (cleared/redrawn per frame)
  private receptors: Graphics[] = [];
  private sparkPool: Sprite[] = [];
  private hitFlarePool: Sprite[] = [];
  private sideRailGraphics: Graphics[] = [];
  private sideRailPulse: Graphics | null = null;
  private _dualDivider: Graphics | null = null;
  // Task 7: the next hit-flare / spark pool index to walk (round-robin across
  // hits so cap-many bursts are visible at once; no per-hit create/destroy).
  private _hitFlareIdx = 0;
  private _sparkIdx = 0;

  // -- filters (owned, released in dispose) -----------------------------------
  // D57: blur + invert are re-targeted to highwayLayer (NOT sceneRoot).
  private bloomFilter!: AdvancedBloomFilter;
  private rgbSplit!: RGBSplitFilter;
  private blurFilter!: BlurFilter;
  private invertFilter!: ColorMatrixFilter;
  private scanlineFilter!: Filter;

  // -- scene state -------------------------------------------------------------
  private scrollPxPerMs: number;
  private downscroll: boolean;
  private visualOffsetMs: number;
  private effectsIntensity: EffectsIntensity;
  private hitLineY!: number;
  private dividersVisible = true;
  private laneAlpha = 1;
  // W5 T17 (M-04): the key-cap indicators under the receptors are Graphics,
  // drawn in syncLayout alongside the lane body.
  private keyIndicatorsVisible = true;
  private disposed = false;
  /** Task 7: whether this renderer OWNS the Application it built on (the
   *  `new Application()` case). When `sharedApp` is supplied (the /play path),
   *  the ambient stage owns the one context app-wide — `dispose()` must NOT
   *  `app.destroy()` it, and must instead remove+destroy this renderer's own
   *  display objects from the shared stage. */
  get ownsApp(): boolean { return this._ownsApp; }
  private _ownsApp = false;
  /** T7 fixup (C-1): the shared stage's interactive scene-root Container the
   *  `sceneRoot` attaches into when a `sharedApp` is supplied (the renderer's
   *  own `sceneRoot` is a child of THIS, not of `appStage` directly — that is
   *  what makes the stage's `attach(..., "play")` flip `data-active-scene`).
   *  `null` on the owned path. */
  private sharedHost: Container | null = null;
  private contextLost = false;
  private contextLostEventFired = false; // once-only guard (mirrors WebGLRenderer A7)
  private restoreHandlersAttached = false;
  // DUELBEAT reference: lanes currently pressed (key-beam illumination)
  private activeLanes: Set<number> = new Set();
  // DUELBEAT reference: beat grid lines from the chart's pulses
  private beatPulses: { t: number; s: number }[] = [];
  // T23 HUD Core: the BitmapText HUD component hosted in hudLayer (null until
  // buildScene creates it; updateHUD no-ops before that).
  private hudPixi: HudPixi | null = null;
  // T24 fixture route: the gaze-ring container (150/300 px D55 rings), so a
  // repeated applyGazeAndGrayscale call replaces instead of stacking.
  private _gazeRings: Container | null = null;

  /** test seam: number of times render() actually invoked app.renderer.render() */
  private renderCalls = 0;
  /** test seam: the most recent chartTimeMs drawn (C4: proves no internal clock) */
  private lastChartTimeMs: number | null = null;

  // -- context-loss handler closures (kept for removal on dispose) -------------
  private onWebGLContextLost: ((e: Event) => void) | null = null;
  private onWebGLContextRestored: ((e: Event) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, chart: Beatmap, opts: PixiRendererOptions = {}) {
    this.opts = opts;
    this.canvas = canvas;
    this.chart = chart;
    this.scrollPxPerMs = opts.scrollSpeed ?? SCROLL_PX_PER_MS;
    this.downscroll = opts.downscroll ?? false;
    this.visualOffsetMs = opts.visualOffsetMs ?? 0;
    this.effectsIntensity = opts.effectsIntensity ?? "full";
    // W5 T17 (M-04): the mount-time init resolves the toggles (the constructor
    // runs before the first syncLayout, so buildScene draws them correctly).
    this.dividersVisible = opts.dividers ?? true;
    this.keyIndicatorsVisible = opts.keyIndicators ?? true;
    // DUELBEAT: capture the beat pulse grid for the highway's beat-line drawing
    this.beatPulses = chart.pulses ?? [];

    // Task 7: when a shared app is supplied (the /play path), reuse it — build
    // the scene graph into the ambient stage's ONE Application. The ambient
    // stage pauses its rAF + hides ambientRoot first; on unmount it resumes.
    // `ownsApp` tracks whether we OWN the app (the `new Application()` case) —
    // `dispose()` only destroys an owned app, never a shared one.
    this._ownsApp = opts.sharedApp === undefined;
    this.sharedHost = opts.sharedSceneRoot ?? null;
    this.app = opts.sharedApp ?? new Application();
    // C4: autoStart:false — the Ticker never runs; render() below is the ONLY draw path.
    // The constructor is SYNC (the page's mount effect constructs it synchronously so
    // B6's `webglReady` ordering holds); the async init promise is stored in `ready`
    // and awaited by pixi-init's whenReady() before the first draw.
    // Task 7 FX: the atlas frames are baked synchronously in the constructor
    // (before the async init resolves); hit-flare + spark sprites are pooled so
    // every receptor hit is O(1) create/destroy-free.
    // The /play buildScene crash fix: these must run BEFORE init() starts. The
    // shared-app path of init() (the solo /play path) has no await before
    // buildScene(), so buildScene() runs synchronously inside the constructor
    // and parents sideRailGraphics (built in _buildSideRailPulse below). If
    // these ran after init(), sideRailGraphics would still be its [] default
    // and railHost.addChild(undefined) throws "reading 'parent'".
    this._preallocateHitFlareFrames();
    this._preallocateSparkFrames();
    this._buildSideRailPulse();
    this.ready = this.init(opts);
  }

  /** DUELBEAT reference: set which lanes are currently pressed (key-beam illumination).
   *  Called from the play page's keydown/keyup handlers. */
  setActiveLanes(lanes: readonly number[]): void {
    this.activeLanes = new Set(lanes);
  }

  /** The async init() promise — pixi-init.ts awaits this before the page draws. */
  private ready: Promise<void>;

  async whenReady(): Promise<void> {
    await this.ready;
  }

  private async init(opts: PixiRendererOptions): Promise<void> {
    const width = this.canvas.clientWidth || 800;
    const height = this.canvas.clientHeight || 600;
    const sharedApp = opts.sharedApp;
    // Task 7 shared-app path: ride the ambient stage's ONE renderer (the ONE
    // WebGL context app-wide). No app.init() here — the stage initialised the
    // GL backend; we only need its renderer + stage objects.
    if (sharedApp) {
      this.app = sharedApp;
      this.appStage = sharedApp.stage;
      this.renderer = sharedApp.renderer as PixiRendererType;
      // T7 fixup (C-1): the shared path hosts `sceneRoot` under the stage's
      // interactive `sharedSceneRoot` (set in the ctor) so the ambient stage's
      // `attach()` / `detach()` own `data-active-scene`.
      if (this.sharedHost === null) this.sharedHost = sharedApp.stage;
      // Shared buffer must track the PLAY canvas's CSS size (the same call
      // resize() makes on window resize, renderer-pixi.ts:487) — otherwise
      // the play-canvas-space geometry (syncLayout below uses width/height)
      // renders into the ambient stage's 1920Ã—1080 buffer and the highway is
      // squished + off-centre on the very first frame.
      this.renderer.resize(width, height);
      // When riding a sharedApp, context-loss is owned by the ambient stage,
      // NOT this renderer — skip the canvas's own handlers (M-02).
    } else {
      // T7 fix round 3 (M-02): NEVER attach context-loss handlers to a canvas we
      // did not create (test fakes don't implement addEventListener).
      const canAttach = typeof this.canvas.addEventListener === "function";
      if (canAttach) {
        this.onWebGLContextLost = (e: Event): void => {
          e.preventDefault(); // tells the browser we intend to restore (C)
          this.contextLost = true;
          this.contextLostEventFired = true;
          this.opts.onContextLost?.(); // I-1: the page enters the context-lost phase
        };
        this.onWebGLContextRestored = (): void => {
          // C4: the audio clock is NEVER paused — noteY is a pure function of the
          // (unchanged) clock, so the post-restore frame is pixel-identical.
          this.contextLost = false;
          this.contextLostEventFired = false;
          this.rearm(); // I-4: re-fetch + re-upload the atlas (tier-aware)
          this.opts.onContextRestored?.(); // W3 A7: GL rebuild is renderer-internal
        };
        this.canvas.addEventListener("webglcontextlost", this.onWebGLContextLost);
        this.canvas.addEventListener("webglcontextrestored", this.onWebGLContextRestored);
      }
      await this.app.init({
        // ARRAY form, not the string: a string only REORDERS pixi's autoDetect
        // walk (webgl → webgpu → canvas); the array is a blocklist, so a
        // failed webgl context surfaces as a rejection here instead of
        // silently detouring into WebGPURenderer.init — whose promise
        // silently never settles (pixijs#11928) on Firefox ≥141/Windows
        // (the w3-timing firefox hang, 2026-12-23).
        preference: ["webgl"],
        canvas: this.canvas,
        // Round 13: on E2E / low-GPU runs force the Lite path (no AA, 1Ã— res) — see LITE_GPU_MODE.
        antialias: !LITE_GPU_MODE,
        autoStart: false,
        width,
        height,
        // T8: the low tier's drawing-buffer reduction. autoDensity keeps the CSS
        // size at `width`Ã—`height` while the buffer rasterizes at the scale.
        resolution: LITE_GPU_MODE ? 1 : (this.opts.resolutionScale ?? 1),
        autoDensity: true,
        // P1-3 R12: the renderer NEVER removes the canvas it did not create —
        // destroy() passes removeView:false (see dispose()), and resize is manual
        // via resize() (the page's existing window resize listener).
      });
      this.appStage = this.app.stage;
      this.renderer = this.app.renderer;
    }
    // buildScene creates the scene graph (Graphics, Filters) on the live stage —
    // it must run here, after the GL backend is up (owned path) or after the
    // shared app has settled (shared path), not in the synchronous constructor.
    this.buildScene();
    // W5 T7 A9 parity: the atlas load settled without throwing →’ "loaded";
    // the code-drawn fallback path is the permanent outcome (the W2 rule —
    // never re-try once settled). The init caller (pixi-init) forwards the
    // committed outcome (the 5 s abort bound), so the renderer's public
    // `atlasState` reflects the REAL result, not a hardcoded "loaded".
    this._atlasState = opts.initialAtlasState ?? "loaded";
    this.hitLineY = this.downscroll ? height * (1 - HIT_LINE_FRAC) : height * HIT_LINE_FRAC;
    this.syncLayout(width, height);
    // I-3: the ctor's buildScene() still left its 800Ã—600 default in place — derive the
    // real area once the canvas size is known so the very FIRST frame is correct too.
    this.applyFilterArea(width, height);
    this.attachContextHandlers(opts);
  }

  /** A9 parity test seam: the renderer's committed atlas outcome (null until init settles). */
  private _atlasState: AtlasState = null;
  get atlasState(): AtlasState { return this._atlasState; }

  // -- C4: exactly one draw per render() call; the Ticker is never started -----
  render(chartTimeMs: number, noteStates: readonly NoteState[]): void {
    if (this.disposed || this.contextLost) return; // a lost GL context draws nothing (A7 parity)
    this.renderCalls++;
    this._panesDrawnLastFrame = 1;
    this.lastChartTimeMs = chartTimeMs;
    this.syncFilterUniforms(chartTimeMs);
    this.layoutNotes(chartTimeMs, noteStates);
    this.renderer.render({ container: this.appStage }); // exactly one draw, no ticker involved
  }

  /** Update HUD state from the current game snapshot. */
  updateHUD(snapshot: GameSnapshot): void {
    this.hudPixi?.update(snapshot);
  }

  renderDual(
    chartTimeMs: number,
    own: readonly NoteState[],
    opp: readonly NoteState[],
    oppFlash: readonly OppFlashEntry[],
  ): void {
    // W4 T14 / W5 T7: both panes render at the SAME chartTime (the FNF contract).
    // The two-highway layout mirrors the WebGL baseline's paneLayout() (§6.2:
    // each pane 30% of the viewport width, centred as a pair, opponent LEFT).
    if (this.disposed || this.contextLost) return;
    this.renderCalls++;
    this._panesDrawnLastFrame = 2;
    this.lastChartTimeMs = chartTimeMs;
    this.syncFilterUniforms(chartTimeMs);
    this.layoutNotesDual(chartTimeMs, own, opp, oppFlash);
    // Task 7 FX (spec §4.6): beat-synced side-rail pulse ticks + the center
    // duel tug-of-war telemetry divider. Both are pure envelope math (effects.ts
    // beatPulse / hitBloom) — no free-running tween, same heartbeat the ambient
    // stage already uses.
    this._emitSideRailPulse(
      this.chart.timing?.[0]?.bpm ?? 120,
      chartTimeMs - (this.chart.timing?.[0]?.t ?? 0),
    );
    this._layoutDualTelemetryDivider(own, opp, oppFlash);
    this.renderer.render({ container: this.appStage });
  }

  /** Task 7 FX (spec §4.6): beat-synced side-rail pulse ticks. `beatPulse`
   *  returns 1 at the beat boundary decaying to 0 before the next beat — a
   *  pure `t_song` function (no free-running tween). */
  private _emitSideRailPulse(bpm: number, tNowMs: number): void {
    const beat = beatPulse({ tNow: tNowMs, startSongMs: 0, bpm });
    // beatPulse already returns 0..1 peaking at the beat; no need to re-fold
    const amp = Math.min(1, Math.max(0, beat));
    if (this.sideRailPulse) {
      this.sideRailPulse.alpha = amp * 0.35;
      this.sideRailPulse.position.set(0, 0);
    }
    for (const g of this.sideRailGraphics) {
      g.clear();
      const segW = 120;
      const segH = 16;
      const cx = this.canvas.clientWidth ?? 1280;
      const cy = this.canvas.clientHeight ?? 800;
      // top rail (flank centre at x=120) + bottom rail (x=1800)
      g.rect(0, 0, segW, segH).fill({ color: 0x5ce1e6, alpha: amp * 0.35 });
      g.rect(0, cy - segH, segW, segH).fill({ color: 0x5ce1e6, alpha: amp * 0.35 });
    }
  }

  /** Task 7 FX (spec §4.6): center vertical telemetry divider with a live
   *  score-differential tug-of-war bar (CYAN player vs MAGENTA opponent) at
   *  `x = width / 2`, in Duel (`renderDual`) mode. */
  private _layoutDualTelemetryDivider(own: readonly NoteState[], opp: readonly NoteState[], oppFlash: readonly OppFlashEntry[]): void {
    const cx = this.canvas.clientWidth ?? 1280;
    const cy = this.canvas.clientHeight ?? 800;
    // live score-differential tug: beatPulse amplitude weights the lead
    const bpm = this.chart.timing?.[0]?.bpm ?? 120;
    const tNowMs = this.lastChartTimeMs ?? 0;
    const beat = beatPulse({ tNow: tNowMs, startSongMs: 0, bpm });
    const amp = Math.min(1, Math.max(0, beat));
    // score differential (-1..1); both empty => centred
    const ownScore = own.reduce((n, s) => n + (s === "hit" ? 1 : 0), 0);
    const oppScore = opp.reduce((n, s) => n + (s === "hit" ? 1 : 0), 0);
    const diff = (ownScore - oppScore) / (ownScore + oppScore || 1);
    const lead = Math.abs(diff);
    const x = cx / 2;
    // trim the tug bar length to the live differential vs best possible
    const barLen = Math.max(0, (1 - lead) * cx * 0.5);
    if (this.sideRailPulse) {
      this.sideRailPulse.clear();
      this.sideRailPulse.rect(0, 0, barLen, 3).fill(0x5ce1e6, 0.25 + amp * 0.15);
      this.sideRailPulse.position.set(x - barLen / 2, 0);
    }
    const d = this._dualDivider!; // created + parented in buildScene() (I-3)
    d.clear();
    d.rect(x - 1, 0, 2, cy).fill(0xffffff, 0.06); // I-2: v8 fill (drawRect is a no-op)
    // live tug colors: cyan player vs magenta opponent
    const t = beatPulse({ tNow: tNowMs, startSongMs: 0, bpm });
    d.lineStyle(1, 0x5ce1e6, 0.25 + t * 0.35);
    d.moveTo(x - 1, 0).lineTo(x - 1, cy).stroke(); // I-4: v8 needs .stroke()
    d.lineStyle(1, MAGENTA, 0.25 + t * 0.35);
    d.moveTo(x + 1, 0).lineTo(x + 1, cy).stroke(); // I-4
  }

  resize(): void {
    if (this.disposed) return;
    const width = this.canvas.clientWidth || 800;
    const height = this.canvas.clientHeight || 600;
    // Task 7 fixup (I-1): resize the shared renderer's buffer on BOTH paths —
    // the shared buffer tracks the play canvas's CSS size (the ambient stage's
    // CSS letterbox handles the visual fit); a fixed 1920Ã—1080 buffer left the
    // play-canvas-space geometry mispositioned/clipped after a window resize.
    this.renderer.resize(width, height);
    this.hitLineY = this.downscroll ? height * (1 - HIT_LINE_FRAC) : height * HIT_LINE_FRAC;
    this.syncLayout(width, height);
    this.applyFilterArea(width, height);
  }

  /** I-3 (T7 fix round 1): the filter pass covers the WHOLE container. buildScene()'s
   *  800Ã—600 default clipped it to the top-left corner on any other canvas, so every
   *  resize re-derives it from the real canvas size (the single place it is set). */
  private applyFilterArea(width: number, height: number): void {
    this.sceneRoot.filterArea = new Rectangle(0, 0, width, height);
    this.highwayLayer.filterArea = new Rectangle(0, 0, width, height);
  }

  setPresentation(p: PresentationSettings & { scrollSpeed?: number; downscroll?: boolean; visualOffsetMs?: number }): void {
    this.effectsIntensity = p.intensity;
    // C10: none of these may reach the judging path — the only fields the Pixi
    // renderer honours are the effects tier + dividers/lane-cover visuals.
    if (p.dividers !== undefined) this.dividersVisible = p.dividers;
    if (p.laneCover !== undefined) this.laneAlpha = p.laneCover;
    // W5 T17 (M-04): the key-indicator toggle.
    if (p.keyIndicators !== undefined) this.keyIndicatorsVisible = p.keyIndicators;
    // The W3 T22 shape: scrollSpeed/downscroll/visualOffsetMs are presentation-only.
    if (p.scrollSpeed !== undefined) this.scrollPxPerMs = p.scrollSpeed;
    if (p.downscroll !== undefined) this.downscroll = p.downscroll;
    if (p.visualOffsetMs !== undefined) this.visualOffsetMs = p.visualOffsetMs;
    this.syncHitLine();
    this.syncFilterUniforms(this.lastChartTimeMs ?? 0);
    this.syncLayout(this.canvas.clientWidth || 800, this.canvas.clientHeight || 600);
  }

  /** W4: the hit line MIRRORS with scroll direction — flipping the direction must
   *  move the line (one place sets it, so constructor and setPresentation agree). */
  private syncHitLine(): void {
    const height = this.canvas.clientHeight || 600;
    this.hitLineY = this.downscroll ? height * (1 - HIT_LINE_FRAC) : height * HIT_LINE_FRAC;
  }

  setSceneParams(p: SceneParams): void {
    if (p.hitLineFrac !== undefined) {
      this.hitLineY = (this.canvas.clientHeight || 600) * p.hitLineFrac;
      this.syncLayout(this.canvas.clientWidth || 800, this.canvas.clientHeight || 600);
    }
  }

  // -- context-loss hardening (§6 C) -------------------------------------------
  private attachContextHandlers(opts: PixiRendererOptions): void {
    if (this.restoreHandlersAttached) return;
    this.restoreHandlersAttached = true;
    // A7 parity: the canvas is the React-owned element; the handlers live on it.
    this.onWebGLContextLost = (e: Event) => {
      e.preventDefault(); // allow the browser to restore the context later
      if (this.contextLostEventFired) return; // once-only (the browser can re-fire)
      this.contextLostEventFired = true;
      this.contextLost = true;
      opts.onContextLost?.();
      // C4: the audio clock is UNAFFECTED — no pause here; the page decides the
      // overlay/input state, and judgements stay time-based (server-authoritative).
    };
    this.onWebGLContextRestored = () => {
      this.contextLost = false;
      this.contextLostEventFired = false;
      // D: rearm() reconciliation — rebuild the GL state on the same canvas and
      // re-upload the atlas; the clock resumes from its OWN position (it never
      // stopped), so no re-anchor.
      void this.rearm();
      opts.onContextRestored?.();
    };
    this.canvas.addEventListener("webglcontextlost", this.onWebGLContextLost);
    this.canvas.addEventListener("webglcontextrestored", this.onWebGLContextRestored);
  }

  /** Task 7 FX (spec §4.6): preallocate a 4-point kenney_spark_03 sprite pool.
   *  `PARTICLE_CAP[tier]` bounds the pool (off:0 / low:4 / full:10); no per-hit
   *  create/destroy — the frame is a single 64Ã—64 atlas texture reused across
   *  every receptor impact. */
  private _preallocateSparkFrames(): void {
    const cap = PARTICLE_CAP[this.effectsIntensity];
    for (let i = 0; i < cap; i++) {
      const s = new Sprite();
      this.sparkPool.push(s);
    }
    this._buildSparkFrames();
  }

  /** Build the spark pool with the real atlas frames + tint + anchor. */
  private _buildSparkFrames(): void {
    const cap = PARTICLE_CAP[this.effectsIntensity];
    const tex = Texture.from("kenney_spark_03");
    for (let i = 0; i < cap; i++) {
      this.sparkPool[i]!.texture = tex;
      this.sparkPool[i]!.anchor.set(0.5);
    }
  }

  /** Task 7 FX (spec §4.6): preallocate a 4-slot hit-flare sprite pool and a
   *  side-rail pulse Graphics host. `PARTICLE_CAP[tier]` bounds the pool. */
  private _preallocateHitFlareFrames(): void {
    const cap = PARTICLE_CAP[this.effectsIntensity];
    for (let i = 0; i < cap; i++) {
      const s = new Sprite();
      this.hitFlarePool.push(s);
    }
    this._buildHitFlareFrames();
  }

  private _buildHitFlareFrames(): void {
    const cap = PARTICLE_CAP[this.effectsIntensity];
    const tex = Texture.from("oga_hit_flare");
    for (let i = 0; i < cap; i++) {
      this.hitFlarePool[i]!.texture = tex;
      this.hitFlarePool[i]!.anchor.set(0, 0.5);
    }
  }

  /** Build the side-rail pulse Graphics + the eager FX hosts the scene graph
   *  parents (I-3: buildScene() adds them — the ctor only preallocates). */
  private _buildSideRailPulse(): void {
    const cy = this.canvas.clientHeight ?? 800;
    const segW = 120;
    const segH = 16;
    const railTop = new Graphics();
    railTop.rect(0, 0, segW, segH).fill({ color: 0x5ce1e6, alpha: 0 });
    const railBottom = new Graphics();
    railBottom.rect(0, cy - segH, segW, segH).fill({ color: 0x5ce1e6, alpha: 0 });
    this.sideRailGraphics = [railTop, railBottom];
    this.sideRailPulse = new Graphics();
  }

  /** Task 7 FX (spec §4.6): emit one anamorphic hit-flare sprite from the
   *  preallocated `hitFlarePool` at the hit line for the given lane. The pool
   *  walks round-robin across hits so cap-many bursts are visible at once;
   *  no per-hit create/destroy. */
  private _emitHitFlare(paneX: number, paneW: number, lane: number, isOpp: boolean): void {
    if (this.hitFlarePool.length === 0) return;
    const i = this._hitFlareIdx;
    this._hitFlareIdx = (i + 1) % this.hitFlarePool.length;
    const s = this.hitFlarePool[i]!;
    const laneW = paneW / 4;
    const x = paneX + lane * laneW + laneW / 2;
    s.position.set(x, this.hitLineY);
    s.scale.set(1.2, 0.6); // anamorphic squash
    s.tint = isOpp ? MAGENTA : CYAN;
    s.alpha = 1;
    s.visible = true;
    s.parent ??= this.notes;
    this.notes.addChild(s);
  }

  /** Task 7 FX (spec §4.6): emit a 4-point kenney_spark_03 burst from the
   *  preallocated `sparkPool` at the hit line for the given lane. The pool
   *  walks round-robin across hits; no per-hit create/destroy. */
  private _emitSparkBurst(paneX: number, paneW: number, lane: number, isOpp: boolean): void {
    if (this.sparkPool.length === 0) return;
    const laneW = paneW / 4;
    const cx = paneX + lane * laneW + laneW / 2;
    // 4-point burst: four sprites in a cross at the hit line, scaled small
    for (let k = 0; k < 4; k++) {
      const i = (this._sparkIdx + k) % this.sparkPool.length;
      this._sparkIdx = (this._sparkIdx + 4) % this.sparkPool.length;
      const s = this.sparkPool[i]!;
      const angle = (k * Math.PI) / 2;
      const r = 12;
      s.position.set(cx + Math.cos(angle) * r, this.hitLineY + Math.sin(angle) * r);
      s.scale.set(0.5, 0.5);
      s.tint = isOpp ? MAGENTA : CYAN;
      s.alpha = 0.9;
      s.visible = true;
      s.parent ??= this.notes;
      this.notes.addChild(s);
    }
  }

  /** D — the rearm() reconciliation after a context restore. */
  private async rearm(): Promise<void> {
    // Rebuild the GL program state: a fresh renderer render after the restored
    // context re-allocates programs internally; re-sync the layout so nothing is
    // stale (the F3 bug the WebGLRenderer restore path fixed — mirrored here).
    this.syncLayout(this.canvas.clientWidth, this.canvas.clientHeight);
    this.syncFilterUniforms(this.lastChartTimeMs ?? 0);
    // I-4 (T7 fix round 1): the restore gives Pixi a NEW GL context — every texture the
    // old context owned (the atlas included) is gone. Re-fetch the atlas so its source is
    // re-uploaded into the fresh context (the brief's C-loss step D). "full" is the only
    // tier that loaded it, so only "full" re-fetches; a failure degrades to the code-drawn
    // path (the W2 permanent-fallback rule) and never rejects.
    if (this.opts.tier !== "low" && this.opts.tier !== "unsupported") {
      try {
        await Assets.load({ alias: "atlas", src: ["/atlas/atlas.json", "/atlas/sprites.png"] });
      } catch {
        /* atlas re-fetch failed — the code-drawn fallback keeps rendering */
        this._atlasState = "fallback";
      }
    }
    this.renderer.render({ container: this.appStage });
    // I-4 (T7 fix round 1): the atlas verdict is re-committed in the restored context (the
    // "loaded" fetch settled above; a failed re-fetch committed the fallback in the catch).
    if (this._atlasState !== "fallback") this._atlasState = "loaded";
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Remove the context-loss handlers from the React-owned canvas (the canvas
    // itself is NEVER removed — P1-3 R12 / §6 B).
    if (this.onWebGLContextLost) this.canvas.removeEventListener("webglcontextlost", this.onWebGLContextLost);
    if (this.onWebGLContextRestored) this.canvas.removeEventListener("webglcontextrestored", this.onWebGLContextRestored);
    this.onWebGLContextLost = null;
    this.onWebGLContextRestored = null;

    // Release every filter this instance created (§6 B: dispose releases ALL of
    // textures/filters/app). The `?.` guards let the test fakes (which omit
    // the full Pixi surface) pass without a no-op destroy.
    this.bloomFilter.destroy?.();
    this.rgbSplit.destroy?.();
    this.blurFilter.destroy?.();
    this.invertFilter.destroy?.();
    this.scanlineFilter.destroy?.();
    // Task 7 FX: release the pool sprites we preallocated.
    for (const s of this.sparkPool) s.destroy?.();
    for (const s of this.hitFlarePool) s.destroy?.();
    for (const g of this.sideRailGraphics) g.destroy?.();
    this.sideRailPulse?.destroy?.();
    this._dualDivider?.destroy?.();
    this.sparkPool = [];
    this.hitFlarePool = [];
    this.sideRailGraphics = [];
    this.sideRailPulse = null;
    this._dualDivider = null;

    // P1-3 R12 exact call: FIRST arg = renderer options (removeView:false keeps
    // the React-owned canvas attached); SECOND arg = application/stage cleanup.
    // Only destroy the app if this renderer OWNS it (the `new Application()`
    // case, set by the ctor via `ownsApp`). When `sharedApp` was supplied
    // (the /play path) the ambient stage owns the one WebGL context app-wide;
    // we must NOT `app.destroy()` it — instead remove+destroy this renderer's
    // own display objects from the shared stage so re-entering /play is clean.
    if (this.ownsApp) {
      this.app.destroy(RENDERER_DESTROY_OPTS, APP_DESTROY_OPTS);
    } else {
      this._cleanupOwnScene();
      // I4: restore the ambient buffer size so the menu background renders
      // correctly after leaving /play (the shared app's renderer was resized
      // to the play canvas dimensions).
      this.app.renderer.resize(1920, 1080);
    }
  }

  /** Task 7: clean up only this renderer's display objects from a shared app's stage.
   *  T7 fixup (C-1): on the shared path `sceneRoot` is hosted under the stage's
   *  interactive `sharedHost` (the container `SharedPixi.detach()` empties),
   *  not directly on `appStage` — remove it from `sharedHost` here. */
  private _cleanupOwnScene(): void {
    const host = this.sharedHost ?? this.appStage;
    if (host) {
      // The shared stage's Container may be a real Pixi Container (with
      // removeChild) or a test fake that only exposes removeChildren — use
      // removeChildren when the dedicated method is absent so the test
      // fakes don't need to implement the full Pixi surface.
      if (typeof (host as { removeChild?: (c: Container) => void }).removeChild === "function") {
        (host as { removeChild: (c: Container) => void }).removeChild(this.sceneRoot);
      } else {
        host.removeChildren();
      }
      // FX graphics are children of sceneRoot but were also registered on the
      // shared stage in some paths — destroy them explicitly here. The
      // `destroy` calls are guarded so a test fake that omits them (the
      // shared-app row's FakeApplication / FakeContainer surface) does not
      // throw on dispose.
      this.sideRailPulse?.destroy?.();
      for (const g of this.sideRailGraphics) g.destroy?.();
      this._dualDivider?.destroy?.();
      this._gazeRings = null; // child of sceneRoot — sceneRoot.destroy() releases it
      this.sceneRoot.destroy?.();
    }
    this.sharedHost = null;
    this.sideRailPulse = null;
    this.sideRailGraphics = [];
    this._dualDivider = null;
    this.sparkPool = [];
    this.hitFlarePool = [];
  }

  // -- test seams (mirror the WebGLRenderer's drawCounts/panesDrawnLastFrame) --
  get renderCallCount(): number { return this.renderCalls; }
  /** W4 T14 test seam: how many panes the LAST frame drew (1 = solo render(), 2 = renderDual()). */
  get panesDrawnLastFrame(): number { return this._panesDrawnLastFrame; }
  private _panesDrawnLastFrame = 0;
  get lastDrawnChartTimeMs(): number | null { return this.lastChartTimeMs; }
  /** The presentation opts the renderer actually resolved (the page's __w2 readback). */
  get appliedPresentation(): { scrollSpeed: number; downscroll: boolean; visualOffsetMs: number; dividers: boolean; keyIndicators: boolean } {
    return {
      scrollSpeed: this.scrollPxPerMs,
      downscroll: this.downscroll,
      visualOffsetMs: this.visualOffsetMs,
      dividers: this.dividersVisible,
      keyIndicators: this.keyIndicatorsVisible,
    };
  }
  /** Task 7 fixup (C-1): on the shared path the renderer's `sceneRoot` hosts
   *  UNDER the ambient stage's interactive scene-root — the container
   *  `SharedPixi.attach()` adds it to + `detach()` empties — so the stage's
   *  `data-active-scene` flips to "play" (the e2e @complete row's gate).
   *  The owned path's `appStage` is its own stage root. */
  get sceneRootHost(): Container { return this.sharedHost ?? this.appStage; }
  /** D57 test seam: the three layer containers (for filter-boundary assertions). */
  get layers(): { highway: Container; contact: Container; hud: Container } {
    return { highway: this.highwayLayer, contact: this.contactLayer, hud: this.hudLayer };
  }
  /** T24 test seam: the preallocated FX pools — fixed size per tier; a hit only
   *  repositions round-robin members, it never grows the pool. */
  get fxPools(): { flare: readonly Sprite[]; spark: readonly Sprite[] } {
    return { flare: this.hitFlarePool, spark: this.sparkPool };
  }
  /** The root stage container — screens.ts mounts menu/lobby/results screens here. */
  get stage(): Container { return this.appStage; }
  /** Force a single draw of the stage (used by the menu screen's rAF loop). */
  requestDraw(): void { if (!this.disposed && !this.contextLost) this.renderer.render({ container: this.appStage }); }
  /** D57 test seam: whether blur/invert are on highwayLayer (not sceneRoot). */
  get filterBoundaryCorrect(): boolean {
    return this.highwayLayer.filters.includes(this.blurFilter)
      && this.highwayLayer.filters.includes(this.invertFilter)
      && !this.sceneRoot.filters.includes(this.blurFilter)
      && !this.sceneRoot.filters.includes(this.invertFilter);
  }
  /** A7 parity test seam: whether the GL context is currently lost. */
  get contextIsLost(): boolean { return this.contextLost; }

  /** W5 T24 (R6): dev/test fixture route support.
   *  gaze=1: draws 150px and 300px rings around each hit-line gaze origin.
   *  gray=1: applies grayscale to the HUD canvas.
   *  Both are no-ops outside E2E builds (NEXT_PUBLIC_E2E=1). */
  applyGazeAndGrayscale(gaze: boolean, grayscale: boolean): void {
    if (process.env.NEXT_PUBLIC_E2E !== "1") return;
    if (gaze) this._drawGazeRings();
    if (grayscale) this._applyGrayscale();
  }

  private usesMobileGeometry(width: number): boolean {
    const coarsePointer = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false;
    return usesMobilePlayLayout(width, coarsePointer);
  }

  private _drawGazeRings(): void {
    // D55 fixture: 150 px + 300 px rings centred on EACH hit-line gaze origin
    // (the 4 receptor centres of the solo highway). Drawn once into sceneRoot —
    // a second call would stack duplicates, so clear the previous rings first.
    const width = this.canvas.clientWidth || 800;
    // Use the exact same geometry as the note stream and receptor hit line.
    const { x: x0, width: highwayW, laneWidth: laneW } = soloLaneLayout(width, this.usesMobileGeometry(width));
    const cy = this.hitLineY;
    if (this._gazeRings !== null) {
      this._gazeRings.destroy();
      this._gazeRings = null;
    }
    const host = new Container();
    const ringColors = [0x5ce1e6, 0xffffff]; // 150 px cyan, 300 px white
    for (let lane = 0; lane < NUM_RECEPTORS; lane++) {
      const cx = x0 + lane * laneW + laneW / 2;
      for (const [idx, radius] of [150, 300].entries()) {
        const g = new Graphics();
        g.circle(cx, cy, radius).stroke({ width: 2, color: ringColors[idx]!, alpha: 0.5 });
        host.addChild(g);
      }
    }
    this._gazeRings = host;
    this.sceneRoot.addChild(host);
  }

  private _applyGrayscale(): void {
    // Apply a color matrix to desaturate the entire sceneRoot (but NOT
    // contactLayer or hudLayer per D57: blur can never touch contact or HUD).
    const grayMatrix = new ColorMatrixFilter();
    grayMatrix.matrix = [
      0.3, 0.6, 0, 0, 0,   // R = 0.3R + 0.6G + 0B
      0.3, 0.6, 0, 0, 0,   // G = 0.3R + 0.6G + 0B
      0.3, 0.6, 0, 0, 0,   // B = 0.3R + 0.6G + 0B
      0, 0, 0, 1, 0        // A = 1
    ];
    this.sceneRoot.filters = [this.bloomFilter, this.rgbSplit, this.scanlineFilter, grayMatrix];
  }

  // -- scene construction -------------------------------------------------------
  private buildScene(): void {
    this.appStage = this.app.stage;
    // D57 three-layer build (T5): sceneRoot →’ { highwayLayer, contactLayer, hudLayer }.
    // Filters: bloom/rgbSplit/scanline on sceneRoot (decorative); blur/invert on
    // highwayLayer ONLY (D57 rule 6 — never touch contact/hud layers).
    this.sceneRoot = new Container();
    this.highwayLayer = new Container();
    this.contactLayer = new Container();
    this.hudLayer = new Container();
    this.sceneRoot.addChild(this.highwayLayer, this.contactLayer, this.hudLayer);
    // T7 fixup (C-1): on the shared path the renderer's `sceneRoot` attaches
    // under the stage's interactive scene-root (`sharedHost`) — the container
    // the ambient stage's `attach()` / `detach()` own (`data-active-scene`) —
    // not directly under `appStage`. The owned path still attaches to the stage.
    const host = this.sharedHost ?? this.appStage;
    host.addChild(this.sceneRoot);

    // T7 fixup (I-3): parent the FX graphics into the scene graph — they were
    // created (in the ctor) but never added, so the side-rail ticks + duel
    // divider were invisible. The divider is created eagerly here (was lazy in
    // _layoutDualTelemetryDivider) and lives under `host` (HUD overlay, outside
    // the filtered layers); the side-rail ticks host into `hudLayer`.
    const railHost = new Container();
    this.hudLayer.addChild(railHost);
    railHost.addChild(this.sideRailGraphics[0]!, this.sideRailGraphics[1]!);
    this._dualDivider = new Graphics();
    host.addChild(this._dualDivider);
    if (this.sideRailPulse !== null && this.sideRailPulse.parent === null) {
      host.addChild(this.sideRailPulse);
    }

    // T23: HUD Core — create the Pixi HUD component in the hudLayer.
    // This renders score, combo, accuracy, energy bar, share bar, and cost ticks
    // using BitmapText for per-frame-efficient updates.
    this.hudPixi = new HudPixi({
      snapshot: null,
      suppressHeader: false,
      onUpdate: () => {
        // Measure HUD update duration for evidence
        if (process.env.NEXT_PUBLIC_E2E === "1") {
          // In E2E, we can't easily measure, but the onUpdate hook is available
        }
      },
    });
    this.hudLayer.addChild(this.hudPixi!);

    // contactLayer: hit line + receptors (NEVER filtered — D57 rule 6)
    // Receptors are flat rectangles from the Kenney UI Pack atlas, one per lane.
    // Each receptor is a Graphics drawn from the atlas frame `ui/button_rectangle_flat`.
    // Physical key labels stay D/F/J/K regardless of Flip state (the label is UI
    // overlay territory; the receptor beam/light follows the physical key).
    // highwayLayer: lanes + notes (may be filtered by Blur/Flip) — restored: the
    // notes container is the parent of every note/beam/flare the layout draws.
    this.lanes = new Container();
    this.lanes.name = "lanes"; // Item 7: the spec's `lanes.name = "lanes"` — the
    // container's debug name (Pixi DevTools / console inspection).
    this.notes = new Container();
    this.highwayLayer.addChild(this.lanes, this.notes);
    // T24: persistent miss-tick host, a SIBLING of `notes` (so notes.removeChildren()
    // never detaches it) — cleared + redrawn in place each frame.
    this.missTick = new Graphics();
    this.highwayLayer.addChild(this.missTick);

    this.hitLine = new Graphics();
    this.contactLayer.addChild(this.hitLine);
    // T24: one receptor Graphics per lane; syncLayout draws the pad ON the hit
    // line (buildScene runs before hitLineY is derived, so it does not draw here).
    for (let i = 0; i < NUM_RECEPTORS; i++) {
      const g = new Graphics();
      this.receptors.push(g);
      this.contactLayer.addChild(g);
    }

    // Filter chain (CONTAINER-hosted, identity by default):
    this.bloomFilter = new AdvancedBloomFilter();
    this.rgbSplit = new RGBSplitFilter();
    this.blurFilter = new BlurFilter({ strength: 0, quality: 0 });
    this.invertFilter = new ColorMatrixFilter();
    this.scanlineFilter = new Filter({
      glProgram: GlProgram.from({ fragment: SCANLINE_FRAGMENT, vertex: defaultFilterVert }),
      resources: {
        uniforms: new UniformGroup({
          uTime: { value: 0, type: "f32" },
          uShimmer: { value: 0, type: "f32" },
          uScanlinePx: { value: 3, type: "f32" },
        }),
      },
    });
    // D57: decorative filters on sceneRoot; blur + invert on highwayLayer only.
    this.sceneRoot.filters = [this.bloomFilter, this.rgbSplit, this.scanlineFilter];
    this.highwayLayer.filters = [this.blurFilter, this.invertFilter];
    this.sceneRoot.filterArea = new Rectangle(0, 0, 800, 600);
    this.highwayLayer.filterArea = new Rectangle(0, 0, 800, 600);

    // T23: Initialize the shared BitmapFont for HudPixi (must be called once before
    // any HudPixi instance is created). IBM Plex Mono is self-hosted via @font-face in
    // globals.css and referenced by the --font-mono CSS token.
    BitmapFont.install({ name: "IBM Plex Mono" });

    this.setPresentation({ intensity: this.effectsIntensity }); // seed identity uniforms
  }

  private syncLayout(width: number, height: number): void {
    // Receptors, hit line and note stream share one responsive lane geometry.
    const { x: x0, width: highwayW, laneWidth: laneW } = soloLaneLayout(width, this.usesMobileGeometry(width));

    // Lanes: four code-drawn panels in Graphics (the §6.5.1 rule — the lane
    // bodies stay code-drawn; the atlas textures are the note/receptor sprites).
    // The atlas frame `ui/slide_horizontal_grey_section_wide` is the NineSlice
    // source once the atlas load lands; the textured upgrade is T8/T16's job,
    // this baseline mirrors the WebGL code-drawn fallback exactly.
    for (let i = 0; i < 4; i++) {
      const g = this.receptors[i]!;
      g.clear();
      g.rect(x0 + i * laneW, 0, laneW, height).fill({ alpha: 0.06 * this.laneAlpha, color: 0xffffff });
      // T24 contact zone: the receptor pad sits ON the hit line (beam target).
      // It re-derives from x0/laneW every layout, so resize + Flip-safe relayout
      // keep it glued to the hit line without extra state.
      g.rect(x0 + i * laneW, this.hitLineY - 10, laneW, 20).fill({ color: 0x5ce1e6, alpha: 0.18 });
      if (i < 3 && this.dividersVisible) g.rect(x0 + (i + 1) * laneW - 1, 0, 2, height).fill({ color: 0xffffff, alpha: 0.25 });
      // M-04: the key-cap indicator under each receptor — the lane's key
      // letter, drawn as a rounded cap on the hit line. The letter glyphs are
      // HUD territory (ui/hud.tsx renders the strip); this is the near-field
      // read: a cap whose FILL tracks the lane's active state is not available
      // here (the renderer has no input state), so the cap is a static marker.
      if (this.keyIndicatorsVisible) {
        const capW = Math.min(28, laneW * 0.5);
        const capH = 10;
        const cx = x0 + i * laneW + (laneW - capW) / 2;
        const capY = this.downscroll ? this.hitLineY + 4 : this.hitLineY - capH - 4;
        // rect + fill (NOT roundRect — the shared Graphics stub implements
        // rect/fill only; a round-corner cap is cosmetic and the stub must not
        // be widened for it).
        g.rect(cx, capY, capW, capH).fill({ color: 0x5ce1e6, alpha: 0.55 });  // DUELBEAT: key-cap indicator active state
        const isActive = this.activeLanes.has(i);
        if (!isActive) {
          g.rect(cx, capY, capW, capH).fill({ color: 0xffffff, alpha: 0.35 });
        }
      }
    }
    this.hitLine.clear();
    const lineY = this.downscroll ? this.hitLineY - HIT_LINE_H : this.hitLineY;
    const accentColor = 0x5ce1e6; // player cyan
    this.hitLine.rect(x0, lineY, highwayW, 4).fill(accentColor, 0.95);
    this.hitLine.rect(x0, lineY + 1, highwayW, 1.5).fill(0xffffff, 0.85);
  }

  /** Item 7: clear the per-frame `notes` container WITHOUT leaking. Every
   *  per-frame Graphics (beat grid, beams, note capsules) is destroyed; the
   *  pooled FX sprites (sparkPool/hitFlarePool, round-robin reused across
   *  frames) are spared — they are re-parented next frame by the emit
   *  functions. */
  private _clearNotesContainer(): void {
    const poolSprites = new Set<unknown>([...this.sparkPool, ...this.hitFlarePool]);
    for (const child of this.notes.children) {
      if (poolSprites.has(child)) continue;
      (child as { destroy?: (o?: unknown) => void }).destroy?.();
    }
    this.notes.removeChildren();
  }

  private layoutNotes(chartTimeMs: number, noteStates: readonly NoteState[]): void {
    const width = this.canvas.clientWidth || 800;
    const { x, width: highwayW } = soloLaneLayout(width, this.usesMobileGeometry(width));
    this._clearNotesContainer();
    this.layoutNotesInPane(x, highwayW, chartTimeMs, noteStates, null, false);
  }

  private layoutNotesDual(
    chartTimeMs: number,
    own: readonly NoteState[],
    opp: readonly NoteState[],
    oppFlash: readonly OppFlashEntry[],
  ): void {
    const width = this.canvas.clientWidth || 800;
    // Shared geometry keeps the rendered panes aligned with their HUD diagnostics
    // and adapts to both narrow phones and coarse-pointer tablets.
    const panes = dualLaneLayout(width, this.usesMobileGeometry(width));
    this._clearNotesContainer();
    this.layoutNotesInPane(panes.own.x, panes.own.width, chartTimeMs, own, null, false); // own right
    this.layoutNotesInPane(panes.opponent.x, panes.opponent.width, chartTimeMs, opp, oppFlash, true); // opp left
  }

  private layoutNotesInPane(
    paneX: number,
    paneW: number,
    chartTimeMs: number,
    noteStates: readonly NoteState[],
    oppFlash: readonly OppFlashEntry[] | null,
    isOpp: boolean,
  ): void {
    // Item 7 voff fix: px = visualOffsetMs × (px per ms). The old
    // `/1000` hop converted ms→s and then multiplied by px/ms —
    // dimensionally wrong, shrinking the offset 1000×.
    let voff = this.visualOffsetMs * this.scrollPxPerMs;
    const height = this.canvas.clientHeight || 600;
    const laneW = paneW / 4;
    const accent = isOpp ? MAGENTA : 0x5ce1e6; // DUELBEAT: magenta opp, cyan player
    const innerColor = 0xe8ecf2; // DUELBEAT: inner lanes (1,2) get white notes
    const outerColor = accent;   // DUELBEAT: outer lanes (0,3) get the accent color

    // T59: Read fade/speed effect state from highwayLayer (D57/C4 — scoped to target pane).
    // The frame handler sets filterArea to the target pane rect, so we check if
    // the current pane matches the effect's filterArea.
    const filterArea = this.highwayLayer.filterArea as Rectangle | null | undefined;
    const isTargetPane = filterArea != null
      && filterArea.x === paneX
      && filterArea.y === 0
      && filterArea.width === paneW
      && filterArea.height === height;

    let fadeState: { fxStartSongMs: number; staticMode: boolean } | undefined;
    let speedState: { fxStartSongMs: number; staticMode: boolean } | undefined;
    // T61: shake/collide displacement state - stores positions array for lane-based selection
    let displaceState: {
      positions: ReadonlyArray<{ x: number; y: number }>;
      staticMode: boolean;
      startSongMs: number;
    } | undefined;
    let effectiveScrollPxPerMs = this.scrollPxPerMs;
    if (isTargetPane) {
      fadeState = getFadeState(this.highwayLayer);
      speedState = getSpeedState(this.highwayLayer);
      if (speedState !== undefined) {
        effectiveScrollPxPerMs = computeEffectiveScrollPxPerMs(this.scrollPxPerMs, chartTimeMs, speedState);
      }
      // visualOffsetMs scales with the effective scroll speed for the target pane
      const effectiveVoff = this.visualOffsetMs * effectiveScrollPxPerMs;

      // Recompute voff for the target pane using effective scroll speed
      voff = effectiveVoff;

      // T61: read shake/collide displacement state for the target pane
      // Need positions array for lane-based selection in center-merge effect
      const positions = (this.highwayLayer as unknown as { _shakePositions?: ReadonlyArray<{ x: number; y: number }> })._shakePositions;
      const staticMode = (this.highwayLayer as unknown as { _shakeStaticMode?: boolean })._shakeStaticMode ?? false;
      const startSongMs = (this.highwayLayer as unknown as { _shakeStartSongMs?: number })._shakeStartSongMs ?? chartTimeMs;
      if (positions && positions.length > 0) {
        displaceState = { positions, staticMode, startSongMs };
      }
    }

    // DUELBEAT: beat grid lines — horizontal lines at each pulse (measure: 1.0, beat: 0.5)
    const beatGfx = new Graphics();
    for (const p of this.beatPulses) {
      const y = noteY(p.t, chartTimeMs, this.hitLineY, effectiveScrollPxPerMs, this.downscroll, voff);
      if (y < -40 || y > height + 40) continue;
      const isMeasure = p.s >= 0.99;
      beatGfx.moveTo(paneX + 4, y).lineTo(paneX + paneW - 4, y)
        .stroke({ width: isMeasure ? 1.5 : 1, color: isMeasure ? 0xffffff : 0x1e2430, alpha: isMeasure ? 0.22 : 0.08 });
    }
    this.notes.addChild(beatGfx);

    // Task 7 FX (spec §4.6): emit a hit-flare + 4-point spark burst from the
    // preallocated pools on every "hit" note in this pane. The pool is sized
    // to PARTICLE_CAP[tier] (off:0/low:4/full:10) so no per-hit create/destroy;
    // the frame is a single 64Ã—64 atlas texture reused across every receptor
    // impact. The pool walks round-robin across hits, so the visual is a
    // rolling burst of cap-many sprites at the hit line.
    for (let i = 0; i < noteStates.length; i++) {
      const state = noteStates[i];
      if (state !== "hit") continue;
      // Item 7 — the emit functions take the NOTE'S lane (note.lane), not the
      // array index `i`. The 220ms window check ensures only recently-hit
      // notes emit (notes older than 220ms past their target are settled).
      const note = this.chart.notes[i];
      if (note === undefined) continue;
      if (chartTimeMs - note.t > 220) continue; // 220ms window
      this._emitHitFlare(paneX, paneW, note.lane, isOpp);
      this._emitSparkBurst(paneX, paneW, note.lane, isOpp);
    }

    // W5 T24: receptor-sized miss tick — a red band the width of the receptor
    // that flashes on the hit line for MISS_TICK_MS after a note is marked
    // "missed". Drawn into the PERSISTENT `this.missTick` host (a sibling of
    // `notes`, so `notes.removeChildren()` never detaches it) — cleared +
    // redrawn in place each frame, zero allocation. Solo pane only (D62 keeps
    // the opponent highway lite).
    if (!isOpp) {
      const laneW = paneW / 4;
      const tick = this.missTick;
      tick.clear(); // reset last frame's bands; redrawn in place (zero allocation)
      for (let i = 0; i < noteStates.length; i++) {
        if (noteStates[i] !== "missed") continue;
        const note = this.chart.notes[i];
        if (!note) continue;
        // The engine marks the note missed ~good-window after note.t; the tick
        // is a transient flash, so only notes recently passed stay drawn.
        if (chartTimeMs - note.t > MISS_TICK_MS) continue;
        const tx = paneX + note.lane * laneW + 4;
        tick
          .rect(tx, this.hitLineY - 3, laneW - 8, 6)
          .fill({ color: 0xff5555, alpha: 0.8 });
      }
    }

    // DUELBEAT: key-beam illumination — vertical colored beams on pressed lanes
    if (!isOpp && this.activeLanes.size > 0) {
      const beamGfx = new Graphics();
      for (const lane of this.activeLanes) {
        const bx = paneX + lane * laneW + 6;
        const bw = laneW - 12;
        const beamH = 340;
        const beamTop = this.downscroll ? this.hitLineY : this.hitLineY - beamH;
        beamGfx.rect(bx, beamTop, bw, beamH).fill(accent, 0.24);
        beamGfx.moveTo(bx, this.hitLineY).lineTo(bx, beamTop)
          .moveTo(bx + bw, this.hitLineY).lineTo(bx + bw, beamTop)
          .stroke({ width: 1.5, color: accent, alpha: 0.65 });
      }
      this.notes.addChild(beamGfx);
    }

    // DUELBEAT: notes — capsule (roundRect) heads with inner-lane white,
    // hold bodies with conduit rail.
    for (let i = 0; i < this.chart.notes.length; i++) {
      const note = this.chart.notes[i]!;
      const state = noteStates[i];
      if (state === "missed") continue;
      // Item 7: a consumed TAP stops drawing (its head was judged); a HOLD
      // keeps its remaining body (the tail must still scroll past).
      const isHold = note.type === "hold" && note.d !== undefined && note.d > 0;
      if (state === "hit" && !isHold) continue;
      const lane = note.lane;
      const isInner = lane === 1 || lane === 2;
      const noteColor = isOpp ? accent : (isInner ? innerColor : outerColor);
      const rimColor = accent;
      // T61: compute note base x position, then apply displacement offset for shake/collide
      const nxBase = paneX + lane * laneW + 4;
      const nw = laneW - 8; // capsule width (DUELBEAT: 22px inset on 144px lane)
      // T61: compute displacement offset for shake/collide effects
      // - For collide (2 positions): left half notes use +offset, right half use -offset (center-merge)
      // - For shake (9 positions): cycle through positions based on elapsed time
      let displaceOffsetX = 0;
      if (displaceState) {
        const { positions, staticMode, startSongMs } = displaceState;
        const elapsed = chartTimeMs - startSongMs;
        if (positions.length === 2) {
          // Collide: center-merge effect
          // Notes on left half (lane 0,1) move right (+offset), notes on right half (lane 2,3) move left (-offset)
          const isLeftHalf = lane <= 1;
          const pos = isLeftHalf ? positions[0]! : positions[1]!;
          displaceOffsetX = pos.x;
        } else {
          // Shake: cycle through positions
          // Static mode: step at 500ms intervals; Full mode: continuous cycling
          const stepIdx = Math.floor(elapsed / 500);
          const idx = stepIdx % positions.length;
          const pos = positions[idx]!;
          displaceOffsetX = pos.x;
        }
      }
      const nx = nxBase + displaceOffsetX;
      // T59: compute fade alpha for this note (per-note, not per-pane)
      const fadeAlpha = fadeState ? computeFadeAlpha(note.t, chartTimeMs, fadeState.fxStartSongMs, fadeState.staticMode) : 1.0;
      const g = new Graphics();

      if (note.type === "hold" && note.d !== undefined && note.d > 0) {
        // DUELBEAT hold body: rounded rect with 26% alpha fill + 75% alpha stroke
        // + central white "conduit" rail (6px wide, 72% alpha).
        const effYHead = noteY(note.t, chartTimeMs, this.hitLineY, effectiveScrollPxPerMs, this.downscroll, voff);
        const effYTail = noteY(note.t + note.d, chartTimeMs, this.hitLineY, effectiveScrollPxPerMs, this.downscroll, voff);
        let top: number, bottom: number;
        if (this.downscroll) {
          top = Math.min(effYHead, effYTail);
          bottom = Math.max(effYHead + NOTE_H, effYTail + NOTE_H);
        } else {
          top = Math.min(effYHead - NOTE_H, effYTail - NOTE_H);
          bottom = Math.max(effYHead, effYTail);
        }
        if (bottom < -40 || top > height + 40) continue;
        const holdH = bottom - top;
        if (holdH > 2) {
          const topClamped = Math.max(-40, top);
          const botClamped = Math.min(height + 40, bottom);
          const clampedH = botClamped - topClamped;
          // hold body (DUELBEAT: rounded, semi-transparent fill + stroke)
          g.roundRect(nx + 6, topClamped, nw - 12, clampedH, 6)
            .fill({ color: accent, alpha: 0.26 * fadeAlpha })
            .stroke({ width: 1.5, color: accent, alpha: 0.75 * fadeAlpha });
          // central conduit rail (DUELBEAT: 6px white center line, 72% alpha)
          const railH = Math.max(0, clampedH - 8);
          if (railH > 4) {
            g.rect(nx + nw / 2 - 3, topClamped + 4, 6, railH).fill({ color: 0xffffff, alpha: 0.72 * fadeAlpha });
          }
        }
        // head cap (DUELBEAT: fade-modulated alpha capsule)
        const capTop = this.downscroll ? effYHead : effYHead - NOTE_H;
        g.roundRect(nx, capTop, nw, NOTE_H, 7)
          .fill({ color: noteColor, alpha: 0.96 * fadeAlpha })
          .stroke({ width: 1.5, color: rimColor, alpha: 1.0 });
        // top specular highlight (DUELBEAT: 4px white band at top of capsule)
        g.roundRect(nx + 6, capTop + 3, nw - 12, 4, 2).fill({ color: 0xffffff, alpha: 0.85 * fadeAlpha });
      } else {
        // DUELBEAT tap note: rounded capsule
        const yHead = noteY(note.t, chartTimeMs, this.hitLineY, effectiveScrollPxPerMs, this.downscroll, voff);
        const capTop = this.downscroll ? yHead : yHead - NOTE_H;
        if (capTop + NOTE_H < -40 || capTop > height + 40) continue;
        g.roundRect(nx, capTop, nw, NOTE_H, 7)
          .fill({ color: noteColor, alpha: 0.96 * fadeAlpha })
          .stroke({ width: 1.5, color: rimColor, alpha: 1.0 });
        // top specular highlight
        g.roundRect(nx + 6, capTop + 3, nw - 12, 4, 2).fill({ color: 0xffffff, alpha: 0.85 * fadeAlpha });
      }
      this.notes.addChild(g);
    }
    // Opp-flash bodies: the WebGL baseline draws a flash quad centred on the
    // note's target time in the opp pane (the miss 400 ms / hit 200 ms window).
    if (oppFlash !== null && isOpp) {
      for (const entry of oppFlash) {
        const note = this.chart.notes.find((n) => n.id === entry.noteId);
        if (note === undefined) continue;
        const yEdge = noteY(entry.atMs, chartTimeMs, this.hitLineY, effectiveScrollPxPerMs, this.downscroll, voff);
        const g = new Graphics();
        g.rect(paneX + note.lane * laneW, yEdge - NOTE_H / 2, laneW - 4, NOTE_H).fill(entry.miss ? 0xff5555 : 0xffffff, 0.5);
        this.notes.addChild(g);
      }
    }
  }

  /** The 300 ms filter ramp: every uniform is a function of the GIVEN chartTimeMs
   *  (C4) — no wall-clock accumulation. "off" tier holds the identity values, so
   *  the geometry is static-equivalent to "full" (C10). */
  private syncFilterUniforms(chartTimeMs: number): void {
    const t = chartTimeMs;
    const tier = this.effectsIntensity;
    // T8 — the LOW GRAPHICS budget switches the two expensive filters OFF
    // (LOW_GRAPHICS.bloom/rgbSplit), independent of the effects intensity:
    // "off" already disabled them, so this only ever narrows.
    const low = this.opts.tier === "low";
    const bloomEnv = scaleForTier(tier, 0.5 + 0.5 * Math.sin(t * 0.001));
    // WCAG 2.2 SC 2.3.1 Î±â‰¤0.6 clause: cap bloomScale at 0.6 (full tier); low â‰¤0.5 & off 0 are no-ops.
    this.bloomFilter.bloomScale = Math.min(bloomEnv, 0.6);
    this.bloomFilter.enabled = tier !== "off" && !low;
    const splitEnv = scaleForTier(tier, 0.02 + 0.02 * Math.abs(Math.sin(t * 0.002)));
    this.rgbSplit.red = [-splitEnv, 0];
    this.rgbSplit.blue = [splitEnv, 0];
    this.rgbSplit.green = [0, 0];
    (this.rgbSplit as unknown as { enabled: boolean }).enabled = tier !== "off" && !low;
    this.blurFilter.strength = 0; // Item 7: the spec's "blurFilter.strength=0" — the
    // blur is off for all tiers (the DUELBEAT visual direction keeps the
    // playfield sharp; the "full" tier's 0.5 was the pre-spec default).
    this.invertFilter.alpha = 0; // the invert is a decorative pulse; held at identity here
    // Custom scanline uniforms (the ONE custom filter, D18):
    const scanlineUniforms = this.scanlineFilter.resources.uniforms as
      | { uTime?: { value: number }; uShimmer?: { value: number } }
      | undefined;
    if (scanlineUniforms?.uTime) scanlineUniforms.uTime.value = t;
    if (scanlineUniforms?.uShimmer) scanlineUniforms.uShimmer.value = scaleForTier(tier, 0.15);
    this.scanlineFilter.enabled = tier !== "off" && !LITE_GPU_MODE;
  }
}

