import { GAME_NAME } from "@airhythm/shared";
import Link from "next/link";
import { RouteShell } from "../components/route-shell.js";

export default function Landing() {
  return (
    <RouteShell title={GAME_NAME}>
      <Link
        href="/room"
        data-testid="landing-room"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--energy)" }}
      >
        Play with a friend
      </Link>
      <Link
        href="/play"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--you)" }}
      >
        Play solo
      </Link>
      <Link
        href="/calibrate"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
      >
        Calibrate
      </Link>
      <Link
        href="/import"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
      >
        Import
      </Link>
      <Link
        href="/library"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
      >
        Library
      </Link>
      <Link
        href="/settings"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
      >
        Settings
      </Link>
      <Link
        href="/auth"
        data-testid="landing-account"
        className="rounded-[10px] border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
      >
        Account
      </Link>
      <p className="text-sm" style={{ color: "var(--text-dim)" }}>
        4-key rhythm game — D F J K
      </p>
    </RouteShell>
  );
}
