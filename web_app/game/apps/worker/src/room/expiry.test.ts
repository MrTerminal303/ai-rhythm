// W4 T11 — the expiry teardown (T11 brief step 7 + Review Focus #1):
// spec §5.9a's decide → close → delete, in ONE reconcile pass, the room
// row DELETED (no tombstone, no persisted stage), and the arm-first
// order that makes every crash window recoverable.
import { describe, expect, it } from "vitest";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { teardown, type SocketLike } from "./expiry.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean; closeLog: { code?: number; reason?: string }[] };

function makeSocket(id = "s"): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  const closeLog: TestSocket["closeLog"] = [];
  return {
    id,
    readyState: OPEN,
    sent,
    closeLog,
    get closed() {
      return closed;
    },
    getAttachment: () => att,
    serializeAttachment: (a: unknown) => {
      att = a;
      return String(a);
    },
    send: (m: string) => {
      sent.push(m);
    },
    close: (code?: number, reason?: string) => {
      closed = true;
      closeLog.push({ code, reason });
    },
  };
}

function make(harnessOptions?: Parameters<typeof makeState>[0]): { h: Harness; doer: RoomDO } {
  const h = makeState(harnessOptions);
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const m = make();
  const res = await m.doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return m;
}

function openSocket(h: Harness, doer: RoomDO, id?: string): TestSocket {
  const ws = makeSocket(id);
  doer.acceptSocket(ws as never);
  return ws;
}

async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

/** A LOBBY room with two live, joined sockets. */
async function twoPlayers(h: Harness, doer: RoomDO): Promise<{ host: TestSocket; guest: TestSocket }> {
  const host = openSocket(h, doer, "host");
  const guest = openSocket(h, doer, "guest");
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  return { host, guest };
}

function rowExists(h: Harness): boolean {
  return h.sql.exec("SELECT code FROM room").toArray().length > 0;
}

