// Procedural sprite atlas for the Duelbeat Sci-Fi UI — ported from the reference
// prototype (docs/design/reference/DUELBEAT-PIXI-v8.17-MAIN-MENU.html). Every frame,
// icon and cover is drawn onto an offscreen <canvas> at startup and turned into a
// PIXI.Texture, so the app ships no CDN image deps (spec §R10: self-hosted only).
//
// Mirrors the prototype's bakeSpriteAtlas() / generateTrackCovers() /
// bakeLucideIcon() so the visual result is identical: chamfered nine-slice panels,
// beveled receptors, segmented energy bars, skill slots, lens-flare / spark VFX,
// procedural track covers and Lucide skill icons.
import { Texture } from "pixi.js";

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function texFrom(canvas: HTMLCanvasElement): Texture {
  return Texture.from(canvas);
}

export interface BakedCanvas {
  key: string;
  label: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface AtlasResult {
  textures: Record<string, Texture>;
  canvases: BakedCanvas[];
}

/** Bake the shared UI frames + VFX + Lucide skill icons. */
export function bakeSpriteAtlas(): AtlasResult {
  const textures: Record<string, Texture> = {};
  const canvases: BakedCanvas[] = [];

  const register = (key: string, label: string, sourceTag: string, canvas: HTMLCanvasElement): Texture => {
    const tex = texFrom(canvas);
    textures[key] = tex;
    canvases.push({ key, label, dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height });
    void sourceTag;
    return tex;
  };

  // 1. scifi_panel_chamfer — 128x128 9-slice chamfered HUD frame.
  {
    const c = makeCanvas(128, 128);
    const ctx = c.getContext("2d")!;
    const cut = 16;
    ctx.clearRect(0, 0, 128, 128);
    ctx.beginPath();
    ctx.moveTo(cut, 2);
    ctx.lineTo(128 - cut, 2);
    ctx.lineTo(126, cut);
    ctx.lineTo(126, 128 - cut);
    ctx.lineTo(128 - cut, 126);
    ctx.lineTo(cut, 126);
    ctx.lineTo(2, 128 - cut);
    ctx.lineTo(2, cut);
    ctx.closePath();
    ctx.fillStyle = "rgba(18, 21, 28, 0.94)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(232, 236, 242, 0.28)";
    ctx.stroke();
    const ic = 13;
    ctx.beginPath();
    ctx.moveTo(ic + 4, 6);
    ctx.lineTo(128 - ic - 4, 6);
    ctx.lineTo(122, ic + 4);
    ctx.lineTo(122, 128 - ic - 4);
    ctx.lineTo(128 - ic - 4, 122);
    ctx.lineTo(ic + 4, 122);
    ctx.lineTo(6, 128 - ic - 4);
    ctx.lineTo(6, ic + 4);
    ctx.closePath();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
    ctx.fillRect(22, 2, 14, 2);
    ctx.fillRect(92, 2, 14, 2);
    ctx.fillRect(22, 124, 14, 2);
    ctx.fillRect(92, 124, 14, 2);
    register("scifi_panel_chamfer", "scifi_panel_chamfer", "owned", c);
  }

  // 2. scifi_receptor — 128x64 beveled mechanical receptor.
  {
    const c = makeCanvas(128, 64);
    const ctx = c.getContext("2d")!;
    const cut = 10;
    ctx.beginPath();
    ctx.moveTo(cut, 3);
    ctx.lineTo(128 - cut, 3);
    ctx.lineTo(125, cut);
    ctx.lineTo(125, 64 - cut);
    ctx.lineTo(128 - cut, 61);
    ctx.lineTo(cut, 61);
    ctx.lineTo(3, 64 - cut);
    ctx.lineTo(3, cut);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 3, 0, 61);
    grad.addColorStop(0, "#FFFFFF");
    grad.addColorStop(0.5, "#C8D0DC");
    grad.addColorStop(1, "#8E97A4");
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#FFFFFF";
    ctx.stroke();
    ctx.fillStyle = "rgba(10, 12, 16, 0.72)";
    ctx.fillRect(14, 13, 100, 38);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(18, 30, 92, 4);
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillRect(8, 28, 3, 8);
    ctx.fillRect(117, 28, 3, 8);
    register("scifi_receptor", "scifi_receptor", "owned", c);
  }

