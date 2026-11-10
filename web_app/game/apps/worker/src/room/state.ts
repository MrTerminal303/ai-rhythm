// W4 T7 — the state surface `RoomDO` reads through its OWN state field.
//
// `RoomDO` keeps the platform `DurableObjectState` on `this.state` — the
// vendored `DurableObject` stub declares `ctx!: never`, so the constructor
// assigns the handle there and every method uses that field.
//
// The real workerd `DurableObjectState` and the harness's fake state both
// satisfy it structurally: the ALARM + SQL methods live on `storage`, while
// the hibernation WebSocket registry (`acceptWebSocket` / `getWebSockets`)
// lives on the STATE itself — the real `DurableObjectState` API (never
// `state.storage`, which has no such methods). Production hands over the
// platform `WebSocket`, tests hand over `FakeSocket`; both cross the
// boundary as `unknown` here and are downcast at the one use site.
import type { SqlLike } from "./schema.js";

export type RoomState = {
  id: { name?: string };
  storage: {
    sql: SqlLike;
    transactionSync<T>(fn: () => T): T;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
  };
  acceptWebSocket(ws: unknown): void;
  getWebSockets(): unknown[];
  // W5 T4 — the clock-control seam (test-harness only; the platform state has
  // no such member): the DO's `nowMs()` reads this when present so a test
  // can simulate a late alarm / a specific boot instant.
  nowMs?: () => number;
};
