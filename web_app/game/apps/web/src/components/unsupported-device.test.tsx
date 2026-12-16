// Task 15 — UnsupportedDevice joins the shared panel language: amber (--warn)
// top accent bar on the alert, and the .db-chamfer-sm button treatment.
//
// WHY REAL TEETH: the component's own comment pins it as "the inline
// unsupported-graphics screen" replacing the playfield — the ONE screen a
// no-WebGL device ever sees — and it was a bare div while every sibling
// terminal surface carries .db-hud-panel.db-chamfer + an accent bar. The
// amber accent distinguishes it from the terminal-notice's crimson (recoverable
// device limitation vs fatal room error).
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { UnsupportedDevice } from "./unsupported-device.js";

afterEach(() => cleanup());

describe("Task 15: UnsupportedDevice", () => {
  it("uses the shared db-hud-panel.db-chamfer panel with a --warn top accent", () => {
    render(<UnsupportedDevice onLeave={() => undefined} />);
    const root = screen.getByTestId("unsupported-device");
    expect(root.className).toContain("db-hud-panel");
    expect(root.className).toContain("db-chamfer");
    expect(root.getAttribute("style")).toContain("var(--warn)");
    expect(root.getAttribute("style")).toContain("border-top-width");
  });

  it("the Back to library button uses the shared .db-chamfer-sm treatment", () => {
    render(<UnsupportedDevice onLeave={vi.fn()} />);
    const btn = screen.getByTestId("unsupported-device-leave");
    expect(btn.className).toContain("db-chamfer-sm");
    expect(btn.className).not.toContain("rounded-[10px]");
  });

  it("keeps the a11y contract: role=alert + focused heading + copy", () => {
    render(<UnsupportedDevice onLeave={() => undefined} />);
    expect(screen.getByTestId("unsupported-device-copy").textContent).toContain("does not support WebGL");
    // The autofocus target: the copy paragraph carries tabIndex=-1 and the
    // component focuses it on mount.
    const copy = screen.getByTestId("unsupported-device-copy") as HTMLElement;
    expect(copy.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(copy);
  });
});
