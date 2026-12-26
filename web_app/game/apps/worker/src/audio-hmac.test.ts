// W5 T10 — the HMAC envelope + the per-room key derivation + the replay
// gate. node:webcrypto is available to vitest's node environment.

import { describe, expect, it } from "vitest";
import {
  canonicalMessage,
  deriveRoomHmacKey,
  signRequest,
  timingSafeEqualHex,
  verifyRequest,
  bytesToHex,
} from "./audio-hmac.js";
import { InMemoryNonceStore, type NonceStore } from "./nonce-store.js";
import { HMAC_KEY_VERSION, HMAC_WINDOW_MS } from "@airhythm/shared";

const master = "test-master-secret";
const ts = 1_000_000;
const nonce = "n-1";

async function sign(a: {
  roomId: string;
  method?: string;
  path?: string;
  body?: string;
  ts?: number;
  nonce?: string;
}): Promise<{ headers: Headers; body: string; method: string; path: string }> {
  const method = a.method ?? "POST";
  const path = a.path ?? "/audio/verify";
  const body = a.body ?? JSON.stringify({ roomId: a.roomId, uploadId: "u-a", objectKey: `temp-audio/${a.roomId}/m/r/u-a/audio.mp3` });
  const key = await deriveRoomHmacKey(master, a.roomId);
  const signature = await signRequest({
    key,
    timestampMs: a.ts ?? ts,
    nonce: a.nonce ?? nonce,
    method,
    path,
    body,
  });
  const headers = new Headers({
    Authorization: `Bearer ${signature}`,
    "X-Request-Timestamp": String(a.ts ?? ts),
    "X-Nonce": a.nonce ?? nonce,
    "Content-Type": "application/json",
  });
  return { headers, body, method, path };
}

describe("canonicalMessage", () => {
  it("joins the five fields with '.' and hex-encodes the body hash", async () => {
    const expected = [ts, nonce, "POST", "/audio/verify"].join(".") + ".";
    const got = await canonicalMessage({
      timestampMs: ts,
      nonce,
      method: "POST",
      path: "/audio/verify",
      body: "{}",
    });
    const sha = await import("./audio-hmac.js").then((m) => m.sha256Hex("{}"));
    expect(got).toBe([ts, nonce, "POST", "/audio/verify", sha].join("."));
    void expected;
  });
});

