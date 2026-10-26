// W4 T12 — Worker origin helpers.
//
// NEXT_PUBLIC_WORKER_ORIGIN must be a bare http(s) origin (no path, no
// trailing slash) — the same strict rule next.config.ts applies at build
// time. Throwing on a malformed value here (in the client, at runtime) keeps
// a misconfigured build from silently shipping a half-URL.

function validatedWorkerHttpOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_WORKER_ORIGIN;
  if (!raw || raw.trim() === "") {
    throw new Error("NEXT_PUBLIC_WORKER_ORIGIN is not set");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`NEXT_PUBLIC_WORKER_ORIGIN must be a valid URL, got: ${raw}`);
  }
  if (parsed.origin !== raw) {
    throw new Error(`NEXT_PUBLIC_WORKER_ORIGIN must be a bare origin (scheme://host[:port]), got: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`NEXT_PUBLIC_WORKER_ORIGIN must be http(s), got: ${parsed.protocol}`);
  }
  return parsed.origin;
}

export function workerHttpOrigin(): string {
  return validatedWorkerHttpOrigin();
}

export function workerWsUrl(code: string): string {
  const origin = validatedWorkerHttpOrigin();
  // http://host[:port] → ws://host[:port]; https://… → wss://…
  const wsOrigin = origin.replace(/^http/, "ws");
  return `${wsOrigin}/room/${encodeURIComponent(code)}/ws`;
}
