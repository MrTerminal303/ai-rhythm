// apps/web/src/engine/audio-clock.ts
import type { GameClock } from "./clock.js";
import { chartTime, inputChartTimeMs, type ClockPair } from "./time-math.js";
import { asAudioOffsetMs, asBufferMs, asChartMs, type AudioOffsetMs, type BufferMs, type ChartMs, type PerfMs } from "./branded.js";

export interface AudioClockSource {
  buffer: unknown;
  start(when: number, offsetSeconds?: number): void;
  stop(when?: number): void;
  /** optional: present on real AudioBufferSources; stub contexts in unit tests omit it */
  connect?(destination: AudioNode): void;
}
export interface AudioClockCtx {
  currentTime: number;
  createBufferSource(): AudioClockSource;
}

export class AudioClock implements GameClock {
  private audioOffsetMs: AudioOffsetMs = asAudioOffsetMs(0);
  private audioSourceOffsetMs: BufferMs = asBufferMs(0);
  private sourceStartCtxTime = 0;
  private source: AudioClockSource | null = null;
  private state: "idle" | "running" | "paused" | "stopped" = "idle";
  private pausedChartMs: ChartMs = asChartMs(0);
  private pausedPosMs: BufferMs = asBufferMs(0);
  private pendingBuffer: unknown = null;
  private output: AudioNode | null = null;

  constructor(
    private readonly ctx: AudioClockCtx,
    private readonly pairKeeper: { get(nowMs: number): ClockPair },
    private readonly nowMs: () => number = () => performance.now(),
  ) {}

  /**
   * W3 T22 (B5): the node every song source feeds — the master/music gain chain the play
   * page builds at startGame. Set before start(); omitted → the source is left unconnected
   * (unit stubs), which keeps the clock's behaviour otherwise unchanged.
   */
  setOutput(node: AudioNode | null): void {
    this.output = node;
  }

  load(buffer: unknown, audioOffsetMs: AudioOffsetMs): void {
    this.audioOffsetMs = audioOffsetMs;
    this.pendingBuffer = buffer;
  }

  /** True when the source is live (started, not yet stopped/paused). A
   *  re-entrant `startAtCtxTime` call (the 100 ms `begin()` retry loop)
   *  must NOT re-start a running source — the second call throws
   *  `startAtCtxTime from running`. Callers use this as a guard. */
  isRunning(): boolean {
    return this.state === "running";
  }

  /**
   * W4 T14: start the source at an EXPLICIT ctx-time instant — the room's `startAt`, projected
   * ONCE through the shared clock math (`startCtxTimeSeconds`) by the page. The Web Audio clock
   * stays the sole time source; there is no second timing path and no local countdown.
   * A `when` in the future is scheduled by the browser, so `chartTimeMs()` reads negative until
   * the song begins (notes approach the line) — exactly what a room start needs.
   * Same buffer-offset conversion as `start()` (chart → buffer subtracts `audioOffsetMs` ONCE).
   * A `when` already in the past (the player enabled the gate after the projected start) is
   * clamped to the current ctx time — Web Audio throws RangeError for a past `when` — so the
   * late start becomes "start now" (the source is simply partway into the song) instead of a crash.
   * W4 T16 flake-fix r5: the clamp REPLAYS the song from the front of the chart
   * (`audioSourceOffsetMs` stays `raw = 0`) instead of jumping the source to the
   * nominal late position. A jump-start partway into the song would pre-sweep the
   * early targets (a hold's head/tail) — by the time any input lands, the DO has
   * already graded them `miss`. Replaying from 0 keeps every target reachable at
   * its chart time, so the late start degrades to "the song restarts now" rather
   * than "the round is already over".
   */
  startAtCtxTime(whenCtxTimeSeconds: number, atChartMs: number = 0): void {
    if (this.pendingBuffer === null) throw new Error("load() before start()");
    if (this.state !== "idle") throw new Error("startAtCtxTime from " + this.state);
    const raw: BufferMs = asBufferMs(Math.max(0, atChartMs - this.audioOffsetMs));
    this.audioSourceOffsetMs = raw;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pendingBuffer;
    if (this.output) src.connect?.(this.output);
    // Late start: `when` is already past `currentTime`, so Web Audio's clamp is
    // "start now". The source's buffer offset stays 0 (the front of the chart),
    // NOT the nominal catch-up position — see the doc comment above.
    // `sourceStartCtxTime` records the ACTUAL scheduled instant, not the requested
    // `whenCtxTimeSeconds`: `chartTimeMs()` is `audioSourceOffsetMs + (currentTime −
    // sourceStartCtxTime)×1000`, so a pre-clamp `when` in the past would make the
    // chart time jump by the clamp gap at the first read.
    const when = whenCtxTimeSeconds > this.ctx.currentTime ? whenCtxTimeSeconds : this.ctx.currentTime;
    this.sourceStartCtxTime = when;
    const offsetSec = when > whenCtxTimeSeconds ? raw / 1000 : 0;
    src.start(when, offsetSec);
    this.source = src;
    this.state = "running";
  }

  start(atChartMs: number = 0): void {
    if (this.pendingBuffer === null) throw new Error("load() before start()");
    this.source?.stop();
    const raw: BufferMs = asBufferMs(Math.max(0, atChartMs - this.audioOffsetMs)); // chart → buffer: subtract offset ONCE
    this.audioSourceOffsetMs = raw;
    this.sourceStartCtxTime = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pendingBuffer;
    if (this.output) src.connect?.(this.output); // T22: song → music gain → master gain → destination
    src.start(this.sourceStartCtxTime, raw / 1000);
    this.source = src;
    this.state = "running";
  }

  pause(): void {
    if (this.state !== "running") return;
    this.pausedChartMs = this.chartTimeMs();
    this.pausedPosMs = this.playbackPositionMs();
    this.source?.stop();
    this.source = null;
    this.state = "paused";
  }

  chartTimeMs(): ChartMs {
    if (this.state === "running") {
      return chartTime({
        audioSourceOffsetMs: this.audioSourceOffsetMs,
        ctxCurrentTime: this.ctx.currentTime,
        sourceStartCtxTime: this.sourceStartCtxTime,
        audioOffsetMs: this.audioOffsetMs,
      });
    }
    if (this.state === "paused") return this.pausedChartMs; // frozen — never throws
    throw new Error("clock not started"); // idle | stopped
  }

  playbackPositionMs(): BufferMs {
    if (this.state === "running") {
      return asBufferMs(this.audioSourceOffsetMs + (this.ctx.currentTime - this.sourceStartCtxTime) * 1000);
    }
    if (this.state === "paused") return this.pausedPosMs;
    throw new Error("clock not started");
  }

  chartTimeAt(timeStampMs: PerfMs, pair?: ClockPair): ChartMs {
    if (this.state !== "running") throw new Error("clock not started");
    // W3 T2 (D21 real-input probe): the caller may pass the EXACT pair it mapped through
    // (one keeper.get shared by conversion and the e2e recorder); omitted → keeper (backward compatible).
    const p = pair ?? this.pairKeeper.get(this.nowMs());
    return inputChartTimeMs(timeStampMs, p, {
      sourceStartCtxTime: this.sourceStartCtxTime,
      audioSourceOffsetMs: this.audioSourceOffsetMs,
      audioOffsetMs: this.audioOffsetMs,
    });
  }

  stop(): void {
    this.source?.stop();
    this.source = null;
    this.state = "stopped"; // teardown only — pause() is the mid-playback path
  }
}
