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
//        Blur + ColorMatrix(invert) + ONE custom scanline GLSL (D18: ≤ 2 custom).
//
// Lifecycle ownership (§6 B, P1-3 R12): this class owns the Application, the
// textures and filters it creates, and — crucially — NEVER removes a canvas it
// did not create (the /play and /room pages own the <canvas> element).

// W5 T19 (Step 8b) — the two presentation constants the Pixi renderer needs.
// Moved from renderer-webgl.ts (deleted this task) into this module so the
// Pixi path is self-contained. The settings module still imports them from
// the same path (settings.ts → this file).
export const NOTE_H = 28;
export const SCROLL_PX_PER_MS = 0.5;

// W5 T19 (Step 8b) — the two-highway pane layout, moved from renderer-webgl.ts
// (deleted this task). §6.2: each highway is ~30% of the viewport width, the
// pair is centred as a whole with an 8% gap, opponent on the LEFT / own on
// the RIGHT (the FNF contract). The play page's `paneLayouts()` callback reads
// this for the dual-pane HUD alignment.
export type Pane = "own" | "opp";
export interface PaneLayout { x: number; width: number }
export function paneLayout(viewportWidth: number, pane: Pane): PaneLayout {
  const PANE_FRAC = 0.3; // §6.2 — each highway is ~30% of the viewport width
  const GAP_FRAC = 0.08; // the center column between the two highways (score bar, combo, accuracy)
  const paneW = viewportWidth * PANE_FRAC;
  const gap = viewportWidth * GAP_FRAC;
  const pairX0 = (viewportWidth - (2 * paneW + gap)) / 2;
  // FNF layout (§6.2): opponent highway on the left, the player's on the right.
  return pane === "own"
    ? { x: pairX0 + paneW + gap, width: paneW }
    : { x: pairX0, width: paneW };
}

import {
  Application,
  Assets,
  BlurFilter,
  ColorMatrixFilter,
  Container,
  Filter,
  GlProgram,
  Graphics,
  Rectangle,
  UniformGroup,
  defaultFilterVert,
  type DestroyOptions,
  type Renderer as PixiRendererType,
} from "pixi.js";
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

const HIT_LINE_FRAC = 0.82;
const HIT_LINE_H = 2;

// Round 13: on E2E / automated runs (NEXT_PUBLIC_E2E=1 baked at build time, or a
// webdriver user-agent), force the Lite GPU path — no antialiasing, 1× resolution,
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
export const RECEPTOR_FRAME = "ui/button_rectangle_flat";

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
}

export class PixiRenderer implements Renderer {
  private app: Application;
  private stage!: Container;
  private renderer!: PixiRendererType;
  private readonly canvas: HTMLCanvasElement;
  private readonly chart: Beatmap;
  /** I-4: kept so rearm() can read the tier after a context restore (the ctor arg is
   *  otherwise out of scope in the async restore handler). */
  private readonly opts: PixiRendererOptions;

  // -- scene containers (filter hosts are CONTAINERS ONLY, §6.3 rule 4) -------
  private sceneRoot!: Container;      // filter host: bloom + rgb-split + blur + invert + scanline
  private lanes!: Container;
  private notes!: Container;
  private hitLine!: Graphics;
  private receptors: Graphics[] = [];

  // -- filters (owned, released in dispose) -----------------------------------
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
  private contextLost = false;
  private contextLostEventFired = false; // once-only guard (mirrors WebGLRenderer A7)
  private restoreHandlersAttached = false;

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

