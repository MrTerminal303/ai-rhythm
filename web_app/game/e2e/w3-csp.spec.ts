import { expect, test } from "@playwright/test";

// The app's `isSupabaseConfigured()` (apps/web/src/auth/auth.ts:99-101) requires BOTH the URL
// AND the publishable key to be non-empty (each trimmed). The spec's precondition must mirror
// that EXACTLY: a shell that exports only the URL still builds a GUEST-ONLY app, so the
// unconfigured notice IS expected there.
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
const SUPABASE_KEY = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
const SUPABASE_CONFIGURED = SUPABASE_URL !== "" && SUPABASE_KEY !== "";

  // E2E loopback mode: when NEXT_PUBLIC_WORKER_ORIGIN or NEXT_PUBLIC_E2E_STORAGE_ORIGIN
  // are configured as 127.0.0.1/localhost origins, connect-src will carry those loopback
  // origins instead of the strict 1-2 token check (which is the production/guest-only rule).
  // Detection is from the response header itself (baked into the build at compile time),
  // not the Playwright shell's env vars — the env vars may not be exported into the runner.

test("production CSP: play, import, and Worker/WASM probe run with zero violations", async ({ page }) => {
  // Violations aggregate in NODE across navigations (review P0: window.__cspViolations is
  // per-document — a goto wipes it; exposeFunction survives every navigation).
  const violations: string[] = [];
  await page.exposeFunction("__cspReport", (v: string) => { violations.push(v); });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      void (window as never as { __cspReport?: (v: string) => void }).__cspReport?.(
        `${e.violatedDirective}: ${e.blockedURI} (sample ${e.sample ?? ""})`,
      );
    });
  });

  const header = await page.request.get("/");
  const responseHeaders = header.headers();
  const csp = responseHeaders["content-security-policy"] ?? "";
  expect(responseHeaders["strict-transport-security"]).toContain("max-age=31536000");
  expect(responseHeaders["permissions-policy"]).toContain("camera=()");
  expect(responseHeaders["permissions-policy"]).toContain("microphone=()");
  expect(responseHeaders["permissions-policy"]).toContain("geolocation=()");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("base-uri 'self'");
  expect(csp).toContain("form-action 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  // W3 T23 (B6): connect-src is `'self'` for a guest-only build and gains EXACTLY ONE bare
  // project origin when Supabase is configured — never a wildcard, never a path. Asserted off
  // the observed header so the same check holds whether or not this shell exports the env.
  const connectSrc = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith("connect-src "));
  expect(connectSrc, "connect-src present").toBeTruthy();
  const connectTokens = connectSrc!.slice("connect-src ".length).split(/\s+/);
  expect(connectTokens).toContain("'self'");
  expect(connectSrc).not.toContain("*"); // a wildcard here would defeat the guest-only build
  const remoteTokens = connectTokens.filter((t) => t !== "'self'");
  const isLoopbackBuild =
    remoteTokens.length > 0 &&
    remoteTokens.every((t) => /^(https?|wss?):\/\/(127\.0\.0\.1|localhost):\d+$/i.test(t));
  if (!isLoopbackBuild) {
    // Production / guest-only build: strict 1-2 token check
    expect(connectTokens.length === 1 || connectTokens.length === 2).toBe(true);
    if (connectTokens.length === 2) {
      expect(connectTokens[1]).toMatch(/^https:\/\/[a-z0-9.-]+$/i); // bare origin: no path, no trailing slash
    }
  }
  // Token-level script-src check (review P0: substring check would false-fail on 'wasm-unsafe-eval')
  const scriptSrc = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith("script-src "));
  expect(scriptSrc, "script-src present").toBeTruthy();
  const tokens = scriptSrc!.slice("script-src ".length).split(/\s+/);
  expect(tokens).not.toContain("'unsafe-eval'"); // bare unsafe-eval banned in prod
  expect(tokens).toContain("'wasm-unsafe-eval'"); // narrowly added, D23
  expect(tokens).toContain("'self'");

  await page.goto("/play");
  await page.getByRole("button", { name: /click to start/i }).click();
  // pause-button mounts in production builds as soon as phase === "playing";
  // in a guest-only build `window.__w2` is intentionally omitted (DEBUG_SURFACE
  // off), so the wait must not depend on it.
  await expect(page.getByTestId("pause-button")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1500);

  await page.goto("/import");
  // T20 (B3): /import has TWO file inputs (audio + chart) — pin both by testid so the check
  // survives the uploader's shape without a strict-mode collision.
  await expect(page.getByTestId("import-audio-input")).toBeVisible();
  await expect(page.getByTestId("import-file-input")).toBeVisible();

  // W3 T23 (B6): the /auth journey renders under the production CSP (the client is
  // constructed lazily and this build has no Supabase env → guest-only, no network).
  //
  // PRECONDITION (final review F15): `auth-unconfigured` renders ONLY in a build where
  // Supabase is NOT configured — and the app's own `isSupabaseConfigured()`
  // (apps/web/src/auth/auth.ts:99-101) requires the URL **AND** the publishable key to be
  // non-empty. The build inlines those envs (Next inlines NEXT_PUBLIC_* at build time, and
  // the webServer inherits this runner's process env), so an operator shell that exports
  // only the URL still builds a GUEST-ONLY app and the unconfigured notice IS expected.
  // The gate below mirrors that AND-condition exactly. The CSP assertions above and below
  // are NOT gated and always run.
  // Task 6: the S0 landing menu is now a Pixi scene on the global ambient
  // stage (no DOM `landing-room` / `landing-account` links). Prove the landing
  // route is live via the stage's `data-active-scene="s0"` surface, then reach
  // the /auth journey by direct navigation (the S0 canvas no longer renders a
  // DOM account link).
  await page.goto("/");
  const canvas = page.getByTestId("ambient-stage");
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, {
      timeout: 30_000,
      message: 'S0 scene attached — canvas data-active-scene="s0"',
    })
    .toBe("s0");
  await page.goto("/auth");
  await expect(page.getByTestId("auth-email")).toBeVisible();
  if (!SUPABASE_CONFIGURED) {
    await expect(page.getByTestId("auth-unconfigured")).toBeVisible(); // no env in the e2e build
  } else {
    // The operator shell exports a Supabase project (URL AND key) → this build is CONFIGURED,
    // so the unconfigured notice is (correctly) absent. Not a CSP failure.
    console.log("[w3-csp] Supabase is configured (URL AND key) — skipping the guest-only auth-unconfigured assertion");
  }
  await expect(page.getByTestId("settings-sync-now")).toHaveCount(0); // this is /auth, not /settings
  await page.goto("/settings");
  await expect(page.getByTestId("settings-account-state")).toBeVisible();

  await page.goto("/spike-probe");
  await expect(page.getByTestId("probe-ok")).toBeVisible(); // worker+wasm ran

  // B7 (T17): the /spike Worker + ORT-web WASM instantiation is the real exercise of
  // 'wasm-unsafe-eval' + worker-src under the production CSP (D23).
  await page.goto("/spike");
  await page.getByRole("button", { name: /run spike/i }).click();
  await expect(page.getByTestId("spike-done")).toBeVisible({ timeout: 120_000 });

  expect(violations).toEqual([]); // aggregated across ALL routes
});
