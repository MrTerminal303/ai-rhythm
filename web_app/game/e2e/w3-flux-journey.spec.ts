// e2e/w3-flux-journey.spec.ts
// W3 T25 (B8b): spec §7 journey 6 — the Ensomi R2 journey (W7 T29 swapped the
// generator from flux-v1 to ensomi-r2).
//
//   real song (long.webm, audio only) → /import Generate → chart in the library →
//   Play → the RESULTS screen is reached → back to library → Generate the SAME file
//   again → the resulting chart hash equals the first one.
//
// This is the WHOLE fallback loop, playable end to end: the chart the generator
// produces is the chart the library stores and the play page plays.
//
// A SECOND test (Q10) drives the over-budget path in the browser: a tiny budget
// makes the generator reject with a structured `timeout`, and the page must show
// `generate-error` with Retry and Cancel — never a silent generator switch.
//
// TIMEOUT: `test.setTimeout(320_000)` — the 240 s long.webm play-through to the
// results screen exceeds Playwright's 30 s per-test default (Round 11 P1-9). A
// nested `waitForFunction` timeout does NOT extend the outer test timeout, so the
// outer budget is raised here.
//
// HASH COMPARISON (phase 3) — the field actually compared:
//   the stored chart record's `audioHash` (the content address of the audio asset
//   the chart was generated from) and its `chartHash` (the canonical-chart digest).
//   The seeded generator derives the lane seed from
//   `SHA-256(canonical JSON({audioHash, generationOptions, generatorId, generatorVersion}))`,
//   so the same audio bytes + the same options must yield a byte-identical chart.
//   The record is read straight from the T18 IndexedDB store (the same store the
//   library page lists) — a READ, never a synthesized input event.
//
// INPUT: every gesture uses the real Playwright locators (`setInputFiles`,
// `click`, `waitForFunction`) — never a synthesized `page.evaluate` event.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const PUB = path.join(__dirname, "..", "apps", "web", "public", "songs");
const LONG_WEBM = path.join(PUB, "long.webm");

/** The play page's e2e hook — the shape `__w2` exposes. */
type W2Timing = {
  phase(): string;
  noteCount(): number;
};

/** The import page's e2e seam — the shape `__importTest` exposes. */
type ImportTest = {
  /** Set the Q10 budget the NEXT generation run uses (ms). */
  setTimeoutMs(ms: number): void;
  /** The highest progress percentage reported so far (0 when no run started). */
  progressPeak(): number;
  /** How many generation runs have been STARTED on this page. */
  generationCount(): number;
  /** Park the NEXT generation before it starts (returns once parked). */
  holdGeneration(): void;
  /** Release a generation parked by holdGeneration(). */
  releaseGeneration(): void;
};

/** The chart record the T18 library store holds for `chartId`. */
type StoredChart = { chartId: string; audioHash: string; chartHash: string; noteCount: number };

/** Evidence PNG path (the gitignored `apps/web/evidence/` dir — the same dir the
 *  B6 evidence files live in). cwd is `apps/web` when the spec runs through
 *  `pnpm --filter @airhythm/web exec playwright test`. */
