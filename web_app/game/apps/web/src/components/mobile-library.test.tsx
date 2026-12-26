// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MobileLibrary } from "./mobile-library.js";
import type { ImportedEntry } from "../engine/screens-songselect.js";

// No automatic cleanup in this workspace's vitest config — unmount each render
// (same discipline as mobile-home-menu.test.tsx) so the shared document body
// never carries the previous render's links into the next query.
afterEach(() => cleanup());

const bundled: ImportedEntry[] = [
  {
    id: "pool-ascend",
    poolId: "pool-ascend",
    title: "Ascending",
    artist: "Built-in",
    bpm: 120,
    durationMs: 120000,
    noteCount: 400,
    previewMs: 0,
    difficulty: "",
    bins: [],
  },
];

describe("MobileLibrary", () => {
  it("renders the track list with each card linked to its play route", () => {
    render(<MobileLibrary imported={bundled} />);
    expect(screen.getByTestId("mobile-library")).toBeInTheDocument();
    const cards = screen.getAllByTestId("mobile-track-card");
    expect(cards.length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Play Ascending/i })).toBeInTheDocument();
  });

  it("navigates back to home on back button", () => {
    const { unmount } = render(<MobileLibrary imported={bundled} />);
    fireEvent.click(screen.getByRole("button", { name: /Back to main menu/i }));
    expect(screen.getByTestId("mobile-play-solo")).not.toBeInTheDocument();
    unmount();
  });

  it("shows an empty state when no entries exist", () => {
    render(<MobileLibrary imported={[]} />);
    expect(screen.getByText(/No playable tracks yet/i)).toBeInTheDocument();
  });
});
