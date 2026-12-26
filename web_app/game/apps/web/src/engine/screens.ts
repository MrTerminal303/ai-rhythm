// Screen 0: Main menu — PixiJS port of the reference prototype's S0.
// Left identity rail (custom four-bar mark + wordmark), select-your-entry rail,
// featured stage (cover + orbit rings + waveform + quick play + recent-feed cards),
// right player-signal panel (personal best, accuracy, combo, next-target).
import { Container, Graphics, Rectangle, Sprite, Text } from "pixi.js";

import { generateTrackCovers, type AtlasResult, type TrackMeta } from "./atlas.js";
import { COLORS, drawCutShape, makeMenuButton, type MenuButton } from "./widgets.js";
import { POOL, type PoolId } from "@airhythm/shared";
import { lastRunStore } from "../ui/last-run.js";
import { getAuthSnapshot } from "../auth/auth.js";

export interface Screen0Dependencies {
  onPlaySolo: (poolId: PoolId) => void;
  onDuel: () => void;
  onImport: () => void;
  onLibrary: () => void;
  /** S1 song-select route. */
  onSelect: (poolId?: PoolId) => void;
  openRecords: () => void;
  onSettings: () => void;
}

// S0's track pool: the four bundled pool charts, each keyed to its PoolId so
// PLAY SOLO / card clicks route /play?song=<poolId> with the matching .osu+.webm.
// Fixed: artist is "duelbeat" (was typo "dualbeat")
export const trackPool: readonly TrackMeta[] = [
  { id: "pool-ascend", title: "Pool Ascend", artist: "duelbeat", bpm: 142, durationStr: "03:46", difficulty: 9, accentHex: "#5ce1e6" },
  { id: "pool-starting-over", title: "Pool Starting Over", artist: "duelbeat", bpm: 128, durationStr: "04:12", difficulty: 7, accentHex: "#9b8cff" },
  { id: "pool-lost-utopia", title: "Pool Lost Utopia", artist: "duelbeat", bpm: 160, durationStr: "04:18", difficulty: 12, accentHex: "#ff5c93" },
];

const accentToNumber = (hex: string): number => Number.parseInt(hex.replace("#", ""), 16);

/** Local label builder — adds a positioned Text to `container` and returns it
 * (matches the reference prototype's `txt()`, which auto-adds to its scope).
 * The `family` default is "Space Grotesk" for display copy, "IBM Plex Mono"
 * for data/mono copy — matching the reference's ArenaSans / ArenaMono. */
function label(
  container: Container,
  text: string,
  x: number,
  y: number,
  size: number,
  color: number,
  family: "sans" | "mono" = "sans"
): Text {
  const node = new Text({
    text,
    style: {
      fontFamily: family === "mono" ? '"IBM Plex Mono", monospace' : '"Space Grotesk", sans-serif',
      fontSize: size,
      fontWeight: family === "mono" ? "600" : "700",
      fill: color,
    },
  });
  node.position.set(x, y);
  container.addChild(node);
  return node;
}

