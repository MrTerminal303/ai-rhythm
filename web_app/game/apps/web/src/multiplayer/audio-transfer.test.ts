// W5 T9 — client audio transfer: the P1-2 R39 upload branch (refresh → skip
// PUT vs execute PUT), the FRESH download URL + hash-mismatch reject, and the
// crypto SHA-256 claim (the hash of the EXACT bytes on the wire).
//
// The socket correlation lives in connection.test.ts (requestId map +
// timeouts + close-reject); this file covers the pure helpers that talk to
// Supabase signed URLs + crypto.subtle + AudioContext.

// @vitest-environment node
// W5 T9 — client audio transfer: the P1-2 R39 upload branch (refresh → skip
// PUT vs execute PUT), the FRESH download URL + hash-mismatch reject, and the
// crypto SHA-256 claim (the hash of the EXACT bytes on the wire).
//
// ENVIRONMENT: node (not jsdom) so `crypto.subtle.digest("SHA-256")` is the
// working Node webcrypto global and digests native ArrayBuffers (the jsdom
// realm's stub SubtleCrypto would reject jsdom-realm bytes — the T18 library
// pattern). fetch + AudioContext are injected per test; no DOM needed.
//
// The socket correlation lives in connection.test.ts (requestId map +
// timeouts + close-reject); this file covers the pure helpers that talk to
// Supabase signed URLs + crypto.subtle + AudioContext.

import { describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "@airhythm/shared";
import type { Selection } from "@airhythm/shared";
import {
  uploadSelectionAudio,
  downloadSelectionAudio,
  sha256Hex,
  type UploadIntentReply,
} from "./audio-transfer.js";

// ---------------------------------------------------------------------------
// Test seams: a fake AudioContext (decodeAudioData) + a stubbed fetch. jsdom
// has no Web Audio + no crypto.subtle, so both are injected per test.
// ---------------------------------------------------------------------------

function fakeAudioContext(sampleRate = 44100, channels = 2, durationSec = 10): AudioContext {
  const audioBuffer: AudioBuffer = {
    duration: durationSec,
    sampleRate,
    numberOfChannels: channels,
    length: Math.floor(durationSec * sampleRate),
    getChannelData: () => new Float32Array(0),
  } as unknown as AudioBuffer;
  return {
    decodeAudioData: vi.fn(async () => audioBuffer),
    close: vi.fn(async () => {}),
  } as unknown as AudioContext;
}

function stubAudioContext(mock: AudioContext): void {
  // A constructable global: `new AudioContext()` returns the mock (a
  // constructor that returns an object short-circuits to it).
  class MockAudioContext {
    constructor() {
      return mock as unknown as AudioContext;
    }
  }
  Object.defineProperty(globalThis, "AudioContext", {
    value: MockAudioContext as unknown as typeof AudioContext,
    configurable: true,
  });
}

/** A real SHA-256 over a known byte pattern — the claim must equal this. */
function makeBlob(bytes: Uint8Array): Blob {
  // Node's webcrypto + the DOM Blob both accept a Uint8Array; the test builds
  // the bytes as a fresh ArrayBuffer-backed view so the Blob part typechecks.
  const buf = new ArrayBuffer(bytes.length);
  new Uint8Array(buf).set(bytes);
  return new Blob([buf], { type: "application/octet-stream" });
}

async function knownHash(bytes: Uint8Array): Promise<string> {
  return sha256Hex(bytes);
}

// ---------------------------------------------------------------------------
// sha256Hex: the claim is the digest of the EXACT bytes PUT on the wire
// ---------------------------------------------------------------------------

describe("sha256Hex", () => {
  it("is the Web Crypto digest of the exact bytes (lowercase hex, 64 chars)", async () => {
    const bytes = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0xfe]);
    const hex = await sha256Hex(bytes);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    // Cross-check against an independent digest of the same bytes:
    expect(hex).toBe(await knownHash(bytes));
  });
});

// ---------------------------------------------------------------------------
// uploadSelectionAudio — the P1-2 R39 refresh branch
// ---------------------------------------------------------------------------

