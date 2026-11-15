"use client";

// W5 T17 — the F-06 shared route shell: the menu screens' chrome. ONE heading
// scale (text-4xl), vertical centering, ONE Back control (a Link styled the
// same everywhere), and the living Background field behind it.
//
// F-04: the shell carries the "Esc" affordance copy for the pause screen — no,
// it does NOT; that affordance lives on /play (its own visible control). This
// shell is the MENUS' shell: landing / library / import / settings /
// calibrate / room-lobby, each of which used to grow its own <main> + <h1> +
// "Back" link. The living Background behind it comes from the T16 mount in
// layout.tsx — this shell is the content frame, not the background owner.

import Link from "next/link";
import type { ReactNode } from "react";
import { Background } from "./background.js";
import { getSetting } from "../settings/settings.js";
import { normalizeBackgroundRule } from "../settings/background-rule.js";

export interface RouteShellProps {
  /** The screen's title — the one h1. */
  title: string;
  /** Where the Back control points. Omit on routes that have no back
   *  (the landing screen has no back, so no control). */
  backHref?: string;
  children: ReactNode;
}

export function RouteShell(p: RouteShellProps): React.JSX.Element {
  // MY background rule (D42) — the living field behind the shell. The layout
  // also mounts one globally; this shell owns the rule read so a route that
  // renders outside the layout mount still carries the field (and the rule is
  // read once, at mount, matching the T16 MenuBackground discipline).
  const rule = normalizeBackgroundRule(getSetting("backgroundRule"));
  return (
    <>
      <Background style={rule.style} dim={rule.dim} motion={rule.motion} />
      <main className="relative z-[1] mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center gap-6 p-6">
        <h1 className="text-4xl font-semibold tracking-tight">{p.title}</h1>
        <div className="flex w-full flex-col items-center gap-6">{p.children}</div>
        {p.backHref !== undefined && (
          <Link
            href={p.backHref}
            className="rounded-[10px] border px-6 py-3 text-sm transition-colors hover:border-[var(--you)]"
            style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
          >
            Back
          </Link>
        )}
      </main>
    </>
  );
}
