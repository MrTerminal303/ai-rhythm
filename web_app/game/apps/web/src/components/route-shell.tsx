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

export interface RouteShellProps {
  /** The screen's title — the one h1. */
  title: string;
  /** Where the Back control points. Omit on routes that have no back
   *  (the landing screen has no back, so no control). */
  backHref?: string;
  children: ReactNode;
}

export function RouteShell(p: RouteShellProps): React.JSX.Element {
  // The living Background is NOT rendered here: T16's MenuBackground mounts it
  // ONCE in layout.tsx behind every route. A second <Background> here would be
  // a later-in-DOM opaque `.db-bg` (background: var(--bg)) painted over the
  // layout's copy — for `style: "art"` the art tile the layout mounts would be
  // covered by this one's plain field.
  return (
    <main className="relative z-[1] mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-4xl font-semibold tracking-tight">{p.title}</h1>
      <div className="flex w-full flex-col items-center gap-6">{p.children}</div>
      {p.backHref !== undefined && (
        <Link
          href={p.backHref}
          className="rounded-[10px] border px-6 py-3 text-sm transition-colors hover:border-[var(--you)] hover:text-[var(--text)]"
          style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
        >
          Back
        </Link>
      )}
    </main>
  );
}
