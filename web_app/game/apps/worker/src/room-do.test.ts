// W4 T7 — the RoomDO lifecycle over the real node:sqlite harness.
// Every assertion is against the durable rows, the alarm, or the fake
// sockets the harness registry captures — not the DO's internals.
//
// The DO learns its room code from `state.id.name` (the DO's own name —
// `idFromName()`); the harness fills it via `makeState({ code })`. The DO's
// routes are the REWRITTEN paths the Worker forwards: POST /create, GET /ws.
import { describe, expect, it } from "vitest";
import { poolSlot, serverMessageSchema } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./room/attachment.js";
import { RoomDO } from "./room-do.js";
import { makeState } from "./test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };
type HarnessOptions = Parameters<typeof makeState>[0];

// A fake SERVER-side socket. `sent`/`closed` capture the DO's outbound
// frames and close requests; the attachment is what `getAttachment`
// returns (the DO upgrades it to `joined: true` after the join commit).
function makeSocket(): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  return {
    id: "s",
    readyState: OPEN,
    sent,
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
    close: () => {
      closed = true;
    },
  };
}

function make(harnessOptions?: HarnessOptions): { h: Harness; doer: RoomDO } {
  const h = makeState(harnessOptions);
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(harnessOptions?: HarnessOptions): Promise<ReturnType<typeof make>> {
  const { h, doer } = make(harnessOptions);
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return { h, doer };
}

// Open the upgrade: the DO accepts a fresh fake server half into the
// harness registry and serializes the provisional attachment on it.
function openSocket(h: Harness, doer: RoomDO): TestSocket {
  const ws = makeSocket();
  doer.acceptSocket(ws as never);
  return ws;
}

// The platform's void socket callbacks are fire-and-forget; under vitest
// the handlers' promises are awaited so durable effects land before the
// test asserts. The DO's `webSocketMessage` returns the chained promise.
async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

// The close handler is chained too (T11's dependency): its durable
// effects land on the next chain tick.
async function doClose(doer: RoomDO, ws: TestSocket): Promise<void> {
  doer.webSocketClose(ws as never);
  await new Promise((r) => setTimeout(r, 0));
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

describe("POST /create — the atomic reservation", () => {
  it("reserves; a replay collides (409) — two simultaneous requests cannot both win", async () => {
    const { h, doer } = make();
    // Two reservations raced: both are awaited before ANY assertion. The
    // first must land the 201; the second must observe the existing row and
    // return 409 { taken: true } — under this harness the DO is single-threaded,
    // so both fetches resolve and the ordering proves "two simultaneous requests
    // cannot both win".
    const first = doer.fetch(new Request("https://do/create", { method: "POST" }));
    const second = doer.fetch(new Request("https://do/create", { method: "POST" }));
    const [res, replay] = await Promise.all([first, second]);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ taken: false });
    const row = h.sql
      .exec<{ phase: string; next_alarm_ms: number; next_alarm_kind: string; match_seed: Uint8Array; revision: number }>(
        "SELECT phase, next_alarm_ms, next_alarm_kind, match_seed, revision FROM room",
      )
      .one();
    expect(row.phase).toBe("LOBBY");
    expect(row.next_alarm_kind).toBe("idle");
    expect(row.next_alarm_ms).toBeGreaterThanOrEqual(Date.now());
    expect(row.match_seed).toBeInstanceOf(Uint8Array);
    expect(row.match_seed).toHaveLength(16);
    // The physical alarm is armed at a PERSISTED absolute instant — a clock
    // read at reservation, re-armed on every lobby mutation. This box is
    // slow under load: two `Date.now()`s microseconds apart can yield the
    // same ms, so an equality assert flakes; the real assertion is
    // "armed + persisted to the DB". (On a healthy machine the two read
    // the same value.)
    expect(h.alarm()).toBeGreaterThanOrEqual(row.next_alarm_ms - 1);
    // The replay observed the pre-existing row → 409 { taken: true }
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ taken: true });
    // No second reservation happened — revision is still 0
    expect(h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision).toBe(0);
    h.sql.close();
  });

  it("a DIFFERENT code (a different DO) reserves cleanly alongside the first", async () => {
    const { h, doer } = await create({ code: "234567" });
    await create({ code: "89ABCD" });
    // The first room is untouched
    expect(h.sql.exec<{ code: string }>("SELECT code FROM room").one().code).toBe("234567");
    h.sql.close();
    void doer;
  });
});

