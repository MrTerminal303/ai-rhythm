"use client";

// T36 — SectionLabel: section heading label primitive for Track 2/3 screens.
// The 12px DOM type floor (spec §S6): labels at 12px, body at 14px, controls at 16px.
import type { ReactElement, ReactNode } from "react";

export interface SectionLabelProps {
  /** Label text. */
  children: ReactNode;
  /** Aria label announced by screen readers. */
  "aria-label"?: string;
  /** Stable Playwright/unit test hook. */
  "data-testid"?: string;
  /** Optional heading element override (default: span). */
  as?: "h2" | "h3" | "h4" | "span";
}

export function SectionLabel(p: SectionLabelProps): ReactElement {
  const { children, "aria-label": ariaLabel, "data-testid": testId, as: As = "span" } = p;

  return (
    <As
      aria-label={ariaLabel}
      data-testid={testId}
      className="tracking-[0.2em] uppercase"
      style={{
        fontSize: "var(--text-xs)",
        fontFamily: "var(--font-mono)",
        color: "var(--text-soft)",
      }}
    >
      {children}
    </As>
  );
}

export default SectionLabel;