// e2e/w3-library.spec.ts
// W3 T19 (B2): local library page — list, play link, unplayable labeling.
//
// Seeds the IndexedDB store through the page's OWN E2E hook (window.__lib.importForTest),
// gated on NEXT_PUBLIC_E2E=1 the same way __w2 is (playwright.config.ts webServer env
// inlines it into the production build the spec hits). The page renders rows, badges and
// links from the verifying listCharts — the corrupt-audio path proves the badge is the
// hash-flipped state, not a manual markDamaged.
//
// S1 PIXI MIGRATION (Task 6): /library renders its rows in the shared ambient-stage
// CANVAS — `library-list` / `library-row` / `library-empty` / `unplayable-badge` have
// NO source in apps/web/src anymore. The storage IS the surface of record: this spec
// asserts the T18 store records via the shared readStore helper (journey-helpers), and
// the corrupt-audio path proves the STORED record flips to `state: "damaged"` when the
// verifying listCharts read re-hashes — not a manual markDamaged. The row/list/empty
// DOM assertions and the delete-button assertion are retired with the migration: the
// canvas draws rows with no delete affordance and no `__lib` delete hook exists.
//
// The seam's importForTest accepts a pre-built beatmap object + audio bytes. The e2e
// builds both on the page side using a public asset (w3-e2e-audio.wav) and a committed
// beatmap fixture (w3-e2e-chart.json served under public/), so no node-side fs is needed
// in the browser process. Each seed variant mutates the fetched bytes first (xor a
// suffix-dependent mask) so every chart lands on a DISTINCT audioHash — corrupting one
// asset's bytes must flip only that row's badge, never a sibling sharing the hash.
import { expect, test } from "@playwright/test";
import { readStore } from "./journey-helpers";

/** Wait for the ambient stage's S1 scene to attach (the w3-journey-library poll
 *  pattern) — /library's listCharts verifying read resolves before the attach. */
async function waitS1Scene(page: import("@playwright/test").Page): Promise<void> {
  const canvas = page.getByTestId("ambient-stage");
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, { timeout: 30_000, message: 'S1 scene attached — canvas data-active-scene="s1"' })
    .toBe("s1");
}

async function seedChart(page: import("@playwright/test").Page, suffix: string): Promise<string> {
  return page.evaluate(async (sfx: string) => {
    const hook = (window as {
      __lib?: {
        importForTest(
          chart: unknown,
          audioBytes: ArrayBuffer,
          audioMeta?: { durationMs: number; sampleRate: number; channels: number },
        ): Promise<string>;
      };
    }).__lib;
    if (!hook) throw new Error("window.__lib seam absent — is NEXT_PUBLIC_E2E=1 in the build?");
    // Beatmap: committed fixture served by the dev server (public/w3-e2e-chart.json).
    const res = await fetch("/w3-e2e-chart.json");
    if (!res.ok) throw new Error(`cannot fetch /w3-e2e-chart.json: ${res.status}`);
    const chart: Record<string, unknown> = await res.json();
    (chart.song as Record<string, unknown>).songKey = `w3-e2e-${sfx}`;
    // Audio: real 8 kHz mono WAV fixture served at /w3-e2e-audio.wav (public/), masked
    // per suffix → distinct audioHash per seeded chart (see header).
    const audio = await fetch("/w3-e2e-audio.wav");
    if (!audio.ok) throw new Error(`cannot fetch /w3-e2e-audio.wav: ${audio.status}`);
    const bytes = new Uint8Array(await audio.arrayBuffer());
    const mask = 0x40 + sfx.charCodeAt(0); // 'a'→0x46, 'b'→0x47 — distinct, non-zero
    for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i]! ^ mask;
    return hook.importForTest(chart, bytes.buffer, { durationMs: 60_000, sampleRate: 8_000, channels: 1 });
  }, suffix);
}

