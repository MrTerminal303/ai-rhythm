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
});
