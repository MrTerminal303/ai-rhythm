// @vitest-environment jsdom
// W5 T17 — the shared Dialog (M-03 + P1-5). The contract under test:
//   1. focus moves INTO the dialog on open (the first focusable, else the panel),
//   2. Tab/Shift+Tab cycle INSIDE only (the trap),
//   3. focus returns to the trigger on close,
//   4. aria-labelledby resolves to the heading text,
//   5. the rest of the page is inert while open (and the inert is removed on close),
//   6. Escape is PER-SCREEN and opt-in: `closeOnEscape` runs `onClose`; without it
//      Escape does nothing (the lobby/pick screens define no Escape behaviour).

import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Dialog } from "./dialog.js";

afterEach(() => cleanup());

const HEADING = "Pause";

// The a11y contract: `aria-labelledby` points at a HEADING (the brief's
// contract), so the harness's title element is an h2 — the RouteShell owns the
// single h1 on a route.
function Harness({ closeOnEscape = false, onClose }: { closeOnEscape?: boolean; onClose?: () => void } = {}) {
  return (
    <div>
      <button type="button" data-testid="trigger">
        Open
      </button>
      <Dialog open labelledBy="dialog-title" closeOnEscape={closeOnEscape} onClose={onClose}>
        <h2 id="dialog-title">{HEADING}</h2>
        <button type="button">First</button>
        <button type="button">Last</button>
      </Dialog>
    </div>
  );
}

describe("Dialog — P1-5 focus lifecycle", () => {
  it("moves focus INTO the dialog on open (the first focusable)", async () => {
    render(<Harness />);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("First"));
  });

  it("traps Tab: forward from the last control wraps to the first, never reaching the trigger", async () => {
    render(<Harness />);
    const last = screen.getByRole("button", { name: "Last" });
    last.focus();
    await waitFor(() => expect(document.activeElement).toBe(last));
    fireEvent.keyDown(last, { key: "Tab" });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("First"));
  });

  it("traps Shift+Tab: backward from the first control wraps to the last", async () => {
    render(<Harness />);
    const first = screen.getByRole("button", { name: "First" });
    first.focus();
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Last"));
  });

  it("restores focus to the trigger on close", async () => {
    function Harness({ open }: { open: boolean }) {
      return (
        <div>
          <button type="button" data-testid="trigger">
            Open
          </button>
          <Dialog open={open} labelledBy="dialog-title">
            <h2 id="dialog-title">{HEADING}</h2>
            <button type="button">Only</button>
          </Dialog>
        </div>
      );
    }
    const { rerender } = render(<Harness open={false} />);
    // focus the trigger BEFORE the dialog opens — that is the element the close
    // path must return to (document.activeElement at the open transition).
    screen.getByTestId("trigger").focus();
    expect(document.activeElement?.getAttribute("data-testid")).toBe("trigger");
    rerender(<Harness open />);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Only"));
    rerender(<Harness open={false} />);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("trigger"));
  });

  it("when the dialog has no focusable control, focus lands on the dialog panel itself", async () => {
    render(
      <Dialog open labelledBy="dialog-title">
        <h2 id="dialog-title">{HEADING}</h2>
        <p>Read-only copy.</p>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(dialog.getAttribute("tabindex")).toBe("-1");
  });
});

describe("Dialog — a11y shell (M-03)", () => {
  it("carries aria-labelledby pointing at its heading, and names the dialog from it", () => {
    render(<Harness />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-labelledby")).toBe("dialog-title");
    expect(screen.getByRole("dialog", { name: HEADING })).toBeTruthy();
  });

  it("inerts the panel's PARENT — the page wrapper the panel overlays — while open, and clears it on close", async () => {
    // The C1 contract: the inert element must be the panel's SIBLING (or, when
    // the panel is the wrapper's only child, its PARENT — the element that owns
    // the page's interactive surface), NEVER the panel itself or a node that
    // contains the panel. In a route the Dialog is a direct child of the page's
    // `<main>`, so the panel's parent is that wrapper; inerting it makes every
    // other control on the page unreachable while the panel (the wrapper's
    // child, NOT the inert node) stays focusable.
    function Harness({ open }: { open: boolean }) {
      return (
        <div data-testid="page">
          <main data-testid="host">
            <button type="button" data-testid="trigger">
              Open
            </button>
            <Dialog open={open} labelledBy="dialog-title">
              <h2 id="dialog-title">{HEADING}</h2>
            </Dialog>
          </main>
        </div>
      );
    }
    const { rerender } = render(<Harness open />);
    const host = screen.getByTestId("host");
    await waitFor(() => expect(host.hasAttribute("inert")).toBe(true));
    expect(screen.getByTestId("page").hasAttribute("inert")).toBe(false); // the page itself is not inert

    rerender(<Harness open={false} />);
    await waitFor(() => expect(host.hasAttribute("inert")).toBe(false));
  });

  it("honours `inertHost`: the named SIBLING goes inert, the panel's ancestors stay clear", async () => {
    // The C1 fix's core assertion. jsdom does not implement inert semantics, so
    // the DOM relationship is the contract: the panel must sit OUTSIDE the inert
    // node — a panel inside an inert subtree is unfocusable/non-interactive per
    // WHATWG/MDN and the focus-in above would no-op.
    // The host node is captured through a callback ref on the first mount, then
    // the open render passes it as `inertHost` — the named SIBLING.
    function Harness({ open, hostEl }: { open: boolean; hostEl?: HTMLElement }) {
      return (
        <div data-testid="page">
          <div data-testid="host">
            <button type="button" data-testid="outside">
              Outside
            </button>
          </div>
          <Dialog open={open} labelledBy="dialog-title" inertHost={hostEl}>
            <h2 id="dialog-title">{HEADING}</h2>
            <button type="button">Inside</button>
          </Dialog>
        </div>
      );
    }
    const { rerender } = render(<Harness open={false} />);
    const hostNode = screen.getByTestId("host");
    rerender(<Harness open hostEl={hostNode} />);
    const host = screen.getByTestId("host");
    await waitFor(() => expect(host.hasAttribute("inert")).toBe(true));
    const inside = screen.getByRole("button", { name: "Inside" });
    // the panel's OWN ancestors must be clear — only the named sibling is inert
    expect(inside.closest("[inert]")).toBeNull();
    fireEvent.click(inside);
    expect(document.activeElement?.textContent).toBe("Inside");
  });
});

describe("Dialog — Escape is PER-SCREEN and opt-in", () => {
  it("closeOnEscape runs onClose", async () => {
    const onClose = vi.fn();
    render(<Harness closeOnEscape onClose={onClose} />);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("First"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("without closeOnEscape, Escape does nothing (the lobby/pick screens define none)", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("First"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the Escape listener is gone once the dialog closes", async () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness closeOnEscape onClose={onClose} />);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("First"));
    rerender(
      <div>
        <button type="button" data-testid="trigger">
          Open
        </button>
        <Dialog open={false} labelledBy="dialog-title" closeOnEscape onClose={onClose}>
          <h2 id="dialog-title">{HEADING}</h2>
          <button type="button">First</button>
        </Dialog>
      </div>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