function evidencePath(name: string): string {
  const p = path.resolve(process.cwd(), "evidence", name);
  mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

/** Upload long.webm on /import (audio only — journey 6 generates the chart). */
async function uploadAudio(page: Page): Promise<void> {
  await page.setInputFiles('[data-testid="import-audio-input"]', {
    name: "long.webm",
    mimeType: "video/webm",
    buffer: readFileSync(LONG_WEBM),
  });
  // 300 s ceiling (vs the config's 10 s default): the 240 s long.webm is DOUBLE-DECODED
  // on the import page (AudioContext decodeAudioData + the @ensomi/runtime main-thread
  // decodeAudio) before `audio-selected` renders — the element IS the readiness signal
  // (triage 2026-12-11 error-context snapshot: it exists with the correct text). Measured
  // on this box: ~35 s fresh, but >180 s once when the decode ran right after claim 2's
  // sustained scripted loop (2026-12-11 solo run) — so the ceiling is 2× the worst
  // observation; short.webm paths keep the default budget for regression sensitivity.
  await expect(page.getByTestId("audio-selected")).toBeVisible({ timeout: 300_000 });
}

/**
 * W3 T25b fix r1 — the progress element UNMOUNTS when the run settles, so a fast
 * run can be missed by a "wait until visible" race. The page's seam records the
 * HIGHEST percentage the generator reported, which is monotonic: once a run has
 * reported anything, the value stays. Waiting on the PEAK therefore cannot race
 * with the element's removal.
 */
async function waitForProgressPeak(page: Page, atLeast: number, timeoutMs: number): Promise<number> {
  await page.waitForFunction(
    (floor: number) => {
      const seam = (window as unknown as { __importTest?: ImportTest }).__importTest;
      return (seam?.progressPeak() ?? 0) >= floor;
    },
    atLeast,
    { timeout: timeoutMs },
  );
  return page.evaluate(() => (window as unknown as { __importTest?: ImportTest }).__importTest?.progressPeak() ?? 0);
}

/** Upload long.webm on /import and click Generate; returns the resulting chartId. */
async function generateChart(page: Page): Promise<string> {
  await page.goto("/import");
  await uploadAudio(page);
  // NO chart file — journey 6 generates the chart, it does not import one.
  const generate = page.getByTestId("generate-button");
  await expect(generate).toBeEnabled();
  await generate.click();
  // T29 fix r1 (I2b): under the Ensomi adapter the progress peak only jumps to
  // 100 when the run SETTLES, so a peak wait degenerated into "wait for
  // completion" and the "generating" screenshot captured the settled state.
  // The in-flight surface itself is the assertion of record: SYNTHESIZING…
  // visible and Generate disabled DURING the run. The screenshot below the
  // wait therefore captures the run in flight, as its name says.
  await expect(page.getByTestId("generate-progress")).toBeVisible({ timeout: 30_000 });
  await expect(generate).toBeDisabled();
  await page.screenshot({ path: evidencePath("w3-b8-flux-journey-01-generating.png") });
  // The import-done wait gates the generation round. The APP's own production
  // ENSOMI_REQUEST_TIMEOUT_MS (600 s — 2026-12-12 budget ruling; real rounds run
  // 3–4 min) is what bounds a successful round — a round that actually takes
  // longer fails with the structured `ensomi request exceeded` surface
  // (generate-error, no import-done), so this wait just decides how long the
  // test lingers when that happens. 660 s comfortably envelopes a successful
  // round on any machine where generation completes within the production budget.
  await expect(page.getByTestId("import-done")).toBeVisible({ timeout: 660_000 });
  // The success block says the chart was GENERATED (not imported) — the two paths
  // share the boundary but not the wording.
  await expect(page.getByTestId("import-summary")).toHaveText("Chart generated.");
  const playLink = page.getByRole("link", { name: /^play$/i });
  const href = (await playLink.getAttribute("href")) ?? "";
  if (!href.startsWith("/play?libraryChartId=")) {
    throw new Error(`expected Play link on the ?libraryChartId= scheme, got ${href}`);
  }
  return href.slice("/play?libraryChartId=".length);
}

/** Read the stored chart record for `chartId` from the page's own store seam. */
async function readStoredChart(page: Page, chartId: string): Promise<StoredChart> {
  return page.evaluate(async (id: string) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("duelbeat-library", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction(["charts"], "readonly");
      const store = tx.objectStore("charts");
      const rec = await new Promise<StoredChart | undefined>((resolve, reject) => {
        const r = store.get(id);
        r.onsuccess = () => resolve(r.result as StoredChart | undefined);
        r.onerror = () => reject(r.error);
      });
      if (!rec) throw new Error(`no stored chart for ${id}`);
      return rec;
    } finally {
      db.close();
    }
  }, chartId);
}

