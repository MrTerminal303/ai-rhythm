"use client";

// T36 — CutButton: chamfered button primitive for Track 2/3 screens.
// The focus ring lives on an INSET box-shadow inside the cut (globals.css)
// so clip-path can never hide it — WCAG 2.4.7 / 2.4.11.
import type { ReactElement, ReactNode } from "react";

export interface CutButtonProps {
  /** Button label text — also the accessible name. */
  children: ReactNode;
  /** Visual variant: primary (cyan accent) | secondary (surface) | danger (crimson). */
  variant?: "primary" | "secondary" | "danger";
  /** Disabled state — no focus ring, pointer-events none. */
  disabled?: boolean;
  /** Aria label announced by screen readers. Defaults to children text. */
  "aria-label"?: string;
  /** Stable Playwright/unit test hook. */
  "data-testid"?: string;
  /** Click handler. */
  onClick?: () => void;
  /** Native button type. */
  type?: "button" | "submit" | "reset";
}

export function CutButton(p: CutButtonProps): React.JSX.Element {
  const { children, variant = "primary", disabled, "aria-label": ariaLabel, "data-testid": testId, onClick, type = "button" } = p;

  const base = "db-chamfer-sm cursor-pointer border px-4 py-2 text-xs";
  const styles: React.CSSProperties = {
    fontFamily: "var(--font-display)",
    fontSize: "1rem", // 16px controls floor
  };

  if (variant === "primary") {
    Object.assign(styles, {
      borderColor: "var(--line-bright)",
      background: "var(--surface)",
      color: "var(--text)",
    });
  } else if (variant === "secondary") {
    Object.assign(styles, {
      borderColor: "var(--line)",
      background: "var(--bg)",
      color: "var(--text-dim)",
    });
  } else {
    Object.assign(styles, {
      borderColor: "var(--warn)",
      background: "var(--surface-alt)",
      color: "var(--warn)",
    });
  }

  return (
    <button
      type={type}
      disabled={disabled}
      aria-label={ariaLabel}
      data-testid={testId}
      onClick={onClick}
      className={base}
      style={styles}
    >
      {children}
    </button>
  );
}

export default CutButton;