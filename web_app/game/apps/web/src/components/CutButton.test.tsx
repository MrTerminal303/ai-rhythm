// @vitest-environment jsdom
// T36 — CutButton: chamfered button with focus ring visible over clip
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import CutButton from "./CutButton.js";

afterEach(() => cleanup());

describe("CutButton — T36 UI1 DOM design system", () => {
  it("renders the button with children", () => {
    render(<CutButton>Click me</CutButton>);
    const button = screen.getByRole("button", { name: /Click me/ });
    expect(button).not.toBeNull();
  });

  it("applies the chamfered clip class (db-chamfer-sm)", () => {
    render(<CutButton>Click me</CutButton>);
    const button = screen.getByRole("button", { name: /Click me/ });
    expect(button.classList).toContain("db-chamfer-sm");
  });

  it("carries data-testid for Playwright targeting", () => {
    render(<CutButton data-testid="cut-button-primary" aria-label="primary">Click me</CutButton>);
    const button = screen.getByTestId("cut-button-primary");
    expect(button).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe("primary");
  });

  it("shows disabled state via attribute when disabled", () => {
    render(<CutButton disabled>Click me</CutButton>);
    const button = screen.getByRole("button", { name: /Click me/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("applies type attribute defaulting to button", () => {
    render(<CutButton>Click me</CutButton>);
    const button = screen.getByRole("button", { name: /Click me/ });
    expect(button.getAttribute("type")).toBe("button");
  });

  it("uses Space Grotesk font family via CSS variable and 16px controls floor", () => {
    render(<CutButton>Click me</CutButton>);
    const button = screen.getByRole("button", { name: /Click me/ });
    const style = window.getComputedStyle(button);
    expect(style.fontFamily).toContain("var(--font-display)");
    expect(parseFloat(style.fontSize)).toBeGreaterThanOrEqual(16);
  });
});