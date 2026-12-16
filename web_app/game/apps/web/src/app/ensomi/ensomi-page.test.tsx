// Task 13 — /ensomi page: star input range 1..10 (matching the import page's
// generate-star), the Star/Seed row wrapping on narrow viewports, and the
// codebase's .db-chamfer-sm button treatment on the generate button.
//
// WHY THESE ARE REAL TEETH: the star min/max are the actual `min`/`max` DOM
// attributes the browser enforces on the number input — the 2.0–6.0 band
// silently rejected star values the import page's 1.0–10.0 band accepts. The
// row's className is what the browser uses to wrap (`flex-wrap`); without it
// the two labels overflow a narrow viewport instead of stacking. The chamfer
// class is the shared visual contract every other page's buttons carry; this
// was the last rounded-[6px] button straggler. The download-.osz button only
// renders after a worker run, so it is covered by the class grep in the
// commit, not here (worker construction is out of a render test's reach).
//
// ENVIRONMENT: jsdom + mocked RouteShell/@ensomi/runtime — the Worker is only
// constructed on Generate click, so a render test never touches it.
// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import type { ReactNode } from "react";

vi.mock("@ensomi/runtime", () => ({
  decodeAudio: async () => ({
    pcm: { samples: new Float32Array(24_000), channels: 1 },
    sampleRate: 24_000,
  }),
}));
vi.mock("../../components/route-shell.js", () => ({
  RouteShell: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

import EnsomiPage from "./page.js";
import { render, cleanup, screen } from "@testing-library/react";

afterEach(() => {
  cleanup();
});

describe("Task 13: ensomi page", () => {
  it("star input accepts the 1..10 band (matches the import page's generate-star)", () => {
    render(<EnsomiPage />);
    const star = screen.getByTestId("ensomi-star") as HTMLInputElement;
    expect(star.min).toBe("1");
    expect(star.max).toBe("10");
  });

  it("Star/Seed row wraps on narrow viewports (flex-wrap)", () => {
    render(<EnsomiPage />);
    const starLabel = screen.getByText("Star");
    const row = starLabel.closest("div");
    expect(row, "the Star/Seed row div").toBeTruthy();
    expect(row!.className).toContain("flex-wrap");
  });

  it("generate button uses the shared .db-chamfer-sm treatment", () => {
    render(<EnsomiPage />);
    expect((screen.getByTestId("ensomi-generate-button") as HTMLElement).className).toContain("db-chamfer-sm");
  });
});