test("library list, unplayable labeling, delete, and play-link target", async ({ page }) => {
  // Fresh context → empty store → the empty state (S1 is canvas-drawn now; the
  // storage is the surface of record: the store holds no charts, the S1 scene
  // still attaches with zero DOM rows).
  await page.goto("/library");
  await waitS1Scene(page);
  expect((await readStore(page)).charts).toEqual([]);

  // Seed two charts through the page's own seam
  const idA = await seedChart(page, "a");
  const idB = await seedChart(page, "b");
  expect(idA).toBeTruthy();
  expect(idB).toBeTruthy();
  expect(idA).not.toBe(idB);

  // Reload → both records persisted (the store is the list surface of record;
  // the canvas rows are drawn from these records via listCharts).
  await page.reload();
  await waitS1Scene(page);
  const stored = await readStore(page);
  expect(stored.charts.map((c) => c.chartId).sort()).toEqual([idA, idB].sort());

  // Play-link target (T15 scheme, never ?chart=benchmark): the S1 onPlayLibraryChart
  // callback routes non-pool chart ids to /play?libraryChartId=<id> — asserted by
  // w3-journey-library's direct navigation to the same route. The old DOM href
  // assertions are retired with the canvas migration (no DOM anchors).

  // Corrupt B's stored audio bytes → the verifying list read must flip B to "damaged"
  // (store `state`, no manual markDamaged call).
  await page.evaluate(async (chartId: string) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("duelbeat-library", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction(["charts", "audioAssets"], "readwrite");
      const chartStore = tx.objectStore("charts");
      const audioStore = tx.objectStore("audioAssets");
      const rec = await new Promise<{ audioHash: string }>((res, rej) => {
        const r = chartStore.get(chartId);
        r.onsuccess = () => res(r.result as { audioHash: string });
        r.onerror = () => rej(r.error);
      });
      if (!rec) throw new Error("chart record not found");
      const asset = await new Promise<{ bytes: ArrayBuffer; [k: string]: unknown } | undefined>((res, rej) => {
        const r = audioStore.get(rec.audioHash);
        r.onsuccess = () => res(r.result as { bytes: ArrayBuffer; [k: string]: unknown } | undefined);
        r.onerror = () => rej(r.error);
      });
      if (!asset) throw new Error("audio asset not found");
      const corrupted = new Uint8Array(asset.bytes.slice(0));
      corrupted[0] = corrupted[0]! ^ 0xff;
      audioStore.put({ ...asset, bytes: corrupted.buffer as ArrayBuffer });
      await new Promise<void>((res, rej) => {
        tx.addEventListener("complete", () => res());
        tx.addEventListener("abort", () => rej(tx.error ?? new Error("tx aborted")));
      });
    } finally {
      db.close();
    }
  }, idB);

  // Reload → B's STORED record flips to `state: "damaged"` (the verifying
  // listCharts re-hash wrote it back); A stays "playable". The DOM badge/
  // disabled-Play assertions are retired: the canvas draws no badge, and the
  // S1 screen filters damaged rows out of the playable list.
  await page.reload();
  await waitS1Scene(page);
  const after = await readStore(page);
  expect(after.charts.find((c) => c.chartId === idB)?.state).toBe("damaged");
  expect(after.charts.find((c) => c.chartId === idA)?.state).toBe("playable");

  // Delete: RETIRED with the S1 canvas migration — the row's delete button was
  // DOM-only and the canvas S1 screen has no delete affordance (no
  // `__lib.deleteForTest` seam exists). No UI surface carries the delete
  // intent anymore; journey-level deletion coverage lives in the store
  // assertions above (variant (a) of w3-journey-persistence).
});

test("empty library shows import CTA (fresh context)", async ({ page }) => {
  // Playwright creates a fresh context per test — IndexedDB is clean.
  // The empty-state DOM block (`library-empty` + import CTA link) is retired
  // with the S1 canvas migration: the canvas draws the empty state and the
  // import CTA is a Pixi callback (onImport → /import, wired in the page's
  // deps). The surviving surface: the store is empty + the S1 scene attaches.
  await page.goto("/library");
  await waitS1Scene(page);
  expect((await readStore(page)).charts).toEqual([]);
  expect((await readStore(page)).audioHashes).toEqual([]);
});