test("ensomi-r2 journey: generate from a real song → library → play → results → identical re-generate", async ({
  page,
}) => {
  // A nested waitForFunction timeout does NOT extend the outer test timeout, so the outer
  // budget is raised here (Round 11 P1-9). The sum it must cover on this weak box: TWO
  // long-audio pick decodes (phase 1 + phase 3 re-generate each re-upload long.webm, each
  // up to uploadAudio's 300 s double-decode ceiling) + two import-done waits (660 s each,
  // the envelope over the app's 600 s production generation budget) + the 240 s play-through
  // (280 s wait) + the S1 scene polls + headroom (worst case ~2300 s: TWO
  // generation rounds now envelope the 600 s production budget each).
  test.setTimeout(2400_000);

  // ---- Phase 1: /import → Generate (audio only) → the chart is persisted.
  const chartId = await generateChart(page);
  expect(chartId.length).toBeGreaterThan(0);
  const first = await readStoredChart(page, chartId);
  expect(first.noteCount).toBeGreaterThan(0);

  // ---- Phase 2: /library lists the generated song → Play → the results overlay.
  // Task 6 retired the DOM library rows (`library-list` / `library-row`): the S1
  // music-library screen now renders its rows into the shared ambient-stage CANVAS,
  // so the surviving assertion surface is the stage's `data-active-scene` flipping
  // to "s1" once the S1 scene attaches (the w3-journey-library.spec.ts poll
  // pattern). The row-anchor Play click and the DOM-row "long" title assertion are
  // gone with that migration (rows are canvas-drawn, not DOM); Play is reached by
  // navigating straight to the `?libraryChartId=` route the row used to link.
  await page.goto("/library");
  const canvas = page.getByTestId("ambient-stage");
  await canvas.waitFor({ state: "attached", timeout: 30_000 });
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, { timeout: 30_000, message: 'S1 scene attached — canvas data-active-scene="s1"' })
    .toBe("s1");
  await page.screenshot({ path: evidencePath("w3-b8-flux-journey-03-library.png") });

  await page.goto(`/play?libraryChartId=${chartId}`);
  await expect(page).toHaveURL(new RegExp(`/play\\?libraryChartId=${chartId}$`), { timeout: 30_000 });
  await page.getByRole("button", { name: /click to start/i }).click();
  await page.waitForFunction(
    () => (window as never as { __w2?: W2Timing }).__w2?.phase() === "playing",
    undefined,
    { timeout: 60_000 },
  );
  // The generated chart is the chart that plays (never the click track).
  await expect
    .poll(
      async () => page.evaluate(() => (window as never as { __w2?: W2Timing }).__w2?.noteCount()),
      { timeout: 30_000 },
    )
    .toBe(first.noteCount);
  // The run reaches the results screen (the whole fallback loop is playable).
  await page.waitForFunction(
    () => (window as never as { __w2?: W2Timing }).__w2?.phase() === "completed",
    undefined,
    { timeout: 280_000 },
  );
  await expect(page.getByTestId("results-overlay")).toBeVisible();
  await expect(page.getByTestId("results-rank")).not.toBeEmpty();
  await page.screenshot({ path: evidencePath("w3-b8-flux-journey-02-results.png") });
  // Back out of the results screen through its OWN link (the results overlay's
  // "Back to library" link targets the landing route `/` — a pre-existing app
  // label, not something this journey changes), then open the library itself.
  await page.getByRole("link", { name: /back to library/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/library");
  // The row is now canvas-drawn (S1); re-poll the scene surface instead of a
  // DOM `library-row` count (the row is rendered by the S1 Pixi screen, not the DOM).
  await expect
    .poll(async () => {
      const el = await canvas.elementHandle();
      return el?.getAttribute("data-active-scene") ?? null;
    }, { timeout: 30_000, message: 'S1 scene re-attached — canvas data-active-scene="s1"' })
    .toBe("s1");

  // ---- Phase 3: generate the SAME file again → the seeded chart is identical.
  const secondId = await generateChart(page);
  const second = await readStoredChart(page, secondId);
  expect(second.audioHash).toBe(first.audioHash); // same audio bytes → same content hash
  expect(second.chartHash).toBe(first.chartHash); // same seeded chart → byte-identical
  expect(second.noteCount).toBe(first.noteCount);
});

// ------------------------------------------------------------------ Q10 (fix r1)
test("Q10: a generation over the budget shows Retry + Cancel, and Retry starts another run", async ({
  page,
}) => {
  // One long-audio pick decode (up to uploadAudio's 300 s ceiling) + two over-budget
  // generation rounds + the error/Retry/Cancel UI waits.
  test.setTimeout(420_000);

  await page.goto("/import");
  await uploadAudio(page);

  // Drive a TINY budget through the page's own seam: the generator's
  // production ENSOMI_REQUEST_TIMEOUT_MS (600 s) is far longer than a real
  // 240 s track takes to finish, so the over-budget path is only reachable with
  // a small budget. The seam sets the SAME option the app passes in production
  // — no second path.
  await page.evaluate(() => {
    const seam = (window as unknown as { __importTest?: ImportTest }).__importTest;
    if (!seam) throw new Error("window.__importTest seam absent — is NEXT_PUBLIC_E2E=1 in the build?");
    seam.setTimeoutMs(1);
  });

  await page.getByTestId("generate-button").click();

  // The Q10 surface: the error block, with BOTH Retry and Cancel.
  const error = page.getByTestId("generate-error");
  await expect(error).toBeVisible({ timeout: 60_000 });
  // The failure names the generator that actually ran — Q10: no silent switch.
  await expect(error).toHaveAttribute("data-generator", "ensomi-r2");
  await expect(error).toContainText(/timeout/i);
  const retry = page.getByTestId("generate-retry");
  // Scope the Cancel locator to the ERROR block: the progress block carries a
  // Cancel too (it aborts a live run), and both share the testid. They never
  // coexist — a run clears the decision before it sets `generating` — but
  // scoping makes the locator unambiguous regardless.
  const cancel = error.getByTestId("generate-cancel");
  await expect(retry).toBeVisible();
  await expect(cancel).toBeVisible();
  await page.screenshot({ path: evidencePath("w3-b8-flux-journey-04-q10-error.png") });

  // Retry really starts ANOTHER run: the run counter goes up by one and the run
  // fails the same way (the budget is still tiny).
  const before = await page.evaluate(
    () => (window as unknown as { __importTest?: ImportTest }).__importTest?.generationCount() ?? 0,
  );
  await retry.click();
  await expect
    .poll(
      async () =>
        page.evaluate(
          () => (window as unknown as { __importTest?: ImportTest }).__importTest?.generationCount() ?? 0,
        ),
      { timeout: 30_000 },
    )
    .toBe(before + 1);
  // The retried run over-budgets again → the same visible surface.
  await expect(page.getByTestId("generate-error")).toBeVisible({ timeout: 60_000 });

  // Cancel dismisses the failure; the Generate button comes back.
  await error.getByTestId("generate-cancel").click();
  await expect(page.getByTestId("generate-error")).toHaveCount(0);
  await expect(page.getByTestId("generate-button")).toBeEnabled();
});

// ----------------------------------------------- T29 Step 9 (fix r1 I2a): in-flight barrier
test("T29: the held run shows SYNTHESIZING… with Generate disabled, then completes on release", async ({
  page,
}) => {
  // One long-audio pick decode (up to uploadAudio's 300 s ceiling) + the held barrier
  // window + the released generation round to import-done (660 s envelope; the app's
  // production 600 s generation budget is what actually gates a successful round).
  test.setTimeout(1200_000);

  await page.goto("/import");
  await uploadAudio(page);

  // Arm the page's own deterministic barrier BEFORE clicking Generate: the next
  // run parks after its synchronous prelude (Generate disabled, SYNTHESIZING…
  // rendered) and stays there until releaseGeneration() — no reliance on real
  // inference timing, exactly what brief Step 9 asks the journey to pin.
  await page.evaluate(() => {
    const seam = (window as unknown as { __importTest?: ImportTest }).__importTest;
    if (!seam) throw new Error("window.__importTest seam absent — is NEXT_PUBLIC_E2E=1 in the build?");
    seam.holdGeneration();
  });

  await page.getByTestId("generate-button").click();

  // THE IN-FLIGHT STATE, held deterministically: the SYNTHESIZING… surface is
  // visible and Generate is DISABLED while the run is parked.
  const progress = page.getByTestId("generate-progress");
  await expect(progress).toBeVisible({ timeout: 30_000 });
  await expect(progress).toContainText("SYNTHESIZING…");
  await expect(page.getByTestId("generate-button")).toBeDisabled();
  // The park holds: 1 s later the run is STILL in the same state (a real
  // un-held run on the tiny fixture could have settled within this window).
  await page.waitForTimeout(1_000);
  await expect(progress).toBeVisible();
  await expect(page.getByTestId("generate-button")).toBeDisabled();
  await page.screenshot({ path: evidencePath("w3-t29-01-held-inflight.png") });

  // Release → the run resumes → the chart lands (the barrier is transparent
  // to the outcome; the C1-fixed store path is what lets this resolve).
  await page.evaluate(() => {
    (window as unknown as { __importTest?: ImportTest }).__importTest?.releaseGeneration();
  });
  // 660 s envelope over the app's 600 s production generation budget (a round that
  // takes longer than that fails with the structured `ensomi request exceeded`
  // surface instead — see generateChart's import-done wait).
  await expect(page.getByTestId("import-done")).toBeVisible({ timeout: 660_000 });
  await expect(page.getByTestId("import-summary")).toHaveText("Chart generated.");
  await expect(page.getByTestId("generate-progress")).toHaveCount(0);
  await page.screenshot({ path: evidencePath("w3-t29-02-released-done.png") });
});
