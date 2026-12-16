// Common UI widgets for the Duelbeat PixiJS monolith — ported from the reference
// prototype's button/menu/draw helpers. All drawing is code-based on baked canvas
// textures (see atlas.ts), so nothing depends on CSS or CDN assets.
import { Container, Graphics, Rectangle, Text } from "pixi.js";

export const COLORS = {
  BG: 0x0a0c10,
  SURFACE: 0x12151c,
  SURFACE_ALT: 0x181c26,
  LINE: 0xffffff,
  TEXT: 0xe8ecf2,
  TEXT_SOFT: 0xb8c0cc,
  TEXT_DIM: 0x8e96a4,
  CYAN: 0x5ce1e6,
  MAGENTA: 0xff5c93,
  AMBER: 0xffc857,
  VIOLET: 0x9b8cff,
  GREEN: 0x4ade80,
} as const;

/** Draw a chamfered nine-slice frame (beveled corners, hardware ticks). */
export function drawCutShape(
  g: Graphics,
  w: number,
  h: number,
  cut: number,
  fillColor: number,
  fillAlpha: number,
  strokeColor: number,
  strokeAlpha: number,
  strokeWidth: number
): void {
  g.beginPath();
  ctxLine(cut, 2, w - cut, 2, g);
  g.lineTo(w - cut, cut).lineTo(w - 2, cut + 2).lineTo(w - 2, h - cut - 2);
  g.lineTo(w - cut, h - 2).lineTo(cut, h - 2).lineTo(2, h - cut - 2).lineTo(2, cut).closePath();
  g.fill({ color: fillColor, alpha: fillAlpha });
  g.stroke({ color: strokeColor, alpha: strokeAlpha, width: strokeWidth });
  // Inner precision bevel line.
  const ic = 13;
  ctxLine(ic + 4, 6, w - ic - 4, 6, g);
  g.lineTo(w - ic - 4, ic + 4).lineTo(w - ic - 4, h - ic - 4);
  g.lineTo(ic + 4, h - ic - 4).lineTo(6, h - ic - 4).lineTo(6, ic + 4).closePath();
  ctxLine(6, ic + 4, 6, h - ic - 4, g);
  g.stroke({ color: 0xffffff, alpha: 0.08, width: 1 });
  // Corner hardware ticks.
  ctxRect(g, 22, 2, 14, 2);
  ctxRect(g, w - 36, 2, 14, 2);
  ctxRect(g, 22, h - 4, 14, 2);
  ctxRect(g, w - 36, h - 4, 14, 2);
  g.fill({ color: 0xffffff, alpha: 0.55 });
}

function ctxLine(x1: number, y1: number, x2: number, y2: number, g: Graphics): void {
  g.moveTo(x1, y1).lineTo(x2, y2);
}

function ctxRect(g: Graphics, x: number, y: number, w: number, h: number): void {
  g.rect(x, y, w, h);
}

/** Pixel-text helper matching the prototype's `txt()` builder.
 *  The x/y args position the returned Text (the prototype's txt() placed each
 *  label at (x,y) of its parent container; earlier build here dropped them,
 *  collapsing every direct-to-stage label to (0,0)). */
export function txt(text: string, x: number, y: number, size: number, color: number, family = "IBM Plex Mono"): Text {
  const t = new Text({
    text,
    style: {
      fontFamily: `"${family}", monospace`,
      fontSize: size,
      fontWeight: family === "IBM Plex Mono" ? "600" : "700",
      fill: color,
    },
  });
  t.position.set(x, y);
  return t;
}

/** Chamfered menu button (prototype's makeMenuButton): indexed rail button with sub-line. */
export interface MenuButton {
  container: Container;
  bg: Graphics;
  rail: Graphics;
  title: Text;
  sub: Text | null;
  arrow: Text;
  accent: number;
  w: number;
  h: number;
  /** Apply a focus highlight ring around the button. */
  setFocused: (focused: boolean) => void;
  /** Tear down the button: cancels any in-flight press-tween rAF and destroys the container tree. */
  destroy: () => void;
}

