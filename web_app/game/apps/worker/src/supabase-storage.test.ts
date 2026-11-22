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

/** An ok JSON reply stub for the signed-URL endpoints. `urlField` selects
 *  which field the body carries: "signedURL" (the download-sign shape) or
 *  "url" (the upload-sign shape, relative to the storage base). */
function stubJson(url: string, urlField: "signedURL" | "url" = "signedURL"): FetchCall[] {
  return stubFetch(200, { "Content-Type": "application/json" }, JSON.stringify({ [urlField]: url }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createSignedUploadUrl / createSignedDownloadUrl", () => {
  it("upload sign POSTs to /object/upload/sign/ (works on a fresh path) + x-upsert:false header", async () => {
    // The Supabase upload-sign response carries a RELATIVE `url`
    // (`/object/upload/sign/<bucket>/<path>?token=…`); the module returns it
    // ABSOLUTED against the storage base (the client PUTs to it directly).
    const calls = stubJson("/object/upload/sign/temp-audio/ROOM%2Fm%2Fr%2Fu1%2Faudio.mp3?token=tok", "url");
    const { signedUrl } = await createSignedUploadUrl({ ...common, path: "ROOM/m/r/u1/audio.mp3" });
    expect(signedUrl).toBe(
      "https://airhythm.supabase.co/storage/v1/object/upload/sign/temp-audio/ROOM%2Fm%2Fr%2Fu1%2Faudio.mp3?token=tok",
    );
    const [call] = calls;
    // T22d: the UPLOAD sign endpoint is /object/upload/sign/ — NOT
    // /object/sign/ (the download endpoint, which requires the object to
    // already exist and 404s on a fresh upload path).
    expect(call!.url).toBe(
      "https://airhythm.supabase.co/storage/v1/object/upload/sign/temp-audio/ROOM%2Fm%2Fr%2Fu1%2Faudio.mp3",
    );
    expect(call!.method).toBe("POST");
    expect(call!.headers!.apikey).toBe(SECRET);
    // P1-1 R37 — upsert:false is explicit (a 409 on a fresh-path PUT is the
    // caller's error state, never a silent overwrite of a verified object).
    // Supabase's upload-sign endpoint reads it from the `x-upsert` HEADER
    // (supabase-js sends it as a header), not the body.
    expect(call!.headers!["x-upsert"]).toBe("false");
  });

  it("download sign POSTs to /object/sign/ (requires the object to exist) without upsert", async () => {
    const calls = stubJson("https://signed/get", "signedURL");
    const { signedUrl } = await createSignedDownloadUrl({ ...common, path: "k" });
    expect(signedUrl).toBe("https://signed/get");
    const [call] = calls;
    expect(call!.url).toBe(
      "https://airhythm.supabase.co/storage/v1/object/sign/temp-audio/k",
    );
    expect(call!.method).toBe("POST");
    expect(call!.headers!.apikey).toBe(SECRET);
    expect(call!.headers!["x-upsert"]).toBeUndefined();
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
