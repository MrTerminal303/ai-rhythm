// Stub for vitest — the real module is a Workers-only virtual module.
// Only the DurableObject base class + namespace type are needed at import time.
// W4 T7 — widened: the WebSocket lifecycle handlers `RoomDO` overrides are
// declared here, and `webSocketError` takes both `(ws, err)` (the platform
// passes the error); `webSocketMessage` may return `void | Promise<void>`.
// `WebSocketPair`/`acceptWebSocket` stay undefined under vitest: the node:
// sqlite harness drives upgrades through RoomDO's `acceptSocket` hook (the
// platform's upgrade handshake is unconstructable in undici).
export class DurableObject<Env = unknown> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  ctx!: never;
  env: Env;
  constructor(ctx: unknown, env: Env) {
    // The stub does not bind `ctx` (the real platform's state handle is
    // unreachable under vitest — `RoomDO` therefore keeps its OWN field);
    // the `ctx` parameter must still be accepted for the `super(ctx, env)`
    // call in derived constructors.
    void ctx;
    this.env = env;
  }
  webSocketConnect(_ws: WebSocket): void {}
  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void | Promise<void> {}
  webSocketClose(_ws: WebSocket): void {}
  webSocketError(_ws: WebSocket, _err: unknown): void {}
}
export class DurableObjectNamespace {}
export type DurableObjectState = {
  storage: unknown;
};

// W4 T6 — the storage/socket types the node:sqlite harness implements
// (apps/worker/src/test-harness.ts) structurally. `Storage` here is the
// sqlite-backed shape (`sql` + alarm methods + web-socket registry) that
// `DurableObjectStateLike` in the harness mirrors.
export type RoomSqlCursor<T> = {
  one(): T;
  toArray(): T[];
};
export type RoomSql = {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): RoomSqlCursor<T>;
};
export type FakeSocket = {
  id: string;
  close(code?: number, reason?: string): void;
};
export type DurableObjectStateLike = {
  id: { name: string };
  storage: {
    sql: RoomSql;
    transactionSync<T>(fn: () => T): T;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
  };
  // Hibernation registry — state-level, matching the real DurableObjectState.
  acceptWebSocket(socket: FakeSocket): void;
  getWebSockets(): FakeSocket[];
};

// W4 T7 — the storage surface the RoomDO's own-field state handle reads lives
// in `room/state.ts` (a production type, not a `cloudflare:workers` export:
// the real module does not export `RoomState`). The stub stays the import
// target for `DurableObject` only.