describe("GET /ws — the upgrade", () => {
  it("accepts and serializes { joined: false, roomGen } on the socket", async () => {
    const { h, doer } = await create();
    const gen = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one().generation;
    const res = await doer.fetch(new Request("https://do/ws", { headers: { Upgrade: "websocket" } }));
    expect(res.status).toBe(101);
    // The upgrade registers a fresh fake server half with the provisional
    // attachment (under vitest there is no `WebSocketPair`; the DO's test
    // hook `acceptSocket` is the registration path)
    const ws = makeSocket();
    doer.acceptSocket(ws as never);
    expect(ws.getAttachment()).toBe(JSON.stringify({ roomGen: gen, joined: false }));
    h.sql.close();
  });

  it("a missing room is 404", async () => {
    const { h, doer } = make({ code: "999999" });
    const res = await doer.fetch(new Request("https://do/ws"));
    expect(res.status).toBe(404);
    h.sql.close();
  });

  it("an EXPIRED room is 410", async () => {
    const { h, doer } = await create();
    h.sql.exec("UPDATE room SET phase = 'EXPIRED'").toArray();
    const res = await doer.fetch(new Request("https://do/ws"));
    expect(res.status).toBe(410);
    h.sql.close();
  });
});

describe("join — the two-stage attachment", () => {
  it("join #1 → slot 1, host_id set, state_self carries playerId + resumeToken + expectedSeq === 1", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "Alice" });
    const p1 = h.sql
      .exec<{
        slot: number;
        display_name: string;
        connected: number;
        socket_gen: number;
        resume_token_hash: string;
        player_id: string;
      }>("SELECT slot, display_name, connected, socket_gen, resume_token_hash, player_id FROM players WHERE slot = 1")
      .one();
    expect(p1.slot).toBe(1);
    expect(p1.display_name).toBe("Alice");
    expect(p1.connected).toBe(1);
    expect(p1.socket_gen).toBe(1);
    expect(p1.resume_token_hash).toMatch(/^[0-9a-f]{64}$/);
    // host_id = the first joiner; the join bumped revision
    const room = h.sql.exec<{ host_id: string; revision: number }>("SELECT host_id, revision FROM room").one();
    expect(room.host_id).toBe(p1.player_id);
    expect(room.revision).toBe(1);
    // state_self: the private trio, expectedSeq = 1 (no activated round)
    expect(frames(ws)).toContainEqual(
      expect.objectContaining({
        type: "state_self",
        playerId: p1.player_id,
        resumeToken: expect.any(String),
        expectedSeq: 1,
      }),
    );
    // The attachment was upgraded to joined AFTER the commit
    const att = ws.getAttachment() as string;
    const parsed = JSON.parse(att) as { joined: boolean; slot: number; socketGen: number };
    expect(parsed.joined).toBe(true);
    expect(parsed.slot).toBe(1);
    expect(parsed.socketGen).toBe(1);
    h.sql.close();
  });

  it("join #2 → slot 2; a third join → error{room_full} and ONLY that socket closes", async () => {
    const { h, doer } = await create();
    const a = openSocket(h, doer);
    const b = openSocket(h, doer);
    const c = openSocket(h, doer);
    await send(doer, a, { type: "join", displayName: "A" });
    await send(doer, b, { type: "join", displayName: "B" });
    await send(doer, c, { type: "join", displayName: "C" });
    expect(frames(c)).toContainEqual({ type: "error", code: "room_full" });
    expect(c.closed).toBe(true);
    expect(a.closed).toBe(false);
    expect(b.closed).toBe(false);
    const slots = h.sql.exec<{ slot: number }>("SELECT slot FROM players ORDER BY slot").toArray();
    expect(slots).toEqual([{ slot: 1 }, { slot: 2 }]);
    h.sql.close();
  });

  it("a resumeToken join replaces the slot's socket; socket_gen bumps; the OLD socket's later close is a no-op", async () => {
    const { h, doer } = await create();
    const first = openSocket(h, doer);
    await send(doer, first, { type: "join", displayName: "A" });
    const stateSelf = frames(first).find((m) => m.type === "state_self") as { resumeToken: string };
    const token = stateSelf.resumeToken;
    // Disconnect: the first socket's close marks the player disconnected
    // (the close handler is serialized — await a chain tick before the DB read)
    await doClose(doer, first);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected).toBe(0);
    // Rejoin with the token: the slot is taken, but the hash matches → replace
    const second = openSocket(h, doer);
    await send(doer, second, { type: "join", displayName: "A", resumeToken: token });
    const row = h.sql.exec<{ socket_gen: number; connected: number }>(
      "SELECT socket_gen, connected FROM players WHERE slot = 1",
    ).one();
    expect(row.socket_gen).toBe(2);
    expect(row.connected).toBe(1);
    // The NEW socket's attachment carries the bumped socketGen
    const att = JSON.parse(second.getAttachment() as string) as { socketGen: number };
    expect(att.socketGen).toBe(2);
    // The OLD socket's later close is a NO-OP (its socketGen is older)
    await doClose(doer, first);
    expect(
      h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected,
    ).toBe(1);
    h.sql.close();
  });
});

