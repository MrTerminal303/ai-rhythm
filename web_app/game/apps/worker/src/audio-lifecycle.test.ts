// W5 T10 — the audio-intent lifecycle via the DO's `audio_acked` handler
// (P2-8 R13 + P1-4 R23). This is the DO→Worker round-trip proof.
//
// P1-3 R23-B — TRANSPORT-AGNOSTIC: the DO resolves its Service Binding at
// runtime (`resolveAudioBinding`: SELF, else AUDIO). The test injects a
// binding under BOTH names and asserts the DO reaches `handleAudioRoutes`
// through whichever it resolved — it never hard-codes `env.SELF`.
//
// The route itself is exercised for REAL (its HMAC gate, nonce gate, shape
// check, rate limit), with only the Supabase Storage transport stubbed: that
// keeps the security boundary in the loop instead of mocking it away. The
// workerd `env.SELF.fetch` hop is the one thing node cannot provide; the
// binding fake stands in for exactly that hop and nothing else.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { RoomDO } from "./room-do.js";
import { OPEN, type FakeSocketLike } from "./room/attachment.js";
import { makeState } from "./test-harness.js";
import { InMemoryNonceStore } from "./nonce-store.js";
import { handleAudioRoutes, type AudioRouteEnv } from "./audio-routes.js";
import { getAudioIntent } from "./room/audio-intent.js";
import { resolveAudioBinding } from "./room/audio-transfer.js";

const master = "test-master-secret";

// The committed fixture, resolved from THIS file (node:fs wants a string path).
const FIXTURE_MP3 = join(dirname(fileURLToPath(import.meta.url)), "..", "test-fixtures", "audio", "valid.mp3");

// The route's Supabase transport is the only stubbed dependency.
vi.mock("./supabase-storage.js", () => {
  const state = { bytes: new Uint8Array(0), uploads: 0, downloads: 0 };
  return {
    __state: state,
    createSignedUploadUrl: async () => {
      state.uploads += 1;
      return { signedUrl: "https://signed/upload" };
    },
    createSignedDownloadUrl: async () => {
      state.downloads += 1;
      return { signedUrl: "https://signed/download" };
    },
    getObjectBytes: async () => state.bytes,
    objectExists: async () => false,
    deleteObject: async () => undefined,
  };
});

type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  return {
    id: "s",
    readyState: OPEN,
    sent,
    get closed() {
      return closed;
    },
    getAttachment: () => att,
    serializeAttachment: (a: unknown) => {
      att = a;
      return String(a);
    },
    send: (m: string) => {
      sent.push(m);
    },
    close: () => {
      closed = true;
    },
  };
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** The Service Binding fake: every `fetch` is handed to the REAL route
 *  handler with the real HMAC gate + a fresh in-memory nonce store. */
function makeBinding(seen: { urls: string[] }): { fetch(r: Request): Promise<Response> } {
  const nonceStore = new InMemoryNonceStore();
  const env: AudioRouteEnv = {
    HMAC_MASTER_SECRET: master,
    SUPABASE_STORAGE_SECRET: "sb_secret_test",
    SUPABASE_STORAGE_BASE: "https://airhythm.supabase.co/storage/v1",
    SUPABASE_BUCKET: "temp-audio",
  };
  return {
    async fetch(request: Request): Promise<Response> {
      seen.urls.push(new URL(request.url).pathname);
      const res = await handleAudioRoutes(request, env, { nowMs: () => Date.now(), nonceStore });
      return res ?? new Response(JSON.stringify({ error: "no route" }), { status: 404 });
    },
  };
}

interface Ctx {
  doer: RoomDO;
  sql: ReturnType<typeof makeState>["sql"];
  close(): void;
}

/** Create the room, seat two players, and leave it in PICKING with slot 1
 *  as the picker — the state every audio-transfer frame requires. */
