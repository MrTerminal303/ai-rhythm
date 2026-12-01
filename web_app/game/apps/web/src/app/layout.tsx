import type { Metadata } from "next";
import type { ReactNode } from "react";
import AuthBootstrap from "../auth/auth-bootstrap.js";
import { MenuBackground } from "../components/menu-background.js";
import "./globals.css";

export const metadata: Metadata = { title: "duelbeat" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      {/* T1: fonts are self-hosted @font-face (globals.css); the body
          uses --font-display (Space Grotesk) + the mono stack (IBM
          Plex Mono via --font-mono, which HUD/pages already reference).
          No next/font/google imports. */}
      <body style={{ fontFamily: "var(--font-display), var(--font-mono), system-ui, sans-serif" }}>
        <AuthBootstrap />
        {/* W5 T16 (D42): the ONE menù background behind the route shell.
            It reads MY settings rule; the in-match panes render their own.
            T2 removes this + the CSS bg and mounts <PixiAmbientStage/>
            instead — kept here so this commit compiles on its own. */}
        <MenuBackground />
        {children}
      </body>
    </html>
  );
}