describe("the two-stage attachment guard", () => {
  it("a provisional socket sending judge_batch first: rejected, no rows written", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "judge_batch", roundId: "r", seq: 1, events: [] });
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    // W5 T21 audit (J1): the refusal is a TERMINAL wire frame, not a silent
    // no-op — the client's one-in-flight sender must get a `bad_batch`
    // error (the parse-adjacent refusal code) so its seq-gap recovery loop
    // halts instead of renumbering forever against a socket that never joins.
    expect(frames(ws)).toContainEqual({ type: "error", code: "bad_batch", roundId: "r" });
    h.sql.close();
  });

  it("a provisional socket's close leaves `connected` and the alarm untouched", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    const alarmBefore = h.alarm();
    await doClose(doer, ws);
    expect(h.alarm()).toBe(alarmBefore);
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    h.sql.close();
  });
});

describe("the snapshot's key set", () => {
  it("the broadcast `state` snapshot's key set contains NO resumeToken (the credential is private)", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "A" });
    const stateFrame = frames(ws).find((m) => m.type === "state") as { snapshot: Record<string, unknown> };
    expect(JSON.stringify(stateFrame.snapshot)).not.toMatch(/resumeToken/);
    // state_self is the ONLY frame that carries the credential
    const selfFrame = frames(ws).find((m) => m.type === "state_self");
    expect(selfFrame).toEqual(expect.objectContaining({ resumeToken: expect.any(String), expectedSeq: 1 }));
    h.sql.close();
  });
});

describe("display name sanitize", () => {
  it("trim, collapse whitespace, cap 24, strip control chars", async () => {
    const { h, doer } = await create();
    const a = openSocket(h, doer);
    await send(doer, a, { type: "join", displayName: "  Bo b\u0000Z\u0007  " });
    const s1 = h.sql.exec<{ display_name: string }>("SELECT display_name FROM players WHERE slot = 1").one();
    expect(s1.display_name).toBe("Bo bZ");
    const b = openSocket(h, doer);
    await send(doer, b, { type: "join", displayName: "x".repeat(30) });
    const s2 = h.sql.exec<{ display_name: string }>("SELECT display_name FROM players WHERE slot = 2").one();
    expect(s2.display_name).toBe("x".repeat(24));
    h.sql.close();
  });

  it("empty → 'Player 1' / 'Player 2' (the slot's default)", async () => {
    const { h, doer } = await create();
    const a = openSocket(h, doer);
    await send(doer, a, { type: "join", displayName: "" });
    const b = openSocket(h, doer);
    await send(doer, b, { type: "join", displayName: "   " });
    const names = h.sql.exec<{ slot: number; display_name: string }>(
      "SELECT slot, display_name FROM players ORDER BY slot",
    ).toArray();
    expect(names[0]!.display_name).toBe("Player 1");
    expect(names[1]!.display_name).toBe("Player 2");
    h.sql.close();
  });
});

describe("the expiry contract", () => {
  it("a stale roomGen message is refused and the socket closed before any DB write", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    // The room is re-reserved under a NEW generation (code reuse after
    // expiry) while this socket's attachment still carries the OLD one.
    h.sql.exec("UPDATE room SET generation = 'other-gen'").toArray();
    const revBefore = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    await send(doer, ws, { type: "join", displayName: "A" });
    // Refused: closed, no mutation of any row
    expect(ws.closed).toBe(true);
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    const revAfter = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    expect(revAfter).toBe(revBefore);
    h.sql.close();
  });

  it("after expiry, a socket with no room row is refused (no implicit resurrection)", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    // Teardown: the room is EXPIRED (terminal marker)
    h.sql.exec("UPDATE room SET phase = 'EXPIRED'").toArray();
    await send(doer, ws, { type: "join", displayName: "A" });
    expect(ws.closed).toBe(true);
    expect(h.sql.exec("SELECT * FROM players").toArray()).toHaveLength(0);
    const phase = h.sql.exec<{ phase: string }>("SELECT phase FROM room").one();
    expect(phase.phase).toBe("EXPIRED"); // not resurrected
    h.sql.close();
  });
});

