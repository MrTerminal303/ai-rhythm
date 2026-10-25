// W4 T9 — the reconciliation stub (handler stage 2).
//
// The signature NEVER changes: T11 replaces the body, the call sites in
// room-do.ts stay put. T9 ships the empty result so T9 builds standalone; the
// handler still CALLS it and delivers its (empty) effects, so the delivery
// wiring is in its final position before T11 lands the transitions.
//
// The effect types are structural, not protocol-imported: T9's stub carries
// no effects, and T11 owns the snapshot/result builders it would reference —
// defining them here as open shapes keeps the module dependency-free while
// the signature stays stable.
import type { Phase, TargetKind } from "@airhythm/shared";
import type { SqlLike } from "./schema.js";

/** The `state` broadcast snapshot shape (open record — T11's builders own the fields). */
export type StateSnapshot = Record<string, unknown>;
/** The persisted `round_result` frame (open record — T11 owns the construction). */
export type RoundResult = Record<string, unknown>;

export type ReconcileEffect =
  | { kind: "broadcastState"; snapshot: StateSnapshot; revision: number }
  | { kind: "sendResult"; result: RoundResult }
  | { kind: "oppMiss"; slot: 1 | 2; noteId: number; target: TargetKind; atMs: number };
// NO `closeAll` effect. Expiry closes sockets INLINE between its marker commit and its
// delete (T11's expiry.ts) — an expiry-only exception to post-commit effect delivery.
// `oppMiss` is the ONLY path a finalization sweep's misses take to the wire: one effect
// per swept target, addressed to the OTHER player's slot (resolved to a live socket at
// delivery time, so a disconnected opponent simply receives nothing — opp_miss is
// best-effort animation).

export interface ReconcileResult {
  transitions: Phase[];
  effects: ReconcileEffect[];
}

export interface ReconcileDeps {
  db: SqlLike;
  storage: {
    sql: SqlLike;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
    getWebSockets(): unknown[];
  };
  sockets: () => { send(data: string): void }[];
  now: number;
}

export async function reconcilePhase(_deps: ReconcileDeps): Promise<ReconcileResult> {
  // ponytail: T11 supplies the transitions; call sites unchanged.
  return { transitions: [], effects: [] };
}
