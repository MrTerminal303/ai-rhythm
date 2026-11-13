import { KEY_COUNT, type Beatmap } from "@airhythm/shared";
import { nineSliceRect, type Slice } from "./slice9.js";
import type { NoteState, Renderer } from "./types.js";
// P2-12 R29: noteY lives in note-y.ts (the pure move — renderer-pixi.ts imports it
// from there); this re-export keeps the existing test import path (./renderer-webgl.js)
// working without duplicating the function.
export { noteY } from "./note-y.js";
// The flash entry type the renderer's renderDual() consumes — owned by opp-flash.ts (a leaf
// module). The renderer takes the array structurally and never imports OppFlash's class, so the
// dependency stays one-way: opp-flash defines the entry shape, renderer-webgl imports it. No
// cycle.
import type { OppFlashEntry } from "./opp-flash.js";

/** Default scroll speed (px/ms) — presentation-only; the settings default reads THIS value.
 *  A per-instance `scrollSpeed` option overrides it (T22), so this stays the unchanged base. */
export const SCROLL_PX_PER_MS = 0.5;
const MAX_QUADS = 4096;
const MAX_VERTICES = MAX_QUADS * 6; // 2 triangles × 3 verts per quad
const FLOATS_PER_VERTEX = 6; // x,y,r,g,b,a
const FLOATS_PER_VERTEX_TEX = 8; // textured: x,y,u,v,r,g,b,a

// atlas frames used by the note path (W2 T22) — role map from T20 report: the flat
// button rect is the tintable note head; the wide slide section is the hold body bar
const TAP_FRAME = "ui/button_rectangle_flat";
const HOLD_FRAME = "ui/slide_horizontal_grey_section_wide";

interface AtlasFrameRect { x: number; y: number; w: number; h: number }
interface AtlasFrame extends AtlasFrameRect { slice: Slice }
type AtlasFrames = { tap: AtlasFrame; hold: AtlasFrame };
interface AtlasJson {
  meta: { size: { width: number; height: number } };
  frames: Record<string, AtlasFrameRect | undefined>;
}

// §2.8 position rule — the production math (y = hitLineY - dt * scrollPxPerMs).
// P2-12 R29: moved to note-y.ts; this file re-exports it so existing import paths
// (./renderer-webgl.js) keep working without duplicating the function.
import { noteY } from "./note-y.js";

/** Note body height in CSS px. The note's leading edge sits ON `noteY`, so upscroll draws the
 *  body from `y - NOTE_H` and downscroll from `y`. One constant so the draw path and the tests
 *  cannot disagree about which edge "on the line" means. */
export const NOTE_H = 28;
/** Hit-line position as a fraction of playfield height, before the downscroll mirror.
 *  Matches osu!mania's HitPosition default (402/480 = 83.75%) rounded to the W1 value. */
export const HIT_LINE_FRAC = 0.82;
/** W4 fix r2: the white judgement line's thickness in CSS px (§6.2 — a 2px rule). */
export const HIT_LINE_H = 2;
/** W4 fix r2: the receptor (the key indicator under each lane) height in CSS px. */
export const RECEPTOR_H = 12;

const HIT_FLASH_MS = 200; // hit flash fades out over 200 ms from the transition frame
const MISS_FLASH_MS = 400; // missed flash fades out over 400 ms (the HUD MISS red read)

/** linear fade of the hit/missed flash: 1 at the transition frame, 0 at the duration */
export function flashAlpha(kind: "hit" | "missed", elapsedMs: number): number {
  const duration = kind === "hit" ? HIT_FLASH_MS : MISS_FLASH_MS;
  if (elapsedMs <= 0) return 1;
  if (elapsedMs >= duration) return 0;
  return 1 - elapsedMs / duration;
}

interface RendererOptions {
  /** A7: fired on `webglcontextlost` (once per loss); the page maps it to enterPause("paused") */
  onContextLost?: () => void;
  /** A7: fired on `webglcontextrestored` (GL resources rebuilt by then) */
  onContextRestored?: () => void;
  /** W3 T22: px/ms travel speed; defaults to SCROLL_PX_PER_MS (presentation only, C10) */
  scrollSpeed?: number;
  /** W3 T22: notes fall toward the hit line from above (presentation only, C10) */
  downscroll?: boolean;
  /** W4: visual-only playfield shift in ms; positive = notes appear later (never judged) */
  visualOffsetMs?: number;
}

// `renderDual`'s flash argument is `OppFlash.active()`'s own entry type from the leaf module.

