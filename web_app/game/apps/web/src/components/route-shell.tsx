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
 *  `aria-hidden` — it is decoration, the title names the screen. */
function EqualizerMark(): React.JSX.Element {
  // Distinct bar heights (px) + per-bar period offsets — the 4-bar spectrum.
  const bars = [9, 16, 12, 18];
  return (
    <span
      aria-hidden="true"
      className="flex items-end gap-[3px]"
      style={{ height: 18, color: "var(--you)" }}
    >
      {bars.map((h, i) => (
        <span
          key={i}
          style={{
            width: 3,
            height: h,
            background: "currentColor",
            animation: `db-pulse-rail ${1100 + i * 180}ms ease-in-out ${i * 140}ms infinite`,
          }}
        />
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
      className="db-chamfer-sm group flex items-center gap-3 px-5 py-3 text-xs transition-transform duration-150 ease-out hover:translate-x-0.5"
      style={{
        background: "var(--surface-alt)",
        color: "var(--text-soft)",
        fontFamily: "var(--font-mono)",
        letterSpacing: "0.14em",
        borderLeft: "2px solid var(--you)",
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
      className="flex w-full flex-wrap items-center justify-between gap-4"
      data-testid="route-shell-header"
    >
      <div className="flex items-center gap-4">
        <EqualizerMark />
        <div className="flex flex-col gap-1">
          <span
            className="text-[11px] tracking-[0.2em]"
            style={{ color: "var(--text-soft)", fontFamily: "var(--font-mono)" }}
          >
            DUELBEAT // {code}
          </span>
          <h1
            id={id}
            className="text-[32px] font-semibold uppercase leading-tight tracking-tight"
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
        className="mt-5 flex w-full flex-col gap-6"
        style={{ borderTop: "1px solid var(--line-bright)" }}
      >
        {p.children}
      </div>
    </>
  );

  // The content panel — `.db-hud-panel.db-chamfer` (Task 1 tokens).
  const shell: ReactNode = animate ? (
    <motion.div
      className="db-hud-panel db-chamfer w-full"
      style={{ padding: "20px 28px", fontFamily: "var(--font-mono)" }}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={ENTER}
    >
      {panelInner}
    </motion.div>
  ) : (
    <div
      className="db-hud-panel db-chamfer w-full"
      style={{ padding: "20px 28px", fontFamily: "var(--font-mono)" }}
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
    <main className="relative z-[1] mx-auto flex min-h-screen w-full max-w-6xl flex-col items-center justify-center gap-5 px-6 py-10">
      {shell}
    </main>
  );
}
