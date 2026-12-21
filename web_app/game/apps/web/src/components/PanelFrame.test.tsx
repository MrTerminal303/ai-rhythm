// @vitest-environment jsdom
// T36 — PanelFrame: chamfered panel frame primitive for Track 2/3 screens
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PanelFrame from "./PanelFrame.js";

afterEach(() => cleanup());

describe("PanelFrame — T36 UI1 DOM design system", () => {
  it("renders children inside a section", () => {
    render(
      <PanelFrame>
        Panel content
      </PanelFrame>,
    );
    const section = screen.getByText("Panel content").closest("section");
    expect(section).not.toBeNull();
  });

  it("applies the chamfered panel classes (db-hud-panel db-chamfer)", () => {
    render(
      <PanelFrame>
        Panel content
      </PanelFrame>,
    );
    const frame = screen.getByText("Panel content").closest("section")!;
    expect(frame.classList.contains("db-hud-panel")).toBe(true);
    expect(frame.classList.contains("db-chamfer")).toBe(true);
  });

  it("carries data-testid for Playwright targeting", () => {
    render(<PanelFrame data-testid="panel-frame-editor">Panel content</PanelFrame>);
    const frame = screen.getByTestId("panel-frame-editor");
    expect(frame).not.toBeNull();
  });

  it("applies custom aria-label when provided", () => {
    render(<PanelFrame aria-label="Editor panel">Panel content</PanelFrame>);
    const frame = screen.getByText("Panel content").closest("section")!;
    expect(frame.getAttribute("aria-label")).toBe("Editor panel");
  });
});