import {
  Application,
  Assets,
  BitmapText,
  Container,
  Graphics,
  Texture,
} from "pixi.js";
import type { GameSnapshot } from "../engine/types.js";

const FONT_FAMILY = "IBM Plex Mono";

export interface HudParams {
  /** The current game snapshot from the engine. */
  snapshot: GameSnapshot | null;
  /** Whether the header (score/accuracy/combo) should be suppressed (duel mode). */
  suppressHeader?: boolean;
  /** Callback called when the HUD state updates (for performance measurement). */
  onUpdate?: () => void;
}

/**
 * HUD rendered with PixiJS BitmapText only.
 * Replaces the React HTML HUD. All text uses BitmapText with a shared MSDF font atlas
 * so per-frame updates are cheap (quad reposition only, no canvas re-draw).
 *
 * Note: BitmapFont.install() must be called once at app init (in the renderer) before
 * creating any HudPixi instance. See renderer-pixi.ts for the initialization pattern.
 */
export class HudPixi extends Container {
  private snapshot: GameSnapshot | null;
  private suppressHeader: boolean;
  private onUpdate: (() => void) | undefined;

  // -- Top bar elements --
  // All children are assigned by the _init*() helpers invoked at the end of the
  // constructor; TS cannot see through the helper calls, hence the ! assertions.
  private oppLabel!: BitmapText;
  private youLabel!: BitmapText;
  private shareBarBg!: Graphics;
  private shareBarFillMagenta!: Graphics;
  private shareBarFillCyan!: Graphics;
  private shareBarMarker!: Graphics;
  private comboText!: BitmapText;
  private accuracyText!: BitmapText;
  private energyText!: BitmapText;
  private energyBarBg!: Graphics;
  private energyBarFill!: Graphics;

  // -- Cost ticks under skill dock --
  private costTicks: Map<string, Graphics> = new Map();

  constructor({
    snapshot,
    suppressHeader = false,
    onUpdate,
  }: HudParams) {
    super();
    this.snapshot = snapshot;
    this.suppressHeader = suppressHeader;
    this.onUpdate = onUpdate;

    // Initialize all children (BitmapFont.install must have been called already by the renderer)
    this._initTopBar();
    this._initShareBar();
    this._initEnergyBar();
    this._initCostTicks();
    this._initComboAccuracy();

    // Do NOT call _relayout() here — the real canvas size and font metrics
    // are only available after the app has mounted and the renderer has initialized.
    // Layout will be finalized by the renderer when it first calls _relayout() with
    // the actual viewport dimensions.
  }

  /** Initialize the top bar: "Opp" left / "You" right, with share bar below. */
  private _initTopBar(): void {
    // "Opp" label (left)
    this.oppLabel = new BitmapText({
      text: "OPP",
      style: { fontFamily: FONT_FAMILY, fontSize: 18, fill: 0xff5c93 }, // magenta for opponent
    });
    this.oppLabel.anchor.set(0, 0.5);
    this.addChild(this.oppLabel);

    // "You" label (right)
    this.youLabel = new BitmapText({
      text: "YOU",
      style: { fontFamily: FONT_FAMILY, fontSize: 18, fill: 0x5ce1e6 }, // cyan for player
    });
    this.youLabel.anchor.set(1, 0.5);
    this.addChild(this.youLabel);
  }

  /** Initialize the share bar: two fills (magenta from left, cyan from right) + marker. */
  private _initShareBar(): void {
    this.shareBarBg = new Graphics();
    this.shareBarBg.rect(0, 0, 200, 20).fill({ color: 0x1a1a2e });
    this.addChild(this.shareBarBg);

    // Magenta fill growing from left
    this.shareBarFillMagenta = new Graphics();
    this.shareBarFillMagenta.rect(0, 0, 0, 20).fill({ color: 0xff5c93 });
    this.addChild(this.shareBarFillMagenta);

    // Cyan fill growing from right
    this.shareBarFillCyan = new Graphics();
    this.shareBarFillCyan.rect(0, 0, 0, 20).fill({ color: 0x5ce1e6 });
    this.addChild(this.shareBarFillCyan);

    // Marker following the ratio
    this.shareBarMarker = new Graphics();
    this.shareBarMarker.rect(0, 0, 8, 20).fill({ color: 0xffffff });
    this.addChild(this.shareBarMarker);
  }

