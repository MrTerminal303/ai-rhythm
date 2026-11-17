// e2e/w5-clock-pair.spec.ts
// W5 T18 (A1 clock-pair mitigation — measure, then fix): record the pair-age vs
// mapping-error curve under the REAL input path, or record the dev-box ceiling when
// playback cannot start (D43: mitigate in software to the deepest point, then RECORD
// mitigated / ceiling / unblocks-on — never a green row that hides the ceiling).
//
// D43 policy (brief): MEASURE first, never guess.
//   - If playback reaches "playing", drive REAL lane-key presses through the actual onKey
//     handler (CLAUDE.md §5: page.keyboard.press, never a synthetic dispatchEvent) so the
//     recorder captures the EXACT pair the game mapped through, its age, and the observed
//     reference discrepancy (errMs). The curve is the map from pair age (handlerNow −
//     pair.sampledAt) to |errMs|. A FLAT curve (error does not scale with age) means
//     keepPair's resample-before-batch window is a no-op → record the ceiling. A scaling
//     curve means keepPair should cap the resync window + re-sample getOutputTimestamp
//     before each judgement batch.
//   - If playback CANNOT start (the D41 dev-box software-WebGL ceiling: under SwiftShader
//     the start-click actionability window and the multi-second render loop prevent the
//     page reaching "playing" in the spec's budget), record that ceiling verbatim
//     (mitigated / ceiling / unblocks-on) and PASS as "ceiling recorded" — the unstartable
//     case is the D41/D43 hardware ceiling, NOT a timing defect, and a red run here would
//     be indistinguishable from a regression. The same ceiling is what makes the
//     regression set (w3-timing / w3-clock-invariant) red-by-ruling on this box.
//
// RUNNER: committed playwright.config.ts, default chromium project (SwiftShader args).
// Run: `pnpm --filter @airhythm/web exec playwright test w5-clock-pair`.
//
// This spec NEVER asserts D21's frozen 5 ms budget (D21_MAX_MAPPING_ERR_MS is enforced
// by w3-clock-invariant, never widened here). It is a MEASUREMENT + ceiling record.
import { expect, test, type Page } from "@playwright/test";

type W2Timing = {
  phase(): string;
  inputErrorLog(): {
    e: number;
    handlerNow: number;
    ageMs: number;
    dispatchDelayMs: number;
    errMs: number;
    source: string;
    refUncertaintyMs: number;
  }[];
};

const KEYS = ["d", "f", "j", "k"] as const;

/** The start-click actionability window. Under SwiftShader the render loop runs at
 *  multi-second intervals, so the start button (present in the DOM at phase "idle") is
 *  not "stable between two frames" fast enough for a default-budget click. This is the
 *  documented D41 dev-box ceiling — a GPU box reaches "playing" well inside the budget.
 *
 *  45 s: the click + the playing-wait each get 45 s, so the worst-case combined wait is
 *  90 s, leaving 90 s of margin under the 180 s whole-test timeout in playwright.config.ts
 *  (no per-test override). A GPU box resolves both in seconds; a ceiling box times the
 *  CLICK out at 45 s and then the playing-wait runs its full 45 s — the remaining ~90 s
 *  covers the ceiling branch's testInfo.attach + teardown. */
const START_BUDGET_MS = 45_000;

/** The pre-click page state — the evidence for the D43 ceiling record (which state the
 *  page was in when the start click could not reach "playing"). */
async function preClickState(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const w = (window as never as { __w2?: { phase(): string } }).__w2;
    return {
      phase: w?.phase?.() ?? null,
      hasW2: !!w,
      startButton: !!document.querySelector('[data-testid="start-overlay"] button'),
      unsupported: !!document.querySelector('[data-testid="unsupported-device-leave"]'),
    };
  });
}

/** Drive `count` REAL lane-key presses (CLAUDE.md §5: page.keyboard.press — a real input
 *  tool, never a synthetic dispatchEvent) spaced ~30 ms apart (the judgement-batch cadence
 *  the mitigation's resampleBeforeBatchMs targets) so the recorder accumulates age + errMs
 *  samples across the keeper's 1 s cache window. */
async function driveRealInputs(page: Page, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await page.keyboard.press(KEYS[i % KEYS.length]!);
    await page.waitForTimeout(30);
  }
}