async function seatRoom(opts: { env: Record<string, unknown> }): Promise<Ctx & { ws1: TestSocket; ws2: TestSocket }> {
  const h = makeState({ code: "234567" });
  const doer = new RoomDO(h.state as never, opts.env);
  await doer.fetch(new Request("https://do/create", { method: "POST" }));

  const ws1 = makeSocket();
  doer.acceptSocket(ws1 as never);
  await doer.webSocketMessage(ws1 as never, JSON.stringify({ type: "join", displayName: "Alice" }) as never);
  const ws2 = makeSocket();
  doer.acceptSocket(ws2 as never);
  await doer.webSocketMessage(ws2 as never, JSON.stringify({ type: "join", displayName: "Bob" }) as never);

  // PICKING + slot 1 picking (the DO's own columns, T5).
  h.sql.exec(
    "UPDATE room SET phase = 'PICKING', match_id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', round_attempt_id = 'r1', picker_slot = 1",
  ).toArray();
  return { doer, sql: h.sql, close: () => h.sql.close(), ws1, ws2 };
}

describe("audio_acked — the DO→Worker verify round-trip", () => {
  it("a valid ack reaches handleAudioRoutes through the resolved binding and marks the intent verified", async () => {
    const seen = { urls: [] as string[] };
    const binding = makeBinding(seen);
    // BOTH names injected: the DO must resolve whichever it prefers (SELF).
    const { doer, sql, close, ws1 } = await seatRoom({
      env: { SELF: binding, AUDIO: binding, HMAC_MASTER_SECRET: master },
    });

    // Open the intent through the real handler (the signed upload-url hop).
    await doer.webSocketMessage(
      ws1 as never,
      JSON.stringify({ type: "request_upload_intent", requestId: "q1", ext: "mp3" }) as never,
    );
    const intentReply = frames(ws1).find((f) => f.type === "upload_intent");
    expect(intentReply).toBeDefined();
    const uploadId = String(intentReply!.uploadId);

    // The valid fixture's bytes + hash are what the route re-verifies.
    const storageState = (await import("./supabase-storage.js") as unknown as {
      __state: { bytes: Uint8Array };
    }).__state;
    const { readFileSync } = await import("node:fs");
    storageState.bytes = new Uint8Array(
      readFileSync(FIXTURE_MP3),
    );
    const { sha256HexBytes } = await import("./audio-hmac.js");
    const claimedSha256 = await sha256HexBytes(storageState.bytes);

    await doer.webSocketMessage(
      ws1 as never,
      JSON.stringify({
        type: "audio_acked",
        uploadId,
        claimedSha256,
        metadata: { durationMs: 4049, codec: "mp3", sampleRate: 44100, channels: 2 },
      }) as never,
    );

    // (a) the binding carried the HMAC-signed verify request, and the route's
    // gate ACCEPTED it (a 401 would have produced an audio_verify_error).
    expect(seen.urls).toContain("/audio/verify");
    expect(frames(ws1).some((f) => f.type === "audio_verify_error")).toBe(false);
    // (c) the DO persisted the verified transition (bytes_verified is DO state).
    const row = getAudioIntent(sql as never, uploadId);
    expect(row?.status).toBe("verified");
    expect(row?.verifiedMetadata?.sha256).toBe(claimedSha256);
    close();
  });

  it("a REPLAYED verify (same nonce + ts + body) → 401, so the DO never marks verified", async () => {
    // The replay gate is the NonceDO's `consume`; assert it directly against
    // the route with the DO's exact signing inputs (the nonce is single-use).
    const { buildVerifyRequest } = await import("./room/audio-transfer.js");
    const nonceStore = new InMemoryNonceStore();
    const env: AudioRouteEnv = {
      HMAC_MASTER_SECRET: master,
      SUPABASE_STORAGE_SECRET: "sb_secret_test",
      SUPABASE_STORAGE_BASE: "https://airhythm.supabase.co/storage/v1",
      SUPABASE_BUCKET: "temp-audio",
    };
    const { readFileSync } = await import("node:fs");
    const bytes = new Uint8Array(readFileSync(FIXTURE_MP3));
    (await import("./supabase-storage.js") as unknown as { __state: { bytes: Uint8Array } }).__state.bytes = bytes;
    const { sha256HexBytes } = await import("./audio-hmac.js");
    const signed = await buildVerifyRequest({
      masterSecret: master,
      roomId: "234567",
      body: {
        uploadId: "u-replay",
        roomId: "234567",
        objectKey: "temp-audio/234567/m1/r1/u-replay/audio.mp3",
        claimedSha256: await sha256HexBytes(bytes),
        declared: { codec: "mp3", durationMs: 4049, sampleRate: 44100, channels: 2 },
      },
      nowMs: Date.now(),
      nonce: "nonce-replay-1",
    });
    const first = await handleAudioRoutes(signed.request.clone(), env, { nowMs: () => Date.now(), nonceStore });
    expect(first?.status).toBe(200);
    // (d) the SAME nonce + ts + body again → 401.
    const replay = await handleAudioRoutes(signed.request.clone(), env, { nowMs: () => Date.now(), nonceStore });
    expect(replay?.status).toBe(401);
  });

  it("a tampered body fails the HMAC (the DO's signed bytes are the verified bytes)", async () => {
    const { buildVerifyRequest } = await import("./room/audio-transfer.js");
    const nonceStore = new InMemoryNonceStore();
    const env: AudioRouteEnv = {
      HMAC_MASTER_SECRET: master,
      SUPABASE_STORAGE_SECRET: "sb_secret_test",
      SUPABASE_STORAGE_BASE: "https://airhythm.supabase.co/storage/v1",
      SUPABASE_BUCKET: "temp-audio",
    };
    const signed = await buildVerifyRequest({
      masterSecret: master,
      roomId: "234567",
      body: {
        uploadId: "u-tamper",
        roomId: "234567",
        objectKey: "temp-audio/234567/m1/r1/u-tamper/audio.mp3",
        claimedSha256: "a".repeat(64),
        declared: { codec: "mp3", durationMs: 4049, sampleRate: 44100, channels: 2 },
      },
      nowMs: Date.now(),
      nonce: "nonce-tamper-1",
    });
    const tampered = new Request(signed.request.url, {
      method: "POST",
      headers: signed.request.headers,
      body: signed.body.replace("u-tamper", "u-other"),
    });
    const res = await handleAudioRoutes(tampered, env, { nowMs: () => Date.now(), nonceStore });
    expect(res?.status).toBe(401);
  });
});

