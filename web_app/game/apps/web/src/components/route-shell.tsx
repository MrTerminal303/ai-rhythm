"use client";

// W5 T17 — the F-06 shared route shell: the menu screens' chrome. ONE heading
// scale, vertical centering, ONE Back control (a Link styled the same
// everywhere), and the living Background field behind it.
//
// F-04: the shell carries the "Esc" affordance copy for the pause screen — no,
// it does NOT; that affordance lives on /play (its own visible control). This
// shell is the MENUS' shell: landing / library / import / settings /
// calibrate / room-lobby, each of which used to grow its own <main> + <h1> +
// "Back" link. The living Background behind it comes from the T16 mount in
// layout.tsx — this shell is the content frame, not the background owner.
//
// Visual-upgrade T3 — chamfered chrome: top command header (animated four-bar
// Duelbeat equalizer mark + `DUELBEAT // <SCREEN_CODE>` mono badge + 32 px
// uppercase title + a chamfered `← RETURN TO ARENA` with a cyan left accent
// rail and hover slide), the panel wrapped in `.db-hud-panel.db-chamfer`, and
// a `motion/react` staggered fade-and-rise entrance (180 ms,
// cubic-bezier(0.22,1,0.36,1)) skipped under `prefers-reduced-motion`.

import Link from "next/link";
import { motion, type Transition } from "motion/react";
import { useEffect, useId, useState, type ReactNode } from "react";

export interface RouteShellProps {
  /** The screen's title — the one h1. */
  title: string;
  /** Where the Back control points. Omit on routes that have no back
   *  (the landing screen has no back, so no control). */
  backHref?: string;
  children: ReactNode;
}

// The entrance motion spec (T3 / spec §4.2): 180 ms fade-and-rise
// (opacity 0→1, y 10→0), ease [0.22,1,0.36,1].
const ENTER: Transition = { duration: 0.18, ease: [0.22, 1, 0.36, 1] };

/** The four-bar animated equalizer mark — the Duelbeat's living sigil. The
 *  bars' idle pulse rides the `db-pulse-rail` keyframe (Task 1) at slightly
 *  distinct periods + delays so the mark reads as a spectrum, not a blink.
 *  Per-bar timing is driven by nth-child CSS rules in globals.css (.db-eq-bar).
 *  `aria-hidden` — it is decoration, the title names the screen. */
function EqualizerMark(): React.JSX.Element {
  // Distinct bar heights (px) — the 4-bar spectrum.
  const bars = [9, 16, 12, 18];
  return (
    <span
      aria-hidden="true"
      className="flex items-end"
      style={{ height: 18, color: "var(--you)", gap: "4px" }}
    >
      {bars.map((h, i) => (
        <span key={i} className="db-eq-bar" style={{ height: h }} />
      ))}
    </span>
  );
}

/** The `<SCREEN_CODE>` the mono badge reads (`DUELBEAT // IMPORT`): the title
 *  uppercased — the shell already owns the one heading scale, so the code
 *  derives from it rather than a second prop. */
function screenCode(title: string): string {
  return title.toUpperCase();
}

export function RouteShell(p: RouteShellProps): React.JSX.Element {
  // The reduced-motion verdict, read in an effect: the 180 ms entrance is
  // SKIPPED when `prefers-reduced-motion` is reduce — the panel renders plain
  // (no motion wrappers, instant content); the DOM is otherwise identical.
  // The initial `false` is the SSR value: the server render is the static
  // panel, and a client that has motion re-enters on the effect's first tick.
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || window.matchMedia === undefined) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const allow = (): void => setAnimate(!mq.matches);
    allow();
    const onChange = (e: MediaQueryListEvent): void => allow();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const id = useId();
  const code = screenCode(p.title);

  // The Back control — ONE per shell, the same Link everywhere. Chamfered
  // `.db-chamfer-sm` pill, a cyan LEFT accent rail (2px `--you` border), and
  // a hover slide (translate-x) — the spec's "hover slide transition".
  const backControl: ReactNode | null = p.backHref !== undefined ? (
    <Link
      href={p.backHref}
      aria-label="Back"
      className="db-chamfer-sm group flex items-center whitespace-nowrap px-4 py-2.5 text-xs transition-transform duration-150 ease-out hover:border-[var(--you)]"
      style={{
        background: "var(--surface-alt)",
        color: "var(--text-soft)",
        fontFamily: "var(--font-mono)",
        letterSpacing: "0.14em",
        borderLeft: "2px solid var(--you)",
        gap: "var(--layout-control-gap)"
      }}
    >
      <span className="transition-transform duration-150 group-hover:-translate-x-0.5">←</span>
      RETURN TO ARENA
    </Link>
  ) : null;

  // The command header — the unchamfered strip ABOVE the panel: equalizer
  // mark + `DUELBEAT // <CODE>` mono badge + the 32 px uppercase title, with
  // the chamfered Back control on the right.
  const header = (
    <div
      className="flex w-full flex-wrap items-center justify-between"
      style={{ gap: "var(--layout-header-gap)" }}
      data-testid="route-shell-header"
    >
      <div className="flex items-center" style={{ gap: "var(--layout-header-gap)" }}>
        <EqualizerMark />
        <div className="flex flex-col" style={{ gap: "var(--layout-control-gap)" }}>
          <span
            className="text-[11px] tracking-[0.2em]"
            style={{ color: "var(--text-soft)", fontFamily: "var(--font-mono)" }}
          >
            DUELBEAT // {code}
          </span>
          <h1
            id={id}
            className="text-2xl font-semibold uppercase leading-tight tracking-tight sm:text-[32px]"
            style={{ color: "var(--text)", fontFamily: "var(--font-display)" }}
          >
            {p.title}
          </h1>
        </div>
      </div>
      {backControl}
    </div>
  );

  // The panel body — the shell's children, the one heading scale's siblings.
  // The chamfered card (header + body) is the single element carrying
  // `.db-hud-panel.db-chamfer` so the clip-path cuts the whole card as one
  // unit; the body below is the card's content region.
  const panelInner = (
    <>
      {header}
      <div
        className="flex w-full flex-col"
        style={{ borderTop: "1px solid var(--line-bright)", paddingTop: "var(--layout-section-gap)", gap: "var(--layout-section-gap)" }}
      >
        {p.children}
      </div>
    </>
  );

  // The content panel — `.db-hud-panel.db-chamfer` (Task 1 tokens).
  const shell: ReactNode = animate ? (
    <motion.div
      className="route-shell-card db-hud-panel db-chamfer flex w-full flex-col"
      style={{ padding: "var(--layout-shell-padding)", fontFamily: "var(--font-mono)", gap: "var(--layout-shell-gap)" }}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={ENTER}
    >
      {panelInner}
    </motion.div>
  ) : (
    <div
      className="route-shell-card db-hud-panel db-chamfer flex w-full flex-col"
      style={{ padding: "var(--layout-shell-padding)", fontFamily: "var(--font-mono)", gap: "var(--layout-shell-gap)" }}
    >
      {panelInner}
    </div>
  );

  // The living Background is NOT rendered here: layout.tsx's MenuBackground
  // mounts it ONCE behind every route. A second <Background> here would be a
  // later-in-DOM opaque `.db-bg` (background: var(--bg)) painted over the
  // layout's copy — for `style: "art"` the art tile the layout mounts would be
  // covered by this one's plain field.
  return (
    <main className="route-shell-main relative z-[1] mx-auto flex min-h-screen w-full max-w-6xl flex-col items-center justify-center" style={{ padding: "var(--layout-page-padding)", gap: "var(--layout-page-gap)" }}>
      {shell}
    </main>
  );
}
