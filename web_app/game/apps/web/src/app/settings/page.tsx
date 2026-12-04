"use client";

// W3 T22 (B5): /settings — local-first (every control writes its envelope immediately).
// Groups per the §18 minimum; keybinds + device offset are the two documented C10
// exceptions. W3 T23 (B6) wires the real cloud channel: "Sync now" runs the merge against
// `profiles.settings` and the deferred notice reflects the outcome.
import { useState, type ReactNode } from "react";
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
  /** the synced keys, read from the store — one definition for initial state and re-read */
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
  });
  const [settings, setSettings] = useState(readAll);
  const [conflict, setConflict] = useState<string | null>(null);
  // F2 (final review): the deferred notice must be branch-correct. "invalid-remote" means the
  // remote document itself is malformed — retrying cannot fix it; "not-converged"/"network"
  // are transient and a later sync genuinely re-runs the loop. Track the reason, not just a
  // boolean, so the two notices render distinct text.
  const [syncDeferredReason, setSyncDeferredReason] = useState<null | "retry" | "invalid-remote">(null);
  const [syncing, setSyncing] = useState(false);

  /** every control writes its own envelope immediately — the local-first contract */
  const write = <K extends keyof DefaultSettings>(key: K, value: DefaultSettings[K]): void => {
    setSetting(key, value);
    setSettings((cur) => ({ ...cur, [key]: value }));
  };

  const rebind = (kind: keyof Keybinds, index: number, key: string): void => {
    const next: Keybinds = { ...settings.keybinds, [kind]: [...settings.keybinds[kind]] };
    next[kind][index] = key.toLowerCase();
    const verdict = validateKeybinds(next);
    if (!verdict.ok) {
      setConflict(verdict.conflict); // rejected — nothing is persisted
      return;
    }
    setConflict(null);
    write("keybinds", next);
  };

  const runSync = async (): Promise<void> => {
    setSyncing(true);
    // B6 (T23): the real channel — read/merge/write/re-read against profiles.settings, and a
    // confirmed sync adopts a remote-won calibration offset into the gameplay read path.
    const result = await syncSettingsNow();
    if (result.ok) {
      // the sync may have rewritten the document (or adopted a remote offset) — re-read it so
      // the controls show what is now stored, rather than the pre-sync values
      setSettings(readAll());
      setSyncDeferredReason(null); // only ok:true clears the notice
    } else {
      // F2 (final review): "invalid-remote" is not transient — a later sync re-runs the same
      // read against the same malformed document and fails the same way. "not-converged" and
      // "network" are the retryable class. Branch the notice on the reason, not on ok alone.
      setSyncDeferredReason(
        result.reason === "invalid-remote" ? "invalid-remote" : "retry",
      );
    }
    setSyncing(false);
  };

  // Task 9b — the /settings chamfered card grid (spec §4.8). One heading per
  // card, G5: the two former `Playfield` sections are MERGED into one
  // Playfield & Visuals card (its interior is a 1/2-column grid). Every
  // input keeps its data-testid + onChange verbatim.
  const card = "flex flex-col items-center gap-3 db-hud-panel db-chamfer p-6";
  const cardTitle = (n: string, label: string): ReactNode => (
    <h2 className="text-xs tracking-[0.2em]" style={{ color: "var(--you)", fontFamily: "var(--font-mono)" }}>
      {n} // {label}
    </h2>
  );
  const volumeRow = (key: "masterVolume" | "musicVolume" | "sfxVolume", label: string): ReactNode => (
    <label key={key} className="flex w-full items-center gap-3 text-sm">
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
      <div className="grid w-full grid-cols-1 gap-6 md:grid-cols-2">
        <section className={card} aria-label="Audio mix">
          {cardTitle("01", "AUDIO MIX")}
          {volumeRow("masterVolume", "Master volume")}
          {volumeRow("musicVolume", "Music volume")}
          {volumeRow("sfxVolume", "SFX volume")}
        </section>

        <section className={card} aria-label="Playfield & Visuals">
          {cardTitle("02", "PLAYFIELD & VISUALS")}
          <div className="grid w-full grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-4">
              <label className="flex items-center gap-3 text-sm">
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
              <label className="flex items-center gap-3 text-sm">
                Downscroll
                <input
                  type="checkbox"
                  data-testid="setting-downscroll"
                  checked={settings.downscroll}
                  onChange={(e) => write("downscroll", e.target.checked)}
                />
              </label>
              <label className="flex items-center gap-3 text-sm">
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
                <span style={{ fontFamily: "var(--font-mono)" }}>{settings.visualOffsetMs} ms</span>
              </label>
              <p className="text-xs" style={{ color: "var(--text-dim)" }}>
                Shifts the playfield only — it never changes when a note is judged. Positive = notes
                appear later. Use it if the notes look early or late against the line; use
                &ldquo;device calibration&rdquo; when your audio and input disagree.
              </p>
            </div>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2 text-xs" style={{ color: "var(--text-dim)" }}>
                <span className="tracking-[0.2em]" style={{ color: "var(--text-soft)" }}>DEVICE TIMING</span>
                <label className="flex items-center gap-3 text-sm">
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
                      // R6: write through saveCalibration so BOTH stores carry the value — it
                      // writes the legacy key (the gameplay read path via loadCalibration) AND
                      // mirrors into the envelope.
                      saveCalibration(v);
                      setSettings((cur) => ({ ...cur, deviceCalibrationOffsetMs: v }));
                    }}
                  />
                </label>
                <Link href="/calibrate" className="text-xs" style={{ color: "var(--you)" }}>
                  Measure it with the calibration metronome →
                </Link>
              </div>
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  data-testid="setting-dividers"
                  checked={settings.dividers}
                  onChange={(e) => write("dividers", e.target.checked)}
                />
                Lane dividers
              </label>
              <label className="flex items-center gap-3 text-sm">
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

        <section className={card} aria-label="Keybinds">
          {cardTitle("03", "4K KEYBINDS")}
          <div className="flex gap-3">
            {LANE_LABELS.map((label, i) => (
              <label key={label} className="flex flex-col items-center gap-2">
                <input
                  readOnly
                  data-testid={`keybind-lane-${i}`}
                  value={settings.keybinds.lanes[i]}
                  onKeyDown={(e) => {
                    e.preventDefault(); // capture the next key — never let it scroll or submit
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
              &quot;{conflict}&quot; is already bound — pick a different key.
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
            style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
          >
            Reset to defaults
          </button>
        </section>

        {/* W5 T16 — the menù background rule (D42). PRESENTATION only (C10):
            the rule never reaches the input path. In multiplayer the sender's
            own rule rides `set_presentation_settings` — each pane renders from
            its OWN rule. */}
        <section className={card} aria-label="Ambient field & Cloud sync">
          {cardTitle("04", "AMBIENT FIELD & CLOUD SYNC")}
          <div className="grid w-full grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-4">
              <label className="flex items-center gap-3 text-sm">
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
              <label className="flex items-center gap-3 text-sm">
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
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  data-testid="background-motion"
                  checked={settings.backgroundRule.motion}
                  onChange={(e) => write("backgroundRule", { ...settings.backgroundRule, motion: e.target.checked })}
                />
                Drift animation
              </label>
              <p className="max-w-md text-xs" style={{ color: "var(--text-dim)" }}>
                Your background is yours — it never changes your opponent&apos;s screen.
              </p>
            </div>
            <div className="flex flex-col gap-3">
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
                {syncing ? "Syncing…" : "Sync now"}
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
