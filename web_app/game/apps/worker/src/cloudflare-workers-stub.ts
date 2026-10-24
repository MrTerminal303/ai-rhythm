// Stub for vitest — the real module is a Workers-only virtual module.
// Only the DurableObject base class + namespace type are needed at import time.
export class DurableObject<Env = unknown> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  ctx!: never;
  env: Env;
  constructor(_ctx: unknown, env: Env) {
    this.env = env;
  }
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
  storage: {
    sql: RoomSql;
    transactionSync<T>(fn: () => T): T;
    getAlarm(): number | null;
    setAlarm(t: number): void;
    deleteAlarm(): void;
    acceptWebSocket(socket: FakeSocket): void;
    getWebSockets(): FakeSocket[];
  };
};
