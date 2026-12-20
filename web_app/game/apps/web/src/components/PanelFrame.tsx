"use client";

// T36 — PanelFrame: chamfered panel frame primitive for Track 2/3 screens.
// Uses the shared .db-hud-panel.db-chamfer chrome from globals.css — one
// consistent Sci-Fi frame across all screens.
import type { ReactElement, ReactNode } from "react";

export interface PanelFrameProps {
  /** Panel content. */
  children: ReactNode;
  /** Aria label announced by screen readers. */
  "aria-label"?: string;
  /** Stable Playwright/unit test hook. */
  "data-testid"?: string;
}

export function PanelFrame(p: PanelFrameProps): ReactElement {
  const { children, "aria-label": ariaLabel, "data-testid": testId } = p;

  return (
    <section
      aria-label={ariaLabel}
      data-testid={testId}
      className="db-hud-panel db-chamfer flex flex-col"
      style={{ padding: "var(--layout-card-padding)", gap: "var(--layout-card-gap)" }}
    >
      {children}
    </section>
  );
}

export default PanelFrame;