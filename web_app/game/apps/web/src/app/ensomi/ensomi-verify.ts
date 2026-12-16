// W7 M6 (T31-B Step 4) — the ensomi model-bundle integrity gate.
//
// The bundled manifest (`ensomi-package.json`, shipped at /ensomi-r2/onnx/)
// records a SHA-256 for every model file. Before `loadModels` consumes a
// byte, that byte is verified against the manifest hash: a mismatched or
// missing file REJECTS the whole run — the bundle is never loaded half.
// The expected hashes are read from the runtime manifest, never hardcoded
// (the manifest is part of the bundle; the check is over the MODEL files).
//
// `verifyModelBundle` is exported so the worker's load path and the unit
// test share one implementation; it takes a fetch so the test can fake it.

export interface ModelFile {
  path: string;
  size: number;
  sha256: string;
}

/** The bundle's fetch seam: returns file bytes, or a 404 Response on absence. */
export type ModelSource = (url: string) => Promise<Response>;

export interface ModelBundle {
  manifestUrl: string;
  fetchFile: ModelSource;
}

/** The verified bundle: manifest entries with their byte payloads attached. */
export interface VerifiedBundle {
  files: (ModelFile & { bytes: Uint8Array })[];
}

export function sha256Hex(bytes: Uint8Array): Promise<string> {
  return globalThis.crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer).then((d) => {
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
  });
}

function norm(s: string): string {
  return s.toLowerCase().replace(/\\/g, "/");
}

/** Fetch + verify every manifest-listed file; reject on any mismatch or 404. */
export async function verifyModelBundle(bundle: ModelBundle): Promise<VerifiedBundle> {
  const manifestRes = await bundle.fetchFile(bundle.manifestUrl);
  if (!manifestRes.ok) {
    throw new Error(`ensomi manifest fetch failed: ${manifestRes.status} ${bundle.manifestUrl}`);
  }
  const manifest: { files?: ModelFile[] } = await manifestRes.json();
  const entries = manifest.files;
  if (!entries || entries.length === 0) {
    throw new Error("ensomi manifest lists no files");
  }
  // Verify ALL model files in parallel; reject on the first failure.
  const results = await Promise.all(
    entries.map(async (entry): Promise<ModelFile & { bytes: Uint8Array }> => {
      const res = await bundle.fetchFile(`${bundle.manifestUrl.replace(/ensomi-package\.json$/, "")}${entry.path}`);
      if (res.status === 404) {
        throw new Error(`ensomi model file missing: ${entry.path}`);
      }
      if (!res.ok) {
        throw new Error(`ensomi model download failed: ${entry.path} (${res.status})`);
      }
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const actual = await sha256Hex(bytes);
      if (norm(actual) !== norm(entry.sha256)) {
        throw new Error(
          `ensomi sha-256 mismatch: ${entry.path} (expected ${norm(entry.sha256)}, got ${actual})`,
        );
      }
      return { ...entry, bytes };
    }),
  );
  return { files: results };
}
