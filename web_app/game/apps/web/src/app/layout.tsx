import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter, JetBrains_Mono } from "next/font/google";
import AuthBootstrap from "../auth/auth-bootstrap.js";
import { MenuBackground } from "../components/menu-background.js";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = { title: "duelbeat" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body style={{ fontFamily: "var(--font-inter), system-ui, sans-serif" }}>
        <AuthBootstrap />
        {/* W5 T16 (D42): the ONE menù background behind the route shell.
            It reads MY settings rule; the in-match panes render their own. */}
        <MenuBackground />
        {children}
      </body>
    </html>
  );
}
