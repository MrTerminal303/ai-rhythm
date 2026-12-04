"use client";

// W3 T23 (B6): /auth — sign in, sign up, sign out. Guest stays the DEFAULT path: nothing here
// runs until the user acts, and the landing page is unchanged for a visitor who never comes here.
//
// The session is read through useSyncExternalStore so the page follows onAuthStateChange —
// one store, one subscription, no per-page auth polling.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  getAuthSnapshot,
  getServerAuthSnapshot,
  initAuthAndAutomation,
  isSupabaseConfigured,
  signIn,
  signOut,
  signUp,
  subscribeAuth,
} from "../../auth/auth.js";

const CARD = { borderColor: "var(--line)", background: "var(--surface)" } as const;
// W5 T17 fix round 1 (M-5): Tailwind v4 puts utilities in `@layer utilities`;
// the bare author-level `:focus-visible` rule in globals.css is unlayered, so
// it beats every layer regardless of specificity. The ring utilities were
// therefore losing — the field got BOTH outlines. The global ring is the app's
// ONE ring (WCAG 2.4.7/2.4.11); FIELD_CLASS keeps no ring utility and no
// `outline-none`.
const FIELD_CLASS = "w-full rounded-[6px] border px-3 py-2 text-sm";
// Task 9b — the segmented mode-switcher tab: active = cyan text on a brighter
// chamfered plate, inactive = dim. The button keeps its `auth-toggle-mode`
// testid; the visual tab state is cosmetic.
const TAB_CLASS = (active: boolean): string =>
  `db-chamfer-sm flex-1 border px-3 py-2 text-xs tracking-[0.14em] transition-colors duration-200 ${active ? "cursor-pointer" : "cursor-pointer opacity-60"}`;