export class WebGLRenderer implements Renderer {
  private readonly gl: WebGL2RenderingContext;
  // A7: NOT readonly — initGL() reassigns these on context restore; definite-assignment
  // asserts because the assignment happens inside the private initGL() call in the ctor
  private program!: WebGLProgram;
  private buffer!: WebGLBuffer;
  private readonly verts = new Float32Array(MAX_VERTICES * FLOATS_PER_VERTEX);
  private vertCount = 0; // counts VERTICES (increments of 6)
  private width = 0;
  private height = 0;
  private hitLineY = 0;
  private readonly noteColor: readonly [number, number, number];
  /** W4 T14: the opponent highway's identity tint — the --opp token (§6.2), read once
   * at construction exactly like --you (absent token → the committed fallback). */
  private readonly oppColor: readonly [number, number, number];
  /** W4 T14: opponent hit-flash peak — oppColor lightened 35% toward white (the own pane's
   * hitFlashColor, applied to the identity color). */
  private readonly oppFlashColor: readonly [number, number, number];
  /** W4 T14: per-note target lookup for the opponent flash draw (one allocation at
   * construction; the rAF path never allocates). noteId → chart note. */
  private readonly noteByIdx: Map<number, { lane: number; type: "tap" | "hold"; d?: number }>;
  private laneX: [number, number, number, number] = [0, 0, 0, 0];
  private laneW = 0;
  // W2 T22 atlas path — everything here builds SYNCHRONOUSLY at construction so the
  // play page can set webglReady with no await (B6); only the texture load is async
  private texProgram!: WebGLProgram;
  private texBuffer!: WebGLBuffer;
  private readonly texVerts = new Float32Array(MAX_VERTICES * FLOATS_PER_VERTEX_TEX);
  private texVertCount = 0;
  private locPos!: number;
  private locCol!: number;
  private texSamplerLoc!: WebGLUniformLocation;
  private atlasTex: WebGLTexture | null = null;
  private atlasFrames: AtlasFrames | null = null;
  private atlasSize: { w: number; h: number } | null = null;
  private atlasInitStarted = false; // race guard: initAtlas transitions state at most once
  private atlasInitPromise: Promise<boolean> | null = null;
  // A9: permanent atlas outcome — "loaded" (texture path active) or "fallback" (code-drawn,
  // set once on timeout/error and NEVER retried per session). Public read-only seam for
  // atlas-fallback.test.ts and the e2e "no unhandled rejection" check.
  private _atlasState: "loaded" | "fallback" | null = null;
  /** A9 test seam: current atlas outcome (null until initAtlas settles). */
  get atlasState(): "loaded" | "fallback" | null { return this._atlasState; }
  private disposed = false;
  /** test seam (W2 T22): cumulative gl.drawArrays calls per pipeline since construction */
  readonly drawCounts = { solid: 0, textured: 0 };
  /** W4 T14 test seam: how many panes the LAST frame drew (1 = solo render(), 2 = renderDual()).
   *  Read from the renderer itself, so a gate can prove the dual path ran rather than trusting
   *  the page to say so. */
  panesDrawnLastFrame = 0;
  /** W3 T22: the presentation opts this instance actually resolved (e2e reads them back) */
  get appliedPresentation(): { scrollSpeed: number; downscroll: boolean; visualOffsetMs: number } {
    return { scrollSpeed: this.scrollPxPerMs, downscroll: this.downscroll, visualOffsetMs: this.visualOffsetMs };
  }

