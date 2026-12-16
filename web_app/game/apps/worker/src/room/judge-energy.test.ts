// W7 final-fix I2 — the judgement energy-grant path: per-event D64 gains
// (perfect .3 / great .2 / good .1), miss +4, both persisted on the player row,
// clamped to [0,100]. The received-attack +6 grant lives in the cast path
// (cast-economy/landObscure); the D70 caps are in-memory per-DO (roll here).
import { describe, expect, it } from "vitest";
import { ENERGY, poolSlot } from "@airhythm/shared";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { type FakeSocketLike } from "./attachment.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(id: string): TestSocket {
  let closed = false;
  let attachment: string | undefined;
  const sent: string[] = [];
  return {
    id,
    readyState: 1,
    sent,
    get closed() { return closed; },
    getAttachment: () => attachment,
    serializeAttachment: (a: unknown) => { attachment = String(a); return String(a); },
    send: (m: string) => { sent.push(m); },
    close: () => { closed = true; },
  };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const h = makeState();
  const doer = new RoomDO(h.state as never, {});
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return { h, doer };
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

const energy = (h: Harness, id: string): number =>
  h.sql.exec<{ energy: number }>("SELECT energy FROM players WHERE player_id = ?", id).one().energy;

/** Activate a PLAYING round with both players ready (judge suites' order). */
async function playing(h: Harness, doer: RoomDO): Promise<{ host: TestSocket; guest: TestSocket; sel: string; hostId: string; guestId: string }> {
  const host = makeSocket("h");
  const guest = makeSocket("g");
  doer.acceptSocket(host);
  doer.acceptSocket(guest);
  const send = async (ws: TestSocket, msg: unknown) => {
    await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
  };
  await send(host, { type: "join", displayName: "Host" });
  await send(guest, { type: "join", displayName: "Guest" });
  const gen = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  host.serializeAttachment(JSON.stringify({ roomGen: gen.generation, joined: true, playerId: hostId, slot: 1, socketGen: 1 }));
  guest.serializeAttachment(JSON.stringify({ roomGen: gen.generation, joined: true, playerId: guestId, slot: 2, socketGen: 1 }));
  await send(host, { type: "set_settings", poolId: "short" });
  await send(guest, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  await send(host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash, audioContentHash: slot.audioContentHash });
  await send(guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash, audioContentHash: slot.audioContentHash });
  h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
  return { host, guest, sel, hostId, guestId };
}

const batch = async (doer: RoomDO, ws: TestSocket, sel: string, seq: number, events: { noteId: number; kind: string; dt: number }[]) => {
  await doer.webSocketMessage(ws as never, JSON.stringify({ type: "judge_batch", roundId: sel, seq, events }) as never);
};

describe("judgement energy grants (I2)", () => {
  it("a perfect hit grants +0.3; a miss batch grants +4", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await batch(doer, host, sel, 1, [{ noteId: 0, kind: "tap", dt: 0 }]);
    expect(energy(h, hostId)).toBeCloseTo(ENERGY.gain.perfect, 6);
    await batch(doer, host, sel, 2, [{ noteId: 1, kind: "tap", dt: 111 }]); // dropped → not judged
    // A DROPPED event is not judged — no grant. The +4 miss grant rides the SWEEP.
    // Force the sweep via a batch far in the future: recv song-ms large.
    await batch(doer, host, sel, 3, []);
    void sel;
    h.sql.close();

    // Second scenario: an event-judged miss (tail at |dt| 150 → judged miss).
    const h2 = makeState();
    const doer2 = new RoomDO(h2.state as never, {});
    await doer2.fetch(new Request("https://do/create", { method: "POST" }));
    const p = await playing(h2, doer2);
    await batch(doer2, p.host, p.sel, 1, [{ noteId: 7, kind: "head", dt: 0 }, { noteId: 7, kind: "tail", dt: 150 }]);
    // head perfect (+0.3) then tail judged-miss (+4).
    expect(energy(h2, p.hostId)).toBeCloseTo(ENERGY.gain.perfect + ENERGY.damage.miss, 6);
    h2.sql.close();
  });

  it("great +0.2 and good +0.1 grant exactly", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await batch(doer, host, sel, 1, [{ noteId: 0, kind: "tap", dt: 50 }]);
    expect(energy(h, hostId)).toBeCloseTo(ENERGY.gain.great, 6);
    await batch(doer, host, sel, 2, [{ noteId: 1, kind: "tap", dt: 100 }]);
    expect(energy(h, hostId)).toBeCloseTo(ENERGY.gain.great + ENERGY.gain.good, 6);
    h.sql.close();
  });

  it("energy clamps at 100", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    h.sql.exec("UPDATE players SET energy = 99.95 WHERE player_id = ?", hostId).toArray();
    await batch(doer, host, sel, 1, [{ noteId: 0, kind: "tap", dt: 0 }]);
    expect(energy(h, hostId)).toBe(100);
    h.sql.close();
  });

  it("received-attack grant: an obscure telegraph landing adds +6 to the TARGET (cast path)", async () => {
    const { h, doer } = await create();
    const { host, hostId, guestId } = await playing(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    h.sql.exec("UPDATE players SET energy = 0 WHERE player_id = ?", guestId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "blur", loadoutSlot: "p1", seq: 1 }) as never);
    // Wait past the 1000 ms telegraph land.
    await new Promise((r) => setTimeout(r, 1200));
    expect(energy(h, guestId)).toBeCloseTo(ENERGY.damage.receivedAttack, 6);
    void hostId;
    h.sql.close();
  });

  it("D70 rolling cap: swept misses inside 10 s grant at most 20 total", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, guestId } = await playing(h, doer);
    // Re-anchor the round 6 s into the song: the next batch's trailing sweep
    // resolves every pending target whose deadline passed (t < ~4.9 s — the
    // chart's first ~15 taps), each a +4 miss grant per OWNER. 15 misses demand
    // 60 → the 20-per-10 s rolling cap binds at exactly 20, for BOTH players.
    h.sql.exec("UPDATE rounds SET start_at_ms = ? WHERE round_id = ?", Date.now() - 6000, sel).toArray();
    await batch(doer, host, sel, 1, []);
    expect(energy(h, hostId)).toBe(ENERGY.rollingDamageCap);
    expect(energy(h, guestId)).toBe(ENERGY.rollingDamageCap);
    h.sql.close();
  });
});