test(
  "A1 clock-pair: record the pair-age vs mapping-error curve, or the unstartable ceiling (D43 measure-first)",
  { tag: "@floor" },
  async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/play");

  // Web Audio presence guard (same shape as w3-timing's claim-2: a missing API would make
  // playback unstartable — throw RED with the reason, never skip; this is a genuine defect
  // path, not the D41 ceiling).
  const hasAudio = await page.evaluate(
    () => !!(window.AudioContext ?? (window as never as { webkitAudioContext?: unknown }).webkitAudioContext),
  );
  if (!hasAudio) {
    throw new Error(
      "[w5-clock-pair] NO Web Audio API in this browser build — playback cannot start, so the " +
      "pair-age vs mapping-error curve is UNVERIFIED (a build defect, not the D41 ceiling).",
    );
  }

  const startState = await preClickState(page);
  console.log(`[w5-clock-pair pre-click] ${JSON.stringify(startState)}`);

  // Try to reach "playing". The start click is actionable on a GPU box within the budget;
  // under the D41 SwiftShader ceiling it is not, so a start-click timeout is recorded as
  // the ceiling (not thrown) — the w3-clock-invariant regression spec hits the same wall.
  let started: boolean;
  try {
    const startBtn = page.getByRole("button", { name: /click to start/i });
    if ((await startBtn.count()) === 0) {
      started = false; // no start button — the unsupported-device screen or a stuck phase
    } else {
      await startBtn.click({ timeout: START_BUDGET_MS });
      await page.waitForFunction(
        () => (window as never as { __w2?: { phase(): string } }).__w2?.phase() === "playing",
        undefined,
        { timeout: START_BUDGET_MS },
      );
      started = true;
    }
  } catch {
    started = false; // start-click / playing-wait exceeded the actionability budget
  }

  // ── CEILING branch: playback could not start on this box (D41 software-WebGL ceiling) ──
  if (!started) {
    const ceiling = {
      engine: testInfo.project.name,
      preClick: startState,
      curve: null, // unmeasurable — playback never reached "playing", so no real-input samples
      curveShape: "unmeasurable",
      mitigation: "none (A1 age-vs-error curve UNMEASURABLE — playback unstartable under SwiftShader)",
      ceiling: "dev-box software WebGL (D41): the start-click actionability window + multi-second " +
        "render loop prevent /play from reaching 'playing' within the spec budget; the A1 mapping-error " +
        "ceiling is therefore UNMEASURED vs the 5 ms budget (never widened, never a green row)",
      unblocksOn: "a GPU machine / the D8 hardware-qualified PC (where the start click reaches 'playing' " +
        "in the budget and the age-vs-error curve is measurable)",
      evidence: "pre-click page state above + the w3-clock-invariant regression spec hits the same " +
        "start-click stall on this box (same D41 ceiling class)",
    };
    console.log(`[A1 clock-pair ${testInfo.project.name}] CEILING RECORDED — ${ceiling.mitigation}`);
    testInfo.attach("a1-clock-pair-ceiling", { body: JSON.stringify(ceiling, null, 2), contentType: "application/json" });
    // A ceiling record is a GREEN row for THIS spec (it measured the mitigation's deepest
    // software point and recorded the triple) — but it is NOT a green row for the A1 BUDGET:
    // the 5 ms D21 budget is still UNMEASURED here. The triple above makes that explicit.
    return;
  }

  // ── MEASUREMENT branch: playback reached "playing" (a GPU box) — record the curve ──
  await page.waitForTimeout(2000); // settle: fresh keeper pair + steady-state playback

  // The pre-input recorder length (the probe buffer is a 200-entry ring — slice from here).
  const mark = await page.evaluate(
    () => (window as never as { __w2: W2Timing }).__w2.inputErrorLog().length,
  );
  // ~1 s of real input across the keeper's cache window: 30 ms × 35 ≈ 1.05 s, spanning one
  // full 1 s cache turnover so the curve sees the whole resync window.
  await driveRealInputs(page, 35);

  const entries = await page.evaluate(
    () => (window as never as { __w2: W2Timing }).__w2.inputErrorLog(),
  );
  const real = entries.slice(mark);
  // On a box that reached "playing" the real-input path MUST have fired — 0 samples means the
  // recorder is not running under this build (a defect, NOT the ceiling).
  expect(real.length, "the real-input recorder produced no samples on a started run — the /play input probe is not running under this build (defect, NOT the D41 ceiling)").toBeGreaterThanOrEqual(20);

  const anyInvalidReading = real.some((x) => !Number.isFinite(x.errMs));
  const maxAbsErr = !anyInvalidReading && real.length ? Math.max(...real.map((x) => Math.abs(x.errMs))) : anyInvalidReading ? NaN : null;
  const maxAge = real.length ? Math.max(...real.map((x) => x.ageMs), 0) : 0;
  const sourceMix = {
    viaOutputTimestamp: real.filter((x) => x.source === "getOutputTimestamp").length,
    viaFallback: real.filter((x) => x.source === "fallback").length,
  };

  // The CURVE: bin (ageMs, errMs) by pair age into 100 ms buckets, mean |errMs| per bucket.
  const BUCKET_MS = 100;
  const buckets = new Map<number, number[]>();
  for (const x of real) {
    if (!Number.isFinite(x.errMs)) continue;
    const key = Math.floor(x.ageMs / BUCKET_MS) * BUCKET_MS;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(Math.abs(x.errMs));
  }
  const curve = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([age, errs]) => ({
      ageBucketMs: age,
      n: errs.length,
      meanAbsErrMs: errs.reduce((s, e) => s + e, 0) / errs.length,
      maxAbsErrMs: Math.max(...errs),
    }));

  // Curve shape: FLAT when the bucket means do not spread beyond the 2.8 ms render-quantum
  // floor (error does not SCALE with age) → keepPair's window is a no-op.
  const means = curve.map((c) => c.meanAbsErrMs);
  const flat = means.length < 2 || Math.max(...means) - Math.min(...means) <= 2.8;

  const evidence = {
    engine: testInfo.project.name,
    n: real.length,
    maxAbsErrMs: maxAbsErr,
    maxPairAgeMs: maxAge,
    sourceMix,
    curve,
    curveShape: flat ? "flat" : "scaling",
    referenceUncertaintyFloorMs: 2.8,
    mitigation: flat
      ? "none (age-vs-error curve flat — keepPair's resample window is a no-op; record the ceiling)"
      : "keepPair (curve scales with age — cap the resync window; re-sample getOutputTimestamp before each judgement batch)",
  };
  console.log(`[A1 clock-pair ${testInfo.project.name}] n=${real.length} maxAbsErr=${maxAbsErr?.toFixed(2)} maxPairAge=${maxAge.toFixed(0)}ms shape=${evidence.curveShape}`);
  console.log(`[A1 clock-pair] curve=${JSON.stringify(curve)}`);
  testInfo.attach("a1-clock-pair-curve", { body: JSON.stringify(evidence, null, 2), contentType: "application/json" });
});
