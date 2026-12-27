// W3 T18 (B1): versioned IndexedDB song library + single-transaction atomic import.
//
// The store is a DEDUP LAYER: audio bytes live in `audioAssets` (keyed by SHA-256),
// charts reference them by hash with a refCount. Import is ATOMIC — one readwrite
// tx over both stores; abort ⇒ neither row commits (no chart-without-audio state).
//
// The store-level sample cap (MAX_ESTIMATED_SAMPLES) validates DECLARED metadata
// (ceil(durationMs × sampleRate / 1000) × channels) only — defense-in-depth. The
// AUTHORITATIVE cap is enforced at every DECODER BOUNDARY (T20 import flow, B3
// upload): the store cannot verify the underlying asset from caller-supplied fields.

import { canonicalJson, parseBeatmap, type Beatmap } from "@airhythm/shared";

export const DB_NAME = "duelbeat-library";
export const SCHEMA_VERSION = 1;

/** Estimated-decoded-PCM guard from DECLARED metadata (round 8 P2-5): ≤ 40 M samples. */
export const MAX_ESTIMATED_SAMPLES = 40_000_000;

export interface AudioMeta {
  durationMs: number;
  sampleRate: number;
  channels: number;
}

export interface AudioAssetRecord {
  audioHash: string;
  bytes: ArrayBuffer;
  durationMs: number;
  sampleRate: number;
  channels: number;
  sizeBytes: number;
  refCount: number;
  addedAt: number;
  schemaVersion: 1;
}

export interface ChartRecord {
  chartId: string;
  title: string;
  difficulty: string;
  audioHash: string;
  chartJson: string;
  chartHash: string;
  nps: number;
  noteCount: number;
  durationMs: number;
  state: "playable" | "damaged";
  addedAt: number;
  schemaVersion: 1;
}

/** Quota failure: surfaced, never swallowed. */
export class LibraryQuotaError extends Error {
  readonly userMessage = "Storage full — delete songs from the library";
}

/**
 * W3 T26 (journey 3 variant b) — E2E-only fault seam. A real quota exhaustion cannot be
 * provoked reliably in a browser (the origin quota is gigabytes), so the e2e sets
 * `window.__forceQuota = true` and the seam APPROXIMATES the engine's quota throw at the
 * same catch point: same error name, same explicit abort, same LibraryQuotaError. It is not
 * the same throw site — the seam raises in the async function body BEFORE
 * `audioStore.put(audio)`, while the unit test monkey-patches `put` so its throw happens
 * inside the request handler. `NEXT_PUBLIC_E2E` is inlined at build, so production carries
 * none of this path. It is read (not imported) so unit tests never need a window.
 */
function forceQuota(e2e: boolean): boolean {
  return e2e && typeof window !== "undefined" && (window as { __forceQuota?: boolean }).__forceQuota === true;
}

// W2 canonical hashing pattern (import/page.tsx, canonical.ts): sha256 → lowercase hex.
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.addEventListener("complete", () => resolve());
    tx.addEventListener("abort", () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted")),
    );
    tx.addEventListener("error", () => reject(tx.error ?? new Error("IndexedDB transaction error")));
  });
}

function req<T>(r: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}

