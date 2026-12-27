// Task 14 — auth / calibrate / library page fixes.
//
// WHY THESE ARE REAL TEETH:
// - auth: the "signed in" branch keyed on isSupabaseConfigured() alone — a
//   configured-but-signed-out user saw "Signed in." with a Sign out button. The
//   gate now keys on the auth snapshot's userId (useSyncExternalStore, the play
//   page's pattern). The tab treatment (rounded white pill) broke the app's
//   shared .db-chamfer-sm + --you visual contract; the inputs' default white
//   background clashed with the dark field every other page uses.
// - calibrate: FLASH_LEAD_MS is the visible flash window before each beat (the
//   rAF frame math consumes it directly); the plan sets 60 ms. The page content
//   was edge-aligned while every sibling page centers its column — the wrapper
//   is the page's own root div, asserted via the Start button's ancestors.
// - library: the first useEffect called listCharts() and discarded the rows —
//   a duplicate query racing the one that feeds the song-select screen. The
//   assertion is behavioral: with the pixi deps mocked to resolve, EXACTLY ONE
//   call must land (before the fix, the duplicate + the scene path call = 2).
// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ReactNode } from "react";

// ---- mutable mock state ----
let supabaseConfigured = true;
// Reassigned (never mutated): useSyncExternalStore re-renders on snapshot
// REFERENCE change — the real auth module's notify() also rebuilds the object.
let mockAuthSnap: { userId: string | null; email: string | null; runSyncError: null } = {
  userId: null,
  email: null,
  runSyncError: null,
};

vi.mock("../auth/auth.js", () => ({
  isSupabaseConfigured: () => supabaseConfigured,
  isAuthenticated: () => mockAuthSnap.userId !== null,
  signIn: async () => undefined,
  signUp: async () => undefined,
  signOut: async () => undefined,
  subscribeAuth: () => () => undefined,
  getAuthSnapshot: () => mockAuthSnap,
  getServerAuthSnapshot: () => mockAuthSnap,
}));
vi.mock("next/navigation", () => {
  // One stable instance: the real next/navigation useRouter returns a stable
  // reference across renders. A fresh object per call made LibraryPage's
  // `router` effect dep "change" on every render once the mobile-library
  // setState trigger landed (P0-3) — the effect re-ran in a loop and the
  // "exactly once" listCharts invariant counted 14-20 calls.
  const router = { push: () => undefined, replace: () => undefined };
  return { useRouter: () => router };
});
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("../components/route-shell.js", () => ({
  RouteShell: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../calibration-store.js", () => ({
  associateTaps: () => [],
  computeCalibration: () => 0,
  saveCalibration: () => undefined,
  CALIBRATION_KEY: "calibration",
}));
// Library's heavy pixi deps: resolve the scene path so the REAL listCharts call
// site (inside the scene IIFE) runs — that is what makes "exactly once" honest.
const listChartsSpy = vi.fn(async () => [] as never[]);
vi.mock("../library/db.js", () => ({
  listCharts: (...a: unknown[]) => listChartsSpy(...(a as [])),
  importChartWithAudio: async () => ({ chartId: "x" }),
  getAudioForChart: async () => null,
}));
vi.mock("../engine/shared-pixi.js", () => ({
  whenSharedPixiReady: async () => ({ attach: () => undefined, detach: () => undefined }),
  getSharedPixi: () => null,
}));
vi.mock("../engine/atlas.js", () => ({ bakeSpriteAtlas: () => ({}) }));
vi.mock("../engine/screens-songselect.js", () => ({
  buildSongSelectScreen: () => ({ update: () => undefined, destroy: () => undefined }),
  bundledPoolEntries: () => [],
}));

import AuthPage from "./auth/page.js";
import CalibratePage from "./calibrate/page.js";
import { FLASH_LEAD_MS } from "./calibrate/flash-window.js";
import LibraryPage from "./library/page.js";
import { render, cleanup, screen, waitFor } from "@testing-library/react";

afterEach(() => {
  cleanup();
  supabaseConfigured = true;
  mockAuthSnap = { userId: null, email: null, runSyncError: null };
});

describe("Task 14: auth page", () => {
  it("shows the sign-out branch only when authSnap.userId is non-null (was: when merely configured)", () => {
    supabaseConfigured = true;
    mockAuthSnap = { userId: null, email: null, runSyncError: null };
    const { rerender } = render(<AuthPage />);
    expect(screen.queryByText("Signed in. Settings sync to your account.")).toBeNull();
    expect(screen.getByTestId("auth-email")).toBeTruthy();

    mockAuthSnap = { userId: "u-1", email: null, runSyncError: null };
    rerender(<AuthPage />);
    expect(screen.getByText("Signed in. Settings sync to your account.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /sign out/i })).toBeTruthy();
  });

  it("auth tabs use the shared db-chamfer-sm + --you treatment", () => {
    render(<AuthPage />);
    for (const name of [/^sign in$/i, /^sign up$/i]) {
      const tab = screen.getByRole("tab", { name });
      expect(tab.className).toContain("db-chamfer-sm");
      expect(tab.className).not.toContain("rounded-[6px]");
    }
    const active = screen.getByRole("tab", { name: /^sign in$/i, selected: true });
    expect(active.className).toContain("border-[var(--you)]");
    expect(active.className).toContain("text-[var(--you)]");
  });

  it("email/password inputs use var(--surface) background", () => {
    render(<AuthPage />);
    for (const id of ["auth-email", "auth-password"]) {
      const input = document.getElementById(id) as HTMLInputElement;
      expect(input.getAttribute("style")).toContain("var(--surface)");
    }
  });

  it("inputs and submit stay disabled when Supabase is not configured", () => {
    supabaseConfigured = false;
    render(<AuthPage />);
    expect((screen.getByTestId("auth-email") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("auth-password") as HTMLInputElement).disabled).toBe(true);
    const submit = screen.getByRole("button", { name: /sign in/i }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });
});

describe("Task 14: calibrate page", () => {
  it("exports FLASH_LEAD_MS = 60 (the flash window the rAF frame math consumes)", () => {
    expect(FLASH_LEAD_MS).toBe(60);
  });

  it("page content sits in a centered (items-center) wrapper", () => {
    render(<CalibratePage />);
    const start = screen.getByRole("button", { name: /start/i });
    let el: HTMLElement | null = start;
    let found = false;
    while (el && el !== document.body) {
      if (el.className.includes("items-center")) {
        found = true;
        break;
      }
      el = el.parentElement;
    }
    expect(found, "Start button sits inside an items-center wrapper").toBe(true);
  });
});

describe("Task 14: library page", () => {
  it("listCharts is called exactly ONCE through the scene path (duplicate pre-render call removed)", async () => {
    listChartsSpy.mockClear();
    render(<LibraryPage />);
    await waitFor(() => expect(listChartsSpy).toHaveBeenCalledTimes(1));
    // Let any straggler effect fire, then confirm it stayed at one.
    await new Promise((r) => setTimeout(r, 20));
    expect(listChartsSpy).toHaveBeenCalledTimes(1);
  });
});
