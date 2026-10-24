// W4 T5 — the allowlist is an INPUT, so reflecting a foreign origin is impossible
// by construction: a non-member (or missing) Origin yields NO
// Access-Control-Allow-Origin at all. Header helpers only; no request is built here.

/** CORS headers for an actual response. ACAO is present iff `origin` passes the exact-match rule. */
export function corsHeaders(origin: string | null, allowedOrigins: string): Headers {
  const h = new Headers({ Vary: "Origin" });
  if (origin !== null && originInAllowlist(origin, allowedOrigins)) {
    h.set("Access-Control-Allow-Origin", origin);
  }
  return h;
}

/** Preflight (OPTIONS) headers for the same allowlist. */
export function preflightHeaders(origin: string | null, allowedOrigins: string): Headers {
  const h = new Headers({
    Vary: "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
  });
  if (origin !== null && originInAllowlist(origin, allowedOrigins)) {
    h.set("Access-Control-Allow-Origin", origin);
  }
  return h;
}

function originInAllowlist(origin: string, allowedOrigins: string): boolean {
  // originAllowed() needs a Request to check the same-origin short-circuit, but a
  // bare origin string can never be same-origin (there is no request url here), so
  // apply its exact-match rule directly: trimmed, comma-separated, exact, no wildcards.
  return allowedOrigins
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .includes(origin);
}