describe("resolveAudioBinding — transport-agnostic (P1-3 R23-B)", () => {
  it("resolves SELF when present, AUDIO as the fallback, null when neither", () => {
    const fake = { fetch: async () => new Response("") };
    expect(resolveAudioBinding({ SELF: fake })).toBe(fake);
    expect(resolveAudioBinding({ AUDIO: fake })).toBe(fake);
    expect(resolveAudioBinding({})).toBeNull();
    expect(resolveAudioBinding(null)).toBeNull();
  });
});

describe("request_upload_intent — picker-slot authorization (P0-3)", () => {
  it("the NON-picker is refused with not_owner", async () => {
    const binding = makeBinding({ urls: [] });
    const { doer, close, ws2 } = await seatRoom({
      env: { SELF: binding, HMAC_MASTER_SECRET: master },
    });
    await doer.webSocketMessage(
      ws2 as never,
      JSON.stringify({ type: "request_upload_intent", requestId: "q2", ext: "mp3" }) as never,
    );
    const err = frames(ws2).find((f) => f.type === "audio_url_error");
    expect(err?.code).toBe("not_owner");
    close();
  });
});

describe("request_download_url — opponent download (P1-1 R38)", () => {
  it("a POOL selection is refused with pool_audio_no_upload", async () => {
    const binding = makeBinding({ urls: [] });
    const { doer, sql, close, ws2 } = await seatRoom({
      env: { SELF: binding, HMAC_MASTER_SECRET: master },
    });
    sql.exec(
      `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
       VALUES (?, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'r1', ?, ?, ?)`,
      "sel-pool",
      JSON.stringify({
        selectionId: "sel-pool",
        audioSource: "pool",
        poolAudioKey: "pool-a",
        audioContentHash: "a".repeat(64),
        beatmapSource: "pool",
        poolBeatmapKey: "pool-b",
        beatmapContentHash: "b".repeat(64),
      }),
      Date.now(),
      Date.now(),
    ).toArray();
    await doer.webSocketMessage(
      ws2 as never,
      JSON.stringify({ type: "request_download_url", requestId: "q3", selectionId: "sel-pool" }) as never,
    );
    const err = frames(ws2).find((f) => f.type === "audio_url_error");
    expect(err?.code).toBe("pool_audio_no_upload");
    close();
  });
});