export function buildMainMenuScreen(
  container: Container,
  deps: Screen0Dependencies,
  atlas: AtlasResult,
  tracks: readonly TrackMeta[] = trackPool
): { refresh: () => void; update: (dt: number) => void; destroy: () => void } {
  const { textures } = atlas;
  const rail = new Container();
  // NOTE: rail is added to container LAST (see end of function) so its labels
  // render on top of the panel Sprites (featurePanel / profilePanel / orbit /
  // coverSprite) that were added earlier in this function.

  // "Running outline" signal rail (reference demo screenMotion): thin top +
  // bottom registration lines with a marker sweeping left→right, a mirrored
  // marker on the bottom line, and pulsing corner calibration ticks. Drawn on a
  // single vector Graphics added at index 0 (behind everything) and re-painted
  // each frame — the moving marker reads as a live "running outline".
  const signalRail = new Graphics();
  container.addChild(signalRail);
  let signalTime = 0;
  const paintSignalRail = (): void => {
    const t = signalTime;
    const x = 120 + ((t * 260) % 1680);
    signalRail.clear();
    // Thin top and bottom registration lines.
    signalRail.moveTo(120, 24).lineTo(1800, 24).stroke({ width: 1, color: COLORS.CYAN, alpha: 0.12 });
    signalRail.moveTo(120, 1054).lineTo(1800, 1054).stroke({ width: 1, color: COLORS.CYAN, alpha: 0.1 });
    // Moving signal marker (top), and a mirrored one (bottom).
    signalRail.moveTo(x - 36, 24).lineTo(x + 36, 24).stroke({ width: 2, color: COLORS.CYAN, alpha: 0.58 });
    signalRail.moveTo(1800 - (x - 120), 1054).lineTo(1800 - (x - 120) + 24, 1054).stroke({ width: 2, color: COLORS.CYAN, alpha: 0.38 });
    // Corner calibration ticks (pulsing).
    for (let i = 0; i < 4; i++) {
      const a = 0.16 + 0.1 * Math.sin(t * 2.1 + i * 0.9);
      signalRail.rect(120 + i * 9, 34, 4, 4).fill({ color: COLORS.CYAN, alpha: a });
      signalRail.rect(1768 + i * 9, 1040, 4, 4).fill({ color: COLORS.CYAN, alpha: a });
    }
  };
  paintSignalRail();

  // Left identity rail.
  const logoMark = new Graphics();
  [28, 42, 24, 52].forEach((height, i) => {
    logoMark.roundRect(i * 13, 72 - height, 7, height, 2).fill({ color: i % 2 ? COLORS.MAGENTA : COLORS.CYAN, alpha: 0.95 });
  });
  rail.addChild(logoMark);

  const logo = label(rail, "DUELBEAT", 72, 40, 30, COLORS.TEXT, "sans");
  logo.style.letterSpacing = 1.5;
  label(rail, "THE DIGITAL RHYTHM ARENA", 74, 78, 11, COLORS.TEXT_SOFT);
  label(rail, "SESSION / 001", 128, 122, 12, COLORS.CYAN, "mono");
  label(rail, "FIND YOUR", 128, 150, 22, COLORS.TEXT, "sans");
  label(rail, "RHYTHM.", 128, 176, 22, COLORS.TEXT, "sans");

  const railLine = new Graphics();
  railLine.moveTo(128, 272).lineTo(356, 272).stroke({ width: 1, color: COLORS.LINE, alpha: 0.18 });
  rail.addChild(railLine);
  label(rail, "SELECT YOUR ENTRY", 128, 290, 11, COLORS.TEXT_SOFT, "mono");

  // Menu buttons (left rail) — two-mode focus: two primary combat modes
  // (PLAY SOLO / DUEL) on top, two supporting entries below (MUSIC LIBRARY /
  // BEATMAP IMPORT). PLAY SOLO launches the featured track (first). 04 BEATMAP
  // IMPORT routes /import via deps.onImport; 03 MUSIC LIBRARY routes /library
  // via deps.onLibrary — no more no-op `() => {}` handlers (spec §4.3).
  const featuredId = tracks[0]!.id as PoolId;
  const buttonDefs = [
    { label: "PLAY SOLO", sub: "Instant launch", accent: COLORS.CYAN, index: "01", h: 84, primary: true, onClick: () => deps.onPlaySolo(featuredId) },
    { label: "DUEL", sub: "1v1 lobby", accent: COLORS.MAGENTA, index: "02", h: 84, primary: true, onClick: deps.onDuel },
    { label: "MUSIC LIBRARY", sub: "Browse all tracks", accent: COLORS.VIOLET, index: "03", h: 68, primary: false, onClick: () => deps.onLibrary() },
    { label: "BEATMAP IMPORT", sub: "Create your chart", accent: COLORS.AMBER, index: "04", h: 68, primary: false, onClick: deps.onImport },
    { label: "SETTINGS", sub: "Game options", accent: COLORS.TEXT_SOFT, index: "05", h: 68, primary: false, onClick: deps.onSettings },
  ];
  const menuButtons: MenuButton[] = [];
  const menuClicks: (() => void)[] = [];
  buttonDefs.forEach(({ label, sub, accent, index, h, primary, onClick }, i) => {
    const btn = makeMenuButton({ x: 128, y: 262 + i * 14, w: 258, h, label, sub, accent, index, primary, onClick });
    rail.addChild(btn.container);
    menuButtons.push(btn);
    menuClicks.push(onClick);
  });

  // Bottom signal rail + footer.
  const bottomRule = new Graphics();
  bottomRule.moveTo(128, 914).lineTo(386, 914).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  rail.addChild(bottomRule);
  label(rail, "D F J K  /  4K INPUT", 128, 936, 12, COLORS.TEXT_SOFT, "mono");
  label(rail, "LISTEN. READ. REACT.", 128, 960, 11, COLORS.CYAN, "mono");

  // Main featured stage (asymmetric). Drawn as a vector Graphics frame (not a
  // stretched 128px Sprite texture) so the chamfered edge stays crisp at any
  // window scale — the upscaled panel texture read as a soft blur.
  const featurePanel = new Graphics();
  featurePanel.position.set(430, 90);
  drawCutShape(featurePanel, 880, 590, 18, COLORS.SURFACE, 0.96, COLORS.LINE, 0.28, 2);
  container.addChild(featurePanel);

  label(rail, "FEATURED FREQUENCY  /  ROTATING SELECTION", 474, 122, 12, COLORS.CYAN, "mono");
  const featureRule = new Graphics();
  featureRule.moveTo(474, 150).lineTo(1266, 150).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  rail.addChild(featureRule);

  // Orbit rings around cover art (spec §4.3: dual counter-rotating rings).
  const orbit = new Container();
  orbit.position.set(654, 434);
  const orbitGfx = new Graphics();
  orbitGfx.circle(0, 0, 198).stroke({
    width: 1.5,
    color: COLORS.CYAN,
    alpha: 0.3,
  });
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    const r1 = i % 4 === 0 ? 194 : 199;
    const r2 = i % 4 === 0 ? 210 : 204;
    orbitGfx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1).lineTo(Math.cos(a) * r2, Math.sin(a) * r2).stroke({
      width: i % 4 === 0 ? 2 : 1,
      color: i % 2 ? COLORS.CYAN : COLORS.MAGENTA,
      alpha: i % 4 === 0 ? 0.48 : 0.18,
    });
  }
  orbit.addChild(orbitGfx);
  container.addChild(orbit);

  // orbitOuter: dashed arc rotating at −0.025 rad/s (counter-rotating outer ring).
  const orbitOuter = new Container();
  orbitOuter.position.set(654, 434);
  const orbitOuterGfx = new Graphics();
  orbitOuterGfx.circle(0, 0, 198).stroke({
    width: 1,
    color: COLORS.CYAN,
    alpha: 0.18,
  });
  // Draw dashed segments manually since Pixi doesn't have native dash for circles.
  const DASH_COUNT = 48;
  for (let i = 0; i < DASH_COUNT; i++) {
    const a1 = (i / DASH_COUNT) * Math.PI * 2;
    const a2 = a1 + (Math.PI * 2) / DASH_COUNT * 0.5; // 50% dash, 50% gap
    orbitOuterGfx.moveTo(Math.cos(a1) * 228, Math.sin(a1) * 228).lineTo(Math.cos(a2) * 228, Math.sin(a2) * 228).stroke({
      width: 1.5,
      color: COLORS.CYAN,
      alpha: 0.28,
    });
  }
  orbitOuter.addChild(orbitOuterGfx);
  container.addChild(orbitOuter);

  const coverFrame = new Graphics();
  coverFrame
    .moveTo(512, 283)
    .lineTo(778, 283)
    .lineTo(796, 301)
    .lineTo(796, 567)
    .lineTo(778, 585)
    .lineTo(512, 585)
    .lineTo(494, 567)
    .lineTo(494, 301)
    .closePath()
    .stroke({ width: 1.5, color: COLORS.CYAN, alpha: 0.64 });
  rail.addChild(coverFrame);

  const covers = generateTrackCovers(tracks);
  const first = tracks[0]!;
  const fallbackCover = covers[first.id] ?? textures.scifi_panel_chamfer ?? null;
  const coverSprite = new Sprite(fallbackCover ?? textures.scifi_panel_chamfer!);
  coverSprite.anchor.set(0.5);
  coverSprite.position.set(654, 434);
  coverSprite.width = 280;
  coverSprite.height = 280;
  container.addChild(coverSprite);

  let featuredIdx = 0;
  let switchFade = 1; // cover alpha, driven back up in update() after a switch
  const trackLabel = label(rail, `DB / TRACK ${String(featuredIdx + 1).padStart(3, "0")}`, 870, 198, 12, COLORS.TEXT_SOFT, "mono");
  const featureTitle = label(rail, first.title.toUpperCase(), 870, 236, 42, COLORS.TEXT, "sans");
  featureTitle.style.wordWrap = true;
  featureTitle.style.wordWrapWidth = 390;
  const featureArtist = label(rail, first.artist, 872, 290, 15, COLORS.CYAN, "mono");
  const featureStats = label(
    rail,
    `${first.bpm} BPM   //   ${first.durationStr}   //   LV.${String(first.difficulty).padStart(2, "0")}`,
    872, 326, 14, COLORS.TEXT_SOFT, "mono"
  );

  // Track-switcher pills (01/02/03) above the cover: cycle the featured track
  // right on the landing page with a cross-fade.
  const switchPills: MenuButton[] = [];
  tracks.slice(0, 3).forEach((track, i) => {
    const pill = makeMenuButton({
      x: 510 + i * 92,
      y: 172,
      w: 84,
      h: 32,
      label: String(i + 1).padStart(2, "0"),
      accent: i === featuredIdx ? COLORS.CYAN : COLORS.TEXT_DIM,
      index: String(i + 1).padStart(2, "0"),
      onClick: () => selectFeatured(i),
    });
    switchPills.push(pill);
    rail.addChild(pill.container);
    pill.setFocused(i === featuredIdx);
    if (i !== featuredIdx) pill.container.tint = 0x8e96a4;
  });

  const selectFeatured = (i: number): void => {
    if (i < 0 || i >= tracks.length || i === featuredIdx) return;
    featuredIdx = i;
    switchFade = 0; // kick the cross-fade; update() eases alpha back to 1
    const t = tracks[i]!;
    trackLabel.text = `DB / TRACK ${String(i + 1).padStart(3, "0")}`;
    featureTitle.text = t.title.toUpperCase();
    featureArtist.text = t.artist;
    featureStats.text = `${t.bpm} BPM   //   ${t.durationStr}   //   LV.${String(t.difficulty).padStart(2, "0")}`;
    coverSprite.texture = covers[t.id] ?? fallbackCover ?? textures.scifi_panel_chamfer!;
    switchPills.forEach((p, j) => {
      p.setFocused(j === i);
      p.container.tint = j === i ? 0xffffff : 0x8e96a4;
    });
  };

  const divider = new Graphics();
  divider.moveTo(870, 364).lineTo(1234, 364).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  rail.addChild(divider);
  label(rail, "MUSIC SIGNAL", 872, 384, 11, COLORS.TEXT_SOFT, "mono");

  // Waveform trace under music signal.
  const waveGfx = new Graphics();
  rail.addChild(waveGfx);
  const waveX = 872;
  const waveY = 414;
  const waveW = 354;
  const waveH = 92;
  const waveBars = 56;

  // Quick-play featured track button.
  const quickPlay = makeMenuButton({
    x: 870,
    y: 536,
    w: 354,
    h: 76,
    label: "PLAY FEATURED TRACK",
    sub: "Start a run now",
    accent: COLORS.CYAN,
    primary: true,
    onClick: () => {
      deps.onPlaySolo(featuredId);
    },
  });
  rail.addChild(quickPlay.container);
  menuButtons.push(quickPlay);
  menuClicks.push(() => deps.onPlaySolo(featuredId));

  const browse = label(rail, "BROWSE TRACKS  →", 872, 628, 13, COLORS.TEXT_SOFT, "mono");
  browse.eventMode = "static";
  browse.cursor = "pointer";
  browse.on("pointerover", () => (browse.tint = COLORS.CYAN));
  browse.on("pointerout", () => (browse.tint = 0xffffff));
  browse.on("pointerdown", () => deps.onLibrary());

  // Right player-signal panel. Vector frame, same reason as featurePanel.
  const profilePanel = new Graphics();
  profilePanel.position.set(1360, 90);
  drawCutShape(profilePanel, 420, 590, 18, COLORS.SURFACE, 0.95, COLORS.LINE, 0.28, 2);
  container.addChild(profilePanel);
  // Right player-signal panel — live local stats from lastRunStore / getAuthSnapshot,
  // rendered only when real data exists. No fabricated PB / play history / target
  // when no real run (spec E11): the block collapses to the pilot identity + a
  // "NO RECENT RUN" readout.
  const lastRun = lastRunStore.get();
  const authSnap = getAuthSnapshot();
  const pilotId = authSnap.userId ? `PILOT // ${authSnap.userId.slice(0, 8)}` : "GUEST // LOCAL ONLY";
  const hasStats = lastRun !== null;
  label(rail, "PLAYER SIGNAL", 1400, 122, 12, COLORS.MAGENTA, "mono");

  const avatarGfx = new Graphics();
  avatarGfx
    .moveTo(1402, 190)
    .lineTo(1438, 154)
    .lineTo(1474, 190)
    .lineTo(1438, 226)
    .closePath()
    .fill({ color: COLORS.CYAN, alpha: 0.12 })
    .stroke({ width: 2, color: COLORS.CYAN, alpha: 0.85 });
  avatarGfx.circle(1438, 190, 9).fill({ color: COLORS.CYAN, alpha: 0.92 });
  rail.addChild(avatarGfx);

  const pilotLabel = label(rail, pilotId, 1500, 164, 21, COLORS.TEXT, "sans");
  pilotLabel.style.wordWrap = true;
  pilotLabel.style.wordWrapWidth = 236;
  label(rail, hasStats ? "LOCAL RUN  /  CLOUD SYNCED" : "LOCAL PROFILE  /  NO RUN YET", 1502, 198, 11, COLORS.TEXT_SOFT, "mono");

  const profileRule = new Graphics();
  profileRule.moveTo(1400, 250).lineTo(1740, 250).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  rail.addChild(profileRule);

  label(rail, "PERSONAL BEST", 1400, 278, 12, COLORS.TEXT_SOFT, "mono");
  label(rail, hasStats ? lastRun!.score.toLocaleString("en-US") : "—", 1400, 308, 36, hasStats ? COLORS.CYAN : COLORS.TEXT_DIM, "mono");
  label(rail, hasStats ? `LAST RUN  /  ${lastRun!.rank}` : "NO RECENT RUN", 1402, 356, 11, hasStats ? COLORS.TEXT_SOFT : COLORS.TEXT_DIM, "mono");

  const bestLine = new Graphics();
  bestLine.roundRect(1400, 398, 340, 6, 3).fill({ color: COLORS.LINE, alpha: 0.1 });
  if (hasStats) {
    // Real accuracy bar (accuracy is a 0..1 fraction): the cyan segment reflects the run.
    const pct = Math.min(1, Math.max(0, lastRun!.accuracy));
    bestLine.roundRect(1400, 398, 340 * pct, 6, 3).fill({ color: COLORS.CYAN, alpha: 0.82 });
  }
  rail.addChild(bestLine);

  label(rail, hasStats ? `${(lastRun!.accuracy * 100).toFixed(2)}%` : "—", 1400, 424, 24, hasStats ? COLORS.TEXT : COLORS.TEXT_DIM, "mono");
  label(rail, "ACCURACY", 1402, 456, 11, COLORS.TEXT_SOFT, "mono");
  label(rail, hasStats ? `${lastRun!.maxCombo}x` : "—", 1582, 424, 24, hasStats ? COLORS.MAGENTA : COLORS.TEXT_DIM, "mono");
  label(rail, "MAX COMBO", 1584, 456, 11, COLORS.TEXT_SOFT, "mono");

  const targetRule = new Graphics();
  targetRule.moveTo(1400, 500).lineTo(1740, 500).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  rail.addChild(targetRule);

  // Next target is derived from the REAL last run only; omitted when there is no
  // run (no fabricated target, spec E11).
  if (hasStats) {
    const nextTarget = Math.min(1, lastRun!.accuracy + 0.005);
    label(rail, "NEXT PERSONAL TARGET", 1400, 526, 11, COLORS.TEXT_SOFT, "mono");
    label(rail, `${(nextTarget * 100).toFixed(2)}%`, 1400, 552, 25, COLORS.VIOLET, "mono");
    label(rail, "ONE MORE RUN IS WITHIN REACH", 1402, 588, 11, COLORS.TEXT_SOFT, "mono");

    const viewRecords = makeMenuButton({
      x: 1400,
      y: 630,
      w: 340,
      h: 38,
      label: "VIEW RECORDS",
      accent: COLORS.VIOLET,
      onClick: deps.openRecords,
    });
    rail.addChild(viewRecords.container);
    menuButtons.push(viewRecords);
    menuClicks.push(deps.openRecords);
  } else {
    label(rail, "COMPLETE A RUN TO SET A TARGET", 1400, 526, 11, COLORS.TEXT_DIM, "mono");
  }

  // Recent tracks rail.
  label(rail, "RECENT FREQUENCIES", 438, 742, 13, COLORS.CYAN, "mono");
  label(rail, "SELECT A TRACK TO JUMP BACK IN", 1504, 744, 11, COLORS.TEXT_SOFT, "mono");

  const bottomLine = new Graphics();
  bottomLine.moveTo(438, 982).lineTo(1790, 982).stroke({ width: 1, color: COLORS.LINE, alpha: 0.16 });
  rail.addChild(bottomLine);
  label(rail, "DUELBEAT / DIGITAL RHYTHM ARENA", 438, 1000, 11, COLORS.TEXT_SOFT, "mono");
  label(rail, "MUSIC IN. NOISE OUT.", 1584, 1000, 11, COLORS.CYAN, "mono");

  const recentTracks: readonly TrackMeta[] = [tracks[1], tracks[2], tracks[3] ?? tracks[0]].filter((t) => t !== undefined);
  const trackCards: { card: Container; cover: Sprite; accent: Graphics; time: number; setFocus: (f: boolean) => void }[] = [];
  // G2: widen the three recent cards so they fill 430..1780 (flush with the
  // featurePanel x=430 and the profilePanel right edge 1780) — no dead space.
  const CARD_W = 436;
  const CARD_H = 170;
  const CARD_GAP = 21;
  const CARD_X0 = 430;
  const CARD_Y0 = 780;

  recentTracks.forEach((track, i) => {
    const card = new Container();
    card.position.set(CARD_X0 + i * (CARD_W + CARD_GAP), CARD_Y0);
    card.eventMode = "static";
    card.cursor = "pointer";
    card.hitArea = new Rectangle(0, 0, CARD_W, CARD_H);

    const bg = new Graphics();
    const cover = new Sprite(covers[track.id] ?? textures.scifi_panel_chamfer);
    cover.position.set(12, 20);
    cover.width = 116;
    cover.height = 116;
    const rawTitle = track.title.toUpperCase();
    const titleText = rawTitle;
    const title = new Text({
      text: titleText,
      style: {
        fontFamily: '"Space Grotesk", sans-serif',
        fontWeight: "700",
        fontSize: 14,
        fill: COLORS.TEXT,
        wordWrap: true,
        wordWrapWidth: CARD_W - 160,
      },
    });
    title.position.set(142, 36);
    const meta = new Text({
      text: `${track.bpm} BPM\nLV.${String(track.difficulty).padStart(2, "0")}  /  ${track.durationStr}`,
      style: { fontFamily: '"IBM Plex Mono", monospace', fontWeight: "600", fontSize: 11, fill: COLORS.TEXT_SOFT },
    });
    meta.position.set(142, 70);
    const accent = new Graphics();
    accent.rect(12, CARD_H - 22, 52, 3).fill({ color: accentToNumber(track.accentHex), alpha: 0.78 });
    // Corner tick: a keyboard-focus-only cue (hover keeps only the accent border),
    // so focus and hover read as distinct states.
    const tick = new Graphics();
    card.addChild(bg, cover, title, meta, accent, tick);

    const accentNum = accentToNumber(track.accentHex);
    let hovered = false;
    let cardFocused = false;
    const paintCard = (): void => {
      bg.clear();
      const strokeAlpha = cardFocused ? 0.95 : hovered ? 0.88 : 0.4;
      const strokeWidth = cardFocused ? 2.2 : hovered ? 1.8 : 1;
      drawCutShape(bg, CARD_W, CARD_H, 9, hovered ? 0x1a2630 : COLORS.SURFACE, 0.95, accentNum, strokeAlpha, strokeWidth);
      title.tint = hovered || cardFocused ? accentNum : COLORS.TEXT;
      accent.alpha = cardFocused ? 1 : 0.78;
      tick.clear();
      if (cardFocused) {
        tick.moveTo(6, 26).lineTo(6, 6).lineTo(26, 6).stroke({ width: 3, color: accentNum, alpha: 1 });
        tick.moveTo(CARD_W - 8, CARD_H - 26).lineTo(CARD_W - 8, CARD_H - 6).lineTo(CARD_W - 28, CARD_H - 6).stroke({ width: 3, color: accentNum, alpha: 1 });
      }
    };

    card.on("pointerover", () => {
      hovered = true;
      paintCard();
    });
    card.on("pointerout", () => {
      hovered = false;
      paintCard();
    });
    card.on("pointerdown", () => deps.onPlaySolo(track.id as PoolId));
    paintCard();
    container.addChild(card);
    trackCards.push({
      card,
      cover,
      accent,
      time: i * 0.8,
      setFocus: (f: boolean) => {
        cardFocused = f;
        paintCard();
      },
    });
  });

  // â”€â”€ Keyboard focus navigation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Keyboard focus navigation. Keep the action list aligned with every
  // focusable menu button, including quick-play and optional records.
  // Recent cards follow the dynamic menu-button range.
  let focusIndex = 0;

  const applyFocus = (): void => {
    menuButtons.forEach((b, i) => b.setFocused(i === focusIndex));
    const cardFocusIndex = focusIndex - menuButtons.length;
    trackCards.forEach((c, i) => c.setFocus(i === cardFocusIndex));
  };
  applyFocus();

  const activateFocus = (): void => {
    if (focusIndex < menuButtons.length) {
      menuClicks[focusIndex]?.();
    } else {
      const cardIdx = focusIndex - menuButtons.length;
      const track = recentTracks[cardIdx];
      if (track) deps.onPlaySolo(track.id as PoolId);
    }
  };

  const onKeydown = (e: KeyboardEvent): void => {
    const MENU_COUNT = menuButtons.length;
    const TOTAL = MENU_COUNT + trackCards.length;
    // ArrowUp/Down walk the current menu entries and recent cards. ArrowLeft/
    // Right jump between the menu and card groups without hard-coded offsets.
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (focusIndex < TOTAL - 1) focusIndex++;
        applyFocus();
        break;
      case "ArrowUp":
        e.preventDefault();
        if (focusIndex > 0) focusIndex--;
        applyFocus();
        break;
      case "ArrowRight":
        e.preventDefault();
        if (focusIndex < MENU_COUNT) focusIndex = MENU_COUNT; // first card
        else if (focusIndex < TOTAL - 1) focusIndex++;
        applyFocus();
        break;
      case "ArrowLeft":
        e.preventDefault();
        if (focusIndex > MENU_COUNT) focusIndex--;
        else focusIndex = MENU_COUNT - 1; // last menu button
        applyFocus();
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        activateFocus();
        break;
    }
  };
  window.addEventListener("keydown", onKeydown);

  // Waveform trace (idle pulse until a preview plays).
  const waveform = (): void => {
    waveGfx.clear();
    waveGfx.moveTo(waveX, waveY + waveH / 2).lineTo(waveX + waveW, waveY + waveH / 2).stroke({
      width: 1,
      color: COLORS.LINE,
      alpha: 0.12,
    });
    const gap = 2;
    const barW = (waveW - (waveBars - 1) * gap) / waveBars;
    for (let i = 0; i < waveBars; i++) {
      let amp = 0.12 + Math.abs(Math.sin(i * 0.39 + menuTime * 1.4)) * 0.28 + Math.abs(Math.sin(i * 0.13 - menuTime * 0.7)) * 0.12;
      const beatAccent = i % 9 === 0 ? 1.22 : 1;
      const h = Math.max(4, Math.min(waveH - 8, amp * 72 * beatAccent));
      const color = i % 9 === 0 ? COLORS.MAGENTA : COLORS.CYAN;
      waveGfx.roundRect(waveX + i * (barW + gap), waveY + (waveH - h) / 2, barW, h, 1.5).fill({
        color,
        alpha: i % 9 === 0 ? 0.76 : 0.58,
      });
    }
  };

  let menuTime = 0;
  let waveFrame = 0;
  const refresh = (): void => {
    waveform();
  };
  refresh();

  // Add rail last so all its labels render on top of the panel Sprites.
  container.addChild(rail);

  return {
    refresh,
    update: (dt: number) => {
      menuTime += dt;
      const beatPulse = 0.5 + 0.5 * Math.sin(menuTime * 1.8);
      orbit.rotation = menuTime * 0.035;
      orbitOuter.rotation = menuTime * -0.025; // counter-rotating outer ring (spec §4.3)
      orbit.alpha = 0.72 + beatPulse * 0.18;
      coverSprite.scale.set(1 + beatPulse * 0.012);
      coverSprite.rotation = Math.sin(menuTime * 0.22) * 0.006;
      featurePanel.alpha = 0.94 + beatPulse * 0.025;
      profilePanel.alpha = 0.95 + Math.sin(menuTime * 1.2) * 0.015;
      logoMark.alpha = 0.82 + beatPulse * 0.18;
      trackCards.forEach((item) => {
        item.cover.position.y = 20 + Math.sin(menuTime * 1.25 + item.time) * 1.8;
      });
      // Throttle the waveform redraw to every 3rd frame. Each call clears the
      // Graphics and re-tessellates 56 roundRects — rebuilding GPU geometry every
      // frame is an alloc/GC spike; at 1/3 rate it still reads as a live pulse.
      waveFrame++;
      if (waveFrame % 3 === 0) waveform();
      // Running-outline signal rail: the moving marker needs smooth per-frame
      // motion (throttling it would make the sweep stutter), so it repaints
      // every frame. Its geometry is tiny (2 lines + 2 markers + 8 ticks).
      signalTime += dt;
      paintSignalRail();
      // Ease the cover back to full opacity after a track-switch cross-fade.
      if (switchFade < 1) {
        switchFade = Math.min(1, switchFade + dt * 3);
        coverSprite.alpha = switchFade;
      } else {
        coverSprite.alpha = 1;
      }
    },
    destroy: (): void => {
      window.removeEventListener("keydown", onKeydown);
      // Task 4: tear down every menu button (cancels in-flight press tweens).
      menuButtons.forEach((b) => b.destroy());
      switchPills.forEach((b) => b.destroy());
      orbitOuter.destroy?.();
    },
  };
}

