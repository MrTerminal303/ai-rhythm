import type { NextConfig } from "next";

// I2 (W2 final security review) + A4 (W3 T9, D23): hardening headers on every
// route, dev/prod script-src split. Production removes 'unsafe-eval' (Next dev
// tooling / F5 refresh needs it; prod bundles do not) and adds 'wasm-unsafe-eval'
// narrowly — verified by the /spike-probe route (Worker blob + WebAssembly.compile
// under prod headers). 'unsafe-inline' is retained ONLY for App Router inline
// bootstrap scripts. The build-time NODE_ENV decides: Playwright webServer runs
// `pnpm build && pnpm start` (production), so e2e hits the prod policy.
const isProd = process.env.NODE_ENV === "production";
// W3 T23 (B6): the Supabase project origin joins connect-src ONLY when the project is
// configured. Guest-only builds must keep working, so an unset env yields `'self'` alone —
// note `new URL(undefined)` THROWS, which is why the presence check comes first. A malformed
// non-empty value is NOT swallowed: it fails the build loudly rather than shipping a CSP that
// silently blocks every auth call.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseOrigin = supabaseUrl ? new URL(supabaseUrl).origin : null;
// W4 T5: the Worker origin (http/ws dev, https/wss prod) joins connect-src when
// NEXT_PUBLIC_WORKER_ORIGIN is set. The value is validated STRICTLY: it must
// parse as a URL, its `.origin` must equal the string verbatim (rejecting path,
// query, fragment, and trailing slash), and its protocol must be http(s).
// A malformed non-empty value throws at BUILD time — never a silent CSP.
const workerOriginRaw = process.env.NEXT_PUBLIC_WORKER_ORIGIN;
let workerHttpOrigin: string | null = null;
let workerWsOrigin: string | null = null;
if (workerOriginRaw && workerOriginRaw.trim() !== "") {
  let parsed: URL;
  try {
    parsed = new URL(workerOriginRaw);
  } catch {
    throw new Error(
      `NEXT_PUBLIC_WORKER_ORIGIN must be a valid URL, got: ${workerOriginRaw}`,
    );
  }
  if (parsed.origin !== workerOriginRaw) {
    throw new Error(
      `NEXT_PUBLIC_WORKER_ORIGIN must be a bare origin (scheme://host[:port]), got: ${workerOriginRaw}`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `NEXT_PUBLIC_WORKER_ORIGIN must be http(s), got: ${parsed.protocol}`,
    );
  }
  const scheme = parsed.protocol; // http: or https:
  const wsScheme = scheme === "https:" ? "wss:" : "ws:";
  workerHttpOrigin = parsed.origin;
  workerWsOrigin = `${wsScheme}//${parsed.host}`;
}
// W5 F1 — the e2e storage stub origin joins connect-src ONLY when the e2e
// build env sets NEXT_PUBLIC_E2E_STORAGE_ORIGIN. The prod CSP is unchanged:
// a prod build never sets this var, so the origin is absent from connect-src.
// The value is validated the same way as the worker origin: bare origin,
// http(s) only. A malformed non-empty value throws at BUILD time.
const storageOriginRaw = process.env.NEXT_PUBLIC_E2E_STORAGE_ORIGIN;
let storageOrigin: string | null = null;
if (storageOriginRaw && storageOriginRaw.trim() !== "") {
  let parsed: URL;
  try {
    parsed = new URL(storageOriginRaw);
  } catch {
    throw new Error(
      `NEXT_PUBLIC_E2E_STORAGE_ORIGIN must be a valid URL, got: ${storageOriginRaw}`,
    );
  }
  if (parsed.origin !== storageOriginRaw) {
    throw new Error(
      `NEXT_PUBLIC_E2E_STORAGE_ORIGIN must be a bare origin, got: ${storageOriginRaw}`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `NEXT_PUBLIC_E2E_STORAGE_ORIGIN must be http(s), got: ${parsed.protocol}`,
    );
  }
  storageOrigin = parsed.origin;
}
const csp = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'", // Next injects inline styles
  isProd
    ? "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'" // prod: NO unsafe-eval; wasm-unsafe-eval verified by /spike-probe (D23)
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'", // dev tooling
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "worker-src 'self' blob:",
  // exact project origin only (no wildcard): REST + auth go here; same-origin fetch/audio/atlas
  [
    "connect-src 'self'",
    supabaseOrigin,
    workerHttpOrigin,
    workerWsOrigin,
    storageOrigin,
  ]
    .filter(Boolean)
    .join(" "),
  "font-src 'self'",
].join("; ");
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Content-Security-Policy", value: csp },
];

const nextConfig: NextConfig = {
  // W5 e2e handoff: allow an isolated build dir so the e2e build (.next) and a
  // guest-only prod CSP build (.next-prod) can coexist without overwriting each
  // other. Defaults to ".next" so existing single-build runs are unchanged.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  reactStrictMode: true,
  transpilePackages: ["@airhythm/shared", "@airhythm/chartgen"], // shared exports raw .ts — let Next compile it instead of failing at first build
  experimental: {
    // shared's index.ts uses ESM-style "./x.js" specifiers over .ts sources; webpack has no default .js→.ts alias (tsc/vite do)
    extensionAlias: { ".js": [".js", ".ts", ".tsx"], ".jsx": [".jsx", ".tsx"] },
  },
  headers: async () => [{ source: "/(.*)", headers: securityHeaders }],
};
export default nextConfig;