  /**
   * W3 T22: apply the presentation opts read at run start. Called by the play page's
   * startGame (settings are read THERE — the constructor runs at mount, before the click).
   * Presentation only (C10): the note path and the frozen flash Y read the same pair, so a
   * change can never leave a flash drawn at a stale position.
   */
  /** W3 T22: apply presentation opts read at run start. Called by the play page's
   * startGame (settings read THERE — the constructor runs at mount, before the click).
   * Presentation only (C10): the note path and the frozen flash Y read the same pair,
   * so a setting that changed judging would be a fairness bug.
   *
   * W5 T7: the method is now OPTIONAL on the frozen `Renderer` interface, so this
   * class must mark it as such for `implements Renderer` to type-check. The WebGL
   * renderer STILL implements every historical method (setPresentation, initAtlas,
   * the atlasState seam…) — the interface is ADDITIVE (all optional), so nothing here
   * changes about what the WebGL baseline supports. */
  setPresentation?(opts: { scrollSpeed?: number; downscroll?: boolean; visualOffsetMs?: number }): void {
    if (opts.scrollSpeed !== undefined) this.scrollPxPerMs = opts.scrollSpeed;
    if (opts.downscroll !== undefined) this.downscroll = opts.downscroll;
    if (opts.visualOffsetMs !== undefined) this.visualOffsetMs = opts.visualOffsetMs;
    this.syncHitLine();
  }
  /** W4: the hit line MIRRORS with scroll direction, so flipping the direction must move it —
   *  otherwise the line keeps the position it had at construction (W4 fix r1). One place sets
   *  it, so the constructor and setPresentation cannot disagree. */
  private syncHitLine(): void {
    this.hitLineY = this.downscroll ? this.height * (1 - HIT_LINE_FRAC) : this.height * HIT_LINE_FRAC;
  }
  /** W4: the playfield shift in px, derived from the ms setting at the CURRENT scroll speed so
   *  the perceived time shift stays constant when the player changes scroll speed. */
  private get visualOffsetPx(): number { return (this.visualOffsetMs / 1000) * this.scrollPxPerMs; }
  /** test seam: solid-batch vertex count left by the most recent render() */
  get solidVertCount(): number { return this.vertCount; }
  /** W4: the judgement line's y in CSS px. Mirrors with scroll direction (upscroll 82% of the
   *  playfield, downscroll 18%) — the same mirror the notes use. */
  get hitLineYPx(): number { return this.hitLineY; }
  /** W4 test seam: the solid batch's quads in draw order, as {x,y,w,h} + the quad's fill
   * rgba in CSS px. A test can therefore assert the RENDERED note body (not the noteY
   * helper) against the line; W4 T14 adds the color so the opp pane's --opp tint is
   * asserted against the RESOLVED token value, not a hardcoded literal. */
  get solidQuads(): { x: number; y: number; w: number; h: number; r: number; g: number; b: number; a: number }[] {
    const out: { x: number; y: number; w: number; h: number; r: number; g: number; b: number; a: number }[] = [];
    for (let v = 0; v + 5 < this.vertCount; v += 6) {
      const b = v * FLOATS_PER_VERTEX;
      // quad layout: (x,y) (x+w,y) (x+w,y+h) | (x,y) (x+w,y+h) (x,y+h)
      const x = this.verts[b]!;
      const y = this.verts[b + 1]!;
      const x2 = this.verts[b + 6]!;   // vertex 1 = (x+w, y)
      const y2 = this.verts[b + 13]!;  // vertex 2 = (x+w, y+h)
      const r = this.verts[b + 2]!;
      const g = this.verts[b + 3]!;
      const bl = this.verts[b + 4]!;
      const a = this.verts[b + 5]!;
      out.push({ x, y, w: x2 - x, h: y2 - y, r, g, b: bl, a });
    }
    return out;
  }
  /** W4 T14 test seam: the opponent identity tint resolved at construction (the --opp token
   * value; the committed fallback when the token is absent). */
  get opponentColor(): readonly [number, number, number] { return this.oppColor; }
  /** A7: whether the WebGL context is currently lost (prevents GL calls while context is down) */
  private lost = false;
  /** peak color of the hit flash — noteColor lightened toward white for punch */
  private readonly hitFlashColor: readonly [number, number, number];
  // W1→W2 deferral: per-note flash transition tracking — O(1) state allocated once in
  // the ctor (chart length is known there); the rAF path never allocates
  private readonly flashKind: Uint8Array; // 0 none/pending, 1 hit, 2 missed
  private readonly flashStartedAt: Float64Array; // performance.now() at the transition
  private readonly flashY: Float32Array; // y frozen at the transition frame (§flash position)
  /** W3 T22 presentation options — constructed from the initial opts, then set by startGame */
  private scrollPxPerMs: number;
  private downscroll: boolean;
  /** W4: visual-only playfield shift in ms (positive = notes appear later). Never judged. */
  private visualOffsetMs: number;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly chart: Beatmap,
    private readonly opts: RendererOptions = {},
  ) {
    const gl = canvas.getContext("webgl2");
    if (!gl) throw new Error("WebGL2 not available");
    this.gl = gl;
    this.initGL();
    // §6.1 tokens are the color source of truth: read --you once at construction
    // (canvas inherits it); fallback keeps rendering identical if the var is absent
    this.noteColor = hexToRgb(getComputedStyle(canvas).getPropertyValue("--you")) ?? NOTE_COLOR;
    // §6.2 tokens: the opponent highway's identity tint (--opp magenta) — same read-once
    // contract as --you, so the "assert the resolved color, not a literal" test holds.
    this.oppColor = hexToRgb(getComputedStyle(canvas).getPropertyValue("--opp")) ?? OPP_COLOR;
    // hit flash peak: same accent lightened 35% toward white (bright pop at the hit line)
    const nc = this.noteColor;
    this.hitFlashColor = [
      nc[0] + (1 - nc[0]) * 0.35,
      nc[1] + (1 - nc[1]) * 0.35,
      nc[2] + (1 - nc[2]) * 0.35,
    ];
    const oc = this.oppColor;
    this.oppFlashColor = [
      oc[0] + (1 - oc[0]) * 0.35,
      oc[1] + (1 - oc[1]) * 0.35,
      oc[2] + (1 - oc[2]) * 0.35,
    ];
    // W4 T14: opponent flash target lookup (one allocation; the rAF path never allocates)
    this.noteByIdx = new Map(this.chart.notes.map((n) => [n.id, n]));
    // flash state sized to the chart — one allocation at construction, O(1) per note after
    this.flashKind = new Uint8Array(this.chart.notes.length);
    this.flashStartedAt = new Float64Array(this.chart.notes.length);
    this.flashY = new Float32Array(this.chart.notes.length);
    // W3 T22 presentation options — resolved ONCE here (the page reads settings at startGame)
    this.scrollPxPerMs = opts.scrollSpeed ?? SCROLL_PX_PER_MS;
    this.downscroll = opts.downscroll ?? false;
    this.visualOffsetMs = opts.visualOffsetMs ?? 0;
    // A7: context-loss boundary — handlers registered on the GL CONTEXT, so they survive
    // the program/buffer objects (a restored context keeps its event listeners)
    this.attachContextHandlers();
    this.resize?.();
  }

  /**
   * A7: rebuild the GL resources on a fresh context. Called from the constructor and from
   * the `webglcontextrestored` handler — on restore the context is a NEW implementation with
   * zero prior state, so every program/buffer/attrib must be re-created and re-bound.
   * The atlas state is CLEARED and its load RE-ARMED here (dead texture object, atlasInitStarted
   * reset); the page's onContextRestored callback re-invokes initAtlas() to re-fetch and re-upload
   * it — until that settles the textured path falls back to code-drawn, and a failed re-fetch
   * (T13's 5 s timeout) commits the permanent code-drawn state instead of hanging.
   */
  private initGL(): void {
    const gl = this.gl;
    this.program = buildProgram(gl);
    this.buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.byteLength, gl.DYNAMIC_DRAW);
    const loc = gl.getAttribLocation(this.program, "a_pos");
    const col = gl.getAttribLocation(this.program, "a_col");
    this.locPos = loc;
    this.locCol = col;
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(col);
    gl.vertexAttribPointer(col, 4, gl.FLOAT, false, 24, 8);
    // lane/note colors use alpha — blending required or colors render wrong
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // textured pipeline (W2 T22): program + buffer sync like the solid path —
    // the atlas TEXTURE itself loads later via initAtlas (off the readiness path)
    this.texProgram = buildTextureProgram(gl);
    this.texBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.texBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.texVerts.byteLength, gl.DYNAMIC_DRAW);
    this.texSamplerLoc = gl.getUniformLocation(this.texProgram, "u_tex")!;
    // On restore the prior texture object is dead — clear the atlas state and RE-ARM the load
    // (atlasInitStarted back to false) so the page's onContextRestored → initAtlas() re-fetches
    // and re-uploads it; until then the textured path falls back to code-drawn.
    this.atlasTex = null;
    this.atlasSize = null;
    this.atlasFrames = null;
    this.atlasInitStarted = false;
    this.atlasInitPromise = null;
    // F3 (final review): also clear the permanent-outcome seam. A context restore is a fresh
    // implementation — a prior "loaded"/"fallback" verdict does not survive it. Clearing it
    // here (rather than only in the initAtlas settle path) keeps the atlasState getter in
    // agreement with the real texture state: it reports null (undecided) until initAtlas()
    // settles again after the restore.
    this._atlasState = null;
  }

  /**
   * A7: register the two GL context lifecycle handlers on the CANVAS (the real
   * `webglcontextlost`/`webglcontextrestored` dispatch on the canvas element — the
   * renderer must be constructible on unit-test stub contexts that lack addEventListener).
   *  - `webglcontextlost`: preventDefault() (required — without it the browser will not
   *    attempt to restore the context), then fire onContextLost ONCE per loss.
   *  - `webglcontextrestored`: rebuild program/buffers via initGL() (which also clears the dead
   *    atlas texture and re-arms its load), then fire onContextRestored — the page callback
   *    re-invokes initAtlas() so the atlas is re-fetched and re-uploaded.
   */
  private attachContextHandlers(): void {
    this.canvas.addEventListener("webglcontextlost", ((e: Event) => {
      (e as { preventDefault(): void }).preventDefault();
      if (!this.lost) {
        this.lost = true;
        this.opts.onContextLost?.();
      }
    }) as EventListener);
    this.canvas.addEventListener("webglcontextrestored", (() => {
      this.lost = false;
      this.initGL();
      // F3 (final review): initGL rebuilds programs/buffers/attribs but does not re-set
      // u_res or gl.viewport — those live only in resize(). Without this, the fresh
      // programs default to u_res=(0,0) and every vertex clips to +-Inf: a BLACK playfield
      // after a context restore. Re-do the resize here so the restored context draws
      // correctly immediately.
      this.resize?.();
      this.opts.onContextRestored?.();
    }) as EventListener);
  }

  /** W5 T7: `resize` is now optional on the frozen interface; the WebGL baseline
   *  implements it for the /play window-resize listener. */
  resize?(): void {
    const dpr = window.devicePixelRatio || 1;
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    // u_res is per-program uniform state — set on both pipelines (W2 T22), restore
    // the solid program as active so construction leaves the same state as before
    this.gl.useProgram(this.texProgram);
    this.gl.uniform2f(this.gl.getUniformLocation(this.texProgram, "u_res"), this.width, this.height);
    this.gl.useProgram(this.program);
    // u_res in CSS pixels — geometry (laneX/laneW/hitLineY) is authored in CSS px;
    // using canvas.width/height (physical px) would shrink the highway by dpr on HiDPI
    this.gl.uniform2f(this.gl.getUniformLocation(this.program, "u_res"), this.width, this.height);
    const highwayW = Math.min(480, this.width * 0.4);
    const x0 = (this.width - highwayW) / 2;
    this.laneW = highwayW / KEY_COUNT;
    this.laneX = [x0, x0 + this.laneW, x0 + this.laneW * 2, x0 + this.laneW * 3];
    // W4 fix r1: the hit line MIRRORS across the playfield with scroll direction, exactly as the
    // notes do. The W1-W3 code mirrored only the notes, so downscroll left the line at 82% with
    // the notes crammed below it — the "line stays at the bottom" bug, and the same failure the
    // osu!mania renderers call "clipping into the bottom". Mirrored: upscroll 82%, downscroll 18%.
    this.syncHitLine();
  }

  render(chartTimeMs: number, noteStates: readonly NoteState[]): void {
    this.renderPlayfield(this.width, chartTimeMs, noteStates, null); // solo path — behavior-unchanged geometry
  }

  /** W4 T14: FNF two-highway frame — one WebGL context, two instances worth of
   * geometry (a horizontal offset + width scale per pane, not a second canvas).
   * The opponent pane renders the SAME beatmap at the SAME chartTime, additionally
   * driven by the opponent's opp_judge/opp_miss flashes (§5.7); only the local
   * player's audio plays.
   */
  /** W5 T7: `renderDual` is now optional on the frozen interface; the WebGL
   *  baseline implements it for the two-pane room path (W4 T14). */
  renderDual?(chartTimeMs: number, own: readonly NoteState[], opp: readonly NoteState[],
    oppFlash: readonly OppFlashEntry[]): void {
    this.renderPlayfield(this.width, chartTimeMs, own, opp, oppFlash);
  }

  private renderPlayfield(viewportWidth: number, chartTimeMs: number, noteStates: readonly NoteState[],
    oppStates: readonly NoteState[] | null, oppFlash: readonly OppFlashEntry[] = []): void {
    if (this.lost) return; // context down — the page has paused the game; no GL calls
    const gl = this.gl;
    this.vertCount = 0;
    this.texVertCount = 0;
    gl.clearColor(10 / 255, 12 / 255, 16 / 255, 1); // --bg #0A0C10
    gl.clear(gl.COLOR_BUFFER_BIT);

    // lane panels + receptors (code-drawn, §6.5.1 "drawn in code, no sprites")
    // `voff` is the visual-only playfield shift, recomputed per frame from the CURRENT scroll
    // speed so a scroll-speed change never silently changes the perceived offset.
    const voff = this.visualOffsetPx;
    const dual = oppStates !== null;
    this.panesDrawnLastFrame = dual ? 2 : 1;

    // geometry: solo = the centered highway (resize()-computed laneX/laneW); dual = the
    // paneLayout pair (§6.2: each pane 30% of the viewport width, centred as a pair with
    // a gap, opponent LEFT / own RIGHT). Both share the SAME hitLineY + noteY rule, so a
    // note's y at a given chartTime is identical in both panes (the FNF contract).
    const paneGeoms: { x0: number; laneW: number; color: readonly [number, number, number] }[] =
      dual
        ? [
            { x0: paneLayout(viewportWidth, "opp").x, laneW: paneLayout(viewportWidth, "opp").width / KEY_COUNT, color: this.oppColor },
            { x0: paneLayout(viewportWidth, "own").x, laneW: paneLayout(viewportWidth, "own").width / KEY_COUNT, color: this.noteColor },
          ]
        : [{ x0: this.laneX[0]!, laneW: this.laneW, color: this.noteColor }];

    for (const geo of paneGeoms) {
      const laneXs = [geo.x0, geo.x0 + geo.laneW, geo.x0 + geo.laneW * 2, geo.x0 + geo.laneW * 3];
      // lanes: all four are the SAME color/alpha, so one quad is pixel-identical to four and
      // removes 3 full-height blended fills per pane. The OPPONENT pane skips the lane backdrop
      // entirely — its identity reads from the hit line, receptors and notes, and D35's gate is
      // exact, so the opponent effects are the first thing cut (never the budget). The solo path
      // keeps its per-lane quads behavior-unchanged.
      if (!dual) {
        for (let lane = 0; lane < KEY_COUNT; lane++) {
          this.quad(laneXs[lane]!, 0, geo.laneW, this.height, 1, 1, 1, 0.03);
        }
      } else if (geo.color === this.noteColor) {
        this.quad(geo.x0, 0, geo.laneW * KEY_COUNT, this.height, 1, 1, 1, 0.03);
      }
      // hit line (whole, beyond the note's leading edge — the W4 fix r2 rule)
      const lineTop = this.downscroll ? this.hitLineY - HIT_LINE_H : this.hitLineY;
      // receptors
      for (let lane = 0; lane < KEY_COUNT; lane++) {
        this.quad(laneXs[lane]!, this.hitLineY - RECEPTOR_H / 2, geo.laneW, RECEPTOR_H, 1, 1, 1, 0.8); // receptor
      }
      this.quad(geo.x0, lineTop, geo.laneW * KEY_COUNT, HIT_LINE_H, 1, 1, 1, 0.8); // hit line (§6.2)
    }

    // notes: dt = note.t - chartTime; y = hitLineY - dt * scrollPxPerMs (§2.8, via noteY)
    // atlas snapshot per frame: once loaded, notes switch from the NEXT render on
    // (never switches back — atlasFrames is only ever set, never cleared mid-play)
    const atlas = this.atlasFrames;
    // own pane's states (+ its per-note flash tracking); the opp pane (dual only) gets its
    // own states and is driven additionally by the opponent's opp_judge/opp_miss flashes.
    const statesList: { states: readonly NoteState[]; geo: { x0: number; laneW: number; color: readonly [number, number, number] }; trackFlash: boolean }[] =
      dual
        ? [
            { states: noteStates, geo: paneGeoms[1]!, trackFlash: true }, // own pane (drawn under the opp flashes)
            { states: oppStates!, geo: paneGeoms[0]!, trackFlash: false }, // opponent pane: flashes come from oppFlash
          ]
        : [{ states: noteStates, geo: paneGeoms[0]!, trackFlash: true }];
    for (const s of statesList) {
      this.drawNotes(s.geo.x0, s.geo.laneW, s.geo.color, chartTimeMs, s.states, voff, atlas, s.trackFlash);
    }
    if (dual) {
      // opponent flashes (opp_judge/opp_miss) — cosmetic only, chart-time domain (§5.7).
      const oppGeo = paneGeoms[0]!;
      this.drawOppFlashes(oppGeo.x0, oppGeo.laneW, chartTimeMs, voff, oppFlash);
    }

    // solid batch (lanes, receptors, hit line, code-drawn notes) — attrib pointers are
    // re-bound per draw because the textured pass overwrites them (two programs, one context)
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    this.bindSolidAttribs();
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts.subarray(0, this.vertCount * FLOATS_PER_VERTEX));
    gl.drawArrays(gl.TRIANGLES, 0, this.vertCount);
    this.drawCounts.solid++;
    // textured batch (W2 T22): ONE texture bind + one draw for every atlas note in frame
    if (this.texVertCount > 0 && this.atlasTex) {
      gl.useProgram(this.texProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform1i(this.texSamplerLoc, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.texBuffer);
      this.bindTexturedAttribs();
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.texVerts.subarray(0, this.texVertCount * FLOATS_PER_VERTEX_TEX));
      gl.drawArrays(gl.TRIANGLES, 0, this.texVertCount);
      this.drawCounts.textured++;
    }
  }

  /** W4 T14: draw one pane's notes + its own-pane hit/missed flashes (the existing
   * per-note flash tracking applies to the OWN pane only). Extracted so the solo and
   * dual paths share ONE draw body — the solo call order is unchanged. */
  private drawNotes(x0: number, laneW: number, color: readonly [number, number, number],
    chartTimeMs: number, noteStates: readonly NoteState[], voff: number,
    atlas: AtlasFrames | null, trackFlash: boolean): void {
    const laneXs = [x0, x0 + laneW, x0 + laneW * 2, x0 + laneW * 3];
    for (const [i, note] of this.chart.notes.entries()) {
      const state = noteStates[i];
      if (state === "hit" || state === "missed") {
        if (!trackFlash) continue; // opponent pane: resolved targets flash via the oppFlash set (§5.7)
        // W1→W2 deferral landed: resolved notes flash at the y they had when their state
        // changed (frozen — chartTime no longer moves them), then are culled at fade end
        const kind = state === "hit" ? 1 : 2;
        const now = performance.now();
        if (this.flashKind[i] !== kind) {
          this.flashKind[i] = kind;
          this.flashStartedAt[i] = now;
          // the flash freezes at the SAME y the note path would draw — one speed + one flip,
          // so a hit note's flash can never appear at a stale position (T22 presentation)
          this.flashY[i] = noteY(note.t, chartTimeMs, this.hitLineY, this.scrollPxPerMs, this.downscroll, voff);
        }
        const a = flashAlpha(state, now - this.flashStartedAt[i]!);
        if (a <= 0) continue; // fade complete — zero draws for this note from here on
        const fy = this.flashY[i]!;
        if (fy < -40 || fy > this.height + 40) continue;
        const fc = state === "hit" ? this.hitFlashColor : MISS_FLASH_COLOR;
        // the flash is centred on the note's leading edge (quad takes a TOP y)
        this.quad(laneXs[note.lane]! + 4, fy - NOTE_H / 2, laneW - 8, NOTE_H, fc[0], fc[1], fc[2], a);
        continue;
      }
      if (state !== "pending") continue; // short noteStates array: undefined skipped as before
      // `y` is the note's LEADING edge (see noteY): upscroll draws the body above it, so the
      // bottom edge touches the line; downscroll is mirrored, so it draws below.
      const y = noteY(note.t, chartTimeMs, this.hitLineY, this.scrollPxPerMs, this.downscroll, voff);
      const yTop = this.downscroll ? y : y - NOTE_H;
      if (yTop < -80 || yTop > this.height + 80) continue;
      const x = laneXs[note.lane]!;
      const c = color;
      if (note.type === "hold" && note.d !== undefined) {
        // hold body (W2 T17): rect from head y to tail y at 35% opacity (§6.2).
        // Both y and yTail are LEADING edges, so the body spans from the head's far edge to
        // the tail's far edge: upscroll it runs from (lo - NOTE_H) down to hi; downscroll is
        // mirrored, from lo up to (hi + NOTE_H). Either way the body is (hi - lo) + NOTE_H tall.
        const yTail = noteY(note.t + note.d, chartTimeMs, this.hitLineY, this.scrollPxPerMs, this.downscroll, voff);
        const lo = Math.min(y, yTail);
        const hi = Math.max(y, yTail);
        const top = this.downscroll ? lo : lo - NOTE_H;
        const h = hi - lo + NOTE_H;
        if (top < this.height + 40 && top + h > -40) {
          const bodyH = Math.max(h, 2);
          if (!atlas || !this.texturedSlice(x + 4, top, laneW - 8, bodyH, atlas.hold, c[0], c[1], c[2], 0.35)) {
            this.quad(x + 4, top, laneW - 8, bodyH, c[0], c[1], c[2], 0.35);
          }
        }
      }
      if (!atlas || !this.texturedSlice(x + 4, yTop, laneW - 8, NOTE_H, atlas.tap, c[0], c[1], c[2], 1)) {
        this.quad(x + 4, yTop, laneW - 8, NOTE_H, c[0], c[1], c[2], 1);
      }
    }
  }

  /** W4 T14: draw the opponent's flash set (§5.7). Chart-time domain: each entry's
   * `atMs` is the TARGET time (t for tap/head, t+d for tail — the one target-time rule),
   * so the flash position is `noteY(atMs, …)` at the SAME chartTime the pane renders.
   * Fade: hit flashes 200 ms, missed flashes 400 ms (the solo durations — the entry's
   * `miss` flag picks which; the page drives culling through OppFlash.active()).
   * Cosmetic only: never judges, never scores. */
  private drawOppFlashes(x0: number, laneW: number, chartTimeMs: number, voff: number,
    flashes: readonly OppFlashEntry[]): void {
    const laneXs = [x0, x0 + laneW, x0 + laneW * 2, x0 + laneW * 3];
    for (const f of flashes) {
      const meta = this.noteByIdx.get(f.noteId);
      if (!meta) continue; // unknown noteId — dropped silently (never throws)
      const atMs = f.atMs;
      const elapsed = chartTimeMs - atMs;
      if (elapsed < 0) continue; // not yet due — the target time is in the future
      const a = flashAlpha(f.miss ? "missed" : "hit", elapsed); // 200 ms hit fade / 400 ms miss fade
      if (a <= 0) continue; // culled — OppFlash.active() has already dropped it, belt-and-braces
      const fy = noteY(atMs, chartTimeMs, this.hitLineY, this.scrollPxPerMs, this.downscroll, voff);
      if (fy < -40 || fy > this.height + 40) continue;
      const x = laneXs[meta.lane]!;
      this.quad(x + 4, fy - NOTE_H / 2, laneW - 8, NOTE_H, this.oppFlashColor[0], this.oppFlashColor[1], this.oppFlashColor[2], a);
    }
  }

  private quad(x: number, y: number, w: number, h: number, r: number, g: number, b: number, a: number): void {
    if (this.vertCount + 6 > MAX_VERTICES) return; // pool cap — avoids large per-frame buffer growth (small per-call closures/iterators remain)
    const v = this.verts;
    let o = this.vertCount * FLOATS_PER_VERTEX;
    const put = (px: number, py: number) => {
      v[o++] = px; v[o++] = py; v[o++] = r; v[o++] = g; v[o++] = b; v[o++] = a;
    };
    put(x, y); put(x + w, y); put(x + w, y + h);
    put(x, y); put(x + w, y + h); put(x, y + h);
    this.vertCount += 6;
  }

  /** re-bind solid-program attribs — the textured pass overwrites shared slots 0..2 */
  private bindSolidAttribs(): void {
    const gl = this.gl;
    // disable ALL textured slots first so no stale array stays enabled, regardless of
    // where getAttribLocation placed the solid program's inputs (not spec-pinned)
    gl.disableVertexAttribArray(0);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.enableVertexAttribArray(this.locPos);
    gl.vertexAttribPointer(this.locPos, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(this.locCol);
    gl.vertexAttribPointer(this.locCol, 4, gl.FLOAT, false, 24, 8);
  }

  /** layout(location=0/1/2) = pos/uv/tint, stride 32 (x,y,u,v,r,g,b,a) */
  private bindTexturedAttribs(): void {
    const gl = this.gl;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 32, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
  }

  private texQuad(
    x: number, y: number, w: number, h: number,
    u0: number, v0: number, u1: number, v1: number,
    r: number, g: number, b: number, a: number,
  ): void {
    if (this.texVertCount + 6 > MAX_VERTICES) return; // pool cap, same as quad()
    const v = this.texVerts;
    let o = this.texVertCount * FLOATS_PER_VERTEX_TEX;
    const put = (px: number, py: number, u: number, vv: number) => {
      v[o++] = px; v[o++] = py; v[o++] = u; v[o++] = vv; v[o++] = r; v[o++] = g; v[o++] = b; v[o++] = a;
    };
    put(x, y, u0, v0); put(x + w, y, u1, v0); put(x + w, y + h, u1, v1);
    put(x, y, u0, v0); put(x + w, y + h, u1, v1); put(x, y + h, u0, v1);
    this.texVertCount += 6;
  }

  /**
   * 9-slice one note rect from the atlas into the textured batch.
   * Returns false when the rect can't be 3×3-sliced (< 3 px — the caller falls back
   * to the code-drawn quad) so nineSliceRect's throw never reaches the render loop.
   */
  private texturedSlice(
    x: number, y: number, w: number, h: number,
    frame: AtlasFrame, r: number, g: number, b: number, a: number,
  ): boolean {
    if (w < 3 || h < 3 || this.texVertCount + 54 > MAX_VERTICES) return false; // 54 = 9 quads × 6 verts
    const atlas = this.atlasSize;
    if (!atlas) return false;
    const quads = nineSliceRect(w, h, frame.slice, frame.w, frame.h);
    const invW = 1 / atlas.w;
    const invH = 1 / atlas.h;
    for (const q of quads) {
      // uv is sprite-local px → atlas-absolute (frame.x + u) → normalized 0..1 (top-left origin,
      // matching dst's y-down space; no Y flip on upload so v=0 is the sprite's top row)
      const u0 = (frame.x + q.uv[0]) * invW;
      const v0 = (frame.y + q.uv[1]) * invH;
      const u1 = (frame.x + q.uv[0] + q.uv[2]) * invW;
      const v1 = (frame.y + q.uv[1] + q.uv[3]) * invH;
      this.texQuad(x + q.dst[0], y + q.dst[1], q.dst[2], q.dst[3], u0, v0, u1, v1, r, g, b, a);
    }
    return true;
  }

  /**
   * Opportunistic atlas load (W2 T22, spec §6.4) — NEVER on the readiness path: the play
   * page fires this right after setting webglReady with its rejection consumed. Idempotent
   * via `atlasInitStarted`: a second call returns the in-flight/settled promise, so state
   * transitions at most once and concurrent calls can't race. Resolves false on any failure
   * → the renderer stays code-drawn permanently; a settled-true atlas is never cleared
   * (no mid-play revert) — the ONE exception is a context loss, where initGL discards the dead
   * texture and re-arms this method for a fresh fetch. Never rejects.
   */
  /** W5 T7: `initAtlas` is a WebGL-baseline method; the Pixi renderer's atlas
   *  load lives in pixi-init.ts. The page calls it opportunistically — the
   *  optional interface + this baseline method are both preserved for T8/T19. */
  initAtlas(): Promise<boolean> {
    if (this.atlasInitStarted && this.atlasInitPromise) return this.atlasInitPromise;
    this.atlasInitStarted = true;
    this.atlasInitPromise = this.loadAtlas();
    return this.atlasInitPromise;
  }

  private async loadAtlas(): Promise<boolean> {
    // A9: bounded wait — a stuck/blocked atlas route must not hang the opportunistic load.
    // Both fetches share ONE AbortController; a 5 s window aborts them and the renderer
    // commits the permanent "fallback" state (code-drawn path, set once per session).
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000); // A9: bounded wait
    try {
      const res = await fetch("/atlas/atlas.json", { signal: controller.signal });
      if (!res.ok) throw new Error(`atlas.json HTTP ${res.status}`);
      const json = (await res.json()) as AtlasJson;
      const tapRect = json.frames[TAP_FRAME];
      const holdRect = json.frames[HOLD_FRAME];
      const size = json.meta?.size;
      if (!tapRect || !holdRect || !size?.width || !size?.height) throw new Error("atlas.json missing required frames");
      const imgRes = await fetch("/atlas/sprites.png", { signal: controller.signal });
      if (!imgRes.ok) throw new Error(`sprites.png HTTP ${imgRes.status}`);
      const bitmap = await createImageBitmap(await imgRes.blob());
      const gl = this.gl;
      const tex = gl.createTexture();
      if (!tex) {
        bitmap.close();
        throw new Error("texture creation failed");
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      bitmap.close();
      if (this.disposed) {
        // Strict Mode remount can dispose the renderer mid-load — don't leak the texture
        gl.deleteTexture(tex);
        this._atlasState = "fallback"; // aborted by teardown — permanent code-drawn path
        return false;
      }
      // commit LAST: success-only state transition (atlasFrames/atlasTex are never cleared)
      this.atlasTex = tex;
      this.atlasSize = { w: size.width, h: size.height };
      this.atlasFrames = { tap: withSlice(tapRect), hold: withSlice(holdRect) };
      this._atlasState = "loaded";
      return true;
    } catch {
      this._atlasState = "fallback"; // permanent for the session — code-drawn path (W2)
      return false;
    } finally {
      window.clearTimeout(timer);
    }
  }

  dispose(): void {
    // called from the /play effect cleanup — React Strict Mode remounts effects in dev,
    // so program/buffer must be released or every remount leaks GPU resources
    this.disposed = true;
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.texBuffer);
    this.gl.deleteProgram(this.texProgram);
    if (this.atlasTex) this.gl.deleteTexture(this.atlasTex);
  }
}

