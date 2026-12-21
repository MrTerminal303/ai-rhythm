//"use client";
import { useState, useEffect, type ReactNode } from "react";
import Link from "next/link";
import {
  DEFAULT_SETTINGS,
  DEVICE_OFFSET_RANGE_MS,
  getSetting,
  setSetting,
  validateKeybinds,
  type DefaultSettings,
  type Keybinds,
} from "../../settings/settings.js";
import { normalizeBackgroundRule, type BackgroundRule } from "../../settings/background-rule.js";
import { RouteShell } from "../../components/route-shell.js";
import { saveCalibration } from "../../calibration-store.js";
import { isAuthenticated, syncSettingsNow } from "../../auth/auth.js";

const LANE_LABELS = ["Lane 1", "Lane 2", "Lane 3", "Lane 4"];

export default function SettingsPage() {
  const readAll = (): DefaultSettings => ({
    masterVolume: getSetting("masterVolume"),
    musicVolume: getSetting("musicVolume"),
    sfxVolume: getSetting("sfxVolume"),
    deviceCalibrationOffsetMs: getSetting("deviceCalibrationOffsetMs"),
    scrollSpeed: getSetting("scrollSpeed"),
    downscroll: getSetting("downscroll"),
    visualOffsetMs: getSetting("visualOffsetMs"),
    keybinds: getSetting("keybinds"),
    backgroundRule: normalizeBackgroundRule(getSetting("backgroundRule")),
    dividers: getSetting("dividers"),
    keyIndicators: getSetting("keyIndicators"),
    approachTime: getSetting("approachTime"),
    reduceMotion: getSetting("reduceMotion"),
  });

  // W5 T17 / T36/UI1 — wire OS prefers-reduced-motion + in-game toggle
  // to the reduceMotion setting. The system preference is read once on mount
  // and whenever the media query changes; the in-game toggle overrides it.
  const [settings, setSettings] = useState(readAll);
  const [conflict, setConflict] = useState<string | null>(null);
  const [syncDeferredReason, setSyncDeferredReason] = useState<null | "retry" | "invalid-remote">(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || window.matchMedia === undefined) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const setFromSystem = (matches: boolean): void => setSettings((cur) => ({
      ...cur,
      reduceMotion: matches ? true : cur.reduceMotion, // system wins unless toggle is explicitly off
    }));
    // Initial read
    setFromSystem(mq.matches);
    // Listen for changes
    const onChange = (e: MediaQueryListEvent): void => setFromSystem(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const write = <K extends keyof DefaultSettings>(key: K, value: DefaultSettings[K]): void => {
    setSetting(key, value);
    setSettings((cur) => ({ ...cur, [key]: value }));
    // Live-sync: pixi-ambient-stage (and other listeners) re-read on this event.
    window.dispatchEvent(new CustomEvent("duelbeat:settings"));
  };

  const rebind = (kind: keyof Keybinds, index: number, key: string): void => {    const next: Keybinds = { ...settings.keybinds, [kind]: [...settings.keybinds[kind]] };
    next[kind][index] = key.toLowerCase();
    const verdict = validateKeybinds(next);
    if (!verdict.ok) {
      setConflict(verdict.conflict);
      return;
    }
    setConflict(null);
    write("keybinds", next);
  };

  const runSync = async (): Promise<void> => {
    setSyncing(true);
    const result = await syncSettingsNow();
    if (result.ok) {
      setSettings(readAll());
      setSyncDeferredReason(null);
    } else {
      setSyncDeferredReason(
        result.reason === "invalid-remote" ? "invalid-remote" : "retry",
      );
    }
    setSyncing(false);
  };

  const card = "flex flex-col items-center db-hud-panel db-chamfer";
  const cardStyle = { padding: "var(--layout-card-padding)", gap: "var(--layout-card-gap)" };
  const cardTitle = (n: string, label: string): ReactNode => (
    <h2 className="text-xs tracking-[0.2em]" style={{ color: "var(--you)", fontFamily: "var(--font-mono)" }}>
      {n} // {label}
    </h2>
  );
  const volumeRow = (key: "masterVolume" | "musicVolume" | "sfxVolume", label: string): ReactNode => (
    <label key={key} className="flex w-full items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
      <span className="w-24">{label}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        data-testid={`setting-${key}`}
        value={settings[key]}
        onChange={(e) => write(key, Number.parseFloat(e.target.value))}
        className="db-range flex-1"
      />
      <span className="w-10 text-right" style={{ fontFamily: "var(--font-mono)" }}>
        {settings[key].toFixed(2)}
      </span>
    </label>
  );

  return (
    <RouteShell title="Settings" backHref="/">
      <div className="grid w-full grid-cols-1 md:grid-cols-2" style={{ gap: "var(--layout-grid-gap)" }}>
        <section className={card} style={cardStyle} aria-label="Audio mix">
          {cardTitle("01", "AUDIO MIX")}
          {volumeRow("masterVolume", "Master volume")}
          {volumeRow("musicVolume", "Music volume")}
          {volumeRow("sfxVolume", "SFX volume")}
        </section>

<section className={card} style={cardStyle} aria-label="Keybinds">
          {cardTitle("03", "4K KEYBINDS")}
          <div className="flex" style={{ gap: "var(--layout-control-gap)" }}>
            {LANE_LABELS.map((label, i) => (
              <label key={label} className="flex flex-col items-center gap-2">
                <input
                  readOnly
                  data-testid={`keybind-lane-${i}`}
                  value={settings.keybinds.lanes[i] === " " ? "SPC" : settings.keybinds.lanes[i]}
                  onKeyDown={(e) => {
                    e.preventDefault();
                    rebind("lanes", i, e.key);
                  }}
                  className="db-keycap db-chamfer-sm w-14 border px-2 py-3 text-center text-xl"
                  style={{
                    borderColor: "var(--line-bright)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontFamily: "var(--font-mono)",
                    textTransform: "uppercase",
                  }}
                />
                <span className="text-[10px] tracking-[0.14em]" style={{ color: "var(--text-dim)" }}>
                  {label}
                </span>
              </label>
            ))}
          </div>
          {conflict && (
            <p role="alert" data-testid="keybind-conflict" style={{ color: "var(--warn)", fontFamily: "var(--font-mono)" }}>
              "{conflict}" is already bound — pick a different key.
            </p>
          )}
          <button
            type="button"
            data-testid="keybind-reset"
            onClick={() => {
              setConflict(null);
              write("keybinds", DEFAULT_SETTINGS.keybinds);
            }}
            className="db-chamfer-sm cursor-pointer border px-4 py-2 text-sm"
            style={{ borderColor: "var(--line-bright)", background: "var(--surface-alt)", color: "var(--you)" }}
          >
            Reset to defaults
          </button>
                  <div className="flex flex-col" style={{ gap: "var(--layout-control-gap)" }}>
            <button
              type="button"
              data-testid="test-hit-sound"
              className="db-chamfer-sm cursor-pointer border"
              style={{ borderColor: "var(--line-bright)", background: "var(--surface-alt)", color: "var(--you)", padding: "var(--layout-button-padding)" }}
            >
              Test Hit Sound
            </button>
          </div>

        </section>

<section className={card + " md:col-span-2"} style={cardStyle} aria-label="Playfield & Visuals">
          {cardTitle("02", "PLAYFIELD & VISUALS")}
          <div className="grid w-full grid-cols-1 md:grid-cols-2" style={{ gap: "var(--layout-inner-grid-gap)" }}>
            <div className="flex flex-col" style={{ gap: "var(--layout-control-gap)" }}>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <span className="w-24">Scroll speed</span>
                <input
                  type="range"
                  min={0.1}
                  max={2}
                  step={0.05}
                  data-testid="setting-scrollSpeed"
                  value={settings.scrollSpeed}
                  onChange={(e) => write("scrollSpeed", Number.parseFloat(e.target.value))}
                  className="db-range flex-1"
                />
                <span style={{ fontFamily: "var(--font-mono)" }}>{settings.scrollSpeed.toFixed(2)}</span>
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                Downscroll
                <input
                  type="checkbox"
                  data-testid="setting-downscroll"
                  checked={settings.downscroll}
                  onChange={(e) => write("downscroll", e.target.checked)}
                />
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <span className="w-24">Visual offset</span>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  step={1}
                  data-testid="setting-visualOffsetMs"
                  value={settings.visualOffsetMs}
                  onChange={(e) => write("visualOffsetMs", Number.parseInt(e.target.value, 10))}
                  className="db-range flex-1"
                />
                <span className="tabular-nums" style={{ fontFamily: "var(--font-mono)" }}>{settings.visualOffsetMs} ms</span>
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <input
                  type="checkbox"
                  data-testid="setting-keyIndicators"
                  checked={settings.keyIndicators}
                  onChange={(e) => write("keyIndicators", e.target.checked)}
                />
                Key indicators
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <input
                  type="checkbox"
                  data-testid="setting-reduceMotion"
                  checked={settings.reduceMotion}
                  onChange={(e) => write("reduceMotion", e.target.checked)}
                />
                Reduce Motion
              </label>
              <p className="text-xs" style={{ color: "var(--text-dim)" }}>
                Shifts the playfield only — it never changes when a note is judged. Positive = notes
                appear later. Use it if the notes look early or late against the line; use
                "device calibration" when your audio and input disagree.
              </p>
            </div>
            <div className="flex flex-col" style={{ gap: "var(--layout-control-gap)" }}>
              <div className="flex flex-col gap-2 text-xs" style={{ color: "var(--text-dim)" }}>
                <span className="tracking-[0.2em]" style={{ color: "var(--text-soft)" }}>DEVICE TIMING</span>
                <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                  <span className="w-24">Device offset</span>
                  <input
                    type="number"
                    min={-DEVICE_OFFSET_RANGE_MS}
                    max={DEVICE_OFFSET_RANGE_MS}
                    step={1}
                    data-testid="setting-deviceCalibrationOffsetMs"
                    value={settings.deviceCalibrationOffsetMs}
                    onChange={(e) => {
                      const v = Number.parseFloat(e.target.value);
                      if (!Number.isFinite(v) || Math.abs(v) > DEVICE_OFFSET_RANGE_MS) return;
                      saveCalibration(v);
                      setSettings((cur) => ({ ...cur, deviceCalibrationOffsetMs: v }));
                      window.dispatchEvent(new CustomEvent("duelbeat:settings"));
                    }}
                  />
                  <span className="tabular-nums" style={{ fontFamily: "var(--font-mono)" }}>{settings.deviceCalibrationOffsetMs} ms</span>
                </label>
                <Link href="/calibrate" className="text-xs" style={{ color: "var(--you)" }}>
                  Measure it with the calibration metronome →
                </Link>
              </div>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <input
                  type="checkbox"
                  data-testid="setting-dividers"
                  checked={settings.dividers}
                  onChange={(e) => write("dividers", e.target.checked)}
                />
                Lane dividers
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <input
                  type="checkbox"
                  data-testid="setting-keyIndicators"
                  checked={settings.keyIndicators}
                  onChange={(e) => write("keyIndicators", e.target.checked)}
                />
                Key indicators
              </label>
            </div>
          </div>
        </section>

        <section className={card + " md:col-span-2"} style={cardStyle} aria-label="Ambient field & Cloud sync">
          {cardTitle("04", "AMBIENT FIELD & CLOUD SYNC")}
          <div className="grid w-full grid-cols-1 md:grid-cols-2" style={{ gap: "var(--layout-inner-grid-gap)" }}>
            <div className="flex flex-col" style={{ gap: "var(--layout-control-gap)" }}>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <span className="w-20">Style</span>
                <select
                  data-testid="background-style"
                  value={settings.backgroundRule.style}
                  onChange={(e) => write("backgroundRule", { ...settings.backgroundRule, style: e.target.value as BackgroundRule["style"] })}
                  className="rounded-[6px] border px-3 py-1"
                  style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
                >
                  <option value="solid">Solid</option>
                  <option value="grid">Grid + gradients</option>
                  <option value="art">Song art</option>
                </select>
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <span className="w-20">Dim</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  data-testid="background-dim"
                  value={settings.backgroundRule.dim}
                  onChange={(e) => write("backgroundRule", { ...settings.backgroundRule, dim: Number(e.target.value) })}
                  className="db-range flex-1"
                />
                <span style={{ color: "var(--text-dim)" }}>{settings.backgroundRule.dim}</span>
              </label>
              <label className="flex items-center text-sm" style={{ gap: "var(--layout-control-gap)" }}>
                <input
                  type="checkbox"
                  data-testid="background-motion"
                  checked={settings.backgroundRule.motion}
                  onChange={(e) => write("backgroundRule", { ...settings.backgroundRule, motion: e.target.checked })}
                />
                Drift animation
              </label>
              <p className="max-w-md text-xs" style={{ color: "var(--text-dim)" }}>
                Your background is yours — it never changes your opponent's screen.
              </p>
            </div>
            <div className="flex flex-col" style={{ gap: "var(--layout-control-gap)" }}>
              <p data-testid="settings-account-state" className="text-sm" style={{ color: "var(--text-dim)" }}>
                {isAuthenticated() ? "Signed in — settings sync to your account." : "Guest — settings stay on this device."}
              </p>
              <button
                type="button"
                data-testid="settings-sync-now"
                onClick={() => void runSync()}
                disabled={syncing}
                className="db-chamfer-sm w-fit cursor-pointer border px-4 py-2 text-sm disabled:opacity-50"
                style={{ borderColor: "var(--line-bright)", background: "var(--surface-alt)", color: "var(--you)" }}
              >
                {syncing ? "Syncing..." : "Sync now"}
              </button>
              {syncDeferredReason !== null && (
                <p
                  data-testid="settings-sync-deferred"
                  role="status"
                  style={{ color: "var(--warn)", fontFamily: "var(--font-mono)" }}
                >
                  {syncDeferredReason === "invalid-remote"
                    ? "settings sync failed — the stored settings document is invalid, and retrying will not help until it is fixed"
                    : "settings sync deferred — will retry"}
                </p>
              )}
              <Link href="/auth" className="text-sm" style={{ color: "var(--text-dim)" }}>
                {isAuthenticated() ? "Account" : "Sign in to sync"}
              </Link>
            </div>
          </div>
        </section>
      </div>
    </RouteShell>
  );
}