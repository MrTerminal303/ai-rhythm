// apps/web/src/engine/clock-pair-keeper.test.ts
// W5 T18: the keepPair decision table. Pinned against the REAL ClockPair shape
// (time-math.ts) — the brief's { ctxTimeS, perfTimeMs, ageMs } is the PLAN shorthand.
import { describe, expect, it } from "vitest";
import { keepPair, DEFAULT_KEEPER_OPTIONS, type KeeperOptions } from "./clock-pair-keeper.js";
import type { ClockPair } from "./time-math.js";
import { asCtxSec, asPerfMs } from "./branded.js";

const pair = (sampledAt: number, source: "getOutputTimestamp" | "fallback" = "getOutputTimestamp"): ClockPair =>
  ({
    performanceTimeMs: asPerfMs(sampledAt),
    contextTimeSeconds: asCtxSec(sampledAt / 1000),
    source,
    sampledAt: asPerfMs(sampledAt),
  });

describe("keepPair — the age-vs-resample decision table", () => {
  const opts: KeeperOptions = { ...DEFAULT_KEEPER_OPTIONS }; // maxPairAgeMs 250 (the live ClockPairKeeper cache bound, lowered 2026-11-20), resampleBeforeBatchMs 50

  it("a null previous always takes the fresh sample (post-invalidate / fresh tick)", () => {
    const fresh = pair(100);
    // a distinct next object — keepPair returns EXACTLY the object it was handed
    expect(keepPair({ previous: null, next: fresh, opts })).toBe(fresh);
  });

  it("a pair aged out past maxPairAgeMs is re-sampled (the hard cap)", () => {
    const prev = pair(0);
    const fresh = pair(1000); // exactly maxPairAgeMs → aged out
    expect(keepPair({ previous: prev, next: fresh, opts })).toBe(fresh);
    const fresh2 = pair(1500);
    expect(keepPair({ previous: prev, next: fresh2, opts })).toBe(fresh2);
  });

  it("a pair in the resample-before-batch window (resampleBeforeBatchMs ≤ age < maxPairAgeMs) re-samples", () => {
    const prev = pair(0);
    const batchAge = pair(50); // exactly resampleBeforeBatchMs → re-sample
    expect(keepPair({ previous: prev, next: batchAge, opts })).toBe(batchAge);
    const batchAge2 = pair(300); // 300 ms old, well inside the cap but past the batch window
    expect(keepPair({ previous: prev, next: batchAge2, opts })).toBe(batchAge2);
  });

  it("a young pair (age < resampleBeforeBatchMs) is KEPT — no re-sample (the cached pair's error is within budget)", () => {
    const prev = pair(0);
    const young = pair(10); // 10 ms old → keep the cached one
    const kept = keepPair({ previous: prev, next: young, opts });
    expect(kept).toBe(prev); // the previous pair is reused, NOT the newer sample
  });

  it("the options are honored — a tighter resampleBeforeBatchMs re-samples more often", () => {
    const strictOpts: KeeperOptions = { ...opts, resampleBeforeBatchMs: 5 };
    const prev = pair(0);
    const p10 = pair(10);
    expect(keepPair({ previous: prev, next: p10, opts })).toBe(prev); // 10 < 50 → keep
    const p10b = pair(10);
    expect(keepPair({ previous: prev, next: p10b, opts: strictOpts })).toBe(p10b); // 10 ≥ 5 → resample
  });

  it("a fallback-source pair participates in the same decision (source does not change the age math)", () => {
    const prev = pair(0, "fallback");
    const fresh = pair(50, "getOutputTimestamp");
    // age 50 ≥ resampleBeforeBatchMs(50) → re-sample, regardless of source
    expect(keepPair({ previous: prev, next: fresh, opts })).toBe(fresh);
    const young = pair(10, "fallback");
    expect(keepPair({ previous: prev, next: young, opts })).toBe(prev);
  });
});
