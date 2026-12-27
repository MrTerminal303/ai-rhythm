import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import AuthBootstrap from "../auth/auth-bootstrap.js";
import { PixiAmbientStage } from "../components/pixi-ambient-stage.js";
import "./globals.css";

export const metadata: Metadata = { title: "duelbeat" };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      {/* T1: fonts are self-hosted @font-face (globals.css); the body
          uses --font-display (Space Grotesk) + the mono stack (IBM
          Plex Mono via --font-mono, which HUD/pages already reference).
          No next/font/google imports. */}
      <body style={{ fontFamily: "var(--font-display), var(--font-mono), system-ui, sans-serif" }}>
        <AuthBootstrap />
        {/* W2 visual upgrade (Task 2): the ONE global PixiAmbientStage — a
            single 1920×1080 WebGL canvas behind every route. It replaces the
            CSS-only MenuBackground (Task 1's mount, now deleted). The stage
            registers itself in shared-pixi.ts; later tasks attach their
            interactive scenes to the same Application (no second GL context).
            The /play route pauses it (Task 7 handoff) so the gameplay
            renderer owns the active context. */}
        <PixiAmbientStage />
        {children}
      </body>
    </html>
  );
}
