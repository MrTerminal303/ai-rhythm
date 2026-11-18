// W5 T10 — the RoomDO side of the audio transfer: the three socket frames
// T9's client sends (`request_upload_intent`, `request_download_url`,
// `audio_acked`) and the DO→Worker HMAC transport that carries them.
//
// P0-3 trust boundary: the DO is the ONLY caller of /audio/*. It owns the
// `audio_intents` table (T6), resolves the intent fields, and SIGNS the
// exact body bytes it sends. The Worker route re-verifies that signature and
// has no intent resolver of its own (P1-4 R20/R21).
//
// P1-3 R23-B — the transport is resolved at runtime: `SELF` (the proven
// self-binding topology) or `AUDIO` (the dedicated-worker fallback). Neither
// is hard-coded; `resolveAudioBinding` returns whichever the env carries.

import { signRequest, deriveRoomHmacKey } from "../audio-hmac.js";

/** The minimum a Service Binding must expose — `env.SELF` / `env.AUDIO`. */
export interface AudioBinding {
  fetch(request: Request, init?: RequestInit): Promise<Response>;
}

/** P1-3 R23-B — resolve the configured transport, SELF first. `null` when
 *  neither binding exists (the caller reports `server_error`, never throws). */
export function resolveAudioBinding(env: unknown): AudioBinding | null {
  const e = env as Record<string, unknown> | null;
  const candidate = e?.SELF ?? e?.AUDIO;
  if (candidate === undefined || candidate === null) return null;
  const maybe = candidate as { fetch?: unknown };
  return typeof maybe.fetch === "function" ? (candidate as AudioBinding) : null;
}

/** The `/audio/verify` body the DO signs — the resolved intent fields the
 *  route shape-checks (it never reads `audio_intents` itself, P1-4 R20). */
export interface VerifyBody {
  uploadId: string;
  roomId: string;
  objectKey: string;
  claimedSha256: string;
  declared: { codec: string; durationMs: number; sampleRate: number; channels: number };
}

export interface SignedAudioRequest {
  request: Request;
  /** The exact body string that was signed — the P1-4 R22 canonical-bytes
   *  invariant: the bytes signed are the bytes sent. */
  body: string;
  nonce: string;
}

/** Build the HMAC-signed `/audio/verify` request. `masterSecret` is the
 *  Worker-level `HMAC_MASTER_SECRET`; the key is derived per-room so a
 *  signature from another room's DO fails the route's verify (401). */
export async function buildVerifyRequest(a: {
  masterSecret: string;
  roomId: string;
  body: VerifyBody;
  nowMs: number;
  nonce: string;
}): Promise<SignedAudioRequest> {
  // The DO builds ONE string and signs exactly it (never a re-serialization).
  const body = JSON.stringify(a.body);
  const path = "/audio/verify";
  const key = await deriveRoomHmacKey(a.masterSecret, a.roomId);
  const signature = await signRequest({
    key,
    timestampMs: a.nowMs,
    nonce: a.nonce,
    method: "POST",
    path,
    body,
  });
  return {
    request: new Request(`https://airhythm.internal${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${signature}`,
        "X-Request-Timestamp": String(a.nowMs),
        "X-Nonce": a.nonce,
        "Content-Type": "application/json",
      },
      body,
    }),
    body,
    nonce: a.nonce,
  };
}

/** The verify 200's shape (the route's reply). */
export interface VerifyReply {
  verified: true;
  sha256: string;
  metadata: { durationMs: number; codec: string; sampleRate: number; channels: number };
}

/** Parse a verify 200 body; `null` on any malformed reply (the caller then
 *  reports `audio_verify_error` rather than persisting unvalidated metadata). */
export function parseVerifyReply(raw: unknown): VerifyReply | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.verified !== true || typeof r.sha256 !== "string") return null;
  const m = r.metadata as Record<string, unknown> | undefined;
  if (
    m === undefined ||
    typeof m.durationMs !== "number" ||
    typeof m.codec !== "string" ||
    typeof m.sampleRate !== "number" ||
    typeof m.channels !== "number"
  ) {
    return null;
  }
  return {
    verified: true,
    sha256: r.sha256,
    metadata: {
      durationMs: m.durationMs,
      codec: m.codec,
      sampleRate: m.sampleRate,
      channels: m.channels,
    },
  };
}