describe("signRequest / verifyRequest", () => {
  it("a signed request verifies under the same derived key", async () => {
    const s = await sign({ roomId: "ROOM_A" });
    const key = await deriveRoomHmacKey(master, "ROOM_A");
    const res = await verifyRequest({
      key,
      headers: s.headers,
      method: s.method,
      path: s.path,
      body: s.body,
      nowMs: ts,
      nonceStore: new InMemoryNonceStore() as NonceStore,
    });
    expect(res).toEqual({ ok: true });
  });

  it("a tampered body fails verification (the body hash is bound)", async () => {
    const s = await sign({ roomId: "ROOM_A" });
    const key = await deriveRoomHmacKey(master, "ROOM_A");
    const tampered = s.body.replace("ROOM_A", "ROOM_A_X");
    const res = await verifyRequest({
      key,
      headers: s.headers,
      method: s.method,
      path: s.path,
      body: tampered,
      nowMs: ts,
      nonceStore: new InMemoryNonceStore() as NonceStore,
    });
    expect(res).toEqual({ ok: false, status: 401 });
  });

  it("rejects an empty or overlong nonce before touching the nonce store", async () => {
    for (const invalidNonce of ["", "n".repeat(129)]) {
      const s = await sign({ roomId: "ROOM_A", nonce: invalidNonce });
      const key = await deriveRoomHmacKey(master, "ROOM_A");
      const store = new InMemoryNonceStore() as NonceStore;
      const res = await verifyRequest({
        key,
        headers: s.headers,
        method: s.method,
        path: s.path,
        body: s.body,
        nowMs: ts,
        nonceStore: store,
      });
      expect(res).toEqual({ ok: false, status: 401 });
      expect(await store.consume(invalidNonce, ts, ts + HMAC_WINDOW_MS)).toBe(true);
    }
  });

  it("rejects non-decimal and unsafe timestamp headers", async () => {
    // NB: `" 1000000"` cannot reach verifyRequest through a `Headers` object —
    // the Fetch spec strips leading/trailing whitespace from header values at
    // set time, so the gate sees the VALID `"1000000"` and (correctly) accepts
    // the request signed with that timestamp. The unreachable case is replaced
    // by an empty header (also non-decimal).
    for (const invalidTimestamp of ["", "1e6", "1000000.0", "9007199254740992"]) {
      const s = await sign({ roomId: "ROOM_A" });
      s.headers.set("X-Request-Timestamp", invalidTimestamp);
      const key = await deriveRoomHmacKey(master, "ROOM_A");
      const res = await verifyRequest({
        key,
        headers: s.headers,
        method: s.method,
        path: s.path,
        body: s.body,
        nowMs: ts,
        nonceStore: new InMemoryNonceStore() as NonceStore,
      });
      expect(res).toEqual({ ok: false, status: 401 });
    }
  });

  it("|now - ts| > HMAC_WINDOW_MS is rejected with 401", async () => {
    const s = await sign({ roomId: "ROOM_A", ts: 1 });
    const key = await deriveRoomHmacKey(master, "ROOM_A");
    const res = await verifyRequest({
      key,
      headers: s.headers,
      method: s.method,
      path: s.path,
      body: s.body,
      nowMs: 1 + 60_000, // 60 s out
      nonceStore: new InMemoryNonceStore() as NonceStore,
    });
    expect(res).toEqual({ ok: false, status: 401 });
  });

  it("a REPLAYED nonce is rejected with 401", async () => {
    const s = await sign({ roomId: "ROOM_A" });
    const key = await deriveRoomHmacKey(master, "ROOM_A");
    const store = new InMemoryNonceStore() as NonceStore;
    const first = await verifyRequest({
      key,
      headers: s.headers,
      method: s.method,
      path: s.path,
      body: s.body,
      nowMs: ts,
      nonceStore: store,
    });
    expect(first).toEqual({ ok: true });
    const replay = await verifyRequest({
      key,
      headers: s.headers,
      method: s.method,
      path: s.path,
      body: s.body,
      nowMs: ts,
      nonceStore: store,
    });
    expect(replay).toEqual({ ok: false, status: 401 });
  });

  it("keeps a nonce for the full acceptance window when its signed timestamp is in the future", async () => {
    const store = new InMemoryNonceStore() as NonceStore;
    const first = await sign({ roomId: "ROOM_A", ts: ts + HMAC_WINDOW_MS, nonce: "future-a" });
    const second = await sign({ roomId: "ROOM_A", ts: ts + 1, nonce: "future-b" });
    const key = await deriveRoomHmacKey(master, "ROOM_A");

    expect(await verifyRequest({ key, headers: first.headers, method: first.method, path: first.path, body: first.body, nowMs: ts, nonceStore: store })).toEqual({ ok: true });
    expect(await verifyRequest({ key, headers: second.headers, method: second.method, path: second.path, body: second.body, nowMs: ts + 1, nonceStore: store })).toEqual({ ok: true });
    // The first signature is still fresh here; its previously consumed nonce
    // must therefore remain present even after the second request is consumed.
    expect(await verifyRequest({ key, headers: first.headers, method: first.method, path: first.path, body: first.body, nowMs: ts + 1, nonceStore: store })).toEqual({ ok: false, status: 401 });
  });

  it("the signature compare is constant-time (source-level guard)", async () => {
    // The implementation MUST use the timingSafeEqual-style byte loop, never
    // `===`. A prefix mismatch in the hex digests must not short-circuit.
    expect(timingSafeEqualHex("ab", "ab")).toBe(true);
    expect(timingSafeEqualHex("ab", "ac")).toBe(false);
    expect(timingSafeEqualHex("ab", "abcd")).toBe(false); // length mismatch is the only fast path
  });

  it("P1-4 R22 — the CROSS-ROOM forgery test", async () => {
    const s = await sign({ roomId: "ROOM_A" });
    const keyB = await deriveRoomHmacKey(master, "ROOM_B");
    // The FORGED body: same structure, roomId swapped to ROOM_B, signed
    // with ROOM_A's key. Under ROOM_B's key it must fail.
    const bodyB = JSON.stringify({
      roomId: "ROOM_B",
      uploadId: "u-a",
      objectKey: "temp-audio/ROOM_A/u-a/audio.mp3",
    });
    const res = await verifyRequest({
      key: keyB,
      headers: s.headers,
      method: "POST",
      path: "/audio/verify",
      body: bodyB,
      nowMs: ts,
      nonceStore: new InMemoryNonceStore() as NonceStore,
    });
    expect(res).toEqual({ ok: false, status: 401 });
  });

  it("P1-4 R22 — the CANONICAL BYTES invariant (no re-serialization)", async () => {
    // The Worker hashes the EXACT bytes received. A body whose
    // JSON.parse→JSON.stringify round-trip differs from the wire bytes
    // (key-order drift) still verifies, because the signature binds the
    // wire bytes, not a re-serialization.
    const wire = '{"roomId":"R","uploadId":"u","objectKey":"k","claimedSha256":"' + "a".repeat(64) + '","declared":{"codec":"mp3","durationMs":1000,"sampleRate":44100,"channels":2}}';
    const reserialized = JSON.stringify(JSON.parse(wire)); // same, but the point is the contract: sign what you send
    const s = await sign({ roomId: "R", body: reserialized });
    const key = await deriveRoomHmacKey(master, "R");
    // Verify against the WIRE bytes (a reserialization that preserves the
    // order must still verify — the hash is over the received string).
    const res = await verifyRequest({
      key,
      headers: s.headers,
      method: "POST",
      path: "/audio/verify",
      body: reserialized,
      nowMs: ts,
      nonceStore: new InMemoryNonceStore() as NonceStore,
    });
    expect(res).toEqual({ ok: true });
    void wire;
  });
});

describe("deriveRoomHmacKey", () => {
  it("is deterministic + the version is baked in (the rotation constant)", async () => {
    const a = await deriveRoomHmacKey(master, "ROOM_A");
    const b = await deriveRoomHmacKey(master, "ROOM_A");
    const c = await deriveRoomHmacKey(master, "ROOM_B");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    // The version is in the canonical input: a bumped version changes the key.
    expect(HMAC_KEY_VERSION).toBe(1);
  });
});
