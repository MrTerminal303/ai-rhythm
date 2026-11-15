// @vitest-environment jsdom
// W5 T17 — the RouteShell (F-06): ONE heading scale, vertical centering, ONE
// Back control, the living Background behind it. The contract under test:
//   1. exactly one h1, and it carries the shell's title,
//   2. exactly one Back control (present when backHref is set, absent otherwise),
//   3. the shell does NOT mount its own Background — T16's MenuBackground owns
//      the ONE field, and a second opaque layer would paint over it (I-1).

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RouteShell } from "./route-shell.js";

afterEach(() => cleanup());

describe("RouteShell — F-06", () => {
  it("renders exactly ONE h1 carrying the title", () => {
    render(
      <RouteShell title="Settings" backHref="/">
        <p>body</p>
      </RouteShell>,
    );
    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]!.textContent).toBe("Settings");
  });

  it("renders exactly one Back control pointing at backHref", () => {
    render(
      <RouteShell title="Import" backHref="/">
        <p>body</p>
      </RouteShell>,
    );
    const back = screen.getByRole("link", { name: "Back" });
    expect(back.getAttribute("href")).toBe("/");
    expect(screen.getAllByRole("link", { name: "Back" })).toHaveLength(1);
  });

  it("omits the Back control when no backHref is given (the landing route)", () => {
    render(
      <RouteShell title="duelbeat">
        <p>body</p>
      </RouteShell>,
    );
    expect(screen.queryByRole("link", { name: "Back" })).toBeNull();
  });

  it("keeps the children in the same landmark as the heading", () => {
    const { container } = render(
      <RouteShell title="Calibrate" backHref="/">
        <p>body</p>
      </RouteShell>,
    );
    const main = container.querySelector("main");
    expect(main).not.toBeNull();
    expect(main!.contains(screen.getByRole("heading", { level: 1 }))).toBe(true);
    expect(main!.contains(screen.getByText("body"))).toBe(true);
  });

  it("does NOT mount a second Background (T16's MenuBackground owns the ONE field)", () => {
    const { container } = render(
      <RouteShell title="Room" backHref="/">
        <p>body</p>
      </RouteShell>,
    );
    // I-1: the shell renders no [data-testid="background"] — a second opaque
    // .db-bg later in DOM order would cover the layout's field (and hide the
    // `art` tile the layout alone resolves).
    expect(container.querySelector('[data-testid="background"]')).toBeNull();
  });
});