export async function openLibraryDb(name: string = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, SCHEMA_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("audioAssets")) {
        db.createObjectStore("audioAssets", { keyPath: "audioHash" });
      }
      if (!db.objectStoreNames.contains("charts")) {
        db.createObjectStore("charts", { keyPath: "chartId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function validateAudioMeta(m: AudioMeta): void {
  if (![m.durationMs, m.sampleRate, m.channels].every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error("invalid audio metadata: all fields must be finite and > 0");
  }
  if (m.channels > 2) throw new Error("invalid audio metadata: channels must be ≤ 2");
  // DECLARED-metadata guard only (round 8 P2-5) — see module header.
  const estimatedSamples = Math.ceil((m.durationMs * m.sampleRate) / 1000) * m.channels;
  if (estimatedSamples > MAX_ESTIMATED_SAMPLES) {
    throw new Error(
      `audio sample cap exceeded (decoded estimate ${estimatedSamples} > ${MAX_ESTIMATED_SAMPLES})`,
    );
  }
}

export async function importChartWithAudio(
  input: { chart: unknown; audioBytes: ArrayBuffer; audioMeta: AudioMeta },
  db?: IDBDatabase,
): Promise<{ chartId: string; audioHash: string; chartHash: string; dedupedAudio: boolean }> {
  // Exact contract (spec §4 B1): validate + hash BEFORE any transaction opens.
  const beatmap: Beatmap = parseBeatmap(input.chart);
  validateAudioMeta(input.audioMeta);
  const chartJson = canonicalJson(beatmap); // stable canonical string — the hash input
  const [audioHash, chartHash] = await Promise.all([
    sha256Hex(input.audioBytes),
    sha256Hex(new TextEncoder().encode(chartJson) as unknown as ArrayBuffer),
  ]);

  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction(["audioAssets", "charts"], "readwrite");
    const audioStore = tx.objectStore("audioAssets");
    const chartStore = tx.objectStore("charts");

    const chartId = crypto.randomUUID();
    const now = Date.now();
    let dedupedAudio = false;
    try {
      const existing = await req<AudioAssetRecord | undefined>(audioStore.get(audioHash));
      const audio: AudioAssetRecord = existing
        ? { ...existing, refCount: existing.refCount + 1 }
        : {
            audioHash,
            bytes: input.audioBytes,
            durationMs: input.audioMeta.durationMs,
            sampleRate: input.audioMeta.sampleRate,
            channels: input.audioMeta.channels,
            sizeBytes: input.audioBytes.byteLength,
            refCount: 1,
            addedAt: now,
            schemaVersion: 1,
          };
      dedupedAudio = existing !== undefined;
      // W3 T26: the e2e quota fault fires here, before the put, with the engine's own error
      // identity — the catch below treats it as a quota failure (abort + LibraryQuotaError).
      if (forceQuota(process.env.NEXT_PUBLIC_E2E === "1")) {
        const quota = new Error("forced quota (E2E)"); // same name the engine throws
        quota.name = "QuotaExceededError";
        throw quota;
      }
      // Monkey-patched put() throws SYNCHRONOUSLY inside the request handler —
      // caught here so the tx is aborted explicitly (a bare JS throw does not abort).
      await req(audioStore.put(audio));
      await req(
        chartStore.put({
          chartId,
          title: beatmap.meta.title,
          difficulty: beatmap.meta.difficulty,
          audioHash,
          chartJson,
          chartHash,
          nps: beatmap.notes.length / (beatmap.song.durationMs / 1000),
          noteCount: beatmap.notes.length,
          durationMs: beatmap.song.durationMs,
          state: "playable",
          addedAt: now,
          schemaVersion: 1,
        }),
      );
    } catch (e) {
      // If the tx didn't already abort (e.g. a synchronous throw from a patched put),
      // abort it explicitly so BOTH stores roll back — the atomicity contract.
      if (tx.error === null) tx.abort();
      const name = (e as { name?: string })?.name;
      if (name === "QuotaExceededError") throw new LibraryQuotaError(userMessageForQuota());
      throw e;
    }
    await txDone(tx);
    return { chartId, audioHash, chartHash, dedupedAudio };
  } finally {
    if (closeAfter) owner.close();
  }
}

function userMessageForQuota(): string {
  return "Storage full — delete songs from the library";
}

export async function getChart(chartId: string, db?: IDBDatabase): Promise<ChartRecord | undefined> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction("charts", "readonly");
    return await req<ChartRecord | undefined>(tx.objectStore("charts").get(chartId));
  } finally {
    if (closeAfter) owner.close();
  }
}

