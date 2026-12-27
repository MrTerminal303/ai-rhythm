"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  isSupabaseConfigured,
  signIn,
  signUp,
  signOut as supabaseSignOut,
  subscribeAuth,
  getAuthSnapshot,
  getServerAuthSnapshot,
} from "../../auth/auth.js";
import { RouteShell } from "../../components/route-shell.js";
import Link from "next/link";

const FIELD_CLASS = "rounded-[6px] border px-3 py-2 text-sm w-full";

export default function AuthPage() {
  const router = useRouter();
  const configured = isSupabaseConfigured();
  // The signed-in gate keys on the auth SNAPSHOT (userId), not on Supabase being
  // configured — a configured project still starts signed out.
  const authSnap = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getServerAuthSnapshot);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const tabStyle = (active: boolean) =>
    `db-chamfer-sm px-4 py-2 text-sm border transition-colors ${active
      ? "border-[var(--you)] text-[var(--you)]"
      : "text-[var(--text-soft)] hover:border-[var(--you)]"}`;

  const TAB_CLASS = "flex gap-2";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === "signin") {
        await signIn(email, password);
      } else {
        await signUp(email, password);
      }
      router.push("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auth failed");
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    await supabaseSignOut();
    router.push("/");
    router.refresh();
  };

  return (
    <RouteShell title={configured ? "Account" : "Sign in"} backHref="/">
      {configured && authSnap.userId !== null ? (
        <div className="flex flex-col items-center max-w-md w-full" style={{ gap: "var(--layout-section-gap)" }}>
          <p className="text-sm" style={{ color: "var(--text-dim)" }}>
            Signed in. Settings sync to your account.
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="db-chamfer-sm w-full border text-base"
            style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line-bright)", background: "var(--surface-alt)", color: "var(--warn)" }}
          >
            Sign out
          </button>
          <Link href="/settings" className="text-sm" style={{ color: "var(--you)" }}>
            Manage settings →
          </Link>
        </div>
      ) : (
        <div className="flex flex-col max-w-md w-full" style={{ gap: "var(--layout-section-gap)" }}>
          <div className={TAB_CLASS} role="tablist" aria-label="Auth mode">
            <button
              role="tab"
              aria-selected={mode === "signin"}
              onClick={() => setMode("signin")}
              className={tabStyle(mode === "signin")}
            >
              Sign in
            </button>
            <button
              role="tab"
              aria-selected={mode === "signup"}
              onClick={() => setMode("signup")}
              className={tabStyle(mode === "signup")}
            >
              Sign up
            </button>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "var(--layout-control-gap)" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }} htmlFor="auth-email">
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
                style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
                disabled={!configured}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }} htmlFor="auth-password">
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
                style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
                disabled={!configured}
              />
            </label>

            {error && (
              <p role="alert" data-testid="auth-error" style={{ color: "var(--warn)", fontFamily: "var(--font-mono)", marginTop: "var(--layout-control-gap)" }}>
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading || !configured}
              className="db-chamfer-sm w-full border text-base disabled:opacity-50"
              style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line-bright)", background: "var(--surface-alt)", color: "var(--you)" }}
            >
              {loading ? "Working..." : mode === "signin" ? "Sign in" : "Create account"}
            </button>
          </form>

          {!configured && (
            <p
              data-testid="auth-unconfigured"
              style={{ fontSize: "var(--text-xs)", color: "var(--warn)", marginTop: "var(--layout-section-gap)" }}
            >
              Supabase not configured — auth is disabled. Set NEXT_PUBLIC_SUPABASE_URL and
              NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY to enable.
            </p>
          )}
        </div>
      )}
    </RouteShell>
  );
}
