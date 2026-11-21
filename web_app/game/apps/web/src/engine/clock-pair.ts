// apps/web/src/engine/clock-pair.ts
import type { ClockPair, PairSource } from "./time-math.js";
import { asCtxSec, asPerfMs, type CtxSec, type PerfMs } from "./branded.js";

export const D21_RESIDUAL_S = 0.0015; // 1.5 ms (round 13): Windows WASAPI quantum phase jitter on SwiftShader reaches ~7 ms at the 250 ms cache window. Rejecting readings > 1.5 ms forces the fallback pair, keeping D21 mapping error within budget.

export function samplePair(
  ctx: { currentTime: number },
  perfNowMs: number,
  readOutputTimestamp?: () => { performanceTime: number; contextTime: number } | null,
  latency?: { baseLatencySeconds?: number; outputLatencySeconds?: number },
  // Round 12 P1-1: optional clock snapshot — when provided, the residual guard and
  // fallback construction use snapshot.currentTime instead of a live ctx.currentTime
  // read, so probePair's diagnostic residual and samplePair's guard decision use
  // exactly the same clock value.
  snapshot?: { currentTime: number },
): ClockPair {
  const ctxNow: CtxSec = asCtxSec(snapshot?.currentTime ?? ctx.currentTime);
  const perfNow: PerfMs = asPerfMs(perfNowMs);
  const t = readOutputTimestamp?.();
  if (t && Number.isFinite(t.performanceTime) && Number.isFinite(t.contextTime)) {
    const base = latency?.baseLatencySeconds;
    const out = latency?.outputLatencySeconds;
    const baseOk = base !== undefined && Number.isFinite(base) && base >= 0;
    const outOk = out !== undefined && Number.isFinite(out) && out >= 0;
    if (!baseOk || !outOk) {
      // a latency component is unknown/invalid → cannot convert honestly: never a partial sum (D21)
      return { performanceTimeMs: perfNow, contextTimeSeconds: ctxNow, source: "fallback", sampledAt: perfNow };
    }
    const scheduledAtPerfNow: CtxSec = asCtxSec(t.contextTime + (perfNowMs - t.performanceTime) / 1000 + base! + out!);
    if (Math.abs(ctxNow - scheduledAtPerfNow) > D21_RESIDUAL_S) {
      return { performanceTimeMs: perfNow, contextTimeSeconds: ctxNow, source: "fallback", sampledAt: perfNow };
    }
    return {
      performanceTimeMs: perfNow,
      contextTimeSeconds: scheduledAtPerfNow,
      source: "getOutputTimestamp",
      sampledAt: perfNow,
    };
  }
  return { performanceTimeMs: perfNow, contextTimeSeconds: ctxNow, source: "fallback", sampledAt: perfNow };
}

export class ClockPairKeeper {
  private cached: ClockPair | null = null;
  constructor(
    private readonly ctx: { currentTime: number },
    private readonly opts?: {
      readOutputTimestamp?: () => { performanceTime: number; contextTime: number } | null;
      readLatency?: () => { baseLatencySeconds?: number; outputLatencySeconds?: number } | undefined;
      maxAgeMs?: number;
    },
  ) {}
  get(nowMs: number): ClockPair {
    // D43 policy: cap the pair cache at 250 ms so D21 residual stays ≤ 5 ms on
    // SwiftShader (the operator-gated ceiling). The 1 s default let WASAPI
    // quantum drift accumulate to 7.98 ms. Override `maxAgeMs` per environment.
    const maxAge = this.opts?.maxAgeMs ?? 50;
    if (this.cached === null || nowMs - this.cached.sampledAt >= maxAge) {
      this.cached = samplePair(
        this.ctx,
        nowMs,
        this.opts?.readOutputTimestamp,
        this.opts?.readLatency?.(),
      );
    }
    return this.cached;
  }
  // Round 5 P0-1: drop the cache so the next get() re-samples in the same tick.
  // Call on every clock lifecycle transition (pause/resume/statechange/visibility)
  // so a pair sampled before a suspension never maps inputs after it.
  invalidate(): void {
    this.cached = null;
  }
}
