// W5 T10 — the /audio/* routes: the four security cases (P1-2 R22) + the
// pipeline ordering (HMAC → nonce → SHAPE-CHECK → rate limit → storage).

import { describe, expect, it, vi, beforeEach } from "vitest";
import { InMemoryNonceStore } from "./nonce-store.js";
import { handleAudioRoutes, storagePath, type AudioRouteEnv } from "./audio-routes.js";
import { deriveRoomHmacKey, signRequest, sha256HexBytes } from "./audio-hmac.js";

const master = "test-master-secret";
const ts = 1_000_000;

function env(): AudioRouteEnv {
  return {
    HMAC_MASTER_SECRET: master,
    SUPABASE_STORAGE_SECRET: "sb_secret_test",
    SUPABASE_STORAGE_BASE: "https://airhythm.supabase.co/storage/v1",
    SUPABASE_BUCKET: "temp-audio",
  };
}

interface SigInput {
  roomId: string;
  body: Record<string, unknown>;
  nonce?: string;
}

async function signedRequest(a: {
  path: string;
  roomId: string;
  body: Record<string, unknown>;
  nonce?: string;
  keyRoom?: string; // the room whose key signs (forgery: ≠ body.roomId)
  tsDrift?: number;
}): Promise<Request> {
  const nonce = a.nonce ?? "n-" + Math.floor(Math.random() * 1e9);
  const body = JSON.stringify(a.body);
  const key = await deriveRoomHmacKey(master, a.keyRoom ?? a.roomId);
  const signature = await signRequest({
    key,
    timestampMs: ts + (a.tsDrift ?? 0),
    nonce,
    method: "POST",
    path: a.path,
    body,
  });
  const headers = new Headers({
    Authorization: `Bearer ${signature}`,
    "X-Request-Timestamp": String(ts + (a.tsDrift ?? 0)),
    "X-Nonce": nonce,
    "Content-Type": "application/json",
  });
  return new Request(`https://airhythm.test${a.path}`, { method: "POST", headers, body });
}

function validVerifyBody(roomId: string): Record<string, unknown> {
  return {
    uploadId: "u1",
    roomId,
    objectKey: `temp-audio/${roomId}/m/r/u1/audio.mp3`,
    claimedSha256: "a".repeat(64),
    declared: { codec: "mp3", durationMs: 4000, sampleRate: 44100, channels: 2 },
  };
}

/** A storage-call spy the route's `env` does not carry — the route calls
 *  the supabase-storage module functions directly, so the tests stub the
 *  module via vi.mock. */
function makeDeps() {
  const store = new InMemoryNonceStore();
  return {
    store,
    deps: {
      nowMs: () => ts,
      nonceStore: store,
    },
  };
}

vi.mock("./supabase-storage.js", () => {
  const state = {
    objectExists: true,
    // The route's verify path recomputes SHA-256 over these bytes AND runs
    // the structural gate on them — use the committed valid.mp3 fixture so
    // the 200-expecting tests reach a clean structural verdict.
    objectBytes: new Uint8Array(
      require("node:fs").readFileSync(
        new URL("../test-fixtures/audio/valid.mp3", import.meta.url),
      ),
    ),
    objectHash: "b".repeat(64),
    uploadUrl: "https://signed/upload",
    downloadUrl: "https://signed/download",
    calls: [] as string[],
    absent: false,
    oversized: false,
  };
  return {
    __state: state,
    createSignedUploadUrl: vi.fn(async () => {
      state.calls.push("upload");
      return { signedUrl: state.uploadUrl };
    }),
    createSignedDownloadUrl: vi.fn(async () => {
      state.calls.push("download");
      return { signedUrl: state.downloadUrl };
    }),
    getObjectBytes: vi.fn(async () => {
      state.calls.push("get");
      if (state.absent) throw Object.assign(new Error("absent"), { status: 404 });
      if (state.oversized) throw Object.assign(new Error("oversized"), { status: 413 });
      return state.objectBytes;
    }),
    objectExists: vi.fn(async () => state.objectExists),
  };
});

import * as storage from "./supabase-storage.js";

function storageState() {
  return (storage as unknown as { __state: { calls: string[]; absent: boolean; oversized: boolean; objectHash: string; objectBytes: Uint8Array } }).__state;
}

// The module-mock's `state` is shared across the file — reset the per-test
// flags + the call log before every case so the "no Supabase call"
// assertions (403/409 pre-gate tests) see a clean slate.
beforeEach(() => {
  const s = storageState();
  s.calls.length = 0;
  s.absent = false;
  s.oversized = false;
});

