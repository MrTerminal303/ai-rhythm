// W5 T10 — Supabase Storage REST transport for the temp-audio bucket.
// The secret API key (`sb_secret_…`, env `SUPABASE_STORAGE_SECRET`) is the
// `apikey` header — NEVER the legacy service-role JWT, NEVER bundled to
// the browser. The bucket-level 10 MiB cap is managed by the Supabase
// migration; audio format/structure validation is performed by the Worker.

import { DOWNLOAD_URL_TTL_S } from "@airhythm/shared";

// Chapter 4 review: enforce the 10 MiB limit while streaming from Storage;
// never aggregate an unbounded body merely because Content-Length is absent.
const MAX_OBJECT_BYTES = 10 * 1024 * 1024;

/** W5 T20b F1 — the production default. `storageBase` (env-driven since
 * b9a12e0) overrides it; a local e2e points it at the Supabase Storage
 * REST stub on 127.0.0.1:8795. Prod keeps the real URL (the default). */
const DEFAULT_STORAGE_BASE = "https://airhythm.supabase.co/storage/v1";

function storageBaseOf(a: { storageBase?: string }): string {
  return a.storageBase ?? DEFAULT_STORAGE_BASE;
}

/** A Supabase-Storage-REST-shaped fetch: the Worker's global `fetch`
 *  (workerd) or an injected fake in tests. */
export type R2Like = (url: string, init?: RequestInit) => Promise<Response>;

export interface SupabaseLike {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

function headers(sbSecret: string, extra?: Record<string, string>): Record<string, string> {
  return { apikey: sbSecret, Authorization: `Bearer ${sbSecret}`, ...extra };
}

async function mintSignedUrl(
  sbSecret: string,
  bucket: string,
  path: string,
  kind: "upload" | "download",
  storageBase: string,
  expiresInS?: number,
): Promise<{ signedUrl: string }> {
  const endpoint =
    kind === "upload" ? "object/upload/sign" : "object/sign";
  const isUpload = kind === "upload";
  const res = await fetch(
    `${storageBase}/${endpoint}/${bucket}/${encodeURIComponent(path)}`,
    {
      method: "POST",
      headers: headers(
        sbSecret,
        {
          ...(isUpload
            ? {
                // The upload-sign API uses x-upsert; Supabase documents its
                // signed upload URL lifetime as provider-defined (2 hours),
                // not a caller-supplied expiresIn value.
                "x-upsert": "false",
              }
            : { "Content-Type": "application/json" }),
        },
      ),
      // The download-sign endpoint accepts expiresIn. The upload-sign
      // endpoint does not document that option and defaults to 2 hours.
      ...(isUpload ? {} : { body: JSON.stringify({ expiresIn: expiresInS }) }),
    },
  );
  if (!res.ok) {
    throw new Error(`supabase-storage: signed ${kind} URL failed (HTTP ${res.status})`);
  }
  const body = (await res.json()) as {
    signedURL?: string;
    url?: string;
    token?: string;
  };
  // `kind === "upload"` hits `/object/upload/sign/`, which returns
  // `{ url: "/object/upload/sign/<bucket>/<path>?token=...", token }`. The
  // `url` is RELATIVE to the storage base — the client PUTs to it directly
  // (`fetch(signedUrl, { method: "PUT" })`), so it MUST be absolute: prefix
  // the storage base. `kind === "download"` hits `/object/sign/` (requires
  // the object to exist), returning `{ signedURL }` (newer, already absolute
  // or base-relative) or `{ token }` (older).
  const rawUrl =
    body.signedURL ??
    body.url ??
    `${storageBase}/object/authenticated/${bucket}/${encodeURIComponent(path)}?token=${encodeURIComponent(body.token ?? "")}`;
  // Make a relative upload-sign URL absolute against the storage base.
  const absoluteUrl = rawUrl.startsWith("/") ? `${storageBase.replace(/\/$/, "")}${rawUrl}` : rawUrl;
  return { signedUrl: absoluteUrl };
}

/** PUT target (fresh/interrupted upload). `upsert: false` — a 409 on an
 *  existing object is an ERROR the caller reports as
 *  `audio_url_error { code: 'server_error' }` (the client re-requests the
 *  intent; it never silently overwrites, P1-1 R37). */
export function createSignedUploadUrl(a: {
  sbSecret: string;
  bucket: string;
  path: string;
  storageBase?: string;
}): Promise<{ signedUrl: string }> {
  return mintSignedUrl(a.sbSecret, a.bucket, a.path, "upload", storageBaseOf(a));
}

/** GET target (completed upload, P1-2 R38's `uploadUrlKind: "download"`). */
export function createSignedDownloadUrl(a: {
  sbSecret: string;
  bucket: string;
  path: string;
  ttlS?: number;
  storageBase?: string;
}): Promise<{ signedUrl: string }> {
  return mintSignedUrl(a.sbSecret, a.bucket, a.path, "download", storageBaseOf(a), a.ttlS ?? DOWNLOAD_URL_TTL_S);
}

/** Bounded read: return at most 10 MiB. A definite 404 is tagged as absent;
 *  an object exceeding the cap is tagged 413 so the route can distinguish it
 *  from an incomplete upload (409) and from a Storage dependency failure (502). */
export async function getObjectBytes(a: {
  sbSecret: string;
  bucket: string;
  path: string;
  storageBase?: string;
}): Promise<Uint8Array> {
  const base = storageBaseOf(a);
  const res = await fetch(`${base}/object/${a.bucket}/${encodeURIComponent(a.path)}`, {
    headers: headers(a.sbSecret),
  });
  // Only a definite missing-key response is absence. A 400 can also mean a
  // malformed request/path or another Storage error and must not be reported
  // as a retryable missing object.
  if (res.status === 404) {
    throw Object.assign(new Error("supabase-storage: object absent"), { status: 404 });
  }
  if (!res.ok) throw new Error(`supabase-storage: object read failed (HTTP ${res.status})`);

  const declaredLength = res.headers.get("content-length");
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_OBJECT_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error("supabase-storage: object oversized"), { status: 413 });
    }
  }

  // Enforce the byte cap while streaming. Checking arrayBuffer().byteLength
  // after the read would still allocate the entire untrusted response when
  // Content-Length is missing or incorrect.
  if (res.body === null) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_OBJECT_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw Object.assign(new Error("supabase-storage: object oversized"), { status: 413 });
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** P1-2 R38 — read-only existence probe (no mutation, no upsert). A
 *  partial/interrupted PUT leaves no complete object (Supabase's PUT
 *  commits atomically), so absent ⇒ the upload did not complete. */
