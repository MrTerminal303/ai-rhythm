// Task 12 — settings page: duelbeat:settings dispatch on write (live-sync for
// pixi-ambient-stage) and the "SPC" readout for a spacebar keybind.
// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";

const setSetting = vi.fn();
const mockStore: Record<string, unknown> = {};
vi.mock("../../settings/settings.js", () => ({
  DEFAULT_SETTINGS: {
    masterVolume: 80, musicVolume: 80, sfxVolume: 80,
    deviceCalibrationOffsetMs: 0, scrollSpeed: 30, downscroll: false,
    visualOffsetMs: 0, keybinds: { lanes: ["d", "f", "j", "k"] },
    dividers: false, keyIndicators: false, approachTime: "normal", reduceMotion: false,
  },
  DEVICE_OFFSET_RANGE_MS: 300,
  getSetting: (k: string) => mockStore[k],
  setSetting: (k: string, v: unknown) => {
    mockStore[k] = v;
    setSetting(k, v);
  },
  validateKeybinds: () => ({ ok: true }),
}));
vi.mock("../../settings/background-rule.js", () => ({
  normalizeBackgroundRule: (r: unknown) => r,
  DEFAULT_BACKGROUND_RULE: { kind: "grid" },
}));
vi.mock("../../calibration-store.js", () => ({ saveCalibration: vi.fn() }));
vi.mock("../../auth/auth.js", () => ({
  isAuthenticated: () => false,
  syncSettingsNow: async () => ({ ok: true }),
}));
vi.mock("../../components/route-shell.js", () => ({
  RouteShell: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

import SettingsPage from "./page.js";
import { render } from "@testing-library/react";

describe("Task 12: settings page", () => {
  beforeEach(() => {
    for (const k of Object.keys(mockStore)) delete mockStore[k];
    Object.assign(mockStore, {
      masterVolume: 80, musicVolume: 80, sfxVolume: 80,
      deviceCalibrationOffsetMs: 0, scrollSpeed: 30, downscroll: false,
      visualOffsetMs: 0, keybinds: { lanes: ["d", "f", "j", " "] },
      dividers: false, keyIndicators: false, approachTime: "normal", reduceMotion: false,
      backgroundRule: { style: "grid", cloud: false },
    });
    setSetting.mockClear();
  });

  it("dispatches duelbeat:settings on every write() (live-sync)", () => {
    const events: string[] = [];
    const onEv = (e: Event): void => {
      events.push(e.type);
    };
    window.addEventListener("duelbeat:settings", onEv);
    try {
      render(<SettingsPage />);
      const cb = document.querySelector('[data-testid="setting-dividers"]') as HTMLInputElement;
      expect(cb).not.toBeNull();
      cb.click();
      expect(events.filter((t) => t === "duelbeat:settings").length).toBeGreaterThanOrEqual(1);
      expect(setSetting).toHaveBeenCalled();
    } finally {
      window.removeEventListener("duelbeat:settings", onEv);
    }
  });

  it("renders a spacebar keybind as SPC", () => {
    render(<SettingsPage />);
    const lane3 = document.querySelector('[data-testid="keybind-lane-3"]') as HTMLInputElement;
    expect(lane3).not.toBeNull();
    expect(lane3.value).toBe("SPC");
    const lane0 = document.querySelector('[data-testid="keybind-lane-0"]') as HTMLInputElement;
    // The input's DOM value is the stored key ("d"); uppercase is CSS-only.
    expect(lane0.value).toBe("d");
  });
});
