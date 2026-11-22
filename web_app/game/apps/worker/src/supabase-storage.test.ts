// W5 T10 — Supabase Storage REST transport (the `sb_secret_…` apikey header;
// NEVER the service-role JWT, NEVER bundled to the browser).
//
// The module uses the global `fetch` (workerd in production, Node 18+ in
// tests), so the tests stub `globalThis.fetch` and assert:
//   - the URL + method + apikey header each op sends (the secret is the
//     `apikey` header value — assert it is the configured secret, not the
//     JWT);
//   - the G2/P1-6 R10 RESPONSE CLASSIFIER for `deleteObject` (a non-throwing
//     401/403/429/5xx is a FAILURE — `fetch` resolves those; only 2xx + a
//     404 are the success class, so a failed delete can never be silently
//     marked 'processed' by the cleanup pipeline);
//   - the P1-05 BOUNDED READ (a content-length past the cap + 1 byte is an
//     error, not a 10 MB buffer handed to the structural check);
//   - `objectExists` is a read-only probe (GET /object/info), never a PUT.

import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createSignedDownloadUrl,
  createSignedUploadUrl,
  deleteObject,
  getObjectBytes,
  objectExists,
} from "./supabase-storage.js";

const SECRET = "sb_secret_test_key";
const common = { sbSecret: SECRET, bucket: "temp-audio" as const };

type FetchCall = { url: string; method?: string; headers?: Record<string, string>; body?: unknown };

/** Install a fetch stub that answers `status` for every call and records them. */
function stubFetch(status: number, headers: Record<string, string> = {}, body = ""): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: init?.headers as Record<string, string> | undefined,
        body: init?.body,
      });
      return new Response(body, { status, headers });
    }),
  );
  return calls;
}

/** An ok JSON reply stub for the signed-URL endpoints. */
function stubJson(url: string): FetchCall[] {
  return stubFetch(200, { "Content-Type": "application/json" }, JSON.stringify({ signedURL: url }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createSignedUploadUrl / createSignedDownloadUrl", () => {
  it("POSTs to /object/sign with the apikey header + expiresIn; upsert:false on upload", async () => {
    const calls = stubJson("https://signed/put");
    // The `path` arg is the object path WITHIN the bucket (the T22c fix
    // strips the `<bucket>/` prefix at the call sites in audio-routes.ts);
    // the bucket appears exactly ONCE in the URL — never doubled.
    const { signedUrl } = await createSignedUploadUrl({ ...common, path: "ROOM/m/r/u1/audio.mp3" });
    expect(signedUrl).toBe("https://signed/put");
    const [call] = calls;
    expect(call!.url).toBe(
      "https://airhythm.supabase.co/storage/v1/object/sign/temp-audio/ROOM%2Fm%2Fr%2Fu1%2Faudio.mp3",
    );
    expect(call!.method).toBe("POST");
    expect(call!.headers!.apikey).toBe(SECRET);
    // P1-1 R37 — upsert:false is explicit: a 409 on a fresh-path PUT is the
    // caller's error state, never a silent overwrite of a verified object.
    expect(JSON.parse(String(call!.body))).toMatchObject({ upsert: false });
  });

  it("POSTs without upsert for a download URL", async () => {
    const calls = stubJson("https://signed/get");
    const { signedUrl } = await createSignedDownloadUrl({ ...common, path: "k" });
    expect(signedUrl).toBe("https://signed/get");
    const [call] = calls;
    expect(call!.method).toBe("POST");
    expect(call!.headers!.apikey).toBe(SECRET);
  });

  it("a non-2xx sign response throws (the DO reports audio_url_error server_error)", async () => {
    stubFetch(500, {}, "boom");
    await expect(createSignedUploadUrl({ ...common, path: "k" })).rejects.toThrow(/HTTP 500/);
  });
});

describe("getObjectBytes — the P1-05 bounded read", () => {
  it("throws status 404 when the object is absent", async () => {
    stubFetch(404, {}, "not found");
    await expect(getObjectBytes({ ...common, path: "k" })).rejects.toThrow();
  });

  it("rejects a content-length past the cap + 1 byte (no 10 MB buffer reaches checkStructure)", async () => {
    const calls = stubFetch(200, { "Content-Length": String(10 * 1024 * 1024 + 1) });
    await expect(getObjectBytes({ ...common, path: "k" })).rejects.toThrow(/oversized/);
    expect(calls).toHaveLength(1); // the read is aborted, not buffered
  });

  it("reads a small object and returns its exact bytes", async () => {
    stubFetch(200, { "Content-Length": "3" }, "abc");
    const out = await getObjectBytes({ ...common, path: "k" });
    expect(Array.from(out)).toEqual([97, 98, 99]);
  });
});

describe("objectExists — the P1-2 R38 read-only probe", () => {
  it("GETs /object/info and is true only on 200 (never a PUT, never an upsert)", async () => {
    const calls = stubFetch(200, {}, "{}");
    await expect(objectExists({ ...common, path: "k" })).resolves.toBe(true);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toContain("/object/info/temp-audio/k");
  });

  it("is false on a 404 (absent object = upload not completed, P1-2 R38)", async () => {
    stubFetch(404, {}, "gone");
    await expect(objectExists({ ...common, path: "k" })).resolves.toBe(false);
  });
});

describe("deleteObject — the G2/P1-6 R10 response classifier", () => {
  it("2xx → success (resolves)", async () => {
    stubFetch(200, {}, "");
    await deleteObject({ ...common, path: "k" });
    stubFetch(202, {}, "");
    await deleteObject({ ...common, path: "k" });
    // 204 is the other success status; Node's Response constructor forbids
    // a body with it, so it is asserted via a bodyless stub below.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await deleteObject({ ...common, path: "k" });
  });

  it("404 → success (the object is already absent — the goal state, idempotent)", async () => {
    stubFetch(404, {}, "no such object");
    await deleteObject({ ...common, path: "k" }); // must NOT throw
  });

  it("401/403/429/5xx → FAILURE (routed to recordCleanupFailure; the event is NEVER 'processed')", async () => {
    for (const status of [401, 403, 429, 500, 503]) {
      stubFetch(status, {}, `err${status}`);
      await expect(deleteObject({ ...common, path: "k" })).rejects.toThrow(/HTTP/);
    }
    // P1-2 R11: a future API change that collapses all errors into
    // "resolves" cannot silently mark a failed delete processed — the
    // classifier asserts on the STATUS, not on whether fetch threw.
  });
});