describe("handleAudioRoutes — the security boundary", () => {
  it("upload-url without a valid HMAC → 401 and no Supabase call is made", async () => {
    const { deps } = makeDeps();
    const req = new Request("https://airhythm.test/audio/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validVerifyBody("ROOM_A")),
    });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(401);
    expect(storageState().calls).toEqual([]);
  });

  it("a malformed /audio/verify body → 400 + no Supabase call (the step-3 SHAPE-CHECK)", async () => {
    const { deps } = makeDeps();
    const badBody = { ...validVerifyBody("ROOM_A"), uploadId: "", claimedSha256: "zz" };
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: badBody });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(400);
    expect(storageState().calls).toEqual([]);
  });

  it("verify recomputes SHA-256 and rejects a claimedSha256 mismatch", async () => {
    const { deps } = makeDeps();
    // The stored object's real hash is 'b'*64; the DO claims 'a'*64.
    const s = storageState();
    s.absent = false;
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: validVerifyBody("ROOM_A") });
    const res = await handleAudioRoutes(req, env(), deps);
    // The route recomputes the object's hash (the module stub returns a
    // fixed byte string — the mismatch gate fires on the claimed vs the
    // ACTUAL stored hash). The stub's objectHash is the "stored" truth;
    // the claim in the body is 'a'*64 ≠ the stored hash → 400.
    expect(res!.status).toBe(400);
    const body = JSON.parse((await res!.text()) as string) as Record<string, unknown>;
    expect(body.error).toMatch(/hash mismatch/i);
  });

  it("reusing an uploadId for a different object path → 409 (one intent, one object)", async () => {
    const { deps } = makeDeps();
    // The same room's key (the HMAC passes) but the uploadId no longer maps
    // to the objectKey path — a different-object-path reuse → 409.
    const body = {
      ...validVerifyBody("ROOM_A"),
      objectKey: "temp-audio/ROOM_A/m/r/u-other/audio.mp3", // u1 ≠ u-other
    };
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(409);
    expect(storageState().calls).toEqual([]);
  });

  it("a cross-room objectKey → 403 before any Supabase call (case 1)", async () => {
    const { deps } = makeDeps();
    const body = {
      ...validVerifyBody("ROOM_A"),
      objectKey: "temp-audio/ROOM_B/m/r/u1/audio.mp3",
    };
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(403);
    expect(storageState().calls).toEqual([]);
  });

  it("the 11th call inside a minute from one room → 429 with retry_after_ms", async () => {
    const { deps, store } = makeDeps();
    // Burn the 10-call budget with 10 valid verify requests.
    const goodBody = validVerifyBody("ROOM_A");
    const s = storageState();
    s.absent = false;
    // The route recomputes SHA-256 over the stub's objectBytes; the claim
    // must match that actual hash (not the stub's objectHash field).
    goodBody.claimedSha256 = await sha256HexBytes(s.objectBytes);
    for (let i = 0; i < 10; i++) {
      const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: goodBody, nonce: `n-${i}` });
      const res = await handleAudioRoutes(req, env(), deps);
      expect(res!.status, `call ${i}`).toBe(200);
    }
    const eleventh = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: goodBody, nonce: "n-11" });
    const res = await handleAudioRoutes(eleventh, env(), deps);
    expect(res!.status).toBe(429);
    const retryAfter = res!.headers.get("Retry-After");
    expect(Number(retryAfter)).toBeGreaterThan(0);
    void store;
  });

  it("an unauthenticated request does NOT consume any room's allowance", async () => {
    const { deps, store } = makeDeps();
    // 11 unauthenticated requests against ROOM_A — the rate limit must
    // remain EMPTY (the HMAC gate 401s before the rate limit is read).
    for (let i = 0; i < 11; i++) {
      const req = new Request("https://airhythm.test/audio/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validVerifyBody("ROOM_A")),
      });
      const res = await handleAudioRoutes(req, env(), deps);
      expect(res!.status).toBe(401);
    }
    // A now-ALLOWED authenticated request still succeeds (the unauth calls
    // burned no allowance).
    const s = storageState();
    s.absent = false;
    const goodBody = validVerifyBody("ROOM_A");
    goodBody.claimedSha256 = await sha256HexBytes(s.objectBytes);
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: goodBody, nonce: "fresh" });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(200);
    void store;
  });

  it("a replayed request (same nonce + ts + body) → 401 (the NonceDO rejected it)", async () => {
    const { deps } = makeDeps();
    const s = storageState();
    s.absent = false;
    const goodBody = validVerifyBody("ROOM_A");
    goodBody.claimedSha256 = await sha256HexBytes(s.objectBytes);
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: goodBody, nonce: "replay-1" });
    const first = await handleAudioRoutes(req, env(), deps);
    expect(first!.status).toBe(200);
    // The EXACT same request (same nonce + ts + body) replayed: rebuild the
    // Request (the original's body stream is consumed by the first call).
    const replayBody = JSON.stringify(goodBody);
    const replayKey = await deriveRoomHmacKey(master, "ROOM_A");
    const replaySig = await signRequest({ key: replayKey, timestampMs: ts, nonce: "replay-1", method: "POST", path: "/audio/verify", body: replayBody });
    const replay = new Request("https://airhythm.test/audio/verify", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${replaySig}`,
        "X-Request-Timestamp": String(ts),
        "X-Nonce": "replay-1",
        "Content-Type": "application/json",
      },
      body: replayBody,
    });
    const res2 = await handleAudioRoutes(replay, env(), deps);
    expect(res2!.status).toBe(401);
  });

  it("a cross-room FORGERY (ROOM_A's signature, roomId swapped to ROOM_B) → 401", async () => {
    const { deps } = makeDeps();
    // Sign with ROOM_A's key, swap the body's roomId to ROOM_B WITHOUT
    // recomputing the signature → ROOM_B's route derives B's key; the
    // A-keyed signature over B's bytes must fail.
    const bodyA = validVerifyBody("ROOM_A");
    const keyA = await deriveRoomHmacKey(master, "ROOM_A");
    const sig = await signRequest({
      key: keyA,
      timestampMs: ts,
      nonce: "forgery-1",
      method: "POST",
      path: "/audio/verify",
      body: JSON.stringify(bodyA),
    });
    const bodyB: Record<string, unknown> = { ...bodyA, roomId: "ROOM_B" };
    const req = new Request("https://airhythm.test/audio/verify", {
      method: "POST",
      headers: new Headers({
        Authorization: `Bearer ${sig}`,
        "X-Request-Timestamp": String(ts),
        "X-Nonce": "forgery-1",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(bodyB),
    });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(401);
  });

  it("a missing object → 409 (the intent stays 'open' for a client retry)", async () => {
    const { deps } = makeDeps();
    const s = storageState();
    s.absent = true;
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: validVerifyBody("ROOM_A") });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(409);
    s.absent = false;
  });

  it("an oversized object → 400 (the P1-05 bounded read)", async () => {
    const { deps } = makeDeps();
    const s = storageState();
    s.oversized = true;
    const req = await signedRequest({ path: "/audio/verify", roomId: "ROOM_A", body: validVerifyBody("ROOM_A") });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(400);
    s.oversized = false;
  });

  it("upload-url signs WITHOUT the doubled bucket (the T22c storagePath fix)", async () => {
    const { deps } = makeDeps();
    const s = storageState();
    const req = await signedRequest({ path: "/audio/upload-url", roomId: "ROOM_A", body: validVerifyBody("ROOM_A") });
    const res = await handleAudioRoutes(req, env(), deps);
    expect(res!.status).toBe(200);
    expect(s.calls).toEqual(["upload"]);
    const uploadSpy = storage.createSignedUploadUrl as unknown as ReturnType<typeof vi.fn>;
    const [call] = uploadSpy.mock.calls;
    // The `path` arg is the object path WITHIN the bucket — the
    // `temp-audio/` prefix is stripped, never doubled.
    expect((call as { path: string }[])[0]!.path).toBe("ROOM_A/m/r/u1/audio.mp3");
    // The route reply still carries the FULL objectKey (the §2.3 shape
    // of record — only the Supabase `path` arg changes).
    const body = JSON.parse((await res!.text()) as string) as Record<string, unknown>;
    expect(body.objectKey).toBe("temp-audio/ROOM_A/m/r/u1/audio.mp3");
  });
});

describe("storagePath — the bucket-prefix strip (T22c)", () => {
  it("strips the `<bucket>/` prefix from a full objectKey", () => {
    expect(storagePath("temp-audio", "temp-audio/R/m/r/u1/audio.mp3")).toBe("R/m/r/u1/audio.mp3");
  });

  it("is unchanged for a key that already lacks the bucket (idempotent)", () => {
    expect(storagePath("temp-audio", "R/m/r/u1/audio.mp3")).toBe("R/m/r/u1/audio.mp3");
  });

  it("strips any matching bucket name", () => {
    expect(storagePath("other-bucket", "other-bucket/x/y/z")).toBe("x/y/z");
  });
});
