// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { MobileLaneControls } from "./mobile-lane-controls.js";

describe("MobileLaneControls", () => {
  afterEach(cleanup);
  it("sends lane down and up for a normal tap", () => {
    const down = vi.fn();
    const up = vi.fn();
    render(<MobileLaneControls activeLanes={[]} onLaneDown={down} onLaneUp={up} />);
    const pad = screen.getByTestId("mobile-lane-2");
    fireEvent.pointerDown(pad, { pointerId: 12, pointerType: "touch" });
    fireEvent.pointerUp(pad, { pointerId: 12, pointerType: "touch" });
    expect(down).toHaveBeenCalledTimes(1);
    expect(down).toHaveBeenCalledWith(2, expect.any(Number));
    expect(up).toHaveBeenCalledTimes(1);
    expect(up).toHaveBeenCalledWith(2, expect.any(Number));
  });

  it("supports simultaneous fingers on different lanes", () => {
    const down = vi.fn();
    const up = vi.fn();
    render(<MobileLaneControls activeLanes={[]} onLaneDown={down} onLaneUp={up} />);
    fireEvent.pointerDown(screen.getByTestId("mobile-lane-0"), { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerDown(screen.getByTestId("mobile-lane-3"), { pointerId: 2, pointerType: "touch" });
    fireEvent.pointerUp(screen.getByTestId("mobile-lane-3"), { pointerId: 2, pointerType: "touch" });
    fireEvent.pointerUp(screen.getByTestId("mobile-lane-0"), { pointerId: 1, pointerType: "touch" });
    expect(down.mock.calls.map(([lane]) => lane)).toEqual([0, 3]);
    expect(up.mock.calls.map(([lane]) => lane)).toEqual([3, 0]);
  });

  it("prevents a second finger on the same lane from releasing the first finger", () => {
    const down = vi.fn();
    const up = vi.fn();
    render(<MobileLaneControls activeLanes={[]} onLaneDown={down} onLaneUp={up} />);
    const pad = screen.getByTestId("mobile-lane-1");
    fireEvent.pointerDown(pad, { pointerId: 10, pointerType: "touch" });
    fireEvent.pointerDown(pad, { pointerId: 11, pointerType: "touch" });
    fireEvent.pointerUp(pad, { pointerId: 11, pointerType: "touch" });
    expect(down).toHaveBeenCalledTimes(1);
    expect(up).not.toHaveBeenCalled();
    fireEvent.pointerUp(pad, { pointerId: 10, pointerType: "touch" });
    expect(up).toHaveBeenCalledTimes(1);
  });

  it("treats pointer cancellation as release and ignores duplicate lost-capture", () => {
    const down = vi.fn();
    const up = vi.fn();
    render(<MobileLaneControls activeLanes={[]} onLaneDown={down} onLaneUp={up} />);
    const pad = screen.getByTestId("mobile-lane-1");
    fireEvent.pointerDown(pad, { pointerId: 7, pointerType: "touch" });
    fireEvent.pointerCancel(pad, { pointerId: 7, pointerType: "touch" });
    fireEvent.lostPointerCapture(pad, { pointerId: 7, pointerType: "touch" });
    expect(up).toHaveBeenCalledTimes(1);
    expect(up).toHaveBeenCalledWith(1, expect.any(Number));
  });

  it("does not accept input while disabled", () => {
    const down = vi.fn();
    const up = vi.fn();
    render(<MobileLaneControls activeLanes={[]} disabled onLaneDown={down} onLaneUp={up} />);
    fireEvent.pointerDown(screen.getByTestId("mobile-lane-0"), { pointerId: 1, pointerType: "touch" });
    expect(down).not.toHaveBeenCalled();
    expect(screen.getByTestId("mobile-lane-0")).toBeDisabled();
  });
});