export async function listCharts(db?: IDBDatabase, opts?: { verifyAudio?: boolean }): Promise<ChartRecord[]> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    // Round-12 API: signature is listCharts(db?, opts?) — call sites pass the
    // isolated connection first. Default verifyAudio = true (small libraries;
    // flips state so badges render from real state).
    const verify = opts?.verifyAudio !== false;
    // W8 fix (same firefox auto-commit gap as loadVerifiedChart): read both
    // stores in one readonly tx, END it, then verify hashes OUTSIDE any tx;
    // damaged downgrades land in one small readwrite tx afterwards.
    const readTx = owner.transaction(["charts", "audioAssets"], "readonly");
    const chartStoreR = readTx.objectStore("charts");
    const audioStoreR = readTx.objectStore("audioAssets");
    const all = await req<ChartRecord[]>(chartStoreR.getAll());
    const assets = verify
      ? await Promise.all(all.map((c) => req<AudioAssetRecord | undefined>(audioStoreR.get(c.audioHash))))
      : [];
    await txDone(readTx);
    if (verify) {
      const damaged: ChartRecord[] = [];
      for (let i = 0; i < all.length; i++) {
        const c = all[i]!;
        const asset = assets[i];
        let bad = true;
        if (asset) {
          try {
            bad = (await sha256Hex(asset.bytes)) !== c.audioHash;
          } catch {
            bad = true;
          }
        }
        if (bad) {
          c.state = "damaged";
          damaged.push(c);
        }
      }
      if (damaged.length > 0) {
        const tx2 = owner.transaction("charts", "readwrite");
        const chartStoreW = tx2.objectStore("charts");
        for (const c of damaged) await req(chartStoreW.put(c));
        await txDone(tx2);
      }
    }
    return all;
  } finally {
    if (closeAfter) owner.close();
  }
}

export async function getAudioBytes(audioHash: string, db?: IDBDatabase): Promise<ArrayBuffer | undefined> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction("audioAssets", "readonly");
    const rec = await req<AudioAssetRecord | undefined>(tx.objectStore("audioAssets").get(audioHash));
    // Copy: callers cannot corrupt the stored record.
    return rec ? rec.bytes.slice(0) : undefined;
  } finally {
    if (closeAfter) owner.close();
  }
}

/** Joins chart → audio bytes; missing bytes ⇒ damaged semantics surfaced to caller. */
export async function getAudioForChart(
  chartId: string,
  db?: IDBDatabase,
): Promise<{ chart: ChartRecord; bytes: ArrayBuffer } | undefined> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction(["charts", "audioAssets"], "readonly");
    const chart = await req<ChartRecord | undefined>(tx.objectStore("charts").get(chartId));
    if (!chart) return undefined;
    const asset = await req<AudioAssetRecord | undefined>(tx.objectStore("audioAssets").get(chart.audioHash));
    if (!asset) return undefined;
    return { chart, bytes: asset.bytes.slice(0) };
  } finally {
    if (closeAfter) owner.close();
  }
}

// Round 11 P2-26: chart-JSON integrity on read.
// W8 fix (2026-12-24, firefox w3-timing build-16 trace): the hash re-check
// below awaits `crypto.subtle.digest` — a NON-IndexedDB promise — between the
// `get()` and `txDone()`. Firefox auto-commits an IndexedDB transaction the
// moment control returns to the event loop with no pending IDB request
// (robertknight/462d16b46a438ab67e29301861f5d55f, browser-storage.com
// auto-commit-timing-bug): the `complete` event then NEVER fires and
// `await txDone(tx)` hangs forever — the exact 60 s `webglReady` stall in
// the firefox w3-timing runs (chromium tolerates the same pattern, so the
// suite only ever failed here on firefox). The fix: end the read tx BEFORE
// any non-IDB await, then hash OUTSIDE the tx; a `damaged` downgrade happens
// in its own tiny readwrite tx (get→put back-to-back, no non-IDB await).
export async function loadVerifiedChart(
  chartId: string,
  db?: IDBDatabase,
): Promise<{ ok: true; chart: ChartRecord } | { ok: false }> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction("charts", "readwrite");
    const chartStore = tx.objectStore("charts");
    const chart = await req<ChartRecord | undefined>(chartStore.get(chartId));
    if (!chart) return { ok: false };
    // End the read tx BEFORE any non-IDB await: only IDB requests were
    // pending, so `complete` fires normally here.
    await txDone(tx);
    // chartJson IS the canonical JSON string that chartHash was computed over —
    // re-hash it directly; unparseable JSON is also a mismatch (corrupt).
    let good = false;
    try {
      JSON.parse(chart.chartJson); // reject unparseable before hashing
      good =
        (await sha256Hex(new TextEncoder().encode(chart.chartJson) as unknown as ArrayBuffer)) ===
        chart.chartHash;
    } catch {
      good = false; // unparseable JSON → corrupt
    }
    if (!good) {
      // The downgrade needs its own tx — the read tx above has already
      // committed (get → txDone back-to-back, no interleaved await).
      const tx2 = owner.transaction("charts", "readwrite");
      await req(tx2.objectStore("charts").put({ ...chart, state: "damaged" } as ChartRecord));
      await txDone(tx2);
      return { ok: false };
    }
    return { ok: true, chart };
  } finally {
    if (closeAfter) owner.close();
  }
}

