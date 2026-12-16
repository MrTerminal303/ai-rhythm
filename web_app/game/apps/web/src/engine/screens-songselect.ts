// Screen 1: Song select (S1) — the user-imported chart library.
// Left: chamfered rows of user-imported charts only (no bundled pool), keyboard
// focus nav (ArrowUp/Down walk the list, Enter/Space select). Right: event-driven
// showcase — deterministic procedural cover, NPS histogram (Graphics bars, not a
// DOM chart), stat readouts, PREVIEW (decoded from the IndexedDB audio store),
// START (routes via onPlayLibraryChart). Empty state: "No songs yet" + IMPORT.
// The showcase repaints ONLY on selection change (event-driven, never per-frame).
import { Container, Graphics, Rectangle, Sprite, Text, Texture } from "pixi.js";

import type { AtlasResult } from "./atlas.js";
import { COLORS, drawCutShape, makeMenuButton, txt } from "./widgets.js";
import { POOL, type PoolId, type PoolSlot } from "@airhythm/shared";

/** A user-imported chart, projected into the S1 list without needing a PoolSlot. */
export interface ImportedEntry {
  id: string;            // chartId — routes via /play?libraryChartId=
  title: string;
  artist: string;
  bpm: number;
  durationMs: number;
  noteCount: number;
  previewMs: number;
  difficulty: string;
  bins: number[];        // NPS histogram, precomputed by the caller from the chart
  /** Read back from the T18 audio store for PREVIEW. Absent ⇒ preview unavailable. */
  getAudio?: () => Promise<ArrayBuffer | null>;
  /** BUNDLED rows carry a PoolId so DUEL / PLAY SOLO route /play?song=; LOCAL use the chartId. */
  poolId?: PoolId;
}

/** Source of a row: bundled pool (cyan BUNDLED badge) or local import (violet LOCAL badge). */
export type RowKind = "BUNDLED" | "LOCAL";

export interface Screen1Dependencies {
  onLaunchDuel: (poolId: PoolId) => void;
  onPlaySolo: (poolId: PoolId) => void;
  onBack: () => void;
  /** Play a user-imported chart (bundled rows still use onPlaySolo). */
  onPlayLibraryChart?: (chartId: string) => void;
  /** Empty state: route to the import flow. */
  onImport?: () => void;
  /** DUEL WITH TRACK — route to the duel lobby with the picked track preselected. */
  onDuelWithTrack?: (id: string) => void;
}

const NPS_BINS = 48;

// Deterministic 48-bin NPS histogram for a bundled pool chart (mirrors the
// caller's algorithm for imported charts: note heads only, binned by t/end).
function npsBinsFromChart(chart: PoolSlot["chart"]): number[] {
  const end = chart.notes.reduce((m, n) => Math.max(m, n.t + (n.d ?? 0)), 0) || chart.song.durationMs;
  const bins = new Array<number>(NPS_BINS).fill(0);
  for (const n of chart.notes) {
    const i = Math.min(NPS_BINS - 1, Math.floor((n.t / end) * NPS_BINS));
    bins[i] = (bins[i] ?? 0) + 1;
  }
  return bins;
}

// Bundled pool rows projected into the S1 list (top of the hybrid list). They
// carry a poolId so PLAY SOLO routes /play?song= and DUEL routes the lobby.
export function bundledPoolEntries(pool: readonly PoolSlot[] = POOL): readonly ImportedEntry[] {
  return pool.map((slot) => ({
    id: slot.id,
    poolId: slot.id,
    title: slot.chart.meta.title,
    artist: slot.chart.meta.artist,
    bpm: slot.chart.timing[0]?.bpm ?? 120,
    durationMs: slot.chart.song.durationMs,
    noteCount: slot.chart.notes.length,
    previewMs: slot.chart.meta.previewMs,
    difficulty: slot.chart.meta.difficulty,
    bins: npsBinsFromChart(slot.chart),
  }));
}

// Difficulty-tier readout from the chart meta's difficulty tag.
function tierLabel(difficulty: string): string {
  const d = difficulty.trim().toUpperCase();
  if (d === "AUTO") return "AUTO-GEN";
  return d;
}

