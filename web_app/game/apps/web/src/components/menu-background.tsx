// W5 T16 — the route-shell menù background (D42).
//
// ONE mount, in layout.tsx, behind every route. It renders MY rule from the
// local-first settings envelope (`backgroundRule`), so the landing / library /
// room lobby / settings screens all share the same ambient field. The
// in-match panes do NOT use this — each pane renders from its own rule
// (P1-2), which /play passes straight to <Background>.

"use client";

import { useMemo } from "react";
import { Background } from "./background.js";
import { getSetting } from "../settings/settings.js";
import { normalizeBackgroundRule } from "../settings/background-rule.js";

/** The menu's rule: read once at mount (a settings edit is picked up on the
 *  next navigation — the envelope write is not a live subscription, and the
 *  /settings page writes it directly). */
export function MenuBackground(): React.JSX.Element {
  const rule = useMemo(() => normalizeBackgroundRule(getSetting("backgroundRule")), []);
  return (
    <Background
      style={rule.style}
      dim={rule.dim}
      motion={rule.motion}
      songKey={rule.style === "art" ? "file:w4-short" : undefined}
    />
  );
}