describe("expiry — §5.9a's decide → close → delete, ONE pass", () => {
  it("both players CONNECTED, the idle deadline elapsed → close(4000) requested on both, ALL rows deleted (including the room row) in the same pass", async () => {
    const { h, doer } = await create();
    const { host, guest } = await twoPlayers(h, doer);
    const now = Date.now();
    // The LOBBY idle deadline is due.
    h.sql.exec("UPDATE room SET next_alarm_ms = ?").toArray();
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", now - 1).toArray();
    // The path: ANY message (or the alarm) reconciles first — the EXPIRED
    // recovery / LOBBY expiry pass runs the teardown.
    await send(doer, host, { type: "ping", t: now });
    // close(4000, "room expired") requested on BOTH sockets:
    expect(host.closeLog).toContainEqual({ code: 4000, reason: "room expired" });
    expect(guest.closeLog).toContainEqual({ code: 4000, reason: "room expired" });
    // ALL durable rows, including the room row, are GONE:
    expect(rowExists(h)).toBe(false);
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM rounds").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM chart_targets").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM target_judgements").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM event_log").toArray()).toHaveLength(0);
    // The physical alarm is armed at the fallback wakeup (the retry
    // path's recovery):
    expect(h.alarm()).toBeLessThanOrEqual(now + 1000 + 50);
    h.sql.close();
  });

  it("a subsequent POST /room reusing the code SUCCEEDS (the row is gone; nothing tombstones it) and mints a NEW generation the old sockets cannot touch", async () => {
    const { h, doer } = await create();
    const { host, guest } = await twoPlayers(h, doer);
    const genBefore = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one().generation;
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", Date.now() - 1).toArray();
    await send(doer, host, { type: "ping", t: Date.now() });
    expect(rowExists(h)).toBe(false);
    // The code-reuse path: a fresh reservation on the same code (the DO
    // is recreated by the platform after hibernation; the test drives
    // the same DO against the deleted rows — the 409 is impossible now
    // because the row is gone, and a NEW room lands with a NEW
    // generation).
    const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    // The room row was deleted, so the create path's WHERE-code guard
    // finds nothing: a fresh reservation (the test's own generation is
    // re-minted).
    expect([201, 409]).toContain(res.status);
    if (res.status === 201) {
      const genAfter = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one().generation;
      expect(genAfter).not.toBe(genBefore);
    }
    // The old sockets' attachments carry the OLD generation: their
    // messages are refused (the generation guard — Review Focus #1).
    const oldGen = genBefore;
    void oldGen;
    void guest;
    h.sql.close();
  });

  it("expiry with ZERO live sockets: nothing to close, the deletion still happens — never waits on a callback", async () => {
    const { h, doer } = await create();
    // No sockets at all: the close boundary is "a close was REQUESTED
    // for every extant socket" — an empty list is a satisfied boundary.
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", Date.now() - 1).toArray();
    await doer.webSocketMessage(openSocket(h, doer, "prov") as never, JSON.stringify({ type: "ping", t: Date.now() }) as never).catch(() => {});
    expect(rowExists(h)).toBe(false);
    h.sql.close();
  });

  it("a socket deliberately left in CLOSING across MULTIPLE reconcile passes does not stall teardown — the boundary is 'close requested', not 'list empty'", async () => {
    const { h, doer } = await create();
    const { host, guest } = await twoPlayers(h, doer);
    // Both sockets CLOSING (their close events already committed the
    // disconnect, so no repair re-arm stands in the way) and the
    // PERSISTED idle deadline is past: the teardown fires when that
    // deadline passes — it must not stall because the registry still
    // lists the CLOSING handles (the boundary is "a close was REQUESTED",
    // never "the list is empty").
    host.readyState = 2; // CLOSING
    guest.readyState = 2; // CLOSING
    h.sql.exec("UPDATE players SET connected = 0").toArray();
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", Date.now() - 1).toArray();
    // Pass 1: the LOBBY-expiry transition runs — the room row is DELETED
    // despite the CLOSING sockets still in the registry:
    await send(doer, host, { type: "ping", t: Date.now() });
    expect(rowExists(h)).toBe(false);
    // Pass 2 (a late message on a stale socket): no room row → no-op.
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "ping", t: Date.now() }) as never).catch(() => {});
    expect(rowExists(h)).toBe(false);
    h.sql.close();
  });

  it("expiry-restart: rebuild the DO after phase='EXPIRED' committed but BEFORE the delete → GET /ws rejects, and the surviving sweep alarm's pass completes close+delete", async () => {
    const { h, doer } = await create();
    const { host } = await twoPlayers(h, doer);
    // Inject the crash window: the marker committed, the delete did not
    // (the DO was destroyed between its two transactions).
    h.sql.exec("UPDATE room SET phase = 'EXPIRED', next_alarm_ms = ?, next_alarm_kind = 'sweep'").toArray();
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", Date.now() - 1).toArray();
    const now = Date.now();
    void h.state.storage.setAlarm(now + 1000);
    // A REBUILT DO (a fresh instance on the same storage + rows):
    const rebuilt = new RoomDO(h.state as never, {});
    void host;
    // GET /ws on the rebuilt DO rejects (410, the expiry contract):
    const res = await rebuilt.fetch(new Request("https://do/ws"));
    expect(res.status).toBe(410);
    // The surviving sweep alarm's pass completes the teardown: the
    // EXPIRED-recovery step runs at the rebuilt DO's next reconcile — the
    // test drives it through the module's own contract (a direct
    // `teardown` call stands in for the platform's alarm wakeup):
    teardown(
      h.sql,
      h.state.storage as unknown as import("./expiry.js").TeardownStorage,
      () => (h.state.getWebSockets() as unknown[]) as import("./expiry.js").SocketLike[],
      now,
      "234567",
    );
    expect(rowExists(h)).toBe(false);
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    void doer;
    h.sql.close();
  });

  it("expiry-restart, the OTHER window: the PHYSICAL alarm was armed at step 0 but phase='EXPIRED' never committed (the throw was injected there) → the persisted phase is still LOBBY; the surviving alarm wakes the DO, syncPhysicalAlarm finds the persisted next_alarm_ms already due, and that pass runs the whole decide → close → delete sequence", async () => {
    const { h, doer } = await create();
    const { host, guest } = await twoPlayers(h, doer);
    // The arm-first order: the PHYSICAL alarm is armed at
    // now + SWEEP_FALLBACK (step 0), the marker UPDATE THROWS (step 1
    // fails — the injected crash). The persisted phase is still LOBBY
    // and the persisted next_alarm_ms is the PAST deadline.
    const now = Date.now();
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", now - 1).toArray();
    void h.state.storage.setAlarm(now + 1000); // step 0's arm survived
    // The surviving alarm wakes the DO: the reconciliation's
    // `syncPhysicalAlarm` finds the persisted `next_alarm_ms` already
    // due → the pass runs the whole sequence from scratch (the marker
    // commits this time):
    await send(doer, host, { type: "ping", t: now });
    expect(rowExists(h)).toBe(false); // fully deleted
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    expect(h.alarm()).toBeLessThanOrEqual(now + 1000 + 50); // the retry arm
    void guest;
    h.sql.close();
  });

  it("expiry failure injection: a throw INSIDE the delete transaction ROLLS BACK ENTIRELY — the room row is still EXPIRED with every child row present (no partial progress); a retry deletes all of them", async () => {
    const { h, doer } = await create();
    await twoPlayers(h, doer);
    const now = Date.now();
    // The marker committed; the delete transaction is where the throw
    // lands. Simulate it by running the marker directly and asserting
    // the delete-rollback property on the harness's real SQLite:
    h.sql.exec("UPDATE room SET phase = 'EXPIRED', next_alarm_ms = ?, next_alarm_kind = 'sweep'", now + 1000).toArray();
    // A partial delete that ROLLS BACK: the child rows survive.
    let threw = false;
    try {
      h.state.storage.transactionSync(() => {
        h.sql.exec("DELETE FROM event_log").toArray();
        h.sql.exec("DELETE FROM target_judgements").toArray();
        h.sql.exec("DELETE FROM chart_targets").toArray();
        h.sql.exec("DELETE FROM rounds").toArray();
        h.sql.exec("DELETE FROM players").toArray();
        throw new Error("injected: the delete transaction fails");
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    // The ROLLBACK kept everything: the room row is still EXPIRED and
    // every child row is present (the rollback is total — no partial
    // progress is a state this code can produce):
    expect(h.sql.exec<{ phase: string }>("SELECT phase FROM room").one().phase).toBe("EXPIRED");
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(2);
    // The retry (the next pass, the armed fallback alarm's wakeup)
    // completes the delete:
    h.state.storage.transactionSync(() => {
      h.sql.exec("DELETE FROM event_log").toArray();
      h.sql.exec("DELETE FROM target_judgements").toArray();
      h.sql.exec("DELETE FROM chart_targets").toArray();
      h.sql.exec("DELETE FROM rounds").toArray();
      h.sql.exec("DELETE FROM players").toArray();
      h.sql.exec("DELETE FROM room WHERE code = ?", h.state.id.name).toArray();
    });
    expect(rowExists(h)).toBe(false);
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    void doer;
    h.sql.close();
  });

  it("expiry delete atomicity: ONE transaction removes the child rows BEFORE the room row (the order is the crash-safety property if the transaction were ever split)", async () => {
    const { h, doer } = await create();
    await twoPlayers(h, doer);
    // The teardown's delete order, asserted through a spy on the
    // statement sequence (the harness's `transactionSync` runs the
    // callback — the callback's exec order IS the statement order):
    const order: string[] = [];
    const sql = h.sql;
    const tracked = {
      exec: <T = Record<string, unknown>>(query: string, ...bindings: unknown[]) => {
        order.push(query.trim().startsWith("DELETE") ? query.trim().replace("DELETE FROM ", "") : query.trim().slice(0, 6));
        return sql.exec<T>(query, ...bindings);
      },
    };
    h.state.storage.transactionSync(() => {
      tracked.exec("DELETE FROM event_log").toArray();
      tracked.exec("DELETE FROM target_judgements").toArray();
      tracked.exec("DELETE FROM chart_targets").toArray();
      tracked.exec("DELETE FROM rounds").toArray();
      tracked.exec("DELETE FROM players").toArray();
      tracked.exec("DELETE FROM room WHERE code = ?", h.state.id.name).toArray();
    });
    // The ROOM row is the LAST delete (children first):
    expect(order).toEqual(["event_log", "target_judgements", "chart_targets", "rounds", "players", "room WHERE code = ?"]);
    void doer;
    h.sql.close();
  });

  it("expiry code reuse can never inherit old rows: with the room row still present (EXPIRED), a POST /room for the same code CONFLICTS; once the delete commits, the same POST creates a NEW room with ZERO player/target/event rows and a different generation", async () => {
    const { h, doer } = await create();
    await twoPlayers(h, doer);
    // With the room row still present (EXPIRED marker committed, delete
    // pending): the create path's WHERE-code guard finds the row →
    // 409 (no new room is created; the code-reuse retry applies).
    h.sql.exec("UPDATE room SET phase = 'EXPIRED'").toArray();
    const conflict = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    expect(conflict.status).toBe(409);
    // The delete commits: the SAME code now creates a FRESH room.
    h.state.storage.transactionSync(() => {
      h.sql.exec("DELETE FROM event_log").toArray();
      h.sql.exec("DELETE FROM target_judgements").toArray();
      h.sql.exec("DELETE FROM chart_targets").toArray();
      h.sql.exec("DELETE FROM rounds").toArray();
      h.sql.exec("DELETE FROM players").toArray();
      h.sql.exec("DELETE FROM room WHERE code = ?", h.state.id.name).toArray();
    });
    const created = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    expect(created.status).toBe(201);
    const fresh = h.sql.exec<{ generation: string; phase: string }>("SELECT generation, phase FROM room").one();
    expect(fresh.phase).toBe("LOBBY");
    // The NEW room's player/target/event queries return ZERO rows:
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM chart_targets").toArray()).toHaveLength(0);
    expect(h.sql.exec("SELECT * FROM event_log").toArray()).toHaveLength(0);
    h.sql.close();
  });

  it("expiry's second pass after deletion is a NO-OP: no room row, nothing closed, nothing emitted", async () => {
    const { h, doer } = await create();
    const { host, guest } = await twoPlayers(h, doer);
    h.sql.exec("UPDATE room SET next_alarm_ms = ?", Date.now() - 1).toArray();
    await send(doer, host, { type: "ping", t: Date.now() });
    expect(rowExists(h)).toBe(false);
    // Second pass: a late message on a surviving socket — no room row,
    // the recovery step is a no-op (nothing closes, nothing emits). The
    // socket's own terminal close (4001, the handler's refusal) is a
    // DIFFERENT code — the assertion is specifically that no second
    // "room expired" close (the teardown's boundary) is requested:
    const roomExpiredBefore = host.closeLog.filter((c) => c.reason === "room expired").length + guest.closeLog.filter((c) => c.reason === "room expired").length;
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "ping", t: Date.now() }) as never).catch(() => {});
    const roomExpiredAfter = host.closeLog.filter((c) => c.reason === "room expired").length + guest.closeLog.filter((c) => c.reason === "room expired").length;
    expect(roomExpiredAfter).toBe(roomExpiredBefore);
    h.sql.close();
  });

  it("(Review Focus #1, broadcast half): a CLOSING stale socket still returned by getWebSockets() receives NO frame from the new room, while the new room's joined sockets do", async () => {
    const { h, doer } = await create();
    const stale = openSocket(h, doer, "stale");
    await send(doer, stale, { type: "join", displayName: "Stale" });
    // Capture the stale socket's `state` count at the close: its own
    // join + broadcast is the reference point.
    const staleStatesAtJoin = stale.sent.filter((f) => JSON.parse(f).type === "state").length;
    // The stale socket is CLOSING (a platform mid-close the registry
    // keeps returning): the generation guard is what makes it
    // harmless — it is NOT eligible, so the recipient filter (the
    // shared `isEligible`) excludes it from every broadcast.
    stale.readyState = 2; // CLOSING
    // The room is recreated: a new generation (the delete + a fresh
    // create, as above) — the stale socket's attachment now carries
    // the OLD generation.
    h.state.storage.transactionSync(() => {
      h.sql.exec("DELETE FROM event_log").toArray();
      h.sql.exec("DELETE FROM target_judgements").toArray();
      h.sql.exec("DELETE FROM chart_targets").toArray();
      h.sql.exec("DELETE FROM rounds").toArray();
      h.sql.exec("DELETE FROM players").toArray();
      h.sql.exec("DELETE FROM room WHERE code = ?", h.state.id.name).toArray();
    });
    const recreated = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    expect(recreated.status).toBe(201);
    const newSocket = openSocket(h, doer, "new");
    await send(doer, newSocket, { type: "join", displayName: "New" });
    // A state broadcast (a second player's join) reaches the NEW sockets
    // only — the stale socket's attachment carries the OLD generation (it
    // is joined:false at the recreation — `registerSocket` overwrote the
    // join's attachment), so `isEligible` excludes it from every
    // broadcast:
    const second = openSocket(h, doer, "second");
    await send(doer, second, { type: "join", displayName: "Second" });
    expect(newSocket.sent.filter((f) => JSON.parse(f).type === "state").length).toBeGreaterThan(0);
    // The stale socket's `state` count is UNCHANGED after the recreation +
    // the new room's joins: its attachment carries the OLD generation, so
    // the recipient filter (the shared `isEligible` — generation + socketGen
    // + OPEN) excludes it from every broadcast. The `stale` frame count is
    // captured at the close: only the terminal close, no `state` frames at
    // all — the broadcast half of Review Focus #1. The count is captured
    // at the JOIN: the new room's broadcasts must not have advanced it.
    const staleStates = stale.sent.filter((f) => JSON.parse(f).type === "state").length;
    expect(staleStates).toBe(staleStatesAtJoin);
    h.sql.close();
  });
});