// pending notes are drawn as before; hit/miss notes draw a fading flash (flashAlpha) at
// the y frozen on their transition frame, culled at the end of the fade.
// Fallback when the --you token is absent/unparseable — kept byte-identical to the §6.1 value
// so the rendered color matches even if getComputedStyle can't resolve the var
const NOTE_COLOR: readonly [number, number, number] = [92 / 255, 225 / 255, 230 / 255]; // --you cyan #5CE1E6
// miss flash — matches the HUD MISS red rgb(255, 92, 92)
const MISS_FLASH_COLOR: readonly [number, number, number] = [1, 92 / 255, 92 / 255];

// W4 T14: §6.2 identity token — the opponent highway is rendered in --opp (magenta #ff5c93).
// One fallback so a missing/unparsable token renders identically to the committed CSS value.
const OPP_COLOR: readonly [number, number, number] = [1, 92 / 255, 147 / 255]; // --opp magenta #ff5c93

/** W4 T14 (spec §6.2 "two equal highways, each ~30% of the viewport width"): the pane pair.
 * One highway per pane; each pane is 30% of the viewport width, the pair is centered as a
 * whole, and the gap between the two panes is 8% of the viewport width. `pane("own").x !==
 * pane("opp").x`, both widths equal, no overlap. The player's (own) highway sits on the RIGHT
 * like FNF (§6.2), the opponent's on the LEFT. */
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