  /** Initialize the segmented Sci-Fi energy bar. */
  private _initEnergyBar(): void {
    this.energyBarBg = new Graphics();
    this.energyBarBg.rect(0, 0, 200, 20).fill({ color: 0x1a1a2e });
    this.addChild(this.energyBarBg);

    this.energyBarFill = new Graphics();
    this.energyBarFill.rect(0, 0, 0, 20).fill({ color: 0x9b8cff });
    this.addChild(this.energyBarFill);

    // Energy percentage text
    this.energyText = new BitmapText({
      text: "0%",
      style: { fontFamily: FONT_FAMILY, fontSize: 14, fill: 0xffffff },
    });
    this.energyText.anchor.set(0.5, 0.5);
    this.addChild(this.energyText);
  }

  /** Initialize cost ticks under the skill dock.
   *  y = 840 - cost/100·720
   *  Flip 45 → y 516
   *  Blur 35 → 588
   *  Shield 30 → 624
   *  Cleanse 25 → 660
   */
  private _initCostTicks(): void {
    // Four V1 skills with their costs
    const skillCosts: [string, number][] = [
      ["flip", 45],
      ["blur", 35],
      ["shield", 30],
      ["cleanse", 25],
    ];

    for (const [skillName, cost] of skillCosts) {
      const y = 840 - (cost / 100) * 720;
      const tick = new Graphics();
      tick.rect(0, 0, 4, 8).fill({ color: 0xffffff, alpha: 0.6 });
      tick.x = 0; // will be positioned per-skill
      tick.y = y;
      this.addChild(tick);
      this.costTicks.set(skillName, tick);
    }
  }

  /** Initialize combo/accuracy text (the D11 HUD fields) — Item 7:
   *  comboText/accuracyText were declared with `!` but never instantiated in
   *  any `_init*` helper, leaving them `undefined` at construction time.
   *  The solo-mode `visible = false` is set by the renderer after init. */
  private _initComboAccuracy(): void {
    this.comboText = new BitmapText({
      text: "COMBO 0",
      style: { fontFamily: FONT_FAMILY, fontSize: 14, fill: 0xffffff },
    });
    this.comboText.anchor.set(0, 0.5);
    this.addChild(this.comboText);

    this.accuracyText = new BitmapText({
      text: "0.00%",
      style: { fontFamily: FONT_FAMILY, fontSize: 14, fill: 0xaaaaaa },
    });
    this.accuracyText.anchor.set(1, 0.5);
    this.addChild(this.accuracyText);
  }

  /** Reposition all children based on viewport size.
   *  Item 7 — the `relayout(width, height)` signature: the caller supplies the
   *  actual canvas dimensions; the no-arg form is a no-op fallback that keeps
   *  the defaults (1280×720). */
  relayout(width: number, height: number): void {
    this._relayout(width, height);
  }

  /** Reposition all children based on viewport size. */
  private _relayout(width = 1280, height = 720): void {

    // Top bar: "Opp" left, "You" right, spaced
    // Use fixed positions; width-dependent positioning is handled by the caller
    // when the real canvas size is known (in the renderer).
    const topY = 20;
    this.oppLabel.x = 40;
    this.oppLabel.y = topY;

    // youLabel.x computed with a safe default when width is unknown
    this.youLabel.x = width - 40;
    this.youLabel.y = topY;

    // Share bar below the labels, centered at fixed x offset
    const shareBarY = topY + 36;
    this.shareBarBg.x = (width - 200) / 2;
    this.shareBarBg.y = shareBarY;
    // Fill widths and marker x will be updated per-render when ratio is known
    this.shareBarFillMagenta.x = (width - 200) / 2;
    this.shareBarFillMagenta.y = shareBarY;
    this.shareBarFillCyan.x = (width - 200) / 2 + 200;
    this.shareBarFillCyan.y = shareBarY;
    this.shareBarMarker.x = (width - 200) / 2 + 200;
    this.shareBarMarker.y = shareBarY;

    // Energy bar below share bar
    const energyY = shareBarY + 36;
    this.energyBarBg.x = (width - 200) / 2;
    this.energyBarBg.y = energyY;
    this.energyBarFill.x = (width - 200) / 2;
    this.energyBarFill.y = energyY;
    // energyText positioned at center of energy bar area
    this.energyText.x = (width - 200) / 2 + 100;
    this.energyText.y = energyY + 8;

    // Cost ticks under skill dock (y = 840 - cost/100·720)
    // These are positioned at the bottom of the HUD area
    // x positions use fixed spacing; y computed from cost formula
    const costTickYBase = height - 100;
    let i = 0;
    for (const [skillName, tick] of this.costTicks.entries()) {
      const cost = this._getSkillCost(skillName);
      const y = costTickYBase - (cost / 100) * 720;
      tick.y = y;
      // Space them horizontally with fixed offsets
      tick.x = 80 + i * 80;
      i++;
    }

    // Update text content (this may fail in test env without real font, guard with optional chaining)
    this._updateTexts();
  }

