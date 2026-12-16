// @vitest-environment node
// W3 T19 (B2) → S1: the /library page is now the visible Pixi S1 song-select
// screen (a thin Next shell, no DOM list/delete UI). The T18 store's DATA layer
// (listCharts/import/delete + the NEXT_PUBLIC_E2E `__lib.importForTest` seam)
// lives on the page as NON-visible, so this suite now guards that data layer
// directly through the `__lib` seam and the mocked store — not through a DOM
// list. The original DOM-row tests (library-row / library-empty / unplayable
// badge / delete confirm) are obsolete: that DOM is no longer rendered.
//
// ENVIRONMENT DEVIATION (jsdom → node, see setup-dom.ts): the T18 store hashes
// AudioBuffers through global `crypto.subtle.digest`; the node env keeps Node's
// webcrypto global so the hashing path stays unchanged.
//
// next/navigation's useRouter() throws in a bare (non-App-Router) render; the
// page now calls it at top level. Stub it (room-screen.test.tsx pattern) so the
// page renders under RTL and its mount effects — which register the `__lib`
// seam — actually run.
import "fake-indexeddb/auto";
import "./setup-dom.js";
import { render, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import validChart from "../../fixtures/w1-chart.json" with { type: "json" };

process.env.NEXT_PUBLIC_E2E = "1";

// next/navigation's useRouter() throws in a bare (non-App-Router) render; the
// S1 /library page calls it at top level. Stub it so the page renders under RTL
// and its mount effect — which registers the `__lib` seam — actually runs
// (room-screen.test.tsx pattern; push/replace are no-ops since this suite only
// asserts the seam + store, not navigation).
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (_href: string) => {}, replace: (_href: string) => {} }),
}));

// Per-test isolated handle; the mocked store API routes every data op through it.
// testDb is set by beforeEach and read live inside the mock factory closures, so
// the page's calls and the test's seed/corrupt calls hit the SAME fake store.
let testDb: IDBDatabase | null = null;

// The page's db-module calls are re-routed to the ISOLATED testDb so the page's
// own listCharts verify-flip actually mutates the store the tests read from.
// openLibraryDb stays the REAL factory so beforeEach's openLibraryDb(...) resolves
// to the genuine db.ts openLibraryDb (vi.mock keeps a real reference to it via
// importActual), and the testDb handle is the same one fake-indexeddb auto
// registered under `indexedDB`.
vi.mock("./db.js", async () => {
  const real = await vi.importActual<typeof import("./db.js")>("./db.js");
  return {
    ...real,
    importChartWithAudio: (input: Parameters<typeof real.importChartWithAudio>[0]) =>
      real.importChartWithAudio(input, testDb ?? undefined),
    listCharts: (dbArg?: IDBDatabase, opts?: { verifyAudio?: boolean }) =>
      real.listCharts(dbArg ?? testDb ?? undefined, opts),
    deleteChart: (id: string, dbArg?: IDBDatabase) => real.deleteChart(id, dbArg ?? testDb ?? undefined),
    getChart: (id: string, dbArg?: IDBDatabase) => real.getChart(id, dbArg ?? testDb ?? undefined),
    // markDamaged — the page does not call it (review P0); no override needed.
  };
});

import { openLibraryDb, getChart } from "./db.js";
import LibraryPage from "../app/library/page.js";

let dbCounter = 0;

// Node-realm seed bytes (Buffer-backed ArrayBuffer): the store round-trips and
// re-hashes the same object it stored, so content is deterministic per seed.
const seedBytes = (n: number, mod: number): ArrayBuffer => {
  const buf = Buffer.alloc(n);
  for (let i = 0; i < n; i++) buf[i] = (i * mod) % 251;
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
};

describe("B2 library page", () => {
  beforeEach(async () => {
    // Fresh isolated connection per test (fake-indexeddb is process-global; a
    // unique DB name guarantees no cross-test leak — db.test.ts's pattern).
    dbCounter++;
    testDb = await openLibraryDb(`duelbeat-library-page-test-${dbCounter}`);
  });
  afterEach(async () => {
    cleanup();
    testDb?.close();
    testDb = null;
  });

  it("window.__lib.importForTest seam is exposed under NEXT_PUBLIC_E2E and routes to the store", async () => {
    // Render the page under RTL so its mount effect runs — that effect is what
    // registers window.__lib (gated on NEXT_PUBLIC_E2E, set above).
    render(<LibraryPage />);
    await vi.waitFor(() =>
      expect((window as { __lib?: unknown }).__lib, "__lib seam present").toBeTruthy()
    );
    const hook = (window as {
      __lib: { importForTest(chart: unknown, audioBytes: ArrayBuffer): Promise<string> };
    }).__lib;
    const id = await hook.importForTest(validChart, seedBytes(64, 2));
    expect(typeof id).toBe("string");
    // The seam routes through the mocked module → the STORE now holds the new
    // chart (the page's DOM list is gone, so we assert against the store, not a
    // rendered row).
    const stored = await getChart(id);
    expect(stored?.state).toBe("playable");
    expect(stored?.title).toBe("W1 Fixture");
  });
});
