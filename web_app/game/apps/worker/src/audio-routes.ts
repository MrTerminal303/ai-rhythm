// W5 T10 — the /audio/* route: DO→Worker only (P0-3). The browser NEVER
// reaches /audio/* (no HMAC key, no allowlisted origin — it receives signed
// URLs only through DO-minted socket frames). A browser request is 401'd
// at the HMAC gate BEFORE any logic runs.
//
// P1-2 R19 + P1-4 R21 request pipeline (the order is the security contract):
//   1. HMAC verify (the body is now authenticated as this room's DO).
//   2. nonce consume (a replay → 401).
//   3. SHAPE-CHECK the DO-resolved intent fields in the verified body.
//   4. durable room-level rate limit on body.roomId (10/60 s).
//   5. Supabase Storage call.
// Unauthenticated + replayed requests are rejected BEFORE the rate limit is
// consulted, so no room's allowance is consumed by a forged request.

import {
  AUDIO_RATE_LIMIT_MAX_CALLS,
  AUDIO_RATE_LIMIT_WINDOW_MS,
  HMAC_WINDOW_MS,
} from "@airhythm/shared";
import { deriveRoomHmacKey, sha256HexBytes, verifyRequest } from "./audio-hmac.js";
import { checkStructure } from "./audio-structural.js";
import type { NonceStore } from "./nonce-store.js";
import {
  createSignedDownloadUrl,
  createSignedUploadUrl,
  getObjectBytes,
} from "./supabase-storage.js";

export interface AudioRouteEnv {
  HMAC_MASTER_SECRET: string;
  SUPABASE_STORAGE_SECRET: string;
  SUPABASE_STORAGE_BASE: string;
  SUPABASE_BUCKET: string;
}

export interface AudioRouteDeps {
  nowMs: () => number;
  nonceStore: NonceStore;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** The Supabase `path` arg = the object path WITHIN the bucket (NOT including
 *  the bucket name). The `audioObjectKey` shape (§2.3 step 1) is
 *  `temp-audio/<roomId>/<matchId>/<roundId>/<uploadId>/audio.<ext>` — the
 *  first segment is the bucket. The Supabase REST sign/GET/PUT URLs already
 *  add the bucket (`/object/sign/{bucket}/{path}`), so passing the full
 *  objectKey doubles the bucket → 400. Strip the `<bucket>/` prefix. */
export function storagePath(bucket: string, objectKey: string): string {
  const prefix = `${bucket}/`;
  return objectKey.startsWith(prefix) ? objectKey.slice(prefix.length) : objectKey;
}

interface VerifiedBody {
  uploadId: string;
  roomId: string;
  objectKey: string;
  claimedSha256: string;
  declared: { codec: string; durationMs: number; sampleRate: number; channels: number };
}

/** P1-4 R20 — the intent fields the DO RESOLVES and signs into the body
 *  (the route has NO intent resolver; the RoomDO owns `audio_intents`).
 *  Any field missing/malformed → 400 before the rate limit is consulted. */
function shapeCheck(body: unknown): { ok: true; body: VerifiedBody } | { ok: false } {
  if (typeof body !== "object" || body === null) return { ok: false };
  const b = body as Record<string, unknown>;
  if (
    typeof b.uploadId !== "string" ||
    b.uploadId === "" ||
    typeof b.roomId !== "string" ||
    b.roomId === "" ||
    typeof b.objectKey !== "string" ||
    b.objectKey === "" ||
    typeof b.claimedSha256 !== "string" ||
    !SHA256_HEX_RE.test(b.claimedSha256)
  ) {
    return { ok: false };
  }
  const d = b.declared as Record<string, unknown> | undefined;
  if (
    d === undefined ||
    typeof d.codec !== "string" ||
    d.codec === "" ||
    typeof d.durationMs !== "number" ||
    typeof d.sampleRate !== "number" ||
    typeof d.channels !== "number"
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    body: {
      uploadId: b.uploadId,
      roomId: b.roomId,
      objectKey: b.objectKey,
      claimedSha256: b.claimedSha256,
      declared: {
        codec: d.codec,
        durationMs: d.durationMs,
        sampleRate: d.sampleRate,
        channels: d.channels,
      },
    },
  };
}

function json(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  };
  return new Response(JSON.stringify(body), { status, headers });
}

/** Returns the response for the three /audio/* POSTs, or null when the
 *  path is not an audio route (the caller falls through to the DO
 *  forward). */