export default function AuthPage() {
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getServerAuthSnapshot);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    initAuthAndAutomation(); // idempotent; arms the session listener + the sync channels
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setNotice(null);
      setBusy(true);
      const result = mode === "signin" ? await signIn(email, password) : await signUp(email, password);
      if (!mountedRef.current) return;
      setBusy(false);
      if (!result.ok) {
        setError(result.error ?? "Something went wrong.");
        return;
      }
      setPassword("");
      // A confirmation-email project returns no session on sign-up; say so rather than
      // pretending the user is signed in.
      if (mode === "signup" && !getAuthSnapshot().userId) {
        setNotice("Check your email to confirm your account, then sign in.");
        setMode("signin");
      } else {
        setNotice("Signed in — settings will sync on this device.");
      }
    },
    [email, mode, password],
  );

  const doSignOut = useCallback(async () => {
    setError(null);
    setNotice(null);
    await signOut();
    if (mountedRef.current) setNotice("Signed out. Local settings are kept.");
  }, []);

  const configured = isSupabaseConfigured();
  // Task 9b — the segmented SIGN IN / CREATE ACCOUNT tabs. The INACTIVE side
  // is the click target (keeps the `auth-toggle-mode` testid + its
  // error/notice-clearing handler); the active side is a non-interactive
  // plate, so there is exactly one switch control in the DOM.
  const tabStyle = (active: boolean): React.CSSProperties => ({
    borderColor: active ? "var(--you)" : "var(--line)",
    background: active ? "var(--surface-alt)" : "var(--surface)",
    color: active ? "var(--you)" : "var(--text-dim)",
    fontFamily: "var(--font-mono)",
    letterSpacing: "0.14em",
  });

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-4">
      {/* Task 9b — the pilot-identity frame: ONE chamfered HUD panel for the
          header, the status pill, and the auth card. */}
      <div className="db-hud-panel db-chamfer flex w-full max-w-md flex-col gap-5 p-8">
        <div className="flex items-center justify-between">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] tracking-[0.2em]" style={{ color: "var(--text-soft)", fontFamily: "var(--font-mono)" }}>
              DUELBEAT // PILOT IDENTITY // CLOUD SYNC
            </span>
            <h1 className="text-3xl font-semibold uppercase leading-tight tracking-tight" style={{ color: "var(--text)", fontFamily: "var(--font-display)" }}>
              Pilot Identity
            </h1>
          </div>
          {/* guest-mode status indicator (spec §4.8) */}
          <span
            className="db-chamfer-sm px-3 py-2 text-[10px] tracking-[0.14em]"
            style={tabStyle(auth.userId !== undefined)}
          >
            {auth.userId ? "● LINKED" : "○ GUEST"}
          </span>
        </div>

        {!configured && (
          <p
            data-testid="auth-unconfigured"
            className="max-w-md rounded-[10px] border px-4 py-3 text-center text-sm"
            style={{ ...CARD, color: "var(--text-dim)" }}
          >
            Accounts are not configured in this build — you can play as a guest. Your settings and
            runs stay on this device.
          </p>
        )}

        {auth.userId ? (
          <section className="flex w-full flex-col items-center gap-4" aria-label="Signed in">
            <p data-testid="auth-signed-in" className="text-sm" style={{ color: "var(--text)" }}>
              Signed in as <span style={{ fontFamily: "var(--font-mono)" }}>{auth.email ?? auth.userId}</span>
            </p>
            <button
              type="button"
              data-testid="auth-sign-out"
              onClick={() => void doSignOut()}
              className="db-chamfer-sm cursor-pointer border px-6 py-3 text-sm"
              style={{ ...CARD, color: "var(--text)" }}
            >
              Sign out
            </button>
            <Link href="/settings" className="text-sm" style={{ color: "var(--text-dim)" }}>
              Settings and sync
            </Link>
          </section>
        ) : (
          <form
            onSubmit={(e) => void submit(e)}
            className="flex w-full flex-col gap-4"
            style={{ ...CARD }}
            aria-label={mode === "signin" ? "Sign in" : "Sign up"}
          >
            <div className="flex gap-2">
              <span
                aria-hidden
                className={TAB_CLASS(mode === "signin")}
                style={tabStyle(mode === "signin")}
              >
                SIGN IN
              </span>
              <button
                type="button"
                aria-pressed={mode === "signup"}
                data-testid="auth-toggle-mode"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setMode((m) => (m === "signin" ? "signup" : "signin"));
                }}
                className={TAB_CLASS(mode === "signup")}
                style={tabStyle(mode === "signup")}
              >
                CREATE ACCOUNT
              </button>
            </div>

            <h2 className="text-lg" style={{ fontFamily: "var(--font-display)" }}>
              {mode === "signin" ? "Sign in" : "Create an account"}
            </h2>

            <label className="flex flex-col gap-1 text-sm" htmlFor="auth-email">
              Email
              <input
                id="auth-email"
                type="email"
                data-testid="auth-email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={FIELD_CLASS}
                style={{ borderColor: "var(--line)", color: "var(--text)" }}
              />
            </label>

            <label className="flex flex-col gap-1 text-sm" htmlFor="auth-password">
              Password
              <input
                id="auth-password"
                type="password"
                data-testid="auth-password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={FIELD_CLASS}
                style={{ borderColor: "var(--line)", color: "var(--text)" }}
              />
            </label>

            {error && (
              <p role="alert" data-testid="auth-error" className="text-sm" style={{ color: "var(--warn)" }}>
                {error}
              </p>
            )}
            {notice && (
              <p role="status" data-testid="auth-notice" className="text-sm" style={{ color: "var(--text-dim)" }}>
                {notice}
              </p>
            )}

            <button
              type="submit"
              data-testid="auth-submit"
              disabled={busy || !configured}
              className="db-chamfer-sm cursor-pointer border px-6 py-3 text-sm disabled:opacity-50"
              style={{ ...CARD, color: "var(--you)", letterSpacing: "0.08em", fontFamily: "var(--font-mono)" }}
            >
              {busy ? "Working…" : mode === "signin" ? "Sign in" : "Create account"}
            </button>
          </form>
        )}
      </div>

      <p className="text-center text-sm" style={{ color: "var(--text-dim)" }}>
        Playing as a guest always works — nothing is uploaded from a guest session.
      </p>
      <Link href="/" className="text-sm" style={{ color: "var(--text-dim)" }}>
        Back
      </Link>
    </main>
  );
}
