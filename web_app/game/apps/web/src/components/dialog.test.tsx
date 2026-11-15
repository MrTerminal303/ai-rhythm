// @vitest-environment jsdom
// W5 T17 — the shared Dialog (M-03 + P1-5). The contract under test:
//   1. focus moves INTO the dialog on open (the first focusable, else the panel),
//   2. Tab/Shift+Tab cycle INSIDE only (the trap),
//   3. focus returns to the trigger on close,
//   4. aria-labelledby resolves to the heading text,
//   5. the rest of the page is inert while open (and the inert is removed on close),
//   6. Escape is PER-SCREEN and opt-in: `closeOnEscape` runs `onClose`; without it
//      Escape does nothing (the lobby/pick screens define no Escape behaviour).

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Dialog } from "./dialog.js";

afterEach(() => cleanup());

const HEADING = "Pause";

function Harness({ closeOnEscape = false, onClose }: { closeOnEscape?: boolean; onClose?: () => void } = {}) {
  return (
    <div>
      <button type="button" data-testid="trigger">
        Open
      </button>
      <Dialog open labelledBy="dialog-title" closeOnEscape={closeOnEscape} onClose={onClose}>
        <p id="dialog-title">{HEADING}</p>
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
            <p id="dialog-title">{HEADING}</p>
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
        <p id="dialog-title">{HEADING}</p>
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

  it("marks the page backdrop inert while open and removes it on close", async () => {
    function Harness({ open }: { open: boolean }) {
      return (
        <div data-testid="host">
          <button type="button" data-testid="trigger">
            Open
          </button>
          <Dialog open={open} labelledBy="dialog-title">
            <p id="dialog-title">{HEADING}</p>
          </Dialog>
        </div>
      );
    }
    const { rerender } = render(<Harness open />);
    const host = screen.getByTestId("host");
    await waitFor(() => expect(host.hasAttribute("inert")).toBe(true));

    rerender(<Harness open={false} />);
    await waitFor(() => expect(host.hasAttribute("inert")).toBe(false));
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
          <p id="dialog-title">{HEADING}</p>
          <button type="button">First</button>
        </Dialog>
      </div>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