  /** Get the cost for a skill name. */
  private _getSkillCost(skillName: string): number {
    const costs: Record<string, number> = {
      flip: 45,
      blur: 35,
      shield: 30,
      cleanse: 25,
    };
    return costs[skillName] ?? 0;
  }

  /** Update text content from the current snapshot. */
  private _updateTexts(): void {
    if (!this.snapshot) {
      if (this.comboText) this.comboText.text = "COMBO 0";
      if (this.accuracyText) this.accuracyText.text = "0.00%";
      if (this.energyText) this.energyText.text = "0%";
      return;
    }

    // Combo
    if (this.comboText) this.comboText.text = `COMBO ${this.snapshot.combo}`;

    // Accuracy
    if (this.accuracyText) {
      const accuracy = this.snapshot.accuracy * 100;
      this.accuracyText.text = `${accuracy.toFixed(2)}%`;
    }

    // Energy
    if (this.energyText) {
      const energy = (this.snapshot.energy ?? 0) * 100;
      this.energyText.text = `${energy.toFixed(0)}%`;
    }
  }

  /** Update the HUD with a new snapshot. */
  update(snapshot: GameSnapshot): void {
    this.snapshot = snapshot;
    this._relayout();
    this.onUpdate?.();
  }

  /** Update share bar fills based on the share ratio (0.0 to 1.0). */
  updateShareBar(ratio: number): void {
    // Clamp ratio
    const r = Math.max(0, Math.min(1, ratio));

    // Magenta grows from left: fill width = ratio * 200
    this.shareBarFillMagenta.clear();
    this.shareBarFillMagenta.rect(0, 0, 200 * r, 20).fill({ color: 0xff5c93 });

    // Cyan grows from right: fill width = (1-ratio) * 200
    this.shareBarFillCyan.clear();
    // The cyan fill starts at the RIGHT edge of the share bar and grows LEFT
    // as (1-ratio) widens — the fill's x is the bar's left edge offset by
    // (200 * ratio), so it sits flush against the magenta fill's right edge.
    this.shareBarFillCyan.rect(200 * r, 0, 200 * (1 - r), 20).fill({ color: 0x5ce1e6 });

    // Marker follows the ratio position
    this.shareBarMarker.x = 200 * r - this.shareBarMarker.width / 2;
  }

  /** Update the energy bar fill and text. */
  updateEnergy(fill: number): void {
    // alpha = 0.55 + 0.45·fill (brightens as it charges, R4)
    const alpha = 0.55 + 0.45 * fill;
    this.energyBarFill.clear();
    this.energyBarFill.rect(0, 0, 200 * fill, 20).fill({ color: 0x9b8cff, alpha });
    this.energyText.text = `${(fill * 100).toFixed(0)}%`;
  }

  /** Position cost ticks under the skill dock. */
  positionCostTicks(skillNames: string[], viewportWidth: number, viewportHeight: number): void {
    this._relayout();
    // Recalculate cost tick positions based on viewport
    const costTickYBase = viewportHeight - 100;
    let i = 0;
    for (const [skillName, tick] of this.costTicks.entries()) {
      const cost = this._getSkillCost(skillName);
      const y = costTickYBase - (cost / 100) * 720;
      tick.y = y;
      tick.x = 80 + i * 80;
      i++;
    }
  }
}