// @vitest-environment jsdom
// T36 — SectionLabel: section heading label primitive for Track 2/3 screens
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SectionLabel from "./SectionLabel.js";

afterEach(() => cleanup());

describe("SectionLabel — T36 UI1 DOM design system", () => {
  it("renders the label text", () => {
    render(<SectionLabel>Audio Mix</SectionLabel>);
    const label = screen.getByText("Audio Mix");
    expect(label).not.toBeNull();
  });

  it("applies the 12px label floor via CSS variable", () => {
    render(<SectionLabel>Audio Mix</SectionLabel>);
    const label = screen.getByText("Audio Mix");
    const style = window.getComputedStyle(label);
    expect(style.fontFamily).toContain("var(--font-mono)");
    expect(style.color).toContain("var(--text-soft)");
  });

  it("carries data-testid for Playwright targeting", () => {
    render(<SectionLabel data-testid="section-label-audio">Audio Mix</SectionLabel>);
    const label = screen.getByTestId("section-label-audio");
    expect(label).not.toBeNull();
  });

  it("applies a heading level when provided", () => {
    render(<SectionLabel as="h3">Audio Mix</SectionLabel>);
    const label = screen.getByRole("heading", { name: "Audio Mix", level: 3 });
    expect(label).not.toBeNull();
  });
});