// Per-imported-chart accent: deterministic from the chartId hash, so the same
// chart gets the same accent across sessions.
const ACCENT_PALETTE: readonly number[] = [
  COLORS.VIOLET,
  COLORS.CYAN,
  COLORS.MAGENTA,
  COLORS.AMBER,
  COLORS.GREEN,
];
function accentForChartId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ACCENT_PALETTE[Math.abs(h) % ACCENT_PALETTE.length] ?? COLORS.VIOLET;
}

/** Deterministic procedural cover for imported charts: accent + title glyph on
 * the chamfered frame, so rows never look like a broken generic image. */
function bakeImportedCover(entry: ImportedEntry): Texture {
  const c = document.createElement("canvas");
  c.width = 280;
  c.height = 280;
  const ctx = c.getContext("2d")!;
  const accent = `#${accentForChartId(entry.id).toString(16).padStart(6, "0")}`;
  ctx.fillStyle = "#0D1017";
  ctx.fillRect(0, 0, 280, 280);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 1;
  for (let g = 28; g < 280; g += 28) {
    ctx.beginPath();
    ctx.moveTo(g, 0);
    ctx.lineTo(g, 280);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, g);
    ctx.lineTo(280, g);
    ctx.stroke();
  }
  // Concentric rings driven by the chart's BPM so covers are distinct.
  ctx.save();
  ctx.translate(140, 132);
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  const rings = 5;
  for (let r = 1; r <= rings; r++) {
    const radius = 22 + r * 16 + (entry.bpm % 7);
    ctx.globalAlpha = 0.9 - r * 0.14;
    ctx.lineWidth = r === rings ? 3 : 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.arc(0, 0, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 278, 278);
  ctx.fillStyle = accent;
  ctx.fillRect(16, 246, 44, 4);
  ctx.font = '700 13px "IBM Plex Mono", monospace';
  ctx.fillStyle = "#E8ECF2";
  const glyph = entry.title.trim().slice(0, 1).toUpperCase() || "♪";
  ctx.fillText(`${glyph} // ${Math.round(entry.bpm)} BPM`, 16, 236);
  return Texture.from(c);
}

/** Row model for S1 — bundled pool rows + user-imported charts (hybrid list). */
interface Entry {
  id: string;
  /** BUNDLED pool row (cyan badge) vs LOCAL import (violet badge). */
  kind: RowKind;
  /** PoolId for BUNDLED rows so DUEL/PLAY route /play?song=; absent for LOCAL. */
  poolId?: PoolId;
  title: string;
  artist: string;
  bpm: number;
  durationMs: number;
  noteCount: number;
  previewMs: number;
  difficulty: string;
  accent: number;
  bins: number[];
  getAudio?: () => Promise<ArrayBuffer | null>;
}

function entryOfImported(im: ImportedEntry): Entry {
  return {
    id: im.id,
    kind: "LOCAL",
    poolId: im.poolId,
    title: im.title,
    artist: im.artist,
    bpm: im.bpm,
    durationMs: im.durationMs,
    noteCount: im.noteCount,
    previewMs: im.previewMs,
    difficulty: im.difficulty,
    accent: accentForChartId(im.id),
    bins: im.bins,
    getAudio: im.getAudio,
  };
}

function entryOfBundled(im: ImportedEntry): Entry {
  return {
    id: im.id,
    kind: "BUNDLED",
    poolId: im.poolId ?? (im.id as PoolId),
    title: im.title,
    artist: im.artist,
    bpm: im.bpm,
    durationMs: im.durationMs,
    noteCount: im.noteCount,
    previewMs: im.previewMs,
    difficulty: im.difficulty,
    accent: COLORS.CYAN,
    bins: im.bins,
  };
}

