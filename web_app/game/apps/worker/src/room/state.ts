// W4 T7 — the storage surface `RoomDO` reads through its OWN state field.
//
// `RoomDO` cannot use `this.ctx`: the vendored `DurableObject` stub declares
// `ctx!: never` (the real `DurableObjectState` handle is unreachable under
// vitest), so the constructor keeps `ctx` on `this.state` with this shape.
//
// The real workerd `DurableObjectState` and the harness's fake state both
// satisfy it structurally: production hands over the platform `WebSocket`,
// tests hand over `FakeSocket`; both cross the boundary as `unknown` here and
// are downcast at the one use site (`recipients`).
import type { SqlLike } from "./schema.js";

export type RoomState = {
  id: { name?: string };
  storage: {
    sql: SqlLike;
    transactionSync<T>(fn: () => T): T;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
    acceptWebSocket(ws: unknown): void;
    getWebSockets(): unknown[];
  };
};