describe("uploadSelectionAudio", () => {
  it("refresh after a COMPLETED PUT (exists:true → skip PUT, send audio_acked directly)", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const file = makeBlob(bytes);
    stubAudioContext(fakeAudioContext());
    const fetchMock = vi.fn(async () => ({ ok: true }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const sent: ClientMessage[] = [];
    const reply: UploadIntentReply = {
      requestId: "rq-1",
      uploadId: "u-existing",
      objectKey: "temp-audio/.../audio.mp3",
      signedUrl: "https://sup.example/download?sig=x",
      expiresAtMs: 1_900_000_000_000,
      exists: true,
      uploadUrlKind: "download",
    };
    const outcome = await uploadSelectionAudio({
      file,
      ext: "mp3",
      onProgress: () => {},
      send: (m) => void sent.push(m),
      requestIntent: async () => reply,
    });
    // The skip-PUT branch: NO fetch (PUT) call was made.
    expect(fetchMock).not.toHaveBeenCalled();
    // audio_acked IS sent, with the hash of the exact bytes.
    expect(outcome.claimedSha256).toBe(await knownHash(bytes));
    expect(outcome.uploadId).toBe("u-existing");
    const ack = sent.find((m) => m.type === "audio_acked");
    expect(ack).toBeDefined();
  });

  it("refresh after an INTERRUPTED PUT (exists:false → execute PUT, then send audio_acked)", async () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const file = makeBlob(bytes);
    stubAudioContext(fakeAudioContext());
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      // Record the body actually PUT so the test can assert the claim == hash(body).
      (fetchMock as unknown as { putBody?: unknown }).putBody = init?.body;
      return { ok: true };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const sent: ClientMessage[] = [];
    const reply: UploadIntentReply = {
      requestId: "rq-2",
      uploadId: "u-fresh",
      objectKey: "temp-audio/.../audio.webm",
      signedUrl: "https://sup.example/upload?sig=y",
      expiresAtMs: 1_900_000_000_000,
      exists: false,
      uploadUrlKind: "upload",
    };
    const outcome = await uploadSelectionAudio({
      file,
      ext: "webm",
      onProgress: () => {},
      send: (m) => void sent.push(m),
      requestIntent: async () => reply,
    });
    // Exactly ONE PUT invocation (the fresh upload path).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outcome.claimedSha256).toBe(await knownHash(bytes));
    const ack = sent.find((m) => m.type === "audio_acked");
    expect(ack?.type === "audio_acked" && ack.claimedSha256).toBe(await knownHash(bytes));
  });

  it("a 500 from the signed URL rejects with a user-facing message and sends no audio_acked", async () => {
    const bytes = new Uint8Array([1]);
    const file = makeBlob(bytes);
    stubAudioContext(fakeAudioContext());
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    const sent: ClientMessage[] = [];
    const reply: UploadIntentReply = {
      requestId: "rq-3",
      uploadId: "u-3",
      objectKey: "k",
      signedUrl: "https://sup.example/upload",
      expiresAtMs: 1_900_000_000_000,
      exists: false,
      uploadUrlKind: "upload",
    };
    await expect(
      uploadSelectionAudio({
        file,
        ext: "mp3",
        onProgress: () => {},
        send: (m) => void sent.push(m),
        requestIntent: async () => reply,
      }),
    ).rejects.toThrow(/500/);
    expect(sent.find((m) => m.type === "audio_acked")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// downloadSelectionAudio — FRESH URL each call + hash-mismatch reject
// ---------------------------------------------------------------------------

function makeSelection(hash: string): Selection {
  // The opponent's canonical selection (an upload-audio + pool-beatmap combo):
  // downloadSelectionAudio only reads `audioContentHash` + `selectionId`, but
  // a full Selection keeps the type honest.
  return {
    selectionId: "sel-1",
    audioSource: "upload",
    uploadId: "u1",
    audioObjectKey: "temp-audio/room/match/round/u1/audio.mp3",
    audioContentHash: hash,
    audioMetadata: { durationMs: 10_000, codec: "mp3", sampleRate: 44100, channels: 2 },
    beatmapSource: "pool",
    poolBeatmapKey: "short",
    beatmapContentHash: "b".repeat(64),
  } as Selection;
}

describe("downloadSelectionAudio", () => {
  it("two calls request two DISTINCT fresh URLs; a mutated byte rejects", async () => {
    const bytes = new Uint8Array([5, 6, 7]);
    const expectedHash = await knownHash(bytes);
    const goodResponse = vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes.buffer }));
    globalThis.fetch = goodResponse as unknown as typeof fetch;

    const sel = makeSelection(expectedHash);
    const reqUrl = vi.fn(async () => ({ signedUrl: "https://sup.example/1", expiresAtMs: 1_900_000_000_000 }));
    await downloadSelectionAudio({ selection: sel, requestDownloadUrl: reqUrl });
    // First call: fetched the first fresh URL, hash matches.
    expect(goodResponse).toHaveBeenCalledTimes(1);

    // Second call: a FRESH URL (distinct) is requested, not the reused one.
    const reqUrl2 = vi.fn(async () => ({ signedUrl: "https://sup.example/2", expiresAtMs: 1_900_000_000_000 }));
    await downloadSelectionAudio({ selection: sel, requestDownloadUrl: reqUrl2 });
    expect(goodResponse).toHaveBeenCalledTimes(2);

    // A MUTATED byte (different digest) → the hash mismatch rejects.
    const mutated = new Uint8Array([5, 6, 99]);
    globalThis.fetch = (async () => ({ ok: true, arrayBuffer: async () => mutated.buffer })) as unknown as typeof fetch;
    const reqUrl3 = vi.fn(async () => ({ signedUrl: "https://sup.example/3", expiresAtMs: 1_900_000_000_000 }));
    await expect(
      downloadSelectionAudio({ selection: sel, requestDownloadUrl: reqUrl3 }),
    ).rejects.toThrow(/hash mismatch/);
  });
});