function durationFromMs(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function buildSongSelectScreen(
  container: Container,
  deps: Screen1Dependencies,
  atlas: AtlasResult,
  imported: readonly ImportedEntry[] = [],
  bundled: readonly ImportedEntry[] = bundledPoolEntries()
): { refresh: () => void; update: (dt: number) => void; destroy: () => void } {
  const { textures } = atlas;
  // Hybrid list: bundled pool rows first (cyan BUNDLED badge), then user-imported
  // charts (violet LOCAL badge). Bundled covers use the pool's procedural art via
  // the generic baked cover (accent = CYAN) so rows never fall back to a frame.
  const entries: Entry[] = [
    ...bundled.map(entryOfBundled),
    ...imported.map(entryOfImported),
  ];
  // Per-entry deterministic procedural covers (accent rings + title glyph), so
  // imported rows never fall back to a generic chamfered frame.
  const covers: Record<string, Texture> = {};
  for (const e of entries) covers[e.id] = bakeImportedCover(e);

  // ── Left track list ────────────────────────────────────────────────────────
  const listPanel = new Graphics();
  listPanel.position.set(128, 90);
  drawCutShape(listPanel, 560, 840, 18, COLORS.SURFACE, 0.96, COLORS.LINE, 0.28, 2);
  container.addChild(listPanel);
  const title = txt("MUSIC LIBRARY", 160, 122, 28, COLORS.TEXT, "Space Grotesk");
  container.addChild(title);
  const sub = txt("TRACK LIBRARY / SELECT A TRACK", 162, 160, 11, COLORS.TEXT_SOFT, "IBM Plex Mono");
  container.addChild(sub);

  const ROW_W = 496;
  const ROW_Y0 = 200; // content area top (below the panel header rule at 190)
  const ROW_GAP = 4;
  const MIN_ROW_H = 64; // rows never shrink below 64px (spec §4.4)
  const ROW_H = Math.max(MIN_ROW_H, Math.min(78, Math.floor((700 - ROW_GAP) / Math.max(1, entries.length))));
  const TITLE_SIZE = ROW_H < 60 ? 13 : 16;

  // Mouse-wheel row scrolling: when the list overflows the panel, the rows live
  // in a scrollRoot whose y-offset is driven by the wheel (clamped to content).
  const CONTENT_H = 700; // the scrollable band (panel interior, header rule to bottom)
  const contentTop = ROW_Y0; // row y is relative to this offset
  const totalH = Math.max(CONTENT_H, entries.length * (ROW_H + ROW_GAP));
  let scrollY = 0; // 0 .. totalH - CONTENT_H
  const clampScroll = (): void => {
    const max = Math.max(0, totalH - CONTENT_H);
    if (scrollY < 0) scrollY = 0;
    if (scrollY > max) scrollY = max;
  };

  const rows = entries.map((entry, i) => {
    const row = new Container();
    row.position.set(160, contentTop + i * (ROW_H + ROW_GAP) - scrollY);
    row.eventMode = "static";
    row.cursor = "pointer";
    row.hitArea = new Rectangle(0, 0, ROW_W, ROW_H);
    const accent = entry.accent;

    const bg = new Graphics();
    const focus = new Graphics();
    const rowTitle = entry.title.length > 32 ? entry.title.slice(0, 32) : entry.title;
    const t = txt(rowTitle, 28, ROW_H < 60 ? 8 : 14, TITLE_SIZE, COLORS.TEXT, "Space Grotesk");
    t.style.letterSpacing = 0.5;
    // BUNDLED / LOCAL source badge (cyan / violet) next to the index.
    const badge = entry.kind === "BUNDLED" ? COLORS.CYAN : COLORS.VIOLET;
    const badgeTxt = txt(entry.kind, 28, ROW_H < 60 ? ROW_H - 18 : 46, 10, badge, "IBM Plex Mono");
    const meta = txt(
      `${Math.round(entry.bpm)} BPM  /  ${entry.difficulty.toUpperCase().slice(0, 8)}  /  ${durationFromMs(entry.durationMs)}`,
      110,
      ROW_H < 60 ? ROW_H - 18 : 46,
      11,
      COLORS.TEXT_SOFT,
      "IBM Plex Mono"
    );
    const accentBar = new Graphics();
    row.addChild(bg, focus, accentBar, t, badgeTxt, meta);

    let hovered = false;
    let focused = false;
    const paint = (): void => {
      bg.clear();
      const strokeAlpha = focused ? 0.95 : hovered ? 0.7 : 0.3;
      const fill = focused ? 0x1a2630 : hovered ? 0x19232c : COLORS.SURFACE_ALT;
      drawCutShape(bg, ROW_W, ROW_H, 8, fill, 0.95, accent, strokeAlpha, focused ? 2 : 1);
      // Focus ring: a second chamfered stroke pass, brighter + offset.
      focus.clear();
      if (focused) {
        drawCutShape(focus, ROW_W + 8, ROW_H + 8, 8, 0x000000, 0, accent, 0.6, 1.5);
        focus.position.set(-4, -4);
        focus.visible = true;
      } else {
        focus.visible = false;
      }
      accentBar.clear();
      accentBar.rect(8, 8, 4, ROW_H - 16).fill({ color: accent, alpha: focused ? 1 : 0.45 });
      t.tint = focused ? accent : COLORS.TEXT;
    };

    row.on("pointerover", () => {
      hovered = true;
      paint();
    });
    row.on("pointerout", () => {
      hovered = false;
      paint();
    });
    row.on("pointerdown", () => select(i));
    paint();
    container.addChild(row);
    return { row, paint, accent };
  });

  // Reposition every row after a scroll change (rows are direct container children,
  // so scrolling = re-set their y offset by -scrollY).
  const layoutRows = (): void => {
    rows.forEach((r, i) => {
      r.row.position.set(160, contentTop + i * (ROW_H + ROW_GAP) - scrollY);
    });
  };

  // Glowing cyan chamfered selection bracket around the focused row (shown when
  // the list is long enough that the row could scroll off-screen).
  const selBracket = new Graphics();
  selBracket.visible = false;
  container.addChild(selBracket);
  const paintSelBracket = (): void => {
    if (entries.length <= 8 || sel < 0 || sel >= entries.length) {
      selBracket.visible = false;
      selBracket.clear();
      return;
    }
    selBracket.clear();
    const bx = 156;
    const by = contentTop + sel * (ROW_H + ROW_GAP) - scrollY - 4;
    drawCutShape(selBracket, ROW_W + 8, ROW_H + 8, 8, 0x000000, 0, COLORS.CYAN, 0.9, 2.5);
    selBracket.position.set(bx, by);
    selBracket.visible = true;
  };

  // Wheel scroll on the list panel (the rows live in a scrollRoot offset by
  // -scrollY; clamped to content so empty headroom at the top/bottom stays put).
  container.eventMode = "static";

  // listViewport — masks the row-list region so scrolling rows clip cleanly
  // (x 154..662, y 194..910 = panel interior minus padding).
  const listViewport = new Graphics();
  listViewport
    .rect(154, 194, 662 - 154, 910 - 194)
    .fill();
  container.addChild(listViewport);
  // Clip every row to the viewport rect (PixiJS mask semantics).
  rows.forEach((r) => {
    r.row.mask = listViewport;
  });

  container.on("wheel", (ev) => {
    const d = ev.deltaY ?? ev.data?.deltaY ?? 0;
    if (entries.length <= 8 || d === 0) return;
    scrollY += d;
    clampScroll();
    layoutRows();
    paintSelBracket();
  });

  // ── Right showcase panel ────────────────────────────────────────────────────
  const showPanel = new Graphics();
  showPanel.position.set(760, 90);
  drawCutShape(showPanel, 1032, 840, 18, COLORS.SURFACE, 0.96, COLORS.LINE, 0.28, 2);
  container.addChild(showPanel);

  const showHead = txt("TRACK SHOWCASE", 800, 122, 14, COLORS.CYAN, "IBM Plex Mono");
  container.addChild(showHead);
  const showRule = new Graphics();
  showRule.moveTo(800, 150).lineTo(1748, 150).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  container.addChild(showRule);

  const coverSprite = new Sprite(textures.scifi_panel_chamfer);
  container.addChild(coverSprite);
  const coverFrame = new Graphics();
  container.addChild(coverFrame);

  const showTitle = new Text({
    text: "",
    style: {
      fontFamily: '"Space Grotesk", sans-serif',
      fontWeight: "700",
      fontSize: 36,
      fill: COLORS.TEXT,
      wordWrap: true,
      wordWrapWidth: 588,
      // Clamp long titles to 2 lines (G3): a 2-line title sits above the
      // NPS histogram rule without overlapping the cover art / showArtist.
      lineHeight: 40,
    },
  });
  showTitle.position.set(1160, 184);
  const showArtist = new Text({
    text: "",
    style: { fontFamily: '"IBM Plex Mono", monospace', fontWeight: "600", fontSize: 14, fill: COLORS.CYAN },
  });
  showArtist.position.set(1160, 274);
  container.addChild(showTitle, showArtist);

  // NPS histogram area (Graphics bars) — sits to the RIGHT of the cover so the
  // two showcase blocks never overlap (cover frame spans x 780..1180).
  const HIST_X = 1160;
  const HIST_Y = 352;
  const HIST_W = 588;
  const HIST_H = 152;
  const histLabel = txt("NPS PROFILE  /  NOTES PER SECOND", HIST_X, HIST_Y - 28, 11, COLORS.TEXT_SOFT, "IBM Plex Mono");
  container.addChild(histLabel);
  const histGfx = new Graphics();
  container.addChild(histGfx);

  // Stat readouts (BPM / duration / note count / tier).
  const statLabels = ["BPM", "DURATION", "NOTES", "TIER"] as const;
  const statLabelNodes: Text[] = [];
  const statValues: Text[] = [];
  const statXs = [800, 1160, 1520, 1748];
  statLabels.forEach((lbl, i) => {
    const l = txt(lbl, statXs[i]!, 548, 11, COLORS.TEXT_DIM, "IBM Plex Mono");
    container.addChild(l);
    statLabelNodes.push(l);
    const v = txt("—", statXs[i]!, 570, 30, COLORS.CYAN, "IBM Plex Mono");
    container.addChild(v);
    statValues.push(v);
  });

  // PREVIEW + PLAY + START — three buttons in a row spanning the showcase panel
  // (x 800..1748). Three equal widths with 16px gutters. START is primary and
  // routes to a solo run for the selected imported chart.
  const BTN_Y = 676;
  const BTN_H = 64;
  const BTN_GAP = 12;
  const BTN_X0 = 800;
  const BTN_X1 = 1748;
  const BTN_W = (BTN_X1 - BTN_X0 - 3 * BTN_GAP) / 4;
  const previewBtn = makeMenuButton({
    x: BTN_X0,
    y: BTN_Y,
    w: BTN_W,
    h: BTN_H,
    label: "PREVIEW",
    sub: "Hear the first bars",
    accent: COLORS.GREEN,
    index: "P",
    onClick: () => togglePreview(),
  });
  const playBtn = makeMenuButton({
    x: BTN_X0 + (BTN_W + BTN_GAP),
    y: BTN_Y,
    w: BTN_W,
    h: BTN_H,
    label: "PLAY SOLO",
    sub: "Run it, key N",
    accent: COLORS.AMBER,
    index: "S",
    onClick: () => playSolo(),
  });
  const duelBtn = makeMenuButton({
    x: BTN_X0 + 2 * (BTN_W + BTN_GAP),
    y: BTN_Y,
    w: BTN_W,
    h: BTN_H,
    label: "DUEL WITH TRACK",
    sub: "1v1 lobby, key D",
    accent: COLORS.MAGENTA,
    index: "D",
    onClick: () => duelWithTrack(),
  });
  const startBtn = makeMenuButton({
    x: BTN_X0 + 3 * (BTN_W + BTN_GAP),
    y: BTN_Y,
    w: BTN_W,
    h: BTN_H,
    label: "START",
    sub: "Enter / Space",
    accent: COLORS.CYAN,
    index: "L",
    primary: true,
    onClick: () => start(),
  });
  container.addChild(previewBtn.container, playBtn.container, duelBtn.container, startBtn.container);

  const keyHint = txt(
    "P  PREVIEW     N  PLAY SOLO     D  DUEL     ENTER / SPACE  START",
    800,
    792,
    12,
    COLORS.TEXT_DIM,
    "IBM Plex Mono"
  );
  container.addChild(keyHint);

  const backBtn = makeMenuButton({
    x: 800,
    y: 804,
    w: 180,
    h: 44,
    label: "ESC / BACK",
    accent: COLORS.TEXT_DIM,
    index: "B",
    onClick: () => { stopPreview(); deps.onBack(); },
  });
  container.addChild(backBtn.container);

  // ── Empty state: no imported charts yet ─────────────────────────────────────
  const emptyRoot = new Container();
  emptyRoot.position.set(760, 90);
  const emptyMsg = txt("NO SONGS YET", 216, 240, 30, COLORS.TEXT, "Space Grotesk");
  const emptySub = txt("Import a chart to get started", 216, 284, 13, COLORS.TEXT_SOFT, "IBM Plex Mono");
  emptyRoot.addChild(emptyMsg, emptySub);
  // The IMPORT button is a makeMenuButton (task 4's MenuButton); store the full
  // object so destroy() can cancel its press-tween + tear down the container.
  const importBtn = deps.onImport
    ? makeMenuButton({
        x: 216,
        y: 340,
        w: 360,
        h: 56,
        label: "IMPORT A SONG",
        sub: "Adds a chart to this library",
        accent: COLORS.CYAN,
        index: "+",
        primary: true,
        onClick: () => deps.onImport!(),
      })
    : null;
  if (importBtn) emptyRoot.addChild(importBtn.container);
  emptyRoot.visible = entries.length === 0;
  container.addChild(emptyRoot);

  // ── Selection state ─────────────────────────────────────────────────────────
  let sel = 0;

  const paintSelection = (): void => {
    rows.forEach((r) => {
      r.paint();
    });
    // Empty state: nothing selected, hide the showcase content.
    if (entries.length === 0) {
      coverSprite.visible = false;
      coverFrame.visible = false;
      showTitle.visible = false;
      showArtist.visible = false;
      histLabel.visible = false;
      histGfx.visible = false;
      statLabelNodes.forEach((l) => (l.visible = false));
      statValues.forEach((v) => (v.visible = false));
      showHead.visible = false;
      showRule.visible = false;
      backBtn.container.visible = false;
      previewBtn.container.visible = false;
      playBtn.container.visible = false;
      duelBtn.container.visible = false;
      previewBadge.visible = false;
      startBtn.container.visible = false;
      keyHint.visible = false;
      emptyRoot.visible = true;
      showPanel.visible = false;
      return;
    }
    const entry = entries[sel]!;
    const accent = entry.accent;

    // Empty-state widgets back off when the list is non-empty.
    emptyRoot.visible = false;
    showPanel.visible = true;
    coverSprite.visible = true;
    coverFrame.visible = true;
    showTitle.visible = true;
    showArtist.visible = true;
    histLabel.visible = true;
    histGfx.visible = true;
    statLabelNodes.forEach((l) => (l.visible = true));
    statValues.forEach((v) => (v.visible = true));
    showHead.visible = true;
    showRule.visible = true;
    backBtn.container.visible = true;
    previewBtn.container.visible = true;
    playBtn.container.visible = true;
    duelBtn.container.visible = true;
    startBtn.container.visible = true;
    keyHint.visible = true;
    // previewBadge is only visible while a preview is actively playing.
    previewBadge.visible = previewPlaying;

    // Cover.
    const tex = covers[entry.id] ?? textures.scifi_panel_chamfer ?? (null as unknown as Texture);
    coverSprite.texture = tex;
    coverSprite.position.set(960, 344);
    coverSprite.anchor.set(0.5);
    coverSprite.width = 288;
    coverSprite.height = 288;
    coverFrame.clear();
    coverFrame
      .moveTo(800, 184)
      .lineTo(1120, 184)
      .lineTo(1140, 204)
      .lineTo(1140, 484)
      .lineTo(1120, 504)
      .lineTo(800, 504)
      .lineTo(780, 484)
      .lineTo(780, 204)
      .closePath()
      .stroke({ width: 1.5, color: accent, alpha: 0.6 });

    // Headline.
    showTitle.text = entry.title.toUpperCase();
    showArtist.text = entry.artist;
    showArtist.tint = accent;

    // NPS histogram — repaint only on selection change.
    const bins = entry.bins ?? [];
    const max = Math.max(1, ...bins);
    histGfx.clear();
    // Baseline.
    histGfx.moveTo(HIST_X, HIST_Y + HIST_H).lineTo(HIST_X + HIST_W, HIST_Y + HIST_H).stroke({
      width: 1,
      color: COLORS.LINE,
      alpha: 0.16,
    });
    const gap = 3;
    const barW = (HIST_W - (NPS_BINS - 1) * gap) / NPS_BINS;
    for (let i = 0; i < NPS_BINS; i++) {
      const c = bins[i] ?? 0;
      const h = c === 0 ? 2 : Math.max(3, (c / max) * (HIST_H - 8));
      const color = i % 8 === 0 ? COLORS.MAGENTA : COLORS.CYAN;
      histGfx
        .roundRect(HIST_X + i * (barW + gap), HIST_Y + (HIST_H - h), barW, h, 1.5)
        .fill({ color, alpha: i % 8 === 0 ? 0.8 : 0.6 });
    }

    // Stats.
    statValues[0]!.text = String(Math.round(entry.bpm));
    statValues[0]!.tint = accent;
    statValues[1]!.text = durationFromMs(entry.durationMs);
    statValues[2]!.text = String(entry.noteCount);
    statValues[3]!.text = tierLabel(entry.difficulty);
    statValues.forEach((v) => {
      v.tint = COLORS.TEXT;
    });
    statValues[0]!.tint = accent;
    // Keep the selected row in view when the list scrolls, then refresh the
    // glowing selection bracket + NPS cursor visibility.
    if (entries.length > 8) {
      const rowTop = sel * (ROW_H + ROW_GAP);
      const rowBottom = rowTop + ROW_H;
      if (rowTop < scrollY) scrollY = rowTop;
      if (rowBottom > scrollY + CONTENT_H) scrollY = rowBottom - CONTENT_H;
      clampScroll();
      layoutRows();
    }
    paintSelBracket();
  };

  const select = (i: number): void => {
    if (i < 0 || i >= entries.length || i === sel) return;
    sel = i;
    stopPreview();
    paintSelection();
    paintSelBracket();
  };

  // ── Preview audio ───────────────────────────────────────────────────────────
  // Imported charts keep their audio in the T18 IndexedDB store; PREVIEW reads
  // the bytes back via entry.getAudio and decodes them through an AudioContext.
  let previewSource: AudioBufferSourceNode | null = null;
  let previewCtx: AudioContext | null = null;
  // G3: the preview status note is anchored in a dedicated badge on the
  // TRACK SHOWCASE header rule (right side), not at the keyHint row below
  // where it collided with the key-hint strip.
  const previewBadge = new Graphics();
  previewBadge
    .roundRect(1480, 122, 268, 34, 8)
    .fill({ color: COLORS.SURFACE, alpha: 0.92 })
    .stroke({ width: 1, color: COLORS.GREEN, alpha: 0.5 });
  container.addChild(previewBadge);
  let previewEl: Text | null = null;
  // NPS playback cursor — a sweeping vertical line across the histogram, shown
  // + animated only while PREVIEW plays (spec §4.4).
  const npsCursor = new Graphics();
  npsCursor.visible = false;
  container.addChild(npsCursor);
  let previewDurSec = 0; // total preview window length (s)
  let previewClockStart = 0; // performance.now() when the preview began
  let previewPlaying = false;
  const paintNpsCursor = (): void => {
    if (!previewPlaying || !npsCursor.visible) return;
    const elapsed = (performance.now() - previewClockStart) / 1000;
    const dur = Math.max(0.1, previewDurSec);
    const t = Math.min(1, elapsed / dur); // 0..1 across the preview window
    const cx = HIST_X + t * HIST_W;
    npsCursor.clear();
    npsCursor.moveTo(cx, HIST_Y - 2).lineTo(cx, HIST_Y + HIST_H + 2).stroke({
      width: 2,
      color: COLORS.CYAN,
      alpha: 0.95,
    });
    npsCursor.rect(cx - 1, HIST_Y - 6, 2, 4).fill({ color: COLORS.CYAN, alpha: 0.9 });
    npsCursor.rect(cx - 1, HIST_Y + HIST_H + 2, 2, 4).fill({ color: COLORS.CYAN, alpha: 0.9 });
    npsCursor.visible = true;
  };
  const playPreview = (): void => {
    stopPreview();
    const entry = entries[sel]!;
    const setNote = (msg: string, color: number): void => {
      const p = txt(msg, 1480, 130, 10, color, "IBM Plex Mono");
      container.addChild(p);
      previewEl = p;
    };
    if (!entry.getAudio) {
      setNote("PREVIEW UNAVAILABLE FOR IMPORTED CHARTS", COLORS.TEXT_DIM);
      return;
    }
    void (async () => {
      const bytes = await entry.getAudio!();
      if (!bytes) {
        setNote("PREVIEW UNAVAILABLE — AUDIO MISSING", COLORS.TEXT_DIM);
        return;
      }
      const ctx = previewCtx ??= new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(bytes.slice(0));
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        const gain = ctx.createGain();
        gain.gain.value = 0.9;
        src.connect(gain);
        gain.connect(ctx.destination);
        const startSec = Math.max(0, entry.previewMs / 1000);
        previewDurSec = Math.max(0.1, decoded.duration - startSec);
        previewClockStart = performance.now();
        previewPlaying = true;
        npsCursor.visible = true;
        src.start(0, startSec);
        previewSource = src;
        setNote("▶  PREVIEW PLAYING", COLORS.GREEN);
        // ponytail: no "ended" stop for the buffer path — the user re-toggles P or
        // leaves the screen (destroy stops the source); add a stop-when-silent
        // src.onended → stopPreview() if previews grow long.
      } catch {
        setNote("PREVIEW UNAVAILABLE — DECODE FAILED", COLORS.TEXT_DIM);
        previewPlaying = false;
        npsCursor.visible = false;
      }
    })();
  };
  const stopPreview = (): void => {
    if (previewSource) {
      try {
        previewSource.stop();
      } catch {
        /* already stopped */
      }
      previewSource.disconnect();
      previewSource = null;
    }
    if (previewEl) {
      container.removeChild(previewEl);
      previewEl = null;
    }
    previewPlaying = false;
    npsCursor.visible = false;
    npsCursor.clear();
  };
  const togglePreview = (): void => {
    if (entries.length === 0) return;
    if (previewSource || previewEl) stopPreview();
    else playPreview();
  };

  // ── Play / start (route by row kind: BUNDLED → onPlaySolo, LOCAL → onPlayLibraryChart) ───────────────
  const playEntry = (): void => {
    if (entries.length === 0) return;
    stopPreview();
    const entry = entries[sel]!;
    if (entry.kind === "BUNDLED" && deps.onPlaySolo) {
      deps.onPlaySolo(entry.poolId!);
    } else if (entry.kind === "LOCAL" && deps.onPlayLibraryChart) {
      deps.onPlayLibraryChart(entry.id);
    }
  };
  const start = (): void => playEntry();
  const playSolo = (): void => playEntry();
  /** DUEL WITH TRACK — route to the duel lobby with this track preselected. */
  const duelWithTrack = (): void => {
    if (entries.length === 0) return;
    const entry = entries[sel]!;
    if (deps.onDuelWithTrack) deps.onDuelWithTrack(entry.id);
  };

  // ── Keyboard focus nav ──────────────────────────────────────────────────────
  // ArrowUp/Down walk the track list; Enter/Space start the run. P = preview,
  // N = play (same as start), Esc = back. The focused row is the selection, so
  // moving focus also repaints the showcase.
  const onKeydown = (e: KeyboardEvent): void => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        select(sel + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        select(sel - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        // Enter/Space on a selected row = start the run.
        start();
        break;
      case "Escape":
        e.preventDefault();
        stopPreview();
        deps.onBack();
        break;
      case "p":
      case "P":
        e.preventDefault();
        togglePreview();
        break;
      case "n":
      case "N":
        e.preventDefault();
        playSolo();
        break;
      case "d":
      case "D":
        e.preventDefault();
        duelWithTrack();
        break;
    }
  };
  window.addEventListener("keydown", onKeydown);

  // Initial paint.
  paintSelection();

  const refresh = (): void => {
    paintSelection();
  };

  // ── Idle animation (subtle) ────────────────────────────────────────────────
  let time = 0;
  const update = (dt: number): void => {
    time += dt;
    const pulse = 0.5 + 0.5 * Math.sin(time * 1.6);
    coverSprite.scale.set(1 + pulse * 0.008);
    showPanel.alpha = 0.94 + pulse * 0.03;
    // Sweep the NPS playback cursor across the histogram while PREVIEW plays.
    if (previewPlaying) paintNpsCursor();
  };

  const destroy = (): void => {
    window.removeEventListener("keydown", onKeydown);
    // Task 4: tear down every menu button (cancels in-flight press tweens).
    previewBtn.destroy();
    playBtn.destroy();
    duelBtn.destroy();
    startBtn.destroy();
    importBtn?.destroy();
    stopPreview();
    if (previewCtx) {
      void previewCtx.close().catch(() => {});
      previewCtx = null;
    }
  };

  return { refresh, update, destroy };
}