export async function handleAudioRoutes(
  request: Request,
  env: AudioRouteEnv,
  deps: AudioRouteDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const handled =
    path === "/audio/upload-url" ||
    path === "/audio/verify" ||
    path === "/audio/download-url";
  if (!handled) return null;
  if (request.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }

  // Step 1 — HMAC verify (401 on failure; the body is authenticated now).
  // The key is derived from the body's roomId — but the route CANNOT read
  // the unauthenticated body's roomId for the KEY without trusting it
  // (P2-3 R24): the DO signs with deriveRoomHmacKey(master, its own
  // room code) and the body carries that room's code, so the route reads
  // `body.roomId` off the RAW body string for the key derivation ONLY,
  // then re-verifies the signature over the exact bytes. A forged
  // roomId fails the HMAC (the signature binds every body byte).
  const rawBody = await request.text();
  const rawJson: unknown = (() => {
    try {
      return JSON.parse(rawBody);
    } catch {
      return null;
    }
  })();
  const rawRoomIdValue = (rawJson as Record<string, unknown> | null)?.roomId;
  const rawRoomId = typeof rawRoomIdValue === "string" ? rawRoomIdValue : "";
  const key = await deriveRoomHmacKey(env.HMAC_MASTER_SECRET, rawRoomId);
  const hmac = await verifyRequest({
    key,
    headers: request.headers,
    method: request.method,
    path,
    body: rawBody,
    nowMs: deps.nowMs(),
    nonceStore: deps.nonceStore,
  });
  if (!hmac.ok) return json({ error: "unauthorized" }, 401);

  // Step 2 — the nonce was consumed by verifyRequest's atomic gate.
  // Step 3 — SHAPE-CHECK the DO-resolved fields.
  const shaped = shapeCheck(rawJson);
  if (!shaped.ok) return json({ error: "malformed body" }, 400);
  const { body } = shaped;

  // Step 4 — the durable room-level rate limit (body.roomId is
  // HMAC-authenticated; an unauthenticated caller never reaches here).
  const rate = await deps.nonceStore.checkAndIncrementRateLimit(body.roomId, deps.nowMs());
  if (!rate.allowed) {
    return json(
      { error: "rate limited", retry_after_ms: rate.retryAfterMs },
      429,
      { "Retry-After": String(Math.ceil((rate.retryAfterMs ?? 0) / 1000)) },
    );
  }

  // P1-2 R22 case 1 — the per-room key check: the signed objectKey must
  // live under temp-audio/<roomId>/ (a cross-room key → 403 before any
  // Supabase call).
  const expectedPrefix = `temp-audio/${body.roomId}/`;
  if (!body.objectKey.startsWith(expectedPrefix)) {
    return json({ error: "forbidden" }, 403);
  }

  // P1-4 R21 — the one-intent-one-object check: a reused uploadId must
  // map to the SAME objectKey the intent opened (the intent's path
  // embeds the uploadId, so a different key is a different identity).
  if (!body.objectKey.includes(`/${body.uploadId}/`)) {
    return json({ error: "conflict" }, 409);
  }

  // Step 5 — the Supabase Storage call. `storageBase` is env-driven (the
  // local e2e stub points it at 127.0.0.1:8795; prod keeps the default).
  const sb = { sbSecret: env.SUPABASE_STORAGE_SECRET, bucket: env.SUPABASE_BUCKET, storageBase: env.SUPABASE_STORAGE_BASE };
  if (path === "/audio/upload-url") {
    const { signedUrl } = await createSignedUploadUrl({ ...sb, path: storagePath(sb.bucket, body.objectKey) });
    return json({
      uploadId: body.uploadId,
      signedUrl,
      objectKey: body.objectKey,
      expiresAtMs: deps.nowMs() + 30 * 60 * 1000,
    }, 200);
  }
  if (path === "/audio/download-url") {
    const { signedUrl } = await createSignedDownloadUrl({ ...sb, path: storagePath(sb.bucket, body.objectKey) });
    return json({ signedUrl, expiresAtMs: deps.nowMs() + 30 * 60 * 1000 }, 200);
  }
  // /audio/verify — P1-4 R21 + P1-5 R19: read the object, re-hash,
  // structure-check, compare against claimedSha256. A 404 (absent) is a
  // 409 to the DO (the upload has not completed; the intent stays
  // 'open' for a client retry — the ROOMDO's markVerified guard decides
  // the orphaning, never this route).
  let bytes: Uint8Array;
  try {
    bytes = await getObjectBytes({ ...sb, path: storagePath(sb.bucket, body.objectKey) });
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 404) return json({ error: "object absent" }, 409);
    if (status === 413) return json({ error: "object oversized" }, 400);
    throw err;
  }
  const actualSha256 = await sha256HexBytes(bytes);
  if (actualSha256 !== body.claimedSha256) {
    return json({ error: "hash mismatch" }, 400);
  }
  const verdict = checkStructure(bytes, body.declared);
  if (!verdict.ok) {
    return json({ error: `structural reject: ${verdict.reason}` }, 400);
  }
  return json({
    verified: true,
    sha256: actualSha256,
    metadata: {
      durationMs: verdict.durationMs,
      codec: verdict.codec,
      sampleRate: verdict.sampleRate,
      channels: verdict.channels,
    },
  }, 200);
}

// Re-exported for the tests.
export { HMAC_WINDOW_MS, AUDIO_RATE_LIMIT_MAX_CALLS, AUDIO_RATE_LIMIT_WINDOW_MS };
