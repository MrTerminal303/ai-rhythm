// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { TerminalNotice } from "./terminal-notice.js";

describe("TerminalNotice", () => {
  it("room_full renders the exact copy and one Leave button", () => {
    const spy = vi.fn();
    render(<TerminalNotice code="room_full" onLeave={spy} />);
    expect(screen.getByRole("alert")).toHaveTextContent("This room is full.");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    screen.getByRole("button", { name: "Leave room" }).click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("hash_mismatch renders its own copy, not the room_full copy", () => {
    const spy = vi.fn();
    render(<TerminalNotice code="hash_mismatch" onLeave={spy} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The song data did not match. Leave and rejoin.");
    expect(alert).not.toHaveTextContent("This room is full.");
    expect(screen.getByTestId("terminal-notice-leave")).toBeInTheDocument();
  });
});
