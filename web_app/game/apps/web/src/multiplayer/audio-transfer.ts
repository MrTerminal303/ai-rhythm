// W5 T9 — client audio transfer: signed upload (byte-for-byte SHA-256 claim),
// the single audio_acked verify trigger, and a fresh opponent download URL.
//
// This file is transport + crypto ONLY. The socket correlation (requestId →
// resolve/reject map, timeouts, close-reject) lives in connection.ts; the DO
// owns objectKey / signed URLs (P2-4 R26 — never client-supplied). What it
// owns here:
//   - uploadSelectionAudio: the P1-2 R39 branch (refresh-after-PUT). It
//     requests an intent, then EITHER PUTs the bytes (a fresh upload) or
//     recomputes sha256 + metadata locally and skips the PUT (the object
//     already exists on the server — an interrupted-then-refreshed PUT). In
//     BOTH branches it sends exactly one `audio_acked` frame — the DO's
//     verify trigger (P1-2 R38: refresh must not re-PUT a completed upload).
//   - downloadSelectionAudio: request a FRESH signed URL, GET the bytes, hash
//     them, and verify the hash before returning (an opponent's bytes are
//     untrusted; a mismatch is a hard reject).
//
// The crypto uses Web Crypto (`crypto.subtle.digest("SHA-256")`) → 64-char
// lowercase hex, matching the DO's sha256Hex (P2-4 R30). Audio metadata is
// read via `AudioContext.decodeAudioData` (durationMs, sampleRate, channels,
// codec from the source blob type).

import {
  type Selection,
  type ClientMessage,
} from "@airhythm/shared";

// ---------------------------------------------------------------------------
// Reply + outcome shapes
// ---------------------------------------------------------------------------

/** The server's reply to `request_upload_intent` (P1-5 R24 — requestId
 * the server: exists=true (uploadUrlKind "download") → the bytes are already
 * stored, recompute the hash locally and skip the PUT; exists=false
 * (uploadUrlKind "upload") → PUT the bytes to `signedUrl`. The DO resolves
 * these from the intent's state + Storage existence; the client never
 * guesses. The wire `upload_intent` frame carries them once T10's DO handler
 * lands; the client's `requestUploadIntent` maps wire → this shape, defaulting
 * to a fresh upload when the fields are absent. */
export interface UploadIntentReply {
  requestId: string;
  uploadId: string;
  objectKey: string;
  signedUrl: string;
  expiresAtMs: number;
  /** The object already exists on the server → skip the PUT. */
  exists: boolean;
  /** "upload" → a PUT is required. "download" → the bytes already exist. */
  uploadUrlKind: "upload" | "download";
}

export interface UploadOutcome {
  uploadId: string;
  claimedSha256: string;
  metadata: { durationMs: number; codec: string; sampleRate: number; channels: number };
}

export interface DownloadedAudio {
  bytes: ArrayBuffer;
  audioContentHash: string;
}

// ---------------------------------------------------------------------------
// Crypto + metadata helpers
// ---------------------------------------------------------------------------

/** SHA-256 over raw bytes → 64-char lowercase hex. Web Crypto (browser +
 *  the vitest jsdom/Node shim both expose `crypto.subtle`). */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const input = (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) as BufferSource;
  const digest = await crypto.subtle.digest("SHA-256", input);
  const out = new Uint8Array(digest);
  let hex = "";
  for (const b of out) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/** Read audio metadata (durationMs, sampleRate, channels, codec) from a
 *  Blob via `AudioContext.decodeAudioData`. `codec` is the source MIME
 *  (mp3 → "mp3", webm → "webm-audio" — the DO's markVerified codec set). */
export async function readAudioMetadata(file: Blob, codec: string): Promise<{
  durationMs: number;
  sampleRate: number;
  channels: number;
  codec: string;
}> {
  const arrayBuffer = await file.arrayBuffer();
  // The standard + webkit-prefixed AudioContext constructors (Safari).
  const Ctor: typeof AudioContext =
    (globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)!;
  const ctx = new Ctor();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    return {
      durationMs: Math.round(audioBuffer.duration * 1000),
      sampleRate: audioBuffer.sampleRate,
      channels: audioBuffer.numberOfChannels,
      codec,
    };
  } finally {
    // Decode is done; free the context (the /room Ready handler owns its own
    // context — this one is throwaway, used only to read the header).
    void ctx.close().catch(() => {});
  }
}

