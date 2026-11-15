// @vitest-environment jsdom
// W5 T16 — the menù background (spec §3.2, D42): the shared ambient field
// behind every menu screen. The contract under test:
//   1. aria-hidden + pointer-events:none (a decoration, never a control),
//   2. §8.5 static-equivalent: motion:false renders the SAME obstruction as
//      motion:true at t=0 (same opacities, no oscillation),
//   3. the song-aware `art` variant resolves the BUNDLED pool's CC0 backdrop
//      and honours `dim`,
//   4. prefers-reduced-motion maps to the same static-equivalent field
//      WITHOUT removing the grid/gradients.
//
// No jest-dom in this workspace: assertions read the DOM directly (same
// discipline as the sibling component tests). jsdom does not apply external
// stylesheets or resolve `calc()`/`var()`, so the visual contract (the 4%
// grid, the ≤ 8% gradients, the 48 s drift) is pinned by the COMPONENT's own
// attribute/class surface: `db-bg--motion` is the only thing motion adds,
// and `--bg-dim` is the token that owns the opacity arithmetic (the CSS
// layer is the visual gate; T17's token audit + Playwright is the measured
// WCAG gate).

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Background, BACKDROP_BY_SONG_KEY } from "./background.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The obstruction set a <Background> renders: the layer nodes that are
 * present, each with its tint token + its dim/veil opacity surface.
 *
 * `opacity` reads the layer's inline or CSS-declared value. jsdom returns
 * the raw declared `calc()` string for a rule-declared value and the resolved
 * value for an inline `--bg-dim`. For the §8.5 comparison what matters is
 * that the OPACITY EXPRESSION is identical between motion on and off — the
 * CSS layer guarantees that (only the drift token changes), and the
 * comparison asserts the node-level contract. */
interface Layer {
  layer: string;
  tint: string;
  /** The opacity expression: a `calc()` string (CSS-declared) or a number
   *  (the art veil's inline value, resolved by the component). */
  opacityExpr: string | number;
}

function obstruction(root: HTMLElement): Layer[] {
  const out: Layer[] = [];
  for (const n of Array.from(root.querySelectorAll<HTMLElement>("[data-background-layer]"))) {
    out.push({
      layer: n.dataset.backgroundLayer!,
      tint: n.dataset.backgroundTint ?? "",
      // jsdom returns "" for an unapplied stylesheet; the layer's own
      // inline value is the art veil's opacity surface.
      opacityExpr: n.style.opacity || getComputedStyle(n).opacity,
    });
  }
  return out.sort((a, b) => a.layer.localeCompare(b.layer));
}

/** The component's dim token as it reaches the stylesheet. */
function dimToken(el: Element): number {
  const style = el.getAttribute("style") ?? "";
  const m = style.match(/--bg-dim:\s*([^;]+)/i);
  return m ? Number(m[1]) : NaN;
}

/** jsdom has no matchMedia — stub the reduce verdict the component reads. */
function matchMediaMock(reduce: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduce && query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

describe("Background — decoration contract", () => {
  it("is aria-hidden and non-interactive", () => {
    const { getByTestId } = render(<Background style="grid" dim={50} motion />);
    const el = getByTestId("background");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    // pointer-events:none is published inline (the decoration contract, not a
    // styling detail) so it holds even where the stylesheet is not applied.
    expect(getComputedStyle(el).pointerEvents).toBe("none");
  });
});

describe("Background — §8.5 static-equivalent (motion on/off)", () => {
  it("motion=false renders the SAME obstruction as motion=true at t=0", () => {
    const live = render(<Background style="grid" dim={50} motion />);
    const liveRoot = live.container.querySelector<HTMLElement>('[data-testid="background"]')!;
    const liveObstruction = obstruction(liveRoot);
    live.unmount();

    const still = render(<Background style="grid" dim={50} motion={false} />);
    const root = still.container.querySelector<HTMLElement>('[data-testid="background"]')!;
    const stillObstruction = obstruction(root);

    // The obstruction set (the layers present + their tints + their opacity
    // expressions) is IDENTICAL.
    expect(stillObstruction).toEqual(liveObstruction);
    // The only surface that differs is the drift gate — the motion class.
    expect(liveRoot.classList.contains("db-bg--motion")).toBe(true);
    expect(root.classList.contains("db-bg--motion")).toBe(false);
    // The dim token is the same value on both.
    expect(dimToken(root)).toBe(0.5);
  });

  it("prefers-reduced-motion maps to the static-equivalent field and keeps the grid + gradients", () => {
    matchMediaMock(true);
    const live = render(<Background style="grid" dim={50} motion />);
    const liveRoot = live.container.querySelector<HTMLElement>('[data-testid="background"]')!;
    // The browser's reduce-motion preference suppresses the drift gate…
    expect(liveRoot.classList.contains("db-bg--motion")).toBe(false);
    // …but the obstruction set is the t=0 field, not an empty one:
    const present = obstruction(liveRoot).map((l) => l.layer);
    expect(present).toContain("grid");
    for (const g of ["cyan", "magenta", "energy"]) expect(present).toContain(g);
  });
});

describe("Background — style + dim", () => {
  it("solid draws no grid and no gradients", () => {
    const { container } = render(<Background style="solid" dim={50} motion={false} />);
    const root = container.querySelector<HTMLElement>('[data-testid="background"]')!;
    expect(obstruction(root).map((l) => l.layer)).toEqual([]);
  });

  it("art dims the backdrop: dim=100 hides the tile, dim=0 exposes it", () => {
    const a = render(<Background style="art" dim={100} motion={false} songKey="file:w4-short" />);
    expect(dimToken(a.container.querySelector<HTMLElement>('[data-testid="background"]')!)).toBe(1); // veil fully opaque
    a.unmount();
    const b = render(<Background style="art" dim={0} motion={false} songKey="file:w4-short" />);
    expect(dimToken(b.container.querySelector<HTMLElement>('[data-testid="background"]')!)).toBe(0); // veil clear
  });

  it("an unknown song key falls back to the plain field (never a user upload)", () => {
    const { container } = render(<Background style="art" dim={50} motion={false} songKey="user:upload" />);
    const root = container.querySelector<HTMLElement>('[data-testid="background"]')!;
    // `user:upload` is NOT in BACKDROP_BY_SONG_KEY → no art tile, just the field.
    expect(root.dataset.backgroundStyle).toBe("art");
    expect(root.querySelector('[data-background-layer="art"]')).toBeNull();
    expect(root.querySelector('[data-background-layer="grid"]')).not.toBeNull();
  });
});

describe("Background — §6.1 palette (the token contract)", () => {
  it("gradients carry the §6.1 palette (cyan / magenta / energy)", () => {
    const { container } = render(<Background style="grid" dim={50} motion={false} />);
    const tints = obstruction(container.querySelector<HTMLElement>('[data-testid="background"]')!).map((l) => l.tint);
    expect(tints).toEqual(expect.arrayContaining(["grid", "var(--you)", "var(--opp)", "var(--energy)"]));
  });
});

describe("Background — the song-aware backdrop source", () => {
  it("maps the bundled pool's song keys onto the CC0 backdrop tile (never a user upload)", () => {
    expect(Object.keys(BACKDROP_BY_SONG_KEY).sort()).toEqual(["file:w1-fixture", "file:w4-short"]);
    for (const src of Object.values(BACKDROP_BY_SONG_KEY)) {
      expect(src).toMatch(/^\/atlas\//);
    }
  });
});
