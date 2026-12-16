// W7 M6 — the T31-B Step 4 bundle integrity gate: before `loadModels` ever
// consumes a model file, its bytes are SHA-256-verified against the runtime
// manifest (`ensomi-package.json`). A mismatched file must REJECT, never load.
// The verification is factored into an exported function so this test drives
// it with fake fetch (no 100 MB of onnx fixtures in the repo).
import { describe, expect, it } from "vitest";
import { sha256Hex, verifyModelBundle, type ModelBundle, type ModelFile } from "./ensomi-verify.js";

const CRYPTO: Crypto = globalThis.crypto;

/** sha256(bytes) via the same primitive `verifyModelBundle` uses, for building fixtures. */
function sha256HexRef(bytes: Uint8Array): Promise<string> {
  return CRYPTO.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer).then((a) => {
    return Array.from(new Uint8Array(a), (b) => b.toString(16).padStart(2, "0")).join("");
  });
}

function fakeFetch(files: Map<string, Uint8Array>) {
  return async (url: string): Promise<Response> => {
    const name = new URL(url).pathname.replace(/^\/ensomi-r2\/onnx\//, "");
    const bytes = files.get(name);
    if (bytes === undefined) return new Response(null, { status: 404 });
    return new Response(bytes.buffer.slice(0) as ArrayBuffer, { status: 200 });
  };
}

async function makeBundle(tamper?: (path: string, bytes: Uint8Array) => void): Promise<ModelBundle> {
  const a = new Uint8Array([1, 2, 3]);
  const b = new Uint8Array([4, 5, 6]);
  const files: ModelFile[] = [
    { path: "a.bin", size: a.length, sha256: await sha256HexRef(a) },
    { path: "b.bin", size: b.length, sha256: await sha256HexRef(b) },
  ];
  const manifest = new TextEncoder().encode(JSON.stringify({ format: "ensomi-package/1", files }));
  const store = new Map<string, Uint8Array>([
    ["ensomi-package.json", manifest],
    ["a.bin", a],
    ["b.bin", b],
  ]);
  if (tamper) tamper("b.bin", b);
  return { manifestUrl: "http://x/ensomi-r2/onnx/ensomi-package.json", fetchFile: fakeFetch(store) };
}

describe("ensomi bundle verification (M6)", () => {
  it("sha256Hex matches a known vector", async () => {
    // SHA-256("abc") — a stable test vector, not a reimplementation of the SUT.
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("verifies a well-formed bundle and returns the bytes", async () => {
    const got = await verifyModelBundle(await makeBundle());
    expect(got.files).toHaveLength(2);
    expect(new TextDecoder().decode(got.files[0]!.bytes)).toBe("\x01\x02\x03");
  });

  it("rejects BEFORE the bytes are usable when a manifest hash mismatches", async () => {
    // Corrupt the STORED copy of b.bin after the manifest recorded its hash.
    const bundle = await makeBundle((path, bytes) => {
      if (path === "b.bin") bytes[0] = 0x99;
    });
    await expect(verifyModelBundle(bundle)).rejects.toThrow(/sha-256 mismatch: b\.bin/);
  });

  it("rejects when a manifest-listed file is missing", async () => {
    const real = await makeBundle();
    const missing: ModelBundle = {
      manifestUrl: real.manifestUrl,
      fetchFile: async (url: string) => {
        if (url.includes("b.bin")) return new Response(null, { status: 404 });
        return real.fetchFile(url);
      },
    };
    await expect(verifyModelBundle(missing)).rejects.toThrow(/ensomi model file missing: b\.bin/);
  });
});
