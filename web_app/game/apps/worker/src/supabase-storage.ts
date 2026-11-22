// W5 T10 — Supabase Storage REST transport for the temp-audio bucket.
// The secret API key (`sb_secret_…`, env `SUPABASE_STORAGE_SECRET`) is the
// `apikey` header — NEVER the legacy service-role JWT, NEVER bundled to
// the browser. The bucket enforces audio/* MIME + 10 MB at the platform
// level; the Worker's structural check is the content-level gate.

import {
  DOWNLOAD_URL_TTL_S,
  UPLOAD_URL_TTL_S,
} from "@airhythm/shared";

// P1-5 R25 — bounded reads: `getObjectBytes` aborts past the cap + 1 byte
// (the structural check never sees a >10 MB buffer).
const BOUNDED_READ_LIMIT_BYTES = 10 * 1024 * 1024 + 1;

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
  ttlS: number,
  kind: "upload" | "download",
  storageBase: string,
): Promise<{ signedUrl: string }> {
  const endpoint =
    kind === "upload" ? "object/upload/sign" : "object/sign";
  const res = await fetch(
    `${storageBase}/${endpoint}/${bucket}/${encodeURIComponent(path)}`,
    {
      method: "POST",
      headers: headers(
        sbSecret,
        {
          "Content-Type": "application/json",
          // `x-upsert: false` — the upload-sign endpoint reads it from the
          // header (supabase-js sends it as a header, not in the body), so a
          // fresh path can't silently overwrite an existing object (P1-1 R37).
          ...(kind === "upload" ? { "x-upsert": "false" } : {}),
        },
      ),
      body: JSON.stringify({ expiresIn: ttlS }),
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
  ttlS?: number;
  storageBase?: string;
}): Promise<{ signedUrl: string }> {
  return mintSignedUrl(a.sbSecret, a.bucket, a.path, a.ttlS ?? UPLOAD_URL_TTL_S, "upload", storageBaseOf(a));
}

/** GET target (completed upload, P1-2 R38's `uploadUrlKind: "download"`). */
export function createSignedDownloadUrl(a: {
  sbSecret: string;
  bucket: string;
  path: string;
  ttlS?: number;
  storageBase?: string;
}): Promise<{ signedUrl: string }> {
  return mintSignedUrl(a.sbSecret, a.bucket, a.path, a.ttlS ?? DOWNLOAD_URL_TTL_S, "download", storageBaseOf(a));
}

/** Bounded read (P1-05): abort past the cap; throw when the object is
 *  ABSENT or oversized so the route maps both to 409/404. */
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
  if (res.status === 404 || res.status === 400) {
    throw Object.assign(new Error("supabase-storage: object absent"), { status: 404 });
  }
  if (!res.ok) throw new Error(`supabase-storage: object read failed (HTTP ${res.status})`);
  const cap = Number(res.headers.get("content-length")) || BOUNDED_READ_LIMIT_BYTES;
  if (cap > BOUNDED_READ_LIMIT_BYTES - 1) {
    throw Object.assign(new Error("supabase-storage: object oversized"), { status: 413 });
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > 10 * 1024 * 1024) {
    throw Object.assign(new Error("supabase-storage: object oversized"), { status: 413 });
  }
  return new Uint8Array(buf);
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
  return res.status === 200;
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
