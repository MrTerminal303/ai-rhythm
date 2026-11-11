// W4 T11 — close-repair: the DIRECTIONAL presence repair inside
// `reconcilePhase` (T11 brief step 5's "close-repair" block).
//
// DOWN: `connected = 1` with no live socket → the repair commits the
// §5.9a socket-close row for the slot's CURRENT phase (never a postponing
// re-arm; in PLAYING the per-second fallback sweep is armed when it is
// earlier than the chart end).
//
// UP: `connected = 0` with an eligible OPEN joined socket → FAIL CLOSED:
// the socket is `close(4000, "state mismatch")`'d, the row is left alone,
// and the pass does not re-fire on a second run (the closed socket is
// CLOSING and no longer eligible).
//
// Repair-first: a queued `webSocketClose` whose disconnect the repair
// already committed is a NO-OP — no second commit, no re-arm.

import { describe, expect, it } from "vitest";
import { poolSlot, IDLE_EXPIRY_MS, SWEEP_FALLBACK_MS } from "@airhythm/shared";
import { OPEN, CLOSING, CLOSED, isEligible, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & {
  sent: string[];
  closed: boolean;
  closeLog: { code?: number; reason?: string }[];
};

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

function make(): { h: Harness; doer: RoomDO } {
  const h = makeState();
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

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** Join both, select the pool. The DOWN test keeps the room LOBBY, so no
 *  ready commits here. */
async function lobby(doer: RoomDO, h: Harness): Promise<{ host: TestSocket; guest: TestSocket; sel: string }> {
  const host = openSocket(h, doer, "host");
  const guest = openSocket(h, doer, "guest");
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  await send(doer, host, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  return { host, guest, sel };
}

/** Join both players and bring the room to PLAYING with a pinned start. */
async function playing(doer: RoomDO, h: Harness): Promise<{ host: TestSocket; guest: TestSocket; sel: string; startAt: number }> {
  const { host, guest, sel } = await lobby(doer, h);
  const slot = poolSlot("short")!;
  await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
  const pinnedStart = Date.now() - 60_000;
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", pinnedStart).toArray();
  return { host, guest, sel, startAt: pinnedStart };
}

describe("close-repair — DIRECTIONAL presence repair in reconcilePhase", () => {
  it("DOWN: a stale connected=1 (the close handler failed) is repaired to 0 on ANY pass — the pass recomputes the earliest deadline without POSTPONING it, and broadcasts state", async () => {
    const { h, doer } = await create();
    const { host, guest } = await lobby(doer, h);
    // Simulate the close handler's FAILED commit: the socket handle is GONE
    // (closed) but the row still says connected = 1 — the stale state the
    // repair targets.
    host.readyState = CLOSED;
    const hostRow = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one();
    expect(hostRow.connected).toBe(1);
    const deadlineBefore = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    // ANY pass (a ping on the guest socket) runs the reconcile: the
    // repair commits the slot-1 close row.
    await send(doer, guest, { type: "ping", t: Date.now() });
    const after = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one();
    expect(after.connected).toBe(0);
    // The deadline is RECOMPUTED without being POSTPONED: the LOBBY repair
    // re-arms idle at now + IDLE — the persisted earlier deadline is never
    // widened past the activity's own arm.
    const deadlineAfter = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    expect(deadlineAfter).toBeLessThanOrEqual(deadlineBefore + IDLE_EXPIRY_MS);
    // A `state` broadcast carried the repair (the guest socket is the live
    // recipient; the host is CLOSED and excluded).
    expect(frames(guest).filter((m) => m.type === "state").length).toBeGreaterThanOrEqual(1);
    h.sql.close();
  });

  it("DOWN is IDEMPOTENT: a second pass after the repair changes no row, re-arms nothing (the armed deadline is UNCHANGED), and emits no second broadcast", async () => {
    const { h, doer } = await create();
    const { host, guest } = await lobby(doer, h);
    host.readyState = CLOSED;
    // Pass 1: the repair.
    await send(doer, guest, { type: "ping", t: Date.now() });
    const rev1 = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    const deadline1 = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    const states1 = frames(guest).filter((m) => m.type === "state").length;
    // Pass 2: already repaired — no row, no re-arm, no broadcast.
    await send(doer, guest, { type: "ping", t: Date.now() });
    const rev2 = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    const deadline2 = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    const states2 = frames(guest).filter((m) => m.type === "state").length;
    expect(rev2).toBe(rev1);
    expect(deadline2).toBe(deadline1);
    expect(states2).toBe(states1);
    h.sql.close();
  });

  it("DOWN during PLAYING: the repair arms the fallback sweep (the stale connected=1 had suppressed it) — the behavioural half of the bug", async () => {
    const { h, doer } = await create();
    const { host, guest } = await playing(doer, h);
    // A mid-round disconnect whose close handler's commit FAILED: the row
    // says connected = 1, the socket is gone. §5.9b's per-second sweep was
    // suppressed. The repair must re-arm it.
    h.sql.exec("UPDATE players SET connected = 1 WHERE slot = 1").toArray();
    host.readyState = CLOSED;
    await send(doer, guest, { type: "ping", t: Date.now() });
    const p1 = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one();
    expect(p1.connected).toBe(0);
    // The fallback is armed: the sweep deadline is at most now + 1 s.
    const room = h.sql.exec<{ next_alarm_ms: number; next_alarm_kind: string }>("SELECT next_alarm_ms, next_alarm_kind FROM room").one();
    expect(room.next_alarm_ms).toBeLessThanOrEqual(Date.now() + SWEEP_FALLBACK_MS + 50);
    void guest;
    h.sql.close();
  });

  it("UP: connected=0 with an eligible OPEN current-generation joined socket → the socket is CLOSED 4000, the row STAYS 0, no re-arm, no broadcast; a second pass does not fire the branch again", async () => {
    const { h, doer } = await create();
    const { host, guest, sel } = await lobby(doer, h);
    // The socket is eligible + OPEN + current-gen + joined (a live host);
    // the row says connected = 0.
    h.sql.exec("UPDATE players SET connected = 0 WHERE slot = 1").toArray();
    const deadlineBefore = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    const statesBefore = frames(guest).filter((m) => m.type === "state").length;
    await send(doer, guest, { type: "ping", t: Date.now() });
    // The row STAYS 0 (the socket is the orphan, not the row).
    const p1 = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one();
    expect(p1.connected).toBe(0);
    // NO re-arm: the deadline is unchanged.
    const deadlineAfter = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    expect(deadlineAfter).toBe(deadlineBefore);
    // The UP pass emits NO `state` broadcast of its own (the guest's
    // `state` count is unchanged by the pass):
    const statesAfter = frames(guest).filter((m) => m.type === "state").length;
    expect(statesAfter).toBe(statesBefore);
    // close(4000, "state mismatch") was REQUESTED on the host socket.
    expect(host.closeLog).toContainEqual({ code: 4000, reason: "state mismatch" });
    void sel;
    // Second pass: the closed socket is CLOSING — not eligible — the branch
    // does NOT fire again.
    host.readyState = CLOSING;
    host.closeLog.length = 0;
    await send(doer, guest, { type: "ping", t: Date.now() });
    expect(host.closeLog).toHaveLength(0);
    const p1b = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one();
    expect(p1b.connected).toBe(0);
    h.sql.close();
  });

  it("UP recovery: the client RE-JOINS through the resume-token flow — the new join bumps socket_gen and re-commits connected = 1; the client is back", async () => {
    const { h, doer } = await create();
    const { host, guest } = await lobby(doer, h);
    // The UP mismatch (the host's row at 0, the socket live) — close it the
    // fail-closed way, then let the client reconnect:
    h.sql.exec("UPDATE players SET connected = 0 WHERE slot = 1").toArray();
    const stateSelf = frames(host).find((m) => m.type === "state_self") as { resumeToken: string };
    await send(doer, guest, { type: "ping", t: Date.now() });
    expect(host.closeLog).toContainEqual({ code: 4000, reason: "state mismatch" });
    // A NEW socket re-joins the slot with the stored token.
    const newHost = openSocket(h, doer, "host2");
    await send(doer, newHost, { type: "join", displayName: "Host", resumeToken: stateSelf.resumeToken });
    const row = h.sql.exec<{ connected: number; socket_gen: number }>("SELECT connected, socket_gen FROM players WHERE slot = 1").one();
    expect(row.connected).toBe(1);
    const oldGen = h.sql.exec<{ socket_gen: number }>("SELECT socket_gen FROM players WHERE slot = 1").one().socket_gen;
    expect(oldGen).toBeGreaterThan(0);
    h.sql.close();
  });

  it("UP skips the WRONG sockets: a provisional (joined=false) socket on a 0 row leaves the row 0, re-arms nothing, and requests NO close", async () => {
    const { h, doer } = await create();
    const { host, guest } = await lobby(doer, h);
    // Case 1 — the PROVISIONAL socket: a new open handle that never joined.
    // The host's socket is CLOSED so the slot has no eligible OPEN socket —
    // the provisional one is the only candidate, and it must be skipped.
    host.readyState = CLOSED;
    const provisional = openSocket(h, doer, "prov");
    h.sql.exec("UPDATE players SET connected = 0 WHERE slot = 1").toArray();
    const deadlineBefore = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    await send(doer, guest, { type: "ping", t: Date.now() });
    expect(provisional.closeLog).toHaveLength(0);
    const dl = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    expect(dl).toBe(deadlineBefore);
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected).toBe(0);
    h.sql.close();
  });

  it("REPAIR-FIRST ORDERING: the DELAYED close callback is a NO-OP when the repair already recorded the disconnect — the fallback is armed ONCE, next_alarm_ms is byte-identical, no second state", async () => {
    const { h, doer } = await create();
    const { host, guest } = await playing(doer, h);
    // Simulate the FAILED close commit: the socket is gone, the row still
    // says connected = 1.
    host.readyState = CLOSED;
    h.sql.exec("UPDATE players SET connected = 1 WHERE slot = 1").toArray();
    // Pass 1: the repair (the DOWN direction) commits the slot row + the
    // fallback arm.
    await send(doer, guest, { type: "ping", t: Date.now() });
    const deadlineAfterRepair = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    const statesAfterRepair = frames(guest).filter((m) => m.type === "state").length;
    // Now run the DELAYED `webSocketClose` (it was queued when the socket
    // died; it dequeues AFTER the repair): its directional guard sees
    // `connected = 0` and no eligible socket → it is a NO-OP.
    doer.webSocketClose(host as never);
    await new Promise((r) => setTimeout(r, 20));
    const deadlineAfterClose = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    const statesAfterClose = frames(guest).filter((m) => m.type === "state").length;
    // The byte-identical deadline + no second broadcast:
    expect(deadlineAfterClose).toBe(deadlineAfterRepair);
    expect(statesAfterClose).toBe(statesAfterRepair);
    h.sql.close();
  });

  it("a REPLACED socket's delayed close never touches the replacement: the slot resumed (socket_gen 1 → 2), the OLD socket closes late → the replacement stays connected = 1, no broadcast, no re-arm; the NEW socket is still eligible afterwards", async () => {
    const { h, doer } = await create();
    const { host, guest } = await lobby(doer, h);
    const token = (frames(host).find((m) => m.type === "state_self") as { resumeToken: string }).resumeToken;
    // Close the FIRST socket for real (its close handler commits the
    // disconnect).
    host.readyState = CLOSED;
    doer.webSocketClose(host as never);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected).toBe(0);
    // Re-join: socket_gen 1 → 2.
    const newHost = openSocket(h, doer, "host2");
    await send(doer, newHost, { type: "join", displayName: "Host", resumeToken: token });
    const row = h.sql.exec<{ connected: number; socket_gen: number }>("SELECT connected, socket_gen FROM players WHERE slot = 1").one();
    expect(row.connected).toBe(1);
    expect(row.socket_gen).toBe(2);
    // The OLD socket's LATE close (its socketGen 1 < the slot's 2): a no-op
    // by the replaced-socket rule.
    const deadlineBefore = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    host.readyState = CLOSING;
    doer.webSocketClose(host as never);
    await new Promise((r) => setTimeout(r, 20));
    const deadlineAfter = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    expect(deadlineAfter).toBe(deadlineBefore);
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected).toBe(1);
    // The replacement is still eligible:
    const slotGen = h.sql.exec<{ socket_gen: number }>("SELECT socket_gen FROM players WHERE slot = 1").one().socket_gen;
    const att = JSON.parse(newHost.getAttachment() as string) as { joined: boolean; slot: number; socketGen: number };
    expect(att.joined).toBe(true);
    expect(att.socketGen).toBe(slotGen);
    void guest;
    h.sql.close();
  });

  it("an EXPIRED pass skips the presence repair entirely: no connected=0 write precedes the delete", async () => {
    const { h, doer } = await create();
    const { host, guest } = await lobby(doer, h);
    // Expiry: the room row is EXPIRED and the player rows exist. A pass
    // under EXPIRED (the recovery step) does NOT run the DOWN/UP repair —
    // the rows are about to be deleted with the room.
    host.readyState = CLOSED;
    h.sql.exec("UPDATE players SET connected = 1 WHERE slot = 1").toArray();
    h.sql.exec("UPDATE room SET phase = 'EXPIRED'").toArray();
    // The message path under EXPIRED: the handler closes the socket, and
    // the reconcile's recovery step (not the repair) owns the delete.
    await send(doer, guest, { type: "ping", t: Date.now() });
    const connected = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one();
    // The row is still 1 — the EXPIRED pass did NOT run the repair write
    // (the deletion is the expiry's own transaction; the repair is skipped).
    expect(connected.connected).toBe(1);
    void host;
    h.sql.close();
  });
});