function hexToRgb(raw: string): readonly [number, number, number] | null {
  const m = raw.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// 25% of sprite dims as 9-slice guides (PLAN T21 packer note) — atlas.json carries no
// `sliced` metadata for these frames, so margins derive from frame size at load
function withSlice(f: AtlasFrameRect): AtlasFrame {
  const lx = Math.round(f.w * 0.25);
  const ly = Math.round(f.h * 0.25);
  return { ...f, slice: { left: lx, top: ly, right: lx, bottom: ly } };
}

function buildProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = `#version 300 es
    in vec2 a_pos; in vec4 a_col; uniform vec2 u_res; out vec4 v_col;
    void main() {
      vec2 clip = (a_pos / u_res) * 2.0 - 1.0;
      gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      v_col = a_col;
    }`;
  const fs = `#version 300 es
    precision mediump float; in vec4 v_col; out vec4 outColor;
    void main() { outColor = v_col; }`;
  // u_res must be set on resize — store via gl.getUniformLocation in constructor resize()
  return compileAndLink(gl, vs, fs);
}

// textured pipeline (W2 T22): samples the atlas at 9-slice UVs and multiplies by the
// per-vertex tint (runtime tint only, no pre-recolored copies — §6.5.2). layout(location=)
// pins attrib slots so both programs' pointer setup stays explicit.
function buildTextureProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = `#version 300 es
    layout(location = 0) in vec2 a_pos; layout(location = 1) in vec2 a_uv; layout(location = 2) in vec4 a_col;
    uniform vec2 u_res; out vec2 v_uv; out vec4 v_col;
    void main() {
      vec2 clip = (a_pos / u_res) * 2.0 - 1.0;
      gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      v_uv = a_uv; v_col = a_col;
    }`;
  const fs = `#version 300 es
    precision highp float; // atlas UVs span ~1800 px — mediump quantizes sampling
    uniform sampler2D u_tex; in vec2 v_uv; in vec4 v_col; out vec4 outColor;
    void main() { outColor = texture(u_tex, v_uv) * v_col; }`;
  return compileAndLink(gl, vs, fs);
}

function compileAndLink(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader error");
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link error");
  return p;
}
