// W5 T10 — the DO→Worker HMAC envelope. P0-3 trust boundary: the HMAC signs
// DO→Worker traffic only (the browser NEVER signs — it has no key and no
// path to /audio/*). `signRequest` is called exclusively from the DO's
// internal fetches; `verifyRequest` is the route's ONLY gate.
//
// P1-4 R21/R22 + P1-6 R24 — the PER-ROOM key derivation:
//   deriveRoomHmacKey(master, roomId) =
//     hex(SHA-256(`${HMAC_KEY_VERSION} . ${master} . ${roomId}`))
// A signature from ROOM A's DO submitted against ROOM B's route fails:
// B derives B's key, HMAC mismatch → 401. The canonical message binds the
// EXACT body bytes (the DO signs the string it sends; the Worker hashes the
// string it receives — no parse-and-reserialize, the P1-4 R22 invariant).

import { HMAC_KEY_VERSION, HMAC_WINDOW_MS } from "@airhythm/shared";
import type { NonceStore } from "./nonce-store.js";

// P1-4 R21: shared rotation constant. Rotation = bump on both sides in a
// coordinated deploy (DECISIONS-logged); in-flight requests finish under the
// old version (HMAC_WINDOW_MS is short), then the new version takes over.
export { HMAC_KEY_VERSION };

/** `ts || "." || nonce || "." || METHOD || "." || PATH || "." || hex(SHA256(body))` */
export async function canonicalMessage(a: {
  timestampMs: number;
  nonce: string;
  method: string;
  path: string;
  body: string;
}): Promise<string> {
  return [
    a.timestampMs,
    a.nonce,
    a.method,
    a.path,
    await sha256Hex(a.body),
  ].join(".");
}

/** P1-4 R21 — the per-room derived key (the ONLY shared-secret path
 *  between the RoomDO and the route). PURE (no I/O). */
export async function deriveRoomHmacKey(masterSecret: string, roomId: string): Promise<string> {
  void HMAC_KEY_VERSION; // the version is baked into the canonical input
  return sha256Hex(`${HMAC_KEY_VERSION} . ${masterSecret} . ${roomId}`);
}

/** HMAC-SHA256(key, canonicalMessage) → hex. The key is a hex string
 *  (derived by `deriveRoomHmacKey`); we HMAC over its raw 32 bytes. */
export async function signRequest(a: {
  key: string;
  timestampMs: number;
  nonce: string;
  method: string;
  path: string;
  body: string;
}): Promise<string> {
  const message = await canonicalMessage(a);
  const keyBytes = hexToBytes(a.key);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return bytesToHex(new Uint8Array(sig));
}

/** P0-3 — the verify side. timing-safe compare; |now - ts| <=
 *  HMAC_WINDOW_MS; the nonce is consumed ATOMICALLY via `consume` (one
 *  NonceDO transactionSync prune/check/insert sequence — the
 *  seen()+remember() two-call TOCTOU is NOT the production path).
 *  The body is hashed as RECEIVED (never re-serialized). */
export async function verifyRequest(a: {
  key: string;
  headers: Headers;
  method: string;
  path: string;
  body: string;
  nowMs: number;
  nonceStore: NonceStore;
}): Promise<{ ok: true } | { ok: false; status: 401 }> {
  const fail = (): { ok: false; status: 401 } => ({ ok: false, status: 401 });
  const tsHeader = a.headers.get("X-Request-Timestamp");
  const nonce = a.headers.get("X-Nonce");
  const auth = a.headers.get("Authorization");
  if (
    tsHeader === null ||
    nonce === null ||
    nonce.length === 0 ||
    nonce.length > 128 ||
    auth === null ||
    !auth.startsWith("Bearer ")
  ) {
    return fail();
  }
  // Match the published header contract exactly: decimal epoch milliseconds,
  // not Number()-coercible whitespace/hex/fraction strings. Safe integers keep
  // the freshness comparison exact in JavaScript.
  if (!/^\d{1,16}$/.test(tsHeader)) return fail();
  const ts = Number(tsHeader);
  if (!Number.isSafeInteger(ts) || Math.abs(a.nowMs - ts) > HMAC_WINDOW_MS) return fail();
  const expected = await signRequest({
    key: a.key,
    timestampMs: ts,
    nonce,
    method: a.method,
    path: a.path,
    body: a.body,
  });
  if (!timingSafeEqualHex(auth.slice("Bearer ".length), expected)) return fail();
  // Atomic consume: false iff the nonce was already consumed (replay).
  // A request timestamp may be up to one HMAC window in the FUTURE. Retain
  // its nonce until the final instant at which that signed timestamp could
  // still pass the freshness check, not merely `now + window`.
  const fresh = await a.nonceStore.consume(nonce, a.nowMs, ts + HMAC_WINDOW_MS);
  if (!fresh) return fail();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Helpers (exported for the tests)

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

/** SHA-256 over raw bytes → 64-char lowercase hex (the /audio/verify
 *  recomputation — binary-safe, never a UTF-8 re-encode). */
export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("hexToBytes: odd-length hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Constant-time hex compare (P0-3): no early exit on a prefix mismatch.
 *  `timingSafeEqual`-style byte loop over the EQUAL-LENGTH digests; a
 *  length mismatch is the single fast-path 401 (leaks nothing beyond
 *  "the signature is the wrong size"). */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
