#!/usr/bin/env node
// W9 P0-2 fix r1 (C1) — build-time guard for NEXT_PUBLIC_WORKER_ORIGIN.
// Lives in the web app's build-script layer (prebuild), NOT next.config.ts:
// `next build` runs prebuild in production mode first, so a missing/invalid
// var aborts the BUILD with a clear message; dev/typecheck without the var
// is untouched because they never run prebuild.
const raw = process.env.NEXT_PUBLIC_WORKER_ORIGIN;
const isProd = process.env.NODE_ENV === "production";
if (!raw || raw.trim() === "") {
  if (isProd) {
    console.error(
      "NEXT_PUBLIC_WORKER_ORIGIN is required for a production build " +
        "(set it to the bare Worker origin, e.g. https://airhythm-worker.<subdomain>.workers.dev). " +
        "See .env.example / DEPLOYMENT.md.",
    );
    process.exit(1);
  }
  console.warn(
    "check-worker-origin: NEXT_PUBLIC_WORKER_ORIGIN not set — ok for dev; required for a production build.",
  );
  process.exit(0);
}
// Malformed values always fail, in dev or prod (same strict rule as next.config.ts).
let parsed;
try {
  parsed = new URL(raw);
} catch {
  console.error(`NEXT_PUBLIC_WORKER_ORIGIN must be a valid URL, got: ${raw}`);
  process.exit(1);
}
if (parsed.origin !== raw) {
  console.error(
    `NEXT_PUBLIC_WORKER_ORIGIN must be a bare origin (scheme://host[:port]), got: ${raw}`,
  );
  process.exit(1);
}
if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
  console.error(`NEXT_PUBLIC_WORKER_ORIGIN must be http(s), got: ${parsed.protocol}`);
  process.exit(1);
}
console.log(`check-worker-origin: OK — ${raw}`);