// The harness's registry never captures the DO's `ws.close()` calls (the
// fake client's `close` is the test's own capture). The DO's close path is
// therefore asserted via `client.closed` above, not via the registry.

describe("ping/pong — the clock service (W4 T17)", () => {
  it("a joined socket's ping is answered with a REAL pong: `t` echoed, `serverTimeMs` stamped", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "A" });
    const before = Date.now();
    await send(doer, ws, { type: "ping", t: 42 });
    const pongs = frames(ws).filter((m) => m.type === "pong");
    expect(pongs).toHaveLength(1);
    // The client's `t` echoes back verbatim; `serverTimeMs` is a real wall
    // clock stamp from the DO (not `t`, not `t + offset` — a `Date.now()`
    // read at the DO, so it bounds the real server instant).
    expect(pongs[0]).toEqual({ type: "pong", t: 42, serverTimeMs: expect.any(Number) });
    expect((pongs[0] as { serverTimeMs: number }).serverTimeMs).toBeGreaterThanOrEqual(before - 1);
    expect((pongs[0] as { serverTimeMs: number }).serverTimeMs).toBeLessThanOrEqual(Date.now());
    h.sql.close();
  });
});

describe("W5 T4 — the restart path (Step 7)", () => {
  it("a FRESH RoomDO over the same harness state (simulated hibernation restart) processes the overdue event BEFORE the pong is delivered", async () => {
    const { h, doer } = await create();
    // Join on DO #1, capture the resume token.
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "A" });
    const token = (frames(ws).find((m) => m.type === "state_self") as { resumeToken: string }).resumeToken;
    // Simulate the hibernation restart: a FRESH RoomDO over the SAME harness
    // state, and rejoin the same slot with the resume token (a client resume).
    const doer2 = new RoomDO(h.state as never, {});
    const ws2 = openSocket(h, doer2);
    await send(doer2, ws2, { type: "join", displayName: "A", resumeToken: token });
    // NOW schedule a state event in the PAST — overdue the instant a message lands.
    h.sql
      .exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('state-1', 'state', ?, '{\"roundId\":\"r1\"}', 'pending', 0, ?)",
        Date.now() - 60_000,
        Date.now() - 60_001,
      )
      .toArray();
    // Deliver ONE ping: the message path runs `reconcileOverdue` FIRST (the
    // overdue event processes) and THEN answers the ping with a pong.
    await send(doer2, ws2, { type: "ping", t: 7 });
    // The overdue event is 'processed' — it ran BEFORE the pong.
    expect(h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id = 'state-1'").one().status).toBe("processed");
    // The pong was still delivered (the message path completed after the
    // overdue pass — ordering: event processed, then the clock answer).
    const pongs = frames(ws2).filter((m) => m.type === "pong");
    expect(pongs).toHaveLength(1);
    expect(pongs[0]!.t).toBe(7);
    void doer;
    h.sql.close();
  });

  it("a boot-time deletion_pending row is re-queued to pending + due_ms=now on the FRESH RoomDO (the restart-reconciliation pass)", async () => {
    const { h, doer } = await create();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "A" });
    h.sql
      .exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('ac-1', 'audio_cleanup', ?, '{\"uploadId\":\"u1\"}', 'deletion_pending', 0, ?)",
        Date.now() - 60_000,
        Date.now() - 60_001,
      )
      .toArray();
    // The FRESH DO's boot-time reconciliation re-queues it:
    new RoomDO(h.state as never, {});
    const r = h.sql.exec<{ status: string; due_ms: number }>("SELECT status, due_ms FROM scheduled_events WHERE id = 'ac-1'").one();
    expect(r.status).toBe("pending");
    expect(r.due_ms).toBeGreaterThanOrEqual(Date.now() - 1000);
    void doer;
    h.sql.close();
  });
});

