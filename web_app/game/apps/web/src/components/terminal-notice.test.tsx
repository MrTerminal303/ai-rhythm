// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { cleanup } from "@testing-library/react";
import { TerminalNotice } from "./terminal-notice.js";

afterEach(() => cleanup());

function copyOf(container: HTMLElement): string {
  // No jest-dom in this workspace: assert on the text node content directly.
  const alert = container.querySelector('[role="alert"]');
  expect(alert).not.toBeNull();
  return (alert as HTMLElement).textContent ?? "";
}

describe("TerminalNotice", () => {
  it("room_full renders the exact copy and one Leave button", () => {
    const spy = vi.fn();
    render(<TerminalNotice code="room_full" onLeave={spy} />);
    expect(copyOf(document.body)).toContain("This room is full.");
    expect(document.querySelectorAll("button")).toHaveLength(1);
    (screen.getByTestId("terminal-notice-leave") as HTMLElement).click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("hash_mismatch renders its own copy, not the room_full copy", () => {
    const spy = vi.fn();
    render(<TerminalNotice code="hash_mismatch" onLeave={spy} />);
    const text = copyOf(document.body);
    expect(text).toContain("The song data did not match. Leave and rejoin.");
    expect(text).not.toContain("This room is full.");
    expect(document.querySelector('[data-testid="terminal-notice-leave"]')).not.toBeNull();
  });

  // Task 15 — the notice becomes the room page's terminal shell: the shared
  // .db-hud-panel.db-chamfer panel, a crimson (--judge-miss) top accent bar,
  // and the .db-chamfer-sm button treatment. WHY REAL TEETH: these classes ARE
  // the app's shared panel contract (every route shell + room slot card uses
  // them); the notice was a rounded-[10px] one-off that broke the panel
  // language on the one screen a fatal error leaves you on.
  it("uses the shared db-hud-panel.db-chamfer panel with a --judge-miss top accent", () => {
    render(<TerminalNotice code="room_full" onLeave={() => undefined} />);
    const root = screen.getByTestId("terminal-notice");
    expect(root.className).toContain("db-hud-panel");
    expect(root.className).toContain("db-chamfer");
    expect(root.className).not.toContain("rounded-[10px]");
    expect(root.getAttribute("style")).toContain("var(--judge-miss)");
    expect(root.getAttribute("style")).toContain("border-top-width");
  });

  it("the Leave button uses the shared .db-chamfer-sm treatment", () => {
    render(<TerminalNotice code="room_full" onLeave={() => undefined} />);
    const btn = screen.getByTestId("terminal-notice-leave");
    expect(btn.className).toContain("db-chamfer-sm");
    expect(btn.className).not.toContain("rounded-[10px]");
  });
});