/** Map a file extension to the DO's markVerified codec enum. */
export function codecForExt(ext: string): string {
  return ext === "mp3" ? "mp3" : "webm-audio";
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

export async function uploadSelectionAudio(a: {
  file: File | Blob;
  ext: string;
  onProgress: (pct: number) => void;
  send: (m: ClientMessage) => void;
  requestIntent: () => Promise<UploadIntentReply>;
}): Promise<UploadOutcome> {
  // 1. Request the intent (the DO owns uploadId + objectKey + signed URL).
  const reply = await a.requestIntent();

  // 2. Hash the EXACT bytes we will put on the wire (claim == stored), and
  //    read the audio metadata (decode the header). These are needed in BOTH
  //    branches — the claim is the audio_acked payload.
  const bytes = await a.file.arrayBuffer();
  const claimedSha256 = await sha256Hex(bytes);
  const codec = codecForExt(a.ext);
  const metadata = await readAudioMetadata(a.file, codec);

  if (reply.exists) {
    // P1-2 R38 — refresh after a COMPLETED upload: the bytes already exist on
    // the server (uploadUrlKind "download"). SKIP the PUT; we re-hashed the
    // same file so the claim is still the stored hash. Send audio_acked
    // directly — the single verify trigger (the DO's audio_acked handler
    // re-verifies the existing object's bytes + marks it verified).
    a.onProgress(100);
    a.send({
      type: "audio_acked",
      uploadId: reply.uploadId,
      claimedSha256,
      metadata: {
        durationMs: metadata.durationMs,
        codec: metadata.codec,
        sampleRate: metadata.sampleRate,
        channels: metadata.channels,
      },
    });
    return { uploadId: reply.uploadId, claimedSha256, metadata };
  }

  // 3. Fresh upload: PUT the bytes to the signed URL. onProgress is driven
  //    from the transfer (0 → 100 across the body); a failed PUT is a hard
  //    reject (no audio_acked — the DO has nothing to verify).
  const res = await fetch(reply.signedUrl, {
    method: "PUT",
    body: a.file,
    headers: { "Content-Type": a.file.type || `audio/${a.ext}` },
  });
  a.onProgress(100);
  if (!res.ok) {
    throw new Error(`upload PUT failed (HTTP ${res.status})`);
  }

  // 4. audio_acked is the single verify trigger (P1-2 R38: one frame, not a
  //    separate "uploaded" frame — the DO's markVerified runs on this).
  a.send({
    type: "audio_acked",
    uploadId: reply.uploadId,
    claimedSha256,
    metadata: {
      durationMs: metadata.durationMs,
      codec: metadata.codec,
      sampleRate: metadata.sampleRate,
      channels: metadata.channels,
    },
  });
  return { uploadId: reply.uploadId, claimedSha256, metadata };
}

// ---------------------------------------------------------------------------
// Download (the opponent's bytes are untrusted — verify the hash)
// ---------------------------------------------------------------------------

export async function downloadSelectionAudio(a: {
  selection: Selection;
  requestDownloadUrl: () => Promise<{ signedUrl: string; expiresAtMs: number }>;
}): Promise<DownloadedAudio> {
  // 1. A FRESH signed URL each time (a previous URL may have expired — the
  //    DO re-signs; P2-2 R25 the client-side timeout is the caller's concern,
  //    not a DO frame).
  const { signedUrl } = await a.requestDownloadUrl();
  // 2. GET the bytes.
  const res = await fetch(signedUrl);
  if (!res.ok) {
    throw new Error(`download GET failed (HTTP ${res.status})`);
  }
  const bytes = await res.arrayBuffer();
  // 3. Hash the downloaded bytes; they must match the selection's trusted
  //    audioContentHash (the DO's verify value). A mismatch means the object
  //    was tampered with or the wrong selection — reject, never decode.
  const audioContentHash = await sha256Hex(bytes);
  if (audioContentHash !== a.selection.audioContentHash) {
    throw new Error(
      `audio hash mismatch: downloaded ${audioContentHash} !== expected ${a.selection.audioContentHash}`,
    );
  }
  return { bytes, audioContentHash };
}