  // 3. scifi_bar_frame — 64x340 segmented energy bar housing.
  {
    const c = makeCanvas(64, 340);
    const ctx = c.getContext("2d")!;
    const cut = 10;
    ctx.beginPath();
    ctx.moveTo(cut, 2);
    ctx.lineTo(64 - cut, 2);
    ctx.lineTo(62, cut);
    ctx.lineTo(62, 340 - cut);
    ctx.lineTo(64 - cut, 338);
    ctx.lineTo(cut, 338);
    ctx.lineTo(2, 340 - cut);
    ctx.lineTo(2, cut);
    ctx.closePath();
    ctx.fillStyle = "rgba(12, 15, 22, 0.92)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(232, 236, 242, 0.35)";
    ctx.stroke();
    for (let i = 1; i < 10; i++) {
      const y = Math.round((340 / 10) * i);
      ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
      ctx.fillRect(6, y - 1, 52, 2);
    }
    register("scifi_bar_frame", "scifi_bar_frame", "owned", c);
  }

  // 4. scifi_bar_fill — 48x324 segmented energy fill.
  {
    const c = makeCanvas(48, 324);
    const ctx = c.getContext("2d")!;
    const segCount = 10;
    const gap = 4;
    const segH = (324 - gap * (segCount - 1)) / segCount;
    for (let i = 0; i < segCount; i++) {
      const y = i * (segH + gap);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, y, 48, segH);
      ctx.fillStyle = "rgba(255, 255, 255, 0.6)";
      ctx.fillRect(0, y, 48, 3);
    }
    register("scifi_bar_fill", "scifi_bar_fill", "owned", c);
  }

  // 5. scifi_slot_frame & scifi_slot_border — 96x96 chamfered skill slot.
  {
    const cut = 14;
    const path = (ctx: CanvasRenderingContext2D) => {
      ctx.beginPath();
      ctx.moveTo(cut, 3);
      ctx.lineTo(96 - cut, 3);
      ctx.lineTo(93, cut);
      ctx.lineTo(93, 96 - cut);
      ctx.lineTo(96 - cut, 93);
      ctx.lineTo(cut, 93);
      ctx.lineTo(3, 96 - cut);
      ctx.lineTo(3, cut);
      ctx.closePath();
    };
    const cFrame = makeCanvas(96, 96);
    const cF = cFrame.getContext("2d")!;
    path(cF);
    cF.fillStyle = "rgba(18, 21, 28, 0.95)";
    cF.fill();
    register("scifi_slot_frame", "scifi_slot_frame", "owned", cFrame);

    const cBorder = makeCanvas(96, 96);
    const cB = cBorder.getContext("2d")!;
    path(cB);
    cB.lineWidth = 2.5;
    cB.strokeStyle = "#FFFFFF";
    cB.stroke();
    cB.fillStyle = "#FFFFFF";
    cB.fillRect(36, 1, 24, 3);
    cB.fillRect(36, 92, 24, 3);
    register("scifi_slot_border", "scifi_slot_border", "owned", cBorder);
  }

  // 6. oga_light_cookie — 128x128 neutral radial light mask.
  {
    const c = makeCanvas(128, 128);
    const ctx = c.getContext("2d")!;
    const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0, "rgba(255, 255, 255, 1.0)");
    grad.addColorStop(0.28, "rgba(255, 255, 255, 0.65)");
    grad.addColorStop(0.65, "rgba(255, 255, 255, 0.16)");
    grad.addColorStop(1, "rgba(255, 255, 255, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    register("oga_light_cookie", "oga_light_cookie", "owned", c);
  }

  // 7. oga_hit_flare — 256x64 directional anamorphic hit flare.
  {
    const c = makeCanvas(256, 64);
    const ctx = c.getContext("2d")!;
    const hGrad = ctx.createLinearGradient(0, 32, 256, 32);
    hGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
    hGrad.addColorStop(0.25, "rgba(255, 255, 255, 0.35)");
    hGrad.addColorStop(0.5, "rgba(255, 255, 255, 1.0)");
    hGrad.addColorStop(0.75, "rgba(255, 255, 255, 0.35)");
    hGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.save();
    ctx.translate(128, 32);
    ctx.scale(1, 0.18);
    const rGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, 124);
    rGrad.addColorStop(0, "rgba(255, 255, 255, 1)");
    rGrad.addColorStop(0.4, "rgba(255, 255, 255, 0.5)");
    rGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = rGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 124, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = hGrad;
    ctx.fillRect(8, 30, 240, 4);
    register("oga_hit_flare", "oga_hit_flare", "owned", c);
  }

  // 8. kenney_spark_03 — 64x64 crisp 4-point spark.
  {
    const c = makeCanvas(64, 64);
    const ctx = c.getContext("2d")!;
    ctx.translate(32, 32);
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.moveTo(0, -30);
    ctx.quadraticCurveTo(3, -3, 30, 0);
    ctx.quadraticCurveTo(3, 3, 0, 30);
    ctx.quadraticCurveTo(-3, 3, -30, 0);
    ctx.quadraticCurveTo(-3, -3, 0, -30);
    ctx.closePath();
    ctx.fill();
    register("kenney_spark_03", "kenney_spark_03", "owned", c);
  }

  // 9. kenney_light_mask_ring — 128x128 ring pulse.
  {
    const c = makeCanvas(128, 128);
    const ctx = c.getContext("2d")!;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(64, 64, 54, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(64, 64, 46, 0, Math.PI * 2);
    ctx.stroke();
    register("kenney_light_mask_ring", "kenney_light_mask_ring", "owned", c);
  }

  // 10. oga_grid_bg — 128x128 subtle acoustic background grid.
  {
    const c = makeCanvas(128, 128);
    const ctx = c.getContext("2d")!;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 128; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i + 0.5, 0);
      ctx.lineTo(i + 0.5, 128);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i + 0.5);
      ctx.lineTo(128, i + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.65)";
    ctx.strokeRect(0.5, 0.5, 127, 127);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(63, 60, 2, 8);
    ctx.fillRect(60, 63, 8, 2);
    register("oga_grid_bg", "oga_grid_bg", "owned", c);
  }

  // 11. Lucide skill icons (48x48 white strokes).
  const bakeLucide = (name: string, draw: (ctx: CanvasRenderingContext2D) => void): void => {
    const c = makeCanvas(48, 48);
    const ctx = c.getContext("2d")!;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    draw(ctx);
    register(name, `Lucide: ${name}`, "Lucide ISC", c);
  };

  bakeLucide("flip-horizontal-2", (ctx) => {
    ctx.beginPath();
    ctx.moveTo(24, 6);
    ctx.lineTo(24, 12);
    ctx.moveTo(24, 21);
    ctx.lineTo(24, 27);
    ctx.moveTo(24, 36);
    ctx.lineTo(24, 42);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(16, 14);
    ctx.lineTo(6, 24);
    ctx.lineTo(16, 34);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(32, 14);
    ctx.lineTo(42, 24);
    ctx.lineTo(32, 34);
    ctx.closePath();
    ctx.stroke();
  });

  bakeLucide("droplets", (ctx) => {
    ctx.beginPath();
    ctx.moveTo(16, 8);
    ctx.bezierCurveTo(16, 8, 8, 18, 8, 24);
    ctx.arc(16, 24, 8, Math.PI, 0, true);
    ctx.bezierCurveTo(24, 18, 16, 8, 16, 8);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(33, 18);
    ctx.bezierCurveTo(33, 18, 27, 26, 27, 31);
    ctx.arc(33, 31, 6, Math.PI, 0, true);
    ctx.bezierCurveTo(39, 26, 33, 18, 33, 18);
    ctx.stroke();
  });

  bakeLucide("shield", (ctx) => {
    ctx.beginPath();
    ctx.moveTo(24, 6);
    ctx.lineTo(38, 12);
    ctx.lineTo(38, 23);
    ctx.bezierCurveTo(38, 33, 31, 39, 24, 42);
    ctx.bezierCurveTo(17, 39, 10, 33, 10, 23);
    ctx.lineTo(10, 12);
    ctx.closePath();
    ctx.stroke();
  });

  bakeLucide("sparkles", (ctx) => {
    ctx.beginPath();
    ctx.moveTo(21, 7);
    ctx.quadraticCurveTo(21, 21, 35, 21);
    ctx.quadraticCurveTo(21, 21, 21, 35);
    ctx.quadraticCurveTo(21, 21, 7, 21);
    ctx.quadraticCurveTo(21, 21, 21, 7);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(36, 6);
    ctx.lineTo(36, 14);
    ctx.moveTo(32, 10);
    ctx.lineTo(40, 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(36, 36, 2.2, 0, Math.PI * 2);
    ctx.stroke();
  });

  // T57 — 8 new V1.1 skill icons (Lucide, D60). Each is a 48x48 white-stroke
  // vector, baked via the same `bakeLucide` helper used for the 4 V1 icons.
  // All 8 are distinct from the existing 4 (flip-horizontal-2, droplets,
  // shield, sparkles).

  bakeLucide("move-horizontal", (ctx) => {
    // Two arrows pointing left/right, separated by a vertical bar.
    ctx.beginPath();
    ctx.moveTo(6, 18);
    ctx.lineTo(24, 18);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 18);
    ctx.lineTo(16, 12);
    ctx.moveTo(24, 18);
    ctx.lineTo(16, 24);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(42, 30);
    ctx.lineTo(24, 30);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 30);
    ctx.lineTo(32, 24);
    ctx.moveTo(24, 30);
    ctx.lineTo(32, 36);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 12);
    ctx.lineTo(24, 36);
    ctx.stroke();
  });

  bakeLucide("cloud", (ctx) => {
    // Simple cloud outline.
    ctx.beginPath();
    ctx.arc(18, 28, 8, Math.PI, 0, false);
    ctx.bezierCurveTo(26, 20, 36, 20, 40, 28);
    ctx.arc(36, 28, 6, 0, Math.PI, false);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(10, 34);
    ctx.lineTo(40, 34);
    ctx.stroke();
  });

  bakeLucide("contrast", (ctx) => {
    // Half-filled circle (contrast symbol).
    ctx.beginPath();
    ctx.arc(24, 24, 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 8);
    ctx.arc(24, 24, 16, -Math.PI / 2, Math.PI / 2, false);
    ctx.closePath();
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
  });

  bakeLucide("eye-off", (ctx) => {
    // Eye with a diagonal slash.
    ctx.beginPath();
    ctx.moveTo(8, 24);
    ctx.bezierCurveTo(14, 14, 34, 14, 40, 24);
    ctx.bezierCurveTo(34, 34, 14, 34, 8, 24);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(24, 24, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(8, 8);
    ctx.lineTo(40, 40);
    ctx.stroke();
  });

  bakeLucide("gauge", (ctx) => {
    // Speedometer arc + needle.
    ctx.beginPath();
    ctx.arc(24, 28, 14, Math.PI, 0, false);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 28);
    ctx.lineTo(34, 18);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(24, 28, 2, 0, Math.PI * 2);
    ctx.stroke();
  });

  bakeLucide("trophy", (ctx) => {
    // Trophy cup outline.
    ctx.beginPath();
    ctx.moveTo(14, 12);
    ctx.lineTo(34, 12);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(24, 20, 8, 0, Math.PI * 2, false);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(14, 16);
    ctx.lineTo(8, 24);
    ctx.lineTo(14, 28);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(34, 16);
    ctx.lineTo(40, 24);
    ctx.lineTo(34, 28);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(20, 36);
    ctx.lineTo(28, 36);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 28);
    ctx.lineTo(24, 36);
    ctx.stroke();
  });

  bakeLucide("maximize", (ctx) => {
    // Four corner arrows pointing outward.
    ctx.beginPath();
    ctx.moveTo(14, 10);
    ctx.lineTo(10, 10);
    ctx.lineTo(10, 14);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(38, 10);
    ctx.lineTo(42, 10);
    ctx.lineTo(42, 14);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(14, 38);
    ctx.lineTo(10, 38);
    ctx.lineTo(10, 34);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(38, 38);
    ctx.lineTo(42, 38);
    ctx.lineTo(42, 34);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(10, 10);
    ctx.lineTo(20, 20);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(42, 10);
    ctx.lineTo(32, 20);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(10, 38);
    ctx.lineTo(20, 28);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(42, 38);
    ctx.lineTo(32, 28);
    ctx.stroke();
  });

  bakeLucide("app-window", (ctx) => {
    // Two overlapping rectangles (window / popup collide symbol).
    ctx.beginPath();
    ctx.rect(8, 8, 24, 24);
    ctx.stroke();
    ctx.beginPath();
    ctx.rect(16, 16, 24, 24);
    ctx.stroke();
    // Small title bar dots on the top window
    ctx.beginPath();
    ctx.arc(12, 12, 1.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(16, 12, 1.2, 0, Math.PI * 2);
    ctx.stroke();
  });

  // 12. amber_chevron — 48x48 hazard glyph.
  {
    const c = makeCanvas(48, 48);
    const ctx = c.getContext("2d")!;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(10, 14);
    ctx.lineTo(24, 26);
    ctx.lineTo(38, 14);
    ctx.moveTo(10, 26);
    ctx.lineTo(24, 38);
    ctx.lineTo(38, 26);
    ctx.stroke();
    register("amber_chevron", "amber_chevron", "owned", c);
  }

  return { textures, canvases };
}

