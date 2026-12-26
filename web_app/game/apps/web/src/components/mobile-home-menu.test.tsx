// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MobileHomeMenu } from "./mobile-home-menu.js";

// No automatic cleanup in this workspace's vitest config — unmount each render
// (same discipline as pick-panel.test.tsx) so the shared document body never
// carries the previous render's links into the next query.
afterEach(() => cleanup());

describe("MobileHomeMenu", () => {
  it("keeps the featured-track selector connected to the solo launch route", () => {
    render(<MobileHomeMenu />);
    const launch = screen.getByTestId("mobile-play-solo");
    expect(launch).toHaveAttribute("href", "/play?song=pool-ascend");

    fireEvent.click(screen.getByRole("button", { name: /Feature track 2:/ }));
    expect(screen.getByTestId("mobile-featured-title")).toHaveTextContent(/starting over/i);
    expect(launch).toHaveAttribute("href", "/play?song=pool-starting-over");
  });

  it("renders the key mobile destinations and the player-signal panel", () => {
    render(<MobileHomeMenu />);
    expect(screen.getByTestId("mobile-duel")).toHaveAttribute("href", "/room");
    expect(screen.getByTestId("mobile-library")).toHaveAttribute("href", "/library");
    expect(screen.getByTestId("mobile-import")).toHaveAttribute("href", "/import");
    expect(screen.getByTestId("mobile-settings")).toHaveAttribute("href", "/settings");
    expect(screen.getByRole("region", { name: "Player signal" })).toBeInTheDocument();
    expect(screen.getByText("LAST RUN SCORE")).toBeInTheDocument();
    expect(screen.getByText("TRACK FREQUENCIES")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Track quick select" })).toBeInTheDocument();
  });
});