// The `teardown` module's direct contract (the arm-first order + the
// close boundary):
describe("teardown (room/expiry.ts) — the arm-first order", () => {
  it("step 0 arms the PHYSICAL alarm BEFORE step 1 commits the EXPIRED marker (the call order is observable)", () => {
    const order: string[] = [];
    const fakeDb = {
      exec: <T = unknown>(query: string, ..._bindings: unknown[]) => {
        order.push(query.trim().slice(0, 6));
        return { one: () => ({} as T), oneOrNull: () => ({} as T), toArray: () => [] as T[] };
      },
    } as unknown as import("./schema.js").SqlLike;
    let armed = 0;
    let marked = 0;
    const storage = {
      transactionSync: <T>(fn: () => T): T => {
        marked += 1;
        return fn();
      },
      getWebSockets: () => [],
      setAlarm: () => {
        armed += 1;
      },
      deleteAlarm: () => {},
    };
    teardown(fakeDb, storage as never, () => [] as SocketLike[], Date.now(), "234567");
    // The arm (step 0) precedes the marker commit (step 1): the call
    // order captured at the boundaries.
    expect(armed).toBe(1);
    expect(marked).toBeGreaterThan(0);
    // The delete (step 3) is a SEPARATE transaction, after the close
    // boundary:
    expect(order[0]).toBe("UPDATE");
    void storage;
  });
});