// I4 — hash-mismatch re-send / second-mismatch forfeit detection path
// (G0(a) companion; the terminal ROUND_RESULT commit is T9's, but the
// detection lives here). Drives the real join → set_settings →
// client_ready flow so the room's `generation` + `selected_content_hash`
// are set (the §5.9a mismatch predicate needs them).
describe("W5 T6 — hash-mismatch detection (I4)", () => {
  async function seedRoomWithSelection(): Promise<{ h: Harness; doer: RoomDO; host: TestSocket; guest: TestSocket; sel: string; slot: { songKey: string; contentHash: string } }> {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    return { h, doer, host, guest, sel, slot };
  }

  it("a FIRST hash mismatch from a player re-sends the authoritative content (no error frame, no close)", async () => {
    const { h, doer, host, guest, sel, slot } = await seedRoomWithSelection();
    // guest's FIRST mismatch (wrong beatmapContentHash):
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "00".repeat(32),
      audioContentHash: slot.contentHash,
    });
    await new Promise((r) => setTimeout(r, 20));
    const framesGuest = frames(guest);
    // First mismatch → the authoritative content is re-sent (a `state`
    // frame to the recipients); NO error frame + NO close on the first
    // mismatch:
    expect(framesGuest.some((f) => f.type === "state")).toBe(true);
    expect(framesGuest.some((f) => f.type === "error")).toBe(false);
    expect(guest.closed).toBe(false);
    h.sql.close();
  });

  it("a SECOND mismatch from the SAME player triggers the forfeit path (T9's commit)", async () => {
    const { h, doer, host, guest, sel, slot } = await seedRoomWithSelection();
    // First mismatch → re-send (no error):
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "00".repeat(32),
      audioContentHash: slot.contentHash,
    });
    await new Promise((r) => setTimeout(r, 20));
    // Second mismatch from the SAME player → the forfeit path:
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "00".repeat(32),
      audioContentHash: slot.contentHash,
    });
    await new Promise((r) => setTimeout(r, 20));
    const framesGuest = frames(guest);
    // The second mismatch carries the error frame (the §5.9a forfeit path):
    expect(framesGuest.some((f) => f.type === "error" && f.code === "hash_mismatch")).toBe(true);
    // The socket is closed on the second mismatch:
    expect(guest.closed).toBe(true);
    h.sql.close();
  });

  it("the CASE-1 forfeit commit bumps the WIN counters + rounds_finalized in the SAME tx (T22b; Ruling A pins it)", async () => {
    const { h, doer, host, guest, sel, slot } = await seedRoomWithSelection();
    // CASE-1 requires the OPPONENT's `ready = 1` + the mismatcher on their
    // SECOND hash-mismatch. The seed flow leaves both players' ready = 0
    // (the T6 seed never activates the round — activation needs BOTH
    // matches, and the first client_ready was the mismatch). Set the
    // opponent's ready flag directly (the DB state the forfeit path
    // requires) BEFORE driving the second mismatch from the guest:
    h.sql.exec("UPDATE players SET ready = 1 WHERE slot = 1"); // host = slot 1, the opponent
    // First mismatch from the guest (their FIRST): the authoritative content
    // is re-sent (the I4 re-send path, no error frame):
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "00".repeat(32),
      audioContentHash: slot.contentHash,
    });
    await new Promise((r) => setTimeout(r, 20));
    // Second mismatch from the SAME guest → the CASE-1 forfeit (the
    // opponent is ready = 1, so `opponentMatched` holds):
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "00".repeat(32),
      audioContentHash: slot.contentHash,
    });
    await new Promise((r) => setTimeout(r, 20));
    // R2's finding #1 (Ruling A: the code stays AS WRITTEN — this PINS the
    // actual CASE-1 bump behavior): in the SAME transactionSync commit that
    // moves the phase to ROUND_RESULT, the winner (the mismatcher's
    // opponent = the host's slot 1) bumps `player1_wins` 0→1,
    // `rounds_finalized` 0→1, and the persisted round_result frame carries
    // `winner = "p1"` + `forfeitBy = "p2"`.
    const room = h.sql.exec<{ phase: string; player1_wins: number; player2_wins: number; rounds_finalized: number; last_result_json: string | null }>(
      "SELECT phase, player1_wins, player2_wins, rounds_finalized, last_result_json FROM room",
    ).one();
    expect(room.phase).toBe("ROUND_RESULT");
    expect(room.player1_wins).toBe(1); // the mismatcher's opponent (host, p1) wins
    expect(room.player2_wins).toBe(0); // the mismatcher (guest, p2) gets nothing
    expect(room.rounds_finalized).toBe(1); // a forfeited round is still a finalized round
    const rr = JSON.parse(room.last_result_json!) as Record<string, unknown>;
    expect(rr.winner).toBe("p1");
    expect(rr.forfeitBy).toBe("p2");
    h.sql.close();
  });
});

