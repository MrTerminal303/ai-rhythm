// W4 T5: exact browser-origin allowlist. This is a cross-origin/browser policy,
// not authentication: non-browser clients can omit or construct Origin headers.
// Missing Origin remains allowed for local CLI/undici smoke and integration calls;
// protected room actions still require a joined socket attachment/capability.

/**
 * True when the request's Origin is the request's own origin (same-origin
 * short-circuit, compared as `scheme://host:port` — never host alone) or is
 * an EXACT member of the comma-separated allowlist. Unparseable Origin →
 * false. `allowedOrigins` entries are trimmed; empty slots are ignored; no
 * wildcards, no substring/suffix matching.
 */
export function originAllowed(request: Request, allowedOrigins: string): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) return true;
  try {
    const own = new URL(request.url).origin; // scheme://host:port, non-default ports kept
    const parsed = new URL(origin);
    // Normalize both sides — `new URL("http://host:80").origin` is "http://host", so
    // a caller-supplied Origin carrying a default port still matches the same-origin rule.
    if (parsed.origin === own || origin === own) return true;
  } catch {
    return false; // unparseable Origin (e.g. "null") is rejected, same as the old I1 rule
  }
  const allowed = allowedOrigins
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  return allowed.includes(origin);
}