/** Build a chamfered menu button. onClick fired on pointerdown. */
export function makeMenuButton(opts: {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  sub?: string;
  accent: number;
  index?: string;
  primary?: boolean;
  onClick: () => void;
}): MenuButton {
  const { x, y, w, h, label, sub, accent, primary } = opts;
  const container = new Container();
  container.position.set(x, y);
  container.eventMode = "static";
  container.cursor = "pointer";
  container.hitArea = new Rectangle(0, 0, w, h);
  let isHovered = false;
  let isFocused = false;
  let disposed = false;

  const bg = new Graphics();
  const rail = new Graphics();
  const focusGfx = new Graphics();
  const arrow = new Text({
    text: ">",
    style: { fontFamily: "IBM Plex Mono", fontSize: 20, fill: accent },
  });
  arrow.anchor.set(0.5);
  arrow.position.set(w - 26, h / 2);
  const title = new Text({
    text: label,
    style: { fontFamily: '"Space Grotesk", sans-serif', fontWeight: "700", fontSize: 18, fill: 0xffffff },
  });
  title.anchor.set(0, 0.5);
  // >11-char labels downscale on narrow buttons (<245px wide) to avoid overflow.
  if (label.length > 11 && w < 245) {
    (title.style as { fontSize?: number }).fontSize = 14;
  }
  title.position.set(20, h / 2);
  const subT = sub
    ? new Text({
        text: sub,
        style: { fontFamily: "IBM Plex Mono", fontSize: 10, fill: COLORS.TEXT_DIM, fontWeight: "600" },
      })
    : null;
  if (subT) {
    subT.position.set(22, h / 2 + 8);
  }
  const kids: (Graphics | Text)[] = [bg, rail, focusGfx, title, arrow];
  if (subT) kids.push(subT);
  // sub added after title/arrow so it paints on top of the bg fill (z-order = add order).
  container.addChild(...kids);

  const paint = (hot: boolean, focus = isFocused): void => {
    const fill = primary ? (hot ? 0x18313a : 0x10232b) : hot ? 0x19232c : COLORS.SURFACE;
    drawCutShape(bg, w, h, 10, fill, 0.98, accent, hot ? 0.95 : focus ? 0.88 : primary ? 0.72 : 0.38, hot ? 2 : 1.2);
    rail.clear();
    rail.rect(10, 10, hot ? 5 : 3, h - 20).fill({ color: accent, alpha: hot ? 0.95 : 0.48 });
    rail.rect(22, h - 5, hot ? w - 42 : Math.max(34, w * 0.24), 2).fill({ color: accent, alpha: hot ? 0.9 : 0.32 });
    // Focus ring — a bright accent outline one pixel outside the chamfered shape.
    focusGfx.clear();
    if (focus) {
      drawCutShape(focusGfx, w, h, 10, 0x000000, 0, accent, 0.55, 1.5);
      focusGfx.visible = true;
    } else {
      focusGfx.visible = false;
    }
    title.tint = accent;
    arrow.alpha = hot ? 1 : focus ? 0.88 : 0.62;
  };
  paint(false);

  const setFocused = (focus: boolean): void => {
    isFocused = focus;
    paint(isHovered, isFocused);
  };

  container.on("pointerover", () => {
    isHovered = true;
    paint(true, isFocused);
  });
  container.on("pointerout", () => {
    isHovered = false;
    paint(false, isFocused);
  });
  // Eased press "pop": quick scale-down with a slight overshoot on release.
  let pressTween: number | null = null;
  const popPress = (): void => {
    if (disposed) return;
    container.scale.set(0.97);
  };
  const popRelease = (): void => {
    if (disposed) return;
    // Two-step pop: snap to a 1.02 overshoot, then ease back to 1.0 over ~8
    // rAF frames. easeOutQuad reads as a settling bounce (linear felt robotic).
    container.scale.set(1.02);
    if (pressTween !== null) cancelAnimationFrame(pressTween);
    let t = 0;
    const animate = (): void => {
      if (disposed) {
        pressTween = null;
        return;
      }
      t += 0.125;
      const k = Math.min(1, t);
      const eased = 1 - (1 - k) * (1 - k); // easeOutQuad: fast start, slow settle
      const s = k >= 1 ? 1.0 : 1.02 - 0.02 * eased;
      container.scale.set(s);
      if (k < 1) pressTween = requestAnimationFrame(animate);
      else pressTween = null;
    };
    pressTween = requestAnimationFrame(animate);
  };
  container.on("pointerdown", () => {
    popPress();
    opts.onClick();
  });
  container.on("pointerup", () => popRelease());
  container.on("pointerupoutside", () => popRelease());

  const destroy = (): void => {
    disposed = true;
    if (pressTween !== null) cancelAnimationFrame(pressTween);
    pressTween = null;
    container.destroy({ children: true });
  };

  return { container, bg, rail, title, sub: subT, arrow, accent, w, h, setFocused, destroy };
}

/** Build a small E10-style button. */
export function smallButton(opts: {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  accent: number;
  onClick: () => void;
}): { container: Container; w: number; h: number; destroy: () => void } {
  const { x, y, w, h, label, accent } = opts;
  const container = new Container();
  container.position.set(x, y);
  container.eventMode = "static";
  container.cursor = "pointer";
  const bg = new Graphics();
  container.addChild(bg);
  const title = new Text({
    text: label,
    style: { fontFamily: "IBM Plex Mono", fontSize: 11, fill: accent },
  });
  title.anchor.set(0.5, 0.5);
  title.position.set(w / 2, h / 2 - 8);
  container.addChild(title);
  const paint = (hot: boolean): void => {
    const fill = hot ? accent : 0x12151c;
    const alpha = hot ? 0.22 : 0.14;
    bg.clear();
    bg.roundRect(0, 0, w, h, 8).fill({ color: fill, alpha: alpha });
    bg.stroke({ width: 1, color: accent, alpha: hot ? 0.8 : 0.5 });
    title.tint = hot ? accent : 0xffffff;
  };
  paint(false);
  container.on("pointerover", () => paint(true));
  container.on("pointerout", () => paint(false));
  container.on("pointerdown", () => opts.onClick());
  const destroy = (): void => {
    container.destroy({ children: true });
  };
  return { container, w, h, destroy };
}
