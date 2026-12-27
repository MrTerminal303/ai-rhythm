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
import { act, cleanup, render } from "@testing-library/react";
import { afterEach } from "vitest";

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

  afterEach(() => {
    cleanup();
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


  it("plays the SFX preview from the click gesture using master and SFX volume", async () => {
    const gainParam = {
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    };
    const gainNodes = [0, 1, 2].map(() => ({
      gain: { ...gainParam },
      connect: vi.fn(),
    }));
    const oscillator = {
      type: "sine",
      frequency: { ...gainParam },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as null | (() => void),
    };
    const context = {
      currentTime: 10,
      destination: {},
      state: "running",
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createGain: vi.fn().mockImplementation(() => gainNodes.shift()),
      createOscillator: vi.fn().mockReturnValue(oscillator),
    };
    class FakeAudioContext {
      constructor() { return context as unknown as FakeAudioContext; }
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    mockStore.masterVolume = 0.7;
    mockStore.sfxVolume = 0.4;

    try {
      const { findByTestId, getByTestId } = render(<SettingsPage />);
      const button = getByTestId("test-hit-sound") as HTMLButtonElement;
      button.click();
      await findByTestId("test-hit-sound");
      expect(context.resume).toHaveBeenCalledTimes(1);
      expect(context.createOscillator).toHaveBeenCalledTimes(1);
      expect(oscillator.start).toHaveBeenCalledWith(10);
      expect(oscillator.stop).toHaveBeenCalledWith(10.13);
      expect(context.createGain).toHaveBeenCalledTimes(3);
      // Master and SFX gain use the currently saved settings, each separately.
      expect(gainParam.setValueAtTime).toHaveBeenCalledWith(0.7, 10);
      expect(gainParam.setValueAtTime).toHaveBeenCalledWith(0.4, 10);
      expect(oscillator.onended).toEqual(expect.any(Function));
      await act(async () => {
        oscillator.onended?.();
      });
      expect(context.close).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("announces when AudioContext is unavailable instead of silently doing nothing", async () => {
    vi.stubGlobal("AudioContext", undefined);
    try {
      const { getByTestId, findByTestId } = render(<SettingsPage />);
      (getByTestId("test-hit-sound") as HTMLButtonElement).click();
      // React 19 schedules the handler's setState; the error paragraph lands
      // on a later tick, so the assertion must await it (same pattern as the
      // SFX-preview test above).
      const error = await findByTestId("test-hit-sound-error");
      expect(error.textContent).toContain("unavailable");
    } finally {
      vi.unstubAllGlobals();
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

  it("renders one key-indicator control and the project credit/licence inventory", () => {
    const { getAllByTestId, getByTestId, getByText } = render(<SettingsPage />);
    expect(getAllByTestId("setting-keyIndicators")).toHaveLength(1);
    expect(getByTestId("settings-credits")).toBeInTheDocument();
    expect(getByText(/Free Rhythm Game Music Pack 1/)).toBeInTheDocument();
    expect(getByText(/Space Grotesk/)).toBeInTheDocument();
    expect(getByText(/Ensomi R2/)).toBeInTheDocument();
  });

});