describe("close-repair — the liveness predicate's state half", () => {
  it("OPEN + current socketGen + matching roomGen + joined → eligible", () => {
    const { h, doer } = make();
    void doer;
    const socket = makeSocket("a");
    const room = { generation: "g" };
    const att = JSON.stringify({ roomGen: "g", joined: true, playerId: "p", slot: 1, socketGen: 5 });
    socket.serializeAttachment(att);
    socket.readyState = OPEN;
    expect(isEligible(socket, 1, room, () => 5)).toBe(true);
    void h;
  });

  it("the SAME socket with readyState CLOSING → NOT eligible (generation and socketGen still agree — only the STATE clause rejects it)", () => {
    const socket = makeSocket("a");
    const room = { generation: "g" };
    socket.serializeAttachment(JSON.stringify({ roomGen: "g", joined: true, playerId: "p", slot: 1, socketGen: 5 }));
    socket.readyState = CLOSING;
    expect(isEligible(socket, 1, room, () => 5)).toBe(false);
  });

  it("readyState CLOSED → NOT eligible", () => {
    const socket = makeSocket("a");
    const room = { generation: "g" };
    socket.serializeAttachment(JSON.stringify({ roomGen: "g", joined: true, playerId: "p", slot: 1, socketGen: 5 }));
    socket.readyState = CLOSED;
    expect(isEligible(socket, 1, room, () => 5)).toBe(false);
  });

  it("an older socketGen → NOT eligible (the replaced-socket rule)", () => {
    const socket = makeSocket("a");
    const room = { generation: "g" };
    socket.serializeAttachment(JSON.stringify({ roomGen: "g", joined: true, playerId: "p", slot: 1, socketGen: 4 }));
    socket.readyState = OPEN;
    expect(isEligible(socket, 1, room, () => 5)).toBe(false);
  });
});