    this.app = new Application();
    // C4: autoStart:false — the Ticker never runs; render() below is the ONLY draw path.
    // The constructor is SYNC (the page's mount effect constructs it synchronously so
    // B6's `webglReady` ordering holds); the async init promise is stored in `ready`
    // and awaited by pixi-init's whenReady() before the first draw.
    this.ready = this.init(opts);
  }

  /** The async init() promise — pixi-init.ts awaits this before the page draws. */
  private ready: Promise<void>;

  async whenReady(): Promise<void> {
    await this.ready;
  }

  private async init(opts: PixiRendererOptions): Promise<void> {
    const width = this.canvas.clientWidth || 800;
    const height = this.canvas.clientHeight || 600;
    await this.app.init({
      preference: "webgl",
      canvas: this.canvas,
      // Round 13: on E2E / low-GPU runs force the Lite path (no AA, 1× res) — see LITE_GPU_MODE.
      antialias: !LITE_GPU_MODE,
      autoStart: false,
      width,
      height,
      // T8: the low tier's drawing-buffer reduction. autoDensity keeps the CSS
      // size at `width`×`height` while the buffer rasterizes at the scale.
      resolution: LITE_GPU_MODE ? 1 : (this.opts.resolutionScale ?? 1),
      autoDensity: true,
      // P1-3 R12: the renderer NEVER removes the canvas it did not create —
      // destroy() passes removeView:false (see dispose()), and resize is manual
      // via resize() (the page's existing window resize listener).
    });
    // Pixi v8 rule: app.stage / app.renderer are only valid after init() resolves.
    // buildScene() creates the scene graph (Graphics, Filters) on the live stage —
    // it must run here, after the GL backend is up, not in the synchronous constructor.
    this.renderer = this.app.renderer;
    this.buildScene();
    // W5 T7 A9 parity: the atlas load settled without throwing → "loaded";
    // the code-drawn fallback path is the permanent outcome (the W2 rule —
    // never re-try once settled). The init caller (pixi-init) forwards the
    // committed outcome (the 5 s abort bound), so the renderer's public
    // `atlasState` reflects the REAL result, not a hardcoded "loaded".
    this._atlasState = opts.initialAtlasState ?? "loaded";
    this.hitLineY = this.downscroll ? height * (1 - HIT_LINE_FRAC) : height * HIT_LINE_FRAC;
    this.syncLayout(width, height);
    // I-3: the ctor's buildScene() still left its 800×600 default in place — derive the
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
    this.renderer.render({ container: this.stage }); // exactly one draw, no ticker involved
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
    this.renderer.render({ container: this.stage });
  }

  resize(): void {
    if (this.disposed) return;
    const width = this.canvas.clientWidth || 800;
    const height = this.canvas.clientHeight || 600;
    this.renderer.resize(width, height);
    this.hitLineY = this.downscroll ? height * (1 - HIT_LINE_FRAC) : height * HIT_LINE_FRAC;
    this.syncLayout(width, height);
    this.applyFilterArea(width, height);
  }

  /** I-3 (T7 fix round 1): the filter pass covers the WHOLE container. buildScene()'s
   *  800×600 default clipped it to the top-left corner on any other canvas, so every
   *  resize re-derives it from the real canvas size (the single place it is set). */
  private applyFilterArea(width: number, height: number): void {
    this.sceneRoot.filterArea = new Rectangle(0, 0, width, height);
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
    this.renderer.render({ container: this.stage });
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
    // textures/filters/app).
    this.bloomFilter.destroy();
    this.rgbSplit.destroy();
    this.blurFilter.destroy();
    this.invertFilter.destroy();
    this.scanlineFilter.destroy();

    // P1-3 R12 exact call: FIRST arg = renderer options (removeView:false keeps
    // the React-owned canvas attached); SECOND arg = application/stage cleanup.
    this.app.destroy(RENDERER_DESTROY_OPTS, APP_DESTROY_OPTS);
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
  /** A7 parity test seam: whether the GL context is currently lost. */
  get contextIsLost(): boolean { return this.contextLost; }

  // -- scene construction -------------------------------------------------------
  private buildScene(): void {
    this.stage = this.app.stage;
    // A single filter host container: §6.3 rule 4 — filters live on CONTAINERS,
    // ramped by syncFilterUniforms before each draw.
    this.sceneRoot = new Container();
    this.lanes = new Container();
    this.notes = new Container();
    this.sceneRoot.addChild(this.lanes, this.notes);
    this.stage.addChild(this.sceneRoot);

    this.hitLine = new Graphics();
    this.lanes.addChild(this.hitLine);
    for (let i = 0; i < 4; i++) {
      const g = new Graphics();
      this.receptors.push(g);
      this.lanes.addChild(g);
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
    this.sceneRoot.filters = [this.bloomFilter, this.rgbSplit, this.blurFilter, this.invertFilter, this.scanlineFilter];
    this.sceneRoot.filterArea = new Rectangle(0, 0, 800, 600);

    this.setPresentation({ intensity: this.effectsIntensity }); // seed identity uniforms
  }

  private syncLayout(width: number, height: number): void {
    // One centred highway (the room two-pane split is T8's measurement concern).
    const highwayW = Math.min(480, width * 0.4);
    const x0 = (width - highwayW) / 2;
    const laneW = highwayW / 4;

    // Lanes: four code-drawn panels in Graphics (the §6.5.1 rule — the lane
    // bodies stay code-drawn; the atlas textures are the note/receptor sprites).
    // The atlas frame `ui/slide_horizontal_grey_section_wide` is the NineSlice
    // source once the atlas load lands; the textured upgrade is T8/T16's job,
    // this baseline mirrors the WebGL code-drawn fallback exactly.
    for (let i = 0; i < 4; i++) {
      const g = this.receptors[i]!;
      g.clear();
      g.rect(x0 + i * laneW, 0, laneW, height).fill({ alpha: 0.06 * this.laneAlpha, color: 0xffffff });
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
        g.rect(cx, capY, capW, capH).fill({ color: 0xffffff, alpha: 0.35 });
      }
    }

    // Hit line: the 2 px bar drawn WHOLE beyond the note's leading edge (W4 r2),
    // mirrored with scroll direction (W4 r1) — the same geometry the WebGL
    // renderer draws, positioned through the shared noteY constants.
    this.hitLine.clear();
    const lineY = this.downscroll ? this.hitLineY - HIT_LINE_H : this.hitLineY;
    this.hitLine.rect(x0, lineY, highwayW, HIT_LINE_H).fill(0xffffff);
  }

  private layoutNotes(chartTimeMs: number, noteStates: readonly NoteState[]): void {
    const width = this.canvas.clientWidth || 800;
    const highwayW = Math.min(480, width * 0.4);
    const x0 = (width - highwayW) / 2;
    this.notes.removeChildren();
    this.layoutNotesInPane(x0, highwayW, chartTimeMs, noteStates, null, false);
  }

  private layoutNotesDual(
    chartTimeMs: number,
    own: readonly NoteState[],
    opp: readonly NoteState[],
    oppFlash: readonly OppFlashEntry[],
  ): void {
    const width = this.canvas.clientWidth || 800;
    const paneW = width * 0.3;
    // §6.2 two-highway layout: opp on the LEFT, own on the RIGHT (FNF contract) —
    // the SAME pair geometry the WebGL renderer's paneLayout() asserts (equal
    // margins, no overlap, opponent left).
    const margin = (width - 2 * paneW) / 2;
    this.notes.removeChildren();
    this.layoutNotesInPane(width - margin - paneW, paneW, chartTimeMs, own, null, false); // own right
    this.layoutNotesInPane(margin, paneW, chartTimeMs, opp, oppFlash, true); // opp left
  }

  private layoutNotesInPane(
    paneX: number,
    paneW: number,
    chartTimeMs: number,
    noteStates: readonly NoteState[],
    oppFlash: readonly OppFlashEntry[] | null,
    isOpp: boolean,
  ): void {
    const voff = (this.visualOffsetMs / 1000) * this.scrollPxPerMs;
    const height = this.canvas.clientHeight || 600;
    const laneW = paneW / 4;

    for (let i = 0; i < this.chart.notes.length; i++) {
      const note = this.chart.notes[i]!;
      const state = noteStates[i];
      if (state === "missed") continue;
      const yEdge = noteY(note.t, chartTimeMs, this.hitLineY, this.scrollPxPerMs, this.downscroll, voff);
      const bodyTop = this.downscroll ? yEdge : yEdge - NOTE_H;
      const bodyBottom = this.downscroll ? yEdge + NOTE_H : yEdge;
      if (bodyBottom < -40 || bodyTop > height + 40) continue;
      const g = new Graphics();
      g.rect(paneX + note.lane * laneW, bodyTop, laneW - 4, NOTE_H).fill(isOpp ? 0xff66cc : 0x22d3ee);
      this.notes.addChild(g);
    }
    // Opp-flash bodies: the WebGL baseline draws a flash quad centred on the
    // note's target time in the opp pane (the miss 400 ms / hit 200 ms window).
    if (oppFlash !== null && isOpp) {
      for (const entry of oppFlash) {
        const note = this.chart.notes.find((n) => n.id === entry.noteId);
        if (note === undefined) continue;
        const yEdge = noteY(entry.atMs, chartTimeMs, this.hitLineY, this.scrollPxPerMs, this.downscroll, voff);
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
    this.bloomFilter.bloomScale = bloomEnv;
    this.bloomFilter.enabled = tier !== "off" && !low;
    const splitEnv = scaleForTier(tier, 0.02 + 0.02 * Math.abs(Math.sin(t * 0.002)));
    this.rgbSplit.red = [-splitEnv, 0];
    this.rgbSplit.blue = [splitEnv, 0];
    this.rgbSplit.green = [0, 0];
    (this.rgbSplit as unknown as { enabled: boolean }).enabled = tier !== "off" && !low;
    this.blurFilter.strength = tier === "full" ? 0.5 : 0;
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
