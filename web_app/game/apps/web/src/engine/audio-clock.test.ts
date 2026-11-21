// apps/web/src/engine/audio-clock.test.ts
import { describe, expect, it } from "vitest";
import { AudioClock, type AudioClockCtx } from "./audio-clock.js";
import type { ClockPair } from "./time-math.js";
import { asAudioOffsetMs, asBufferMs, asCtxSec, asPerfMs } from "./branded.js";

function makeCtx() {
  const calls: { when: number; offset?: number }[] = [];
  const ctx = {
    currentTime: 100,
    createBufferSource() {
      return {
        buffer: null as unknown,
        start(when: number, offset?: number) { calls.push({ when, offset }); },
        stop() {},
      };
    },
  } as AudioClockCtx;
  const pair: ClockPair = { performanceTimeMs: asPerfMs(0), contextTimeSeconds: asCtxSec(100), source: "getOutputTimestamp", sampledAt: asPerfMs(0) };
  return { ctx, calls, keeper: { get: () => pair } };
}

describe("AudioClock", () => {
  it("throws before start (GameClock contract)", () => {
    const { ctx, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    expect(() => c.chartTimeMs()).toThrow(/not started/);
  });

  it("start(0): schedules source at ctx time with offset 0; chartTime ≈ 0", () => {
    const { ctx, calls, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    c.start(0);
    expect(calls).toEqual([{ when: 100, offset: 0 }]);
    expect(c.chartTimeMs()).toBe(0);
    ctx.currentTime = 103.5;
    expect(c.chartTimeMs()).toBe(3500);
    expect(c.playbackPositionMs()).toBe(3500);
  });

  it("RESTART BOOKKEEPING (Review Focus 2): start(30050) with offset 50 → buffer 30000 scheduled, chart 30050", () => {
    const { ctx, calls, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(50));
    c.start(30_050);
    expect(calls[0]!.offset).toBe(30);           // 30000 ms = 30 s raw buffer — NOT 30.05
    expect(c.chartTimeMs()).toBe(30_050);        // at restart instant (offset applied once)
    expect(c.playbackPositionMs()).toBe(30_000); // raw domain
  });

  it("negative start chart clamps buffer to 0", () => {
    const { ctx, calls, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(100));
    c.start(-50);
    expect(calls[0]!.offset).toBe(0);
  });

  it("restart stops the previous source first", () => {
    const { ctx, keeper } = makeCtx();
    let stops = 0;
    const orig = ctx.createBufferSource.bind(ctx);
    ctx.createBufferSource = () => { const s = orig(); const stopS = s.stop.bind(s); s.stop = () => { stops++; stopS(); }; return s; };
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    c.start(0); c.start(1000);
    expect(stops).toBe(1);
  });

  it("pause freezes chartTime and playbackPosition (no throw); resume continues from frozen position", () => {
    const { ctx, calls, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(50));
    c.start(0);
    ctx.currentTime = 104;              // 4 s played
    expect(c.chartTimeMs()).toBe(4050);
    c.pause();                          // source stopped, state paused
    expect(c.chartTimeMs()).toBe(4050); // frozen — T10 e2e reads this while paused
    expect(c.playbackPositionMs()).toBe(4000);
    ctx.currentTime = 109;              // wall advances while paused — chartTime must NOT move
    expect(c.chartTimeMs()).toBe(4050);
    c.start(c.chartTimeMs());           // resume
    expect(calls.at(-1)!.offset).toBeCloseTo(4.0, 6); // buffer 4000 ms — offset subtracted ONCE
    ctx.currentTime = 110;
    expect(c.chartTimeMs()).toBe(5050); // continues, not restart-from-0
  });

  it("stop() is teardown-only: chartTime throws afterwards", () => {
    const { ctx, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    c.start(0);
    c.stop();
    expect(() => c.chartTimeMs()).toThrow(/not started/);
  });

  it("context suspension freezes chartTime in lockstep with audio; resume has 0 ms formula error", () => {
    const { ctx, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(20));
    c.start(0);
    ctx.currentTime = 103;           // 3 s of playback
    expect(c.chartTimeMs()).toBe(3020);
    // suspension: currentTime frozen (browser behavior) for simulated 5 s of wall time
    const frozen = ctx.currentTime;  // 103
    expect(c.chartTimeMs()).toBe(3020); // chartTime does not drift while ctx frozen
    expect(c.chartTimeMs()).toBe(c.playbackPositionMs() + 20); // invariant: chart = buffer + offset, always
    ctx.currentTime = frozen;        // still suspended
    expect(c.chartTimeMs()).toBe(3020);
    ctx.currentTime = frozen + 2;    // resume
    expect(c.chartTimeMs()).toBe(5020);
    expect(c.chartTimeMs() - c.playbackPositionMs()).toBe(20); // exactly one offset after resume
  });

  // W4 T14: a room start is a SHARED instant, not "now" — the source is scheduled at the
  // projected ctx time (the page's ONE projection through startCtxTimeSeconds).
  it("startAtCtxTime schedules the source at the given ctx time; chartTime is negative before it", () => {
    const { ctx, calls, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(50));
    c.startAtCtxTime(102.5);                    // 2.5 s in the future of currentTime (100)
    expect(calls).toEqual([{ when: 102.5, offset: 0 }]);
    expect(c.chartTimeMs()).toBe(-2450);        // (100 − 102.5) × 1000 + 50 — notes approach
    ctx.currentTime = 103;                      // 0.5 s past the start instant
    expect(c.chartTimeMs()).toBe(550);          // 500 ms of song + the 50 ms audio offset, ONCE
  });

  it("startAtCtxTime from a non-idle clock throws (idle-only, like a first start)", () => {
    const { ctx, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    c.start(0);
    expect(() => c.startAtCtxTime(200)).toThrow(/startAtCtxTime from running/);
  });

  it("isRunning(): false before start, true after start (W5 T14 fix-2 I3 guard)", () => {
    const { ctx, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    expect(c.isRunning()).toBe(false);
    c.start(0);
    expect(c.isRunning()).toBe(true);
    c.stop();
    expect(c.isRunning()).toBe(false);
  });

  // W4 T14 fix r2: a late gate click means the projected start is already in the past; Web Audio
  // throws RangeError for a `when` before currentTime. Clamp to now — the late start becomes
  // "start now", not a crash. W4 T16 flake-fix r5: a clamped start REPLAYS the song from the
  // front of the chart (sourceStartCtxTime stays `when`, buffer offset stays 0) so the early
  // targets keep their chart times and a late start degrades to "the song restarts now" rather
  // than pre-sweeping a hold's head/tail.
  it("startAtCtxTime clamps a past projected start to currentTime, advancing the offset by the late gap (no throw)", () => {
    const { ctx, calls, keeper } = makeCtx();
    const c = new AudioClock(ctx, keeper, () => 0);
    c.load({}, asAudioOffsetMs(0));
    expect(() => c.startAtCtxTime(-0.6)).not.toThrow();
    // lateMs = (currentTime − when) × 1000 = (100 − (−0.6)) × 1000 = 100.6 s;
    // the buffer offset advances by the late gap so the chart position stays
    // correct (the W4 "replay-from-front" offset: 0 was superseded — a pre-clamp
    // `when` in the past would make the chart time jump by the clamp gap at the
    // first read; advancing the offset keeps the chart time stable across the
    // clamp boundary).
    expect(calls).toEqual([{ when: 100, offset: 100.6 }]); // currentTime (100), offset 100.6 s into the buffer
    ctx.currentTime = 101; // 1 s of the song since the clamped start
    // chartTimeMs = audioSourceOffsetMs + (currentTime − sourceStartCtxTime)×1000
    //             = 0 + (101 − 100)×1000 = 1000 ms — the song position is 1 s in,
    //               regardless of the 100.6 s buffer offset (the offset is a
    //               catch-up, not a chart advance).
    expect(c.chartTimeMs()).toBe(1000);
  });
});