export interface TrackMeta {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  durationStr: string;
  difficulty: number;
  accentHex: string;
}

/** Procedural cover art per track — deterministic geometric instrument art keyed to
 * the track's accent color. Mirrors the prototype's generateTrackCovers(). 280x280. */
export function generateTrackCovers(tracks: readonly TrackMeta[]): Record<string, Texture> {
  const covers: Record<string, Texture> = {};
  tracks.forEach((track, idx) => {
    const c = makeCanvas(280, 280);
    const ctx = c.getContext("2d")!;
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
    ctx.save();
    ctx.translate(140, 132);
    ctx.strokeStyle = track.accentHex;
    ctx.fillStyle = track.accentHex;
    if (idx % 3 === 0) {
      for (let r = 26; r <= 96; r += 18) {
        ctx.globalAlpha = 0.25 + (1 - r / 110) * 0.65;
        ctx.lineWidth = r === 62 ? 3.5 : 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, r, -Math.PI * 0.75 + idx * 0.4, Math.PI * 0.85);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(0, 0, 10, 0, Math.PI * 2);
      ctx.fill();
    } else if (idx % 3 === 1) {
      for (let s = 28; s <= 98; s += 22) {
        ctx.globalAlpha = 0.22 + (1 - s / 110) * 0.65;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.lineTo(s, 0);
        ctx.lineTo(0, s);
        ctx.lineTo(-s, 0);
        ctx.closePath();
        ctx.stroke();
      }
      ctx.globalAlpha = 0.85;
      ctx.fillRect(-42, -2, 84, 4);
    } else {
      const bars = 13;
      for (let b = 0; b < bars; b++) {
        const bx = (b - (bars - 1) / 2) * 14;
        const bh = 24 + Math.abs(Math.sin((b + idx) * 0.85)) * 84;
        ctx.globalAlpha = 0.35 + (bh / 110) * 0.65;
        ctx.fillRect(bx - 4, -bh / 2, 8, bh);
      }
    }
    ctx.restore();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, 278, 278);
    ctx.fillStyle = track.accentHex;
    ctx.fillRect(16, 246, 44, 4);
    ctx.font = '700 13px "IBM Plex Mono", monospace';
    ctx.fillStyle = "#E8ECF2";
    ctx.fillText(`DB-0${idx + 1} // ${track.bpm} BPM`, 16, 236);
    covers[track.id] = texFrom(c);
  });
  return covers;
}
