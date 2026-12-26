// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MobileLibrary } from "./mobile-library.js";
import type { ImportedEntry } from "../engine/screens-songselect.js";

// next/navigation's useRouter() throws in a bare (non-App-Router) render;
// stub it (library.test.tsx pattern) so MobileLibrary renders under RTL.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

// The component merges bundledPoolEntries() + imported; to reach the
// empty state ("No playable tracks yet") the bundled merge must be empty.
vi.mock("../engine/screens-songselect.js", () => ({
  bundledPoolEntries: () => [],
}));

const pushMock = vi.hoisted(() => vi.fn());

// No automatic cleanup in this workspace's vitest config — unmount each render
// (same discipline as mobile-home-menu.test.tsx) so the shared document body
// never carries the previous render's links into the next query.
afterEach(() => cleanup());

const imported: ImportedEntry[] = [
  {
    id: "chart-1",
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
  it("renders the library component and the track list with card structure", () => {
    render(<MobileLibrary imported={imported} />);
    expect(screen.getByTestId("mobile-library")).toBeInTheDocument();
    const cards = document.querySelectorAll(".mobile-track-card");
    expect(cards.length).toBeGreaterThan(0);
    // Each card has cover/details/play-button structure.
    expect(document.querySelector(".mobile-track-card__cover")).not.toBeNull();
    expect(document.querySelector(".mobile-track-card__details")).not.toBeNull();
    expect(document.querySelector(".mobile-track-card__play")).not.toBeNull();
    // Primary action: first track's play button, aria-label `Play <title>`.
    expect(screen.getByRole("button", { name: /Play Ascending/i })).toBeInTheDocument();
  });

  it("navigates to import and back home", () => {
    render(<MobileLibrary imported={[]} />);
    // Empty state present when no entries exist.
    expect(screen.getByText(/No playable tracks yet/i)).toBeInTheDocument();
    // Toolbar IMPORT button → /import.
    const importBtn = screen.getByRole("button", { name: /＋ IMPORT/ });
    importBtn.click();
    expect(pushMock).toHaveBeenCalledWith("/import");
    // Back button → "/" (main menu).
    const backBtn = screen.getByRole("button", { name: /Back to main menu/ });
    backBtn.click();
    expect(pushMock).toHaveBeenCalledWith("/");
  });

  it("shows the empty state when no entries exist", () => {
    render(<MobileLibrary imported={[]} />);
    expect(screen.getByText(/No playable tracks yet/i)).toBeInTheDocument();
  });
});
