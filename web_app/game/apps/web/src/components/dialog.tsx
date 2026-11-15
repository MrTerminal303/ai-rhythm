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
// Inert: set imperatively on the panel's PARENT (the page host), NOT on the
// panel's siblings — the host is the inert owner and the panel (its child)
// stays interactive. A React re-render cannot clear an imperatively-set
// attribute, so the clear must also be imperative, on the open→false render
// (the render effect runs against the host that is still in the document).

import { useEffect, useRef, type ReactNode } from "react";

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
  /** An overlay's own test id — forwarded onto the panel so a screen keeps its
   *  stable hook (`pause-overlay`, `round-result-overlay`, …). */
  "data-testid"?: string;
  children: ReactNode;
}

function markHostInert(panel: HTMLElement | null, inert: boolean): void {
  // The host is the panel's PARENT. When the panel is null (the closed render)
  // the caller passes the host directly — the ref persists across the render.
  const host = panel === null ? null : panel.parentElement;
  if (host === null) return;
  if (inert) host.setAttribute("inert", "");
  else host.removeAttribute("inert");
}

export function Dialog(p: DialogProps): React.JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null);
  // The panel's PARENT, captured at the last open render — the inert host
  // survives the panel's detach on the open→false render, and that is where
  // the clear runs (the focus effect's cleanup runs after the detach).
  const hostRef = useRef<HTMLElement | null>(null);
  // What held focus when the dialog opened — the close path returns to it.
  const triggerRef = useRef<HTMLElement | null>(null);
  // The Escape handler reads the CURRENT onClose through a ref so the keydown
  // listener is keyed on `open` + `closeOnEscape` only, not on the callback.
  const onCloseRef = useRef(p.onClose);
  onCloseRef.current = p.onClose;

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

  // The inert mark: set on open, cleared on the open→false RENDER (not the
  // effect cleanup — the cleanup runs after the render that detached the panel
  // and its parent is already stale).
  useEffect(() => {
    if (p.open) {
      markHostInert(panelRef.current, true);
      return;
    }
    // The host is the panel's parent captured at the open render. `hostRef`
    // lives through the open→false render (the component does not unmount), so
    // the host is still addressable even though the panel is detached.
    const host = hostRef.current;
    if (host !== null) host.removeAttribute("inert");
  });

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

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={p.labelledBy}
      tabIndex={-1}
      data-dialog=""
      data-testid={p["data-testid"]}
      className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 outline-none"
      style={{ background: "var(--bg)", color: "var(--text)" }}
    >
      {p.children}
    </div>
  );
}
