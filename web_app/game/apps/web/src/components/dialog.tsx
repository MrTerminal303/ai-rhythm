"use client";

// W5 T17 — the ONE dialog shell (M-03 + P1-5). Every overlay routes through this
// component, so the focus contract lives in exactly one place:
//   - on open: focus moves INTO the dialog (the first focusable control, or the
//     panel itself when it has none) — P1-5 floor.
//   - Tab / Shift+Tab cycle INSIDE the dialog only — the trap.
//   - on close: focus returns to whatever held it before the dialog opened.
//   - the rest of the page is `inert` while the dialog is open (M-03).
//
// Escape is PER-SCREEN and opt-in (`closeOnEscape`): the pause dialog passes it
// because Escape RESUMES (F-04's own binding); the lobby/pick screens define no
// Escape behaviour and pass nothing, so Escape is inert there.
//
// M-07: the panel is OPAQUE (--bg), never a translucent wash over the playfield
// — text always sits on a solid surface.
//
// Inert (M-03): `inert` makes a whole FLAT-TREE SUBTREE unfocusable and
// non-interactive (WHATWG §6.3.2: "the element and all its flat tree
// descendants are inert"; only a modal `<dialog>` element escapes — this panel
// is not one), so the inert element must be the panel's SIBLING, never an
// ancestor of the panel or the panel itself — the panel must stay focusable,
// because the focus-in below depends on it. Callers pass `inertHost` naming
// the element that carries the page's interactive surface (the play page's
// canvas + HUD wrapper, the room lobby's wrapper) — an element BESIDE the
// panel in the DOM, not one the panel is mounted in. The fallback (no prop)
// inerts the panel's PARENT, which is only correct when the panel is a sibling
// of the page surface — every call site in this app passes `inertHost`
// explicitly. Both the set and the clear are imperative: a React re-render
// cannot clear an imperatively-set attribute, so the clear runs on the
// open→false render — `hostRef` survives the panel's detach because the Dialog
// component itself never unmounts.

import { useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";

export const TOP_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DialogProps {
  open: boolean;
  /** The id of the element that names the dialog (its heading). */
  labelledBy: string;
  /** PER-SCREEN Escape: opt in only where the screen defines an Escape action
   *  (the pause dialog resumes). Absent = Escape does nothing. */
  onClose?: () => void;
  closeOnEscape?: boolean;
  /** Item 4 — the card's width class. `md` (default) = max-w-md; `lg` =
   *  max-w-2xl (the match-result table). */
  size?: "md" | "lg";
  /** An overlay's own test id — forwarded onto the panel so a screen keeps its
   *  stable hook (`pause-overlay`, `round-result-overlay`, …). */
  "data-testid"?: string;
  /** Forwarded onto the panel (`style`) — the RoundResult fade (D37) rides on
   *  the panel itself, over the Dialog's own opaque background. */
  style?: CSSProperties;
  /** M-03: the element to `inert` while the dialog is open — the page's
   *  interactive surface (a SIBLING of the panel in the DOM, carrying the
   *  canvas/HUD/controls), never an ancestor of the panel and never the panel
   *  itself. Accepts a ref whose element is attached after first commit, so a
   *  caller can pass `playSurfaceRef` and the effect reads `.current` post-commit
   *  (an element captured at render is null on first paint and would wrongly
   *  trigger the parent fallback). Every call site in this app passes it; a
   *  screen that renders the Dialog as the page wrapper's only child may omit
   *  it and the Dialog falls back to inerting the panel's PARENT. */
  /** A ref whose element is attached after first commit (read in the effect,
   *  post-commit), OR a directly-attached element. */
  inertHost?: HTMLElement | { readonly current: HTMLElement | null } | null;
  children: ReactNode;
}

export function Dialog(p: DialogProps): React.JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null);
  // The panel's PARENT, captured at the last open render — the element the
  // FALLBACK inert path targets (the `inertHost` prop names a different one).
  // It survives the panel's detach on the open→false render, which is where the
  // clear runs (the focus effect's cleanup runs after the detach).
  const hostRef = useRef<HTMLElement | null>(null);
  // What held focus when the dialog opened — the close path returns to it.
  const triggerRef = useRef<HTMLElement | null>(null);
  // The Escape handler reads the CURRENT onClose through a ref so the keydown
  // listener is keyed on `open` + `closeOnEscape` only, not on the callback.
  const onCloseRef = useRef(p.onClose);
  onCloseRef.current = p.onClose;
  // The last element a render inerted (see the M-03 effect below): a render that
  // fell back to the panel's parent must be cleared by the render that later
  // names the correct sibling — otherwise the parent stays inert for good.
  const lastInertTarget = useRef<HTMLElement | null>(null);

  // Focus in + restore: keyed on `open` (NOT on a re-render, which would steal
  // focus mid-interaction when the parent re-renders with the dialog open).
  useEffect(() => {
    if (!p.open) return;
    const panel = panelRef.current;
    if (panel === null) return;
    hostRef.current = panel.parentElement;
    triggerRef.current = document.activeElement as HTMLElement | null;
    const first = panel.querySelector<HTMLElement>(TOP_FOCUSABLE);
    // focus() on the first focusable; the panel carries tabindex="-1" so a
    // dialog with no control still receives focus.
    (first ?? panel).focus();
    return () => {
      // Restore focus on close (or unmount). Only when the element is still in
      // the document — a trigger that unmounted with the dialog has no target.
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) trigger.focus();
      triggerRef.current = null;
    };
  }, [p.open]);

  // The inert mark (M-03): set on open, cleared on the open→false RENDER (not
  // the effect cleanup — the cleanup runs after the render that detached the
  // panel). `hostRef` lives through the open→false render (the component does
  // not unmount), so the element is still addressable even though the panel is
  // detached.
  useEffect(() => {
    // The `inertHost` prop is the panel's SIBLING backdrop (see the header);
    // with no prop the panel's PARENT is the wrapper the page lives in.
    //
    // The fallback parent can be a transiently-wrong target: on the first
    // render that mounts a panel under a shared wrapper (the play page's
    // `<main>`), the caller's `inertHost` ref is not yet attached, so the
    // fallback inerts the parent — which contains the panel's own subtree and
    // makes the whole overlay non-interactive. The caller's next render
    // (ref now attached) names the correct sibling, but an attribute the
    // earlier render set on the parent is never cleared unless we remember
    // it. Track the last target so a later render clears what a prior one
    // set before moving to the new host.
    const host = p.open ? panelRef.current?.parentElement : hostRef.current;
    // Resolve the caller's host at effect time, not render time: a ref passed as
    // `inertHost` is attached AFTER the first commit, so reading `.current` here
    // (post-commit) yields the real sibling, whereas the render-time value was
    // null and would have fallen back to the (wrong) parent.
    const named =
      p.inertHost === null ? null : p.inertHost != null && "current" in p.inertHost ? p.inertHost.current : p.inertHost;
    const inertTarget = named ?? host ?? null;
    if (lastInertTarget.current !== inertTarget) {
      lastInertTarget.current?.removeAttribute("inert");
      lastInertTarget.current = inertTarget;
    }
    if (inertTarget === null) return;
    if (p.open) inertTarget.setAttribute("inert", "");
    else inertTarget.removeAttribute("inert");
    return () => {
      // Unmount: release any attribute this component left on a tree it owned.
      const t = lastInertTarget.current;
      if (t !== null && t.isConnected && t.hasAttribute("inert")) t.removeAttribute("inert");
      lastInertTarget.current = null;
    };
  }, [p.open, p.inertHost]);

  // The Tab trap + the per-screen Escape handler: keyed on `open` +
  // `closeOnEscape` (the callback is read through the ref at event time).
  useEffect(() => {
    if (!p.open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        // per-screen opt-in; never call onClose unless the screen asked for it
        if (p.closeOnEscape) onCloseRef.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (panel === null) return;
      // jsdom's offsetParent is always null, so visibility cannot be filtered
      // here — the TOP_FOCUSABLE selector already excludes [disabled] and
      // tabindex="-1"; the panel is the dialog's only focus surface while open.
      const items = Array.from(panel.querySelectorAll<HTMLElement>(TOP_FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [p.open, p.closeOnEscape]);

  if (!p.open) return <></>;

  // The panel's content — the chamfered `.db-hud-panel` card. The focus
  // element (the `ref`/`tabIndex`/`role="dialog"` div) stays the OUTER shell
  // (the P1-5 contract: focus-in/trap/restore/inert live on it, UNCHANGED);
  // the chamfered card is a NESTED div so the clip-path cuts the card's
  // corners without touching the focus element's identity.
  const content = (
    <div
      className={`db-hud-panel db-chamfer flex w-full ${p.size === "lg" ? "max-w-2xl" : "max-w-md"} max-h-[90vh] overflow-y-auto flex-col items-center`}
      style={{
        gap: "var(--layout-card-gap)",
        padding: "var(--layout-card-padding)",
        // The card's own surface: the spec's opaque `--bg` (M-07) — the
        // card sits over the ambient field and must not let it bleed through.
        background: "var(--bg)",
        color: "var(--text)",
        // T3 — tabular-nums: the score breakdowns' digits align in columns
        // (the RoundResult / MatchResult judgements + scores).
        fontVariantNumeric: "tabular-nums",
        // Color-coded judgement bars (PERFECT white/cyan, GREAT cyan, GOOD
        // indigo, MISS crimson) — the card sets the tokens its descendants
        // read; a descendant can override per-bar.
        ["--judge-perfect" as string]: "var(--you)",
        ["--judge-great" as string]: "var(--you)",
        ["--judge-good" as string]: "var(--energy)",
        // Item 4 — drop the miss override: miss stays the global
        // `--judge-miss` crimson (#ff5c5c), not amber.
      }}
    >
      {p.children}
    </div>
  );

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={p.labelledBy}
      tabIndex={-1}
      data-dialog=""
      data-testid={p["data-testid"]}
      className="fixed inset-0 z-30 flex flex-col items-center justify-center overflow-y-auto outline-none"
      style={{ padding: "var(--layout-page-padding)", gap: "var(--layout-page-gap)", background: "rgba(10, 12, 16, 0.86)", color: "var(--text)", ...(p.style ?? {}) }}
    >
      {content}
    </div>
  );
}