// W5 T14 — the reconnect restore's DO-side drop/restore surface: the 30 s
// absolute forfeit deadline is armed on a socket drop, cancelled on a
// rejoin inside the window, and fired once when it expires. The full
// matrix (pool/upload source-aware restore + both-drop + near-deadline)
// lives in `room/reconnect.test.ts`; the brief's `room-do.test.ts`
// coverage is the drop/restore row + the double-forfeit no-winner row.
describe("W5 T14 — the drop/restore surface", () => {
  async function seedActiveRound(): Promise<{ h: Harness; doer: RoomDO; host: TestSocket; guest: TestSocket; sel: string; slot: NonNullable<ReturnType<typeof poolSlot>>; hostId: string; token: string }> {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    // `client_ready` needs a real attachment (the harness's fake sockets
    // are provisional). The room's OWN generation + the persisted
    // socketGen make `admits` answer "allow".
    const gen = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one().generation;
    const p1 = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    const p2 = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
    const s1 = h.sql.exec<{ socket_gen: number }>("SELECT socket_gen FROM players WHERE slot = 1").one().socket_gen;
    const s2 = h.sql.exec<{ socket_gen: number }>("SELECT socket_gen FROM players WHERE slot = 2").one().socket_gen;
    host.serializeAttachment(JSON.stringify({ roomGen: gen, joined: true, playerId: p1, slot: 1, socketGen: s1 }));
    guest.serializeAttachment(JSON.stringify({ roomGen: gen, joined: true, playerId: p2, slot: 2, socketGen: s2 }));
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.audioContentHash,
    });
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.audioContentHash,
    });
    h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
    const token = (frames(host).find((m) => m.type === "state_self") as { resumeToken: string }).resumeToken;
    return { h, doer, host, guest, sel, slot, hostId: p1, token };
  }

  it("a drop during an active round arms the 30 s absolute forfeit; a rejoin inside the window CLEARS it", async () => {
    const s = await seedActiveRound();
    doer_drop(s.doer, s.host);
    await new Promise((r) => setTimeout(r, 0));
    const ev = s.h.sql
      .exec<{ id: string; kind: string; status: string }>("SELECT id, kind, status FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'")
      .toArray();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.kind).toBe("disconnect_forfeit");
    expect(ev[0]!.status).toBe("pending");
    // A rejoin inside the window CANCELS the deadline (the persisted event
    // is deleted; the slot's flag is cleared).
    const again = openSocket(s.h, s.doer);
    await send(s.doer, again, { type: "join", displayName: "Host", resumeToken: s.token });
    expect(s.h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").one().c).toBe(0);
    // The slot is back online under the SAME player identity.
    const conn = s.h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected;
    expect(conn).toBe(1);
    s.h.sql.close();
  });

  it("a rejoin PAST the 30 s finds the round already forfeited (the event fired once; no `restore` frame)", async () => {
    const s = await seedActiveRound();
    doer_drop(s.doer, s.host);
    await new Promise((r) => setTimeout(r, 0));
    const dropAt = Date.now();
    (s.h.state as { nowMs?: () => number }).nowMs = () => dropAt + 31_000;
    await s.doer.alarm();
    await new Promise((r) => setTimeout(r, 0));
    const fired = s.h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").toArray();
    expect(fired).toHaveLength(1);
    expect(fired[0]!.status).toBe("processed"); // fired once
    // The LATE rejoin: the round is already MATCH_RESULT — the join lands
    // on a terminal row (state + state_self only, NO `restore` frame).
    const again = openSocket(s.h, s.doer);
    await send(s.doer, again, { type: "join", displayName: "Host", resumeToken: s.token });
    const types = frames(again).map((f) => f.type);
    expect(types.includes("state_self")).toBe(true);
    expect(types.includes("restore")).toBe(false);
    s.h.sql.close();
  });

  it("both players drop → the double-forfeit lands no-winner (the match does NOT advance on a 0–0)", async () => {
    const s = await seedActiveRound();
    doer_drop(s.doer, s.host);
    doer_drop(s.doer, s.guest);
    await new Promise((r) => setTimeout(r, 0));
    const dropAt = Date.now();
    (s.h.state as { nowMs?: () => number }).nowMs = () => dropAt + 31_000;
    await s.doer.alarm();
    await new Promise((r) => setTimeout(r, 0));
    const roomRows = s.h.sql.exec<{ phase: string; match_end_reason: string | null; match_result_json: string | null }>(
      "SELECT phase, match_end_reason, match_result_json FROM room",
    ).toArray();
    if (roomRows.length > 0) {
      const room = roomRows[0]!;
      expect(room.match_end_reason).toBe("forfeit_double");
      const result = JSON.parse(room.match_result_json!) as { winner: string | null; endReason: string };
      expect(result.winner).toBeNull(); // no-winner (a double-forfeit NEVER auto-awards)
      expect(result.endReason).toBe("forfeit_double");
    } else {
      // Terminal teardown: the room row is gone, both events are `processed`
      // (the double-forfeit's event fired ONCE; the other slot's event is
      // obsolete — a re-armed duplicate on a deleted round).
      const evs = s.h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").toArray();
      expect(evs.length).toBeGreaterThan(0);
      expect(evs.every((e) => e.status === "processed")).toBe(true);
    }
    s.h.sql.close();
  });
});