// Review P0: audio hash verification on read.
// W8 fix (same firefox auto-commit hang as loadVerifiedChart, 2026-12-24):
// `sha256Hex(asset.bytes)` is a NON-IDB await between the gets and `txDone`
// — on Firefox the tx auto-commits in that gap and `complete` never fires.
// Scope the tx to the two gets, end it, hash outside, downgrade in a second
// tx when the hash mismatches.
export async function loadVerifiedAudio(
  chartId: string,
  db?: IDBDatabase,
): Promise<{ ok: true; bytes: ArrayBuffer } | { ok: false }> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction(["charts", "audioAssets"], "readwrite");
    const chartStore = tx.objectStore("charts");
    const audioStore = tx.objectStore("audioAssets");
    const chart = await req<ChartRecord | undefined>(chartStore.get(chartId));
    if (!chart) return { ok: false };
    const asset = await req<AudioAssetRecord | undefined>(audioStore.get(chart.audioHash));
    // End the tx before the non-IDB hash await (firefox auto-commit gap).
    await txDone(tx);
    if (!asset) return { ok: false };
    const hash = await sha256Hex(asset.bytes);
    if (hash !== chart.audioHash) {
      const tx2 = owner.transaction("charts", "readwrite");
      await req(tx2.objectStore("charts").put({ ...chart, state: "damaged" } as ChartRecord));
      await txDone(tx2);
      return { ok: false };
    }
    return { ok: true, bytes: asset.bytes.slice(0) };
  } finally {
    if (closeAfter) owner.close();
  }
}

export async function deleteChart(chartId: string, db?: IDBDatabase): Promise<void> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction(["charts", "audioAssets"], "readwrite");
    const chartStore = tx.objectStore("charts");
    const audioStore = tx.objectStore("audioAssets");
    const chart = await req<ChartRecord | undefined>(chartStore.get(chartId));
    if (!chart) {
      await txDone(tx);
      return;
    }
    await req(chartStore.delete(chartId));
    const asset = await req<AudioAssetRecord | undefined>(audioStore.get(chart.audioHash));
    if (asset) {
      const refCount = asset.refCount - 1;
      if (refCount <= 0) {
        await req(audioStore.delete(chart.audioHash)); // shared-audio survival only above 0
      } else {
        await req(audioStore.put({ ...asset, refCount } as AudioAssetRecord));
      }
    }
    await txDone(tx);
  } finally {
    if (closeAfter) owner.close();
  }
}

export async function evictAudio(audioHash: string, db?: IDBDatabase): Promise<void> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction("audioAssets", "readwrite");
    const store = tx.objectStore("audioAssets");
    const asset = await req<AudioAssetRecord | undefined>(store.get(audioHash));
    if (asset && asset.refCount > 0) throw new Error("audio still referenced");
    await req(store.delete(audioHash));
    await txDone(tx);
  } finally {
    if (closeAfter) owner.close();
  }
}

export async function markDamaged(chartId: string, db?: IDBDatabase): Promise<void> {
  const owner = db ?? (await openLibraryDb());
  const closeAfter = db === undefined;
  try {
    const tx = owner.transaction("charts", "readwrite");
    const store = tx.objectStore("charts");
    const chart = await req<ChartRecord | undefined>(store.get(chartId));
    if (chart) await req(store.put({ ...chart, state: "damaged" } as ChartRecord));
    await txDone(tx);
  } finally {
    if (closeAfter) owner.close();
  }
}
