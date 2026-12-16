"use client";

// W5 T8 — the inline unsupported-graphics screen. The page renders this when
// `probeGraphicsTier` returns "unsupported": the renderer is the page's OWN
// canvas, and there is no other way to draw it, so the playfield is replaced
// by this alert (not a second route). a11y: role="alert" + an autofocus
// target so screen readers announce the screen and keyboard focus lands on
// the primary control; high-contrast text via --text on --bg.

import { useEffect, useRef } from "react";

export function UnsupportedDevice({ onLeave }: { onLeave?: () => void }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // Focus the alert heading so the page is keyboard-reachable on mount.
    ref.current?.focus();
  }, []);
  return (
    <div
      role="alert"
      data-testid="unsupported-device"
      className="flex flex-col items-center gap-4 db-hud-panel db-chamfer p-6 text-center"
      style={{
        borderTopColor: "var(--warn)",
        borderTopWidth: "3px",
        color: "var(--text)",
        fontFamily: "var(--font-mono)",
      }}
    >
      <p
        ref={ref}
        tabIndex={-1}
        data-testid="unsupported-device-copy"
        style={{ color: "var(--text)", fontSize: "1.125rem", margin: 0 }}
      >
        Your device does not support WebGL
      </p>
      <p style={{ color: "var(--text-dim)", maxWidth: "28rem" }}>
        The game needs a hardware-accelerated 3D context to render. Try a
        newer browser or enable hardware acceleration in your graphics
        settings.
      </p>
      <button
        type="button"
        data-testid="unsupported-device-leave"
        onClick={onLeave}
        className="db-chamfer-sm cursor-pointer border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
      >
        Back to library
      </button>
    </div>
  );
}