export async function objectExists(a: {
  sbSecret: string;
  bucket: string;
  path: string;
  storageBase?: string;
}): Promise<boolean> {
  const res = await fetch(
    `${storageBaseOf(a)}/object/info/${a.bucket}/${encodeURIComponent(a.path)}`,
    { headers: headers(a.sbSecret), method: "GET" },
  );
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  // Only a definite 404 means "not uploaded yet". Treat auth, quota,
  // throttling and Storage outages as indeterminate; callers must not
  // mistake those failures for a missing object and mint a PUT URL.
  throw new Error(`supabase-storage: object existence probe failed (HTTP ${res.status})`);
}

/** Idempotent delete with the G2/P1-6 R10 RESPONSE CLASSIFIER:
 *  - 2xx → success
 *  - 404 → success (the object is already absent — the goal state)
 *  - 401/403/429/5xx → FAILURE (the caller routes it to
 *    recordCleanupFailure; NEVER marked processed)
 *  `fetch` resolves non-throwing 4xx/5xx responses, so the classifier is
 *  explicit on the status, not on "did it throw". */
export async function deleteObject(a: {
  sbSecret: string;
  bucket: string;
  path: string;
  storageBase?: string;
}): Promise<void> {
  const res = await fetch(
    `${storageBaseOf(a)}/object/${a.bucket}/${encodeURIComponent(a.path)}`,
    { method: "DELETE", headers: headers(a.sbSecret) },
  );
  if (res.status === 404) return; // already absent = the goal state
  if (res.status === 200 || res.status === 202 || res.status === 204) return;
  throw new Error(
    `supabase-storage: delete failed (HTTP ${res.status}) — classified failure, route to recordCleanupFailure`,
  );
}