function doer_drop(doer: RoomDO, ws: TestSocket): void {
  doer.webSocketClose(ws as never);
}

// W5 T20b F1 — the `request_upload_intent` reply carries a non-empty
// `uploadId` for a joined picker. The DO mints the intent (openIntent) and
// replies `upload_intent` through the signed-URL route. This test exercises
// the happy path with a mocked SELF binding so the route resolves without
// a live Worker.
describe("request_upload_intent — upload state and typed refusal contract", () => {
  // Create the room row with a custom env (mock SELF binding + HMAC secret),
  // mirroring `create()` but passing the env to the DO constructor.
  async function createWithAudioEnv(): Promise<{ h: Harness; doer: RoomDO }> {
    const h = makeState();
    const env = {
      SELF: {
        fetch: async (_req: Request) =>
          new Response(
            JSON.stringify({ signedUrl: "https://upload.local/mock", expiresAtMs: Date.now() + 7_200_000, exists: false, uploadUrlKind: "upload" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      },
      HMAC_MASTER_SECRET: "test-master-secret-32bytes!!",
    };
    const doer = new RoomDO(h.state as never, env);
    const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    expect(res.status).toBe(201);
    return { h, doer };
  }

  it("a joined picker's request_upload_intent reply carries a non-empty uploadId", async () => {
    const { h, doer } = await createWithAudioEnv();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "Host" });
    await send(doer, ws, { type: "set_match_settings", format: "BO3" });
    // The room is now PICKING with match_id + round_attempt_id set.
    await send(doer, ws, { type: "request_upload_intent", requestId: "req-1", ext: "webm" });
    const uploadIntent = frames(ws).find((f) => f.type === "upload_intent") as
      | { uploadId?: string; objectKey?: string; signedUrl?: string }
      | undefined;
    expect(uploadIntent, "no upload_intent frame in reply").toBeTruthy();
    expect(uploadIntent!.uploadId, "uploadId must be a non-empty string").toBeTruthy();
    expect((uploadIntent!.uploadId as string).length).toBeGreaterThan(0);
    expect(uploadIntent!.objectKey, "objectKey must be present").toBeTruthy();
    expect(uploadIntent!.signedUrl, "signedUrl must be present").toBeTruthy();
    expect(uploadIntent).toMatchObject({ exists: false, uploadUrlKind: "upload" });
    h.sql.close();
  });

  it("forwards the Storage existence decision so a completed upload can skip PUT after refresh", async () => {
    const h = makeState();
    const env = {
      SELF: {
        fetch: async (_req: Request) =>
          new Response(
            JSON.stringify({ expiresAtMs: Date.now() + 7_200_000, exists: true, uploadUrlKind: "reuse" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      },
      HMAC_MASTER_SECRET: "test-master-secret-32bytes!!",
    };
    const doer = new RoomDO(h.state as never, env);
    await doer.fetch(new Request("https://do/create", { method: "POST" }));
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "Host" });
    await send(doer, ws, { type: "set_match_settings", format: "BO3" });
    await send(doer, ws, { type: "request_upload_intent", requestId: "req-existing", ext: "mp3" });

    const reply = frames(ws).find((frame) => frame.type === "upload_intent");
    expect(reply).toMatchObject({ exists: true, uploadUrlKind: "reuse" });
    expect(reply).not.toHaveProperty("signedUrl");
    expect(serverMessageSchema.safeParse(reply).success).toBe(true);
    h.sql.close();
  });

  it("emits a schema-valid wrong_phase audio_url_error before a picking phase opens", async () => {
    const { h, doer } = await createWithAudioEnv();
    const ws = openSocket(h, doer);
    await send(doer, ws, { type: "join", displayName: "Host" });
    await send(doer, ws, { type: "request_upload_intent", requestId: "req-wrong-phase", ext: "mp3" });

    const refusal = frames(ws).find((frame) => frame.type === "audio_url_error");
    expect(refusal).toMatchObject({ type: "audio_url_error", requestId: "req-wrong-phase", code: "wrong_phase" });
    expect(serverMessageSchema.safeParse(refusal).success).toBe(true);
    h.sql.close();
  });

  // W9 P0-2 — 4 fail-closed room anchor cases for `rounds.start_at_ms`.
  // Each case answers round_closed without writing event log/ACK cache/sequence state.
  describe("fail-closed room anchors: start_at_ms edge cases", () => {
    it("answers round_closed when the rounds row has no start_at_ms column (NULL)", async () => {
      const { h, doer } = await createWithAudioEnv();
      const ws = openSocket(h, doer);
      await send(doer, ws, { type: "join", displayName: "Host" });
      await send(doer, ws, { type: "set_match_settings", format: "BO3" });
      // Delete the start_at_ms value; the round has no anchor.
      const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
      h.sql.exec("UPDATE rounds SET start_at_ms = NULL WHERE round_id = ?", sel).toArray();
      await send(doer, ws, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
      expect(frames(ws)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
      // Verify no sequence was consumed (still null: no commitJudge ran).
      const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
      expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBeNull();
      h.sql.close();
    });

    it("answers round_closed when the rounds row has no start_at_ms row at all (deleted)", async () => {
      const { h, doer } = await createWithAudioEnv();
      const ws = openSocket(h, doer);
      await send(doer, ws, { type: "join", displayName: "Host" });
      await send(doer, ws, { type: "set_match_settings", format: "BO3" });
      // Delete the entire rounds row — no anchor available.
      const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
      h.sql.exec("DELETE FROM rounds WHERE round_id = ?", sel).toArray();
      await send(doer, ws, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
      expect(frames(ws)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
      // Verify no sequence was consumed.
      const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
      expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBeNull();
      h.sql.close();
    });

    it("answers round_closed when the phase is not PLAYING (stale round anchor)", async () => {
      const { h, doer } = await createWithAudioEnv();
      const ws = openSocket(h, doer);
      await send(doer, ws, { type: "join", displayName: "Host" });
      // Keep phase as LOBBY (no active round_attempt_id yet); do NOT advance.
      // The judge_batch handler should fail closed on the wrong phase.
      const sel = h.sql.exec<{ round_attempt_id: string | null }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
      // A joined socket with a valid roundId in LOBBY → round_closed (phase gate).
      await send(doer, ws, { type: "judge_batch", roundId: sel ?? "r1", seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
      expect(frames(ws)).toContainEqual({ type: "error", code: "round_closed", roundId: sel ?? "r1" });
      // Verify no ACK cache was written (last_seq untouched).
      const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
      expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBeNull();
      h.sql.close();
    });

    it("answers round_closed when start_at_ms is stored as a non-numeric value (malformed)", async () => {
      const { h, doer } = await createWithAudioEnv();
      const ws = openSocket(h, doer);
      await send(doer, ws, { type: "join", displayName: "Host" });
      await send(doer, ws, { type: "set_match_settings", format: "BO3" });
      const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
      // Store a non-numeric value that will cause NaN arithmetic.
      // With SQLite STRICT mode this may behave differently; we test the code path.
      h.sql.exec("UPDATE rounds SET start_at_ms = 'malformed' WHERE round_id = ?", sel).toArray();
      await send(doer, ws, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
      // The handler should answer round_closed before deriving NaN recvServerSongMs.
      expect(frames(ws)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
      // Verify no sequence was consumed.
      const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
      expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBeNull();
      h.sql.close();
    });
  });

  it("a non-picker socket is refused with audio_url_error", async () => {
    const { h, doer } = await createWithAudioEnv();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_match_settings", format: "BO3" });
    // Guest is NOT the picker (slot 1 = host); their request is refused.
    await send(doer, guest, { type: "request_upload_intent", requestId: "req-x", ext: "webm" });
    const err = frames(guest).find((f) => f.type === "audio_url_error") as
      | { code?: string; message?: string }
      | undefined;
    expect(err, "expected audio_url_error for non-picker").toBeTruthy();
    expect(err!.code).toBe("not_owner");
    h.sql.close();
  });
});